import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma, type PosLoyaltyAccrual } from "@acropora/database";

import {
  POS_LOYALTY_LOOKUP_TIMEOUT_MS,
  POS_LOYALTY_MAX_ATTEMPTS,
  POS_LOYALTY_RETRY_AFTER_MS,
  PosLoyaltyService,
} from "./pos-loyalty.service.js";
import {
  PosLoyaltyShopError,
  type PosLoyaltyLinker,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";
import type { PosLoyaltyRepository } from "./pos-loyalty.repository.js";
import { huLayoutScanCandidate } from "./pos-loyalty.rules.js";
import { PosLoyaltyScheduler } from "./pos-loyalty.scheduler.js";
import type { PosLoyaltyRedemptionService } from "./pos-loyalty-redemption.service.js";

/** A tár a memóriában: ugyanazt a szerződést tartja, mint a Prisma-alapú (egy sor eladásonként, upsert nem ír felül). */
function memoryRows() {
  const rows = new Map<string, PosLoyaltyAccrual>();
  const customers = new Map<
    string,
    {
      id: string;
      customerNumber: string;
      displayName: string;
      email: string | null;
    }
  >();
  const links = new Map<string, string>();
  const onSale = new Set<string>();
  let n = 0;
  const repo = {
    ensureRow: async (input: {
      salesOrderId: string;
      customerId: string;
      basisGross: Prisma.Decimal.Value;
      leftOutLineIds: string[];
    }) => {
      const existing = [...rows.values()].find(
        (r) => r.salesOrderId === input.salesOrderId,
      );
      if (existing) return existing;
      n += 1;
      const row: PosLoyaltyAccrual = {
        id: `acc-${n}`,
        salesOrderId: input.salesOrderId,
        customerId: input.customerId,
        basisGross: new Prisma.Decimal(input.basisGross),
        leftOutLineIds: input.leftOutLineIds,
        percent: 0,
        points: 0,
        state: "PENDING",
        reason: null,
        attempts: 0,
        medusaCustomerId: null,
        entryId: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        accruedAt: null,
      };
      rows.set(row.id, row);
      return row;
    },
    find: async (id: string) => rows.get(id) ?? null,
    update: async (id: string, data: Record<string, unknown>) => {
      const next = {
        ...rows.get(id)!,
        ...data,
        ...(data.basisGross === undefined
          ? {}
          : {
              basisGross: new Prisma.Decimal(
                data.basisGross as Prisma.Decimal.Value,
              ),
            }),
        updatedAt: new Date(),
      } as PosLoyaltyAccrual;
      rows.set(id, next);
      return next;
    },
    pending: async (before: Date, limit: number) =>
      [...rows.values()]
        .filter((r) => r.state === "PENDING" && r.updatedAt <= before)
        .slice(0, limit),
    customerByNumber: async (number: string) =>
      [...customers.values()].find(
        (c) => c.customerNumber.toLowerCase() === number.toLowerCase(),
      ) ?? null,
    medusaLink: async (customerId: string) => links.get(customerId) ?? null,
    variantsOnSale: async (ids: readonly string[]) =>
      new Set(ids.filter((id) => onSale.has(id))),
  } as unknown as PosLoyaltyRepository;
  return { repo, rows, customers, links, onSale };
}

/** A webshop beváltási szabálya a tesztekben: be van kapcsolva, a bolti kapcsoló viszont külön, környezeti. */
const REDEMPTION_ON = {
  enabled: true,
  minPoints: 100,
  minOrderHuf: 5000,
  maxPercent: 50,
};

type ShopCall = {
  customerId: string;
  points: number;
  reason: string;
  reference: string;
};

function build(options: {
  settings?: Awaited<ReturnType<PosLoyaltyShop["settings"]>> | Error;
  /** Runs when the webshop is asked for its settings. */
  asked?: () => void;
  link?: () => Promise<{ medusaCustomerId: string; source: string }>;
  adjust?: (
    call: ShopCall,
  ) => Promise<{ entryId: string; balance: number; created: boolean }>;
  balance?: (customerId?: string) => Promise<number>;
  /** The link as the linker resolves it (the merge followed); default: the stored one. */
  existing?: (osCustomerId: string) => Promise<string | null>;
  /** `LOYALTY_CARD` off (the live default until the release); the specs run with it on. */
  off?: boolean;
  /** The UNAS balance path (c6607f50): `config.enabled` and the balance it answers. */
  unas?: ConstructorParameters<typeof PosLoyaltyService>[4];
}) {
  const memory = memoryRows();
  const calls: ShopCall[] = [];
  const shop: PosLoyaltyShop = {
    settings: async () => {
      options.asked?.();
      const s = options.settings ?? {
        accrualEnabled: true,
        percent: 3,
        onSaleItems: false,
        pointValueHuf: 1,
        redemption: REDEMPTION_ON,
      };
      if (s instanceof Error) throw s;
      return s;
    },
    adjust: async (call) => {
      calls.push(call);
      return options.adjust
        ? options.adjust(call)
        : { entryId: "entry-1", balance: call.points, created: true };
    },
    balance: async (customerId: string) =>
      options.balance ? options.balance(customerId) : 120,
  };
  const linker: PosLoyaltyLinker = {
    existingFor:
      options.existing ??
      (async (customerId: string) => memory.links.get(customerId) ?? null),
    medusaCustomerFor:
      options.link ??
      (async () => ({ medusaCustomerId: "cus_1", source: "linked" })),
  };
  const service = new PosLoyaltyService(
    memory.repo,
    shop,
    linker,
    { LOYALTY_CARD: options.off ? "off" : "on" },
    options.unas ?? null,
  );
  return { service, calls, ...memory };
}

const sale = {
  id: "sale-1",
  orderNumber: "POS-0001",
  customerId: "os-cus-1",
  totalGross: "10000",
  lines: [
    { id: "l1", variantId: "v1", lineGross: "6000" },
    { id: "l2", variantId: "akcios-v2", lineGross: "4000" },
    { id: "l3", variantId: null, lineGross: "0" },
  ],
  orderDiscountPercent: null,
  paidShare: new Prisma.Decimal(1),
};

describe("PosLoyaltyService.accrueForSale (e295215d, 3rd slice)", () => {
  it("credits 3 percent of the gross to the webshop's ledger once, with the sale as the reference, and records it", async () => {
    const { service, calls, rows } = build({});
    const result = await service.accrueForSale(sale);
    assert.deepEqual(result, { state: "ACCRUED", points: 300, reason: null });
    assert.deepEqual(calls, [
      {
        customerId: "cus_1",
        points: 300,
        reason: "Bolti vásárlás POS-0001",
        reference: "pos:sale-1",
      },
    ]);
    const row = [...rows.values()][0]!;
    assert.deepEqual(
      [row.state, row.percent, row.points, row.medusaCustomerId, row.entryId],
      ["DONE", 3, 300, "cus_1", "entry-1"],
    );
    assert.ok(row.accruedAt);
  });

  it("the same sale again is the same row and the same ledger reference: nothing is credited twice", async () => {
    const { service, calls, rows } = build({});
    await service.accrueForSale(sale);
    const again = await service.accrueForSale(sale);
    assert.equal(again?.state, "ACCRUED");
    assert.equal(rows.size, 1);
    assert.equal(calls.length, 1, "a finished row is not sent again");
  });

  it("a sale item earns nothing, as in the webshop: the base is the other lines, less the receipt's discount and the part paid with points", async () => {
    const { service, calls, rows, onSale } = build({});
    onSale.add("akcios-v2");
    await service.accrueForSale(sale);
    assert.equal(calls[0]!.points, 180);
    assert.deepEqual([...rows.values()][0]!.leftOutLineIds, ["l2"]);
    await service.accrueForSale({
      ...sale,
      id: "sale-2",
      totalGross: "4500",
      orderDiscountPercent: "10",
      paidShare: new Prisma.Decimal("0.5"),
    });
    assert.equal(Number([...rows.values()][1]!.basisGross), 2700);
    assert.equal(calls[1]!.points, 81);
  });

  it("the webshop's setting that lets the sale items in counts at the till too", async () => {
    const { service, calls, rows, onSale } = build({
      settings: {
        accrualEnabled: true,
        percent: 3,
        onSaleItems: true,
        pointValueHuf: 1,
        redemption: REDEMPTION_ON,
      },
    });
    onSale.add("akcios-v2");
    await service.accrueForSale(sale);
    assert.equal(calls[0]!.points, 300);
    assert.equal(Number([...rows.values()][0]!.basisGross), 10000);
    assert.deepEqual([...rows.values()][0]!.leftOutLineIds, []);
  });

  it("the row is there before the webshop is asked: a slow answer or a restart leaves it for the scheduler", async () => {
    const seen: number[] = [];
    const memory = build({
      asked: () => {
        seen.push(memory.rows.size);
      },
    });
    await memory.service.accrueForSale(sale);
    assert.deepEqual(seen, [1]);
  });

  it("a webshop that does not answer: the row waits, with the sale items left out of its base", async () => {
    const { service, rows, onSale } = build({
      settings: new PosLoyaltyShopError("transient", "HTTP 503"),
    });
    onSale.add("akcios-v2");
    assert.equal((await service.accrueForSale(sale))?.state, "PENDING");
    assert.equal(Number([...rows.values()][0]!.basisGross), 6000);
  });

  it("the webshop's accrual switch off: skipped with the reason, no ledger call, and the sale is not touched", async () => {
    const { service, calls } = build({
      settings: {
        accrualEnabled: false,
        percent: 3,
        onSaleItems: false,
        pointValueHuf: 1,
        redemption: REDEMPTION_ON,
      },
    });
    assert.deepEqual(await service.accrueForSale(sale), {
      state: "SKIPPED",
      points: 0,
      reason: "ACCRUAL_OFF",
    });
    assert.equal(calls.length, 0);
  });

  it("under one point: skipped, BELOW_ONE_POINT", async () => {
    const { service, calls } = build({});
    assert.deepEqual(
      await service.accrueForSale({ ...sale, totalGross: "30" }),
      { state: "SKIPPED", points: 0, reason: "BELOW_ONE_POINT" },
    );
    assert.equal(calls.length, 0);
  });

  it("a customer with no e-mail (the link's 400): skipped NO_EMAIL, with the points it would have earned", async () => {
    const { service, calls } = build({
      link: async () => {
        throw new BadRequestException("nincs e-mail");
      },
    });
    assert.deepEqual(await service.accrueForSale(sale), {
      state: "SKIPPED",
      points: 300,
      reason: "NO_EMAIL",
    });
    assert.equal(calls.length, 0);
  });

  it("a link that conflicts (409): skipped LINK_CONFLICT", async () => {
    const { service } = build({
      link: async () => {
        throw new ConflictException("másik vevőhöz kötött");
      },
    });
    assert.equal((await service.accrueForSale(sale))?.reason, "LINK_CONFLICT");
  });

  it("a webshop that is down (the link's 503, or the ledger call): pending, and a later round credits it", async () => {
    let up = false;
    const { service, calls, rows } = build({
      link: async () => {
        if (!up) throw new ServiceUnavailableException("nincs kapcsolat");
        return { medusaCustomerId: "cus_1", source: "linked" };
      },
    });
    assert.deepEqual(await service.accrueForSale(sale), {
      state: "PENDING",
      points: 0,
      reason: null,
    });
    const row = [...rows.values()][0]!;
    assert.equal(row.attempts, 1);
    assert.equal(row.lastError, "HTTP 503");
    up = true;
    // too soon: nothing due
    assert.equal(
      await service.retryPending(new Date(row.updatedAt.getTime() + 1_000)),
      0,
    );
    // due: credited, once
    const later = new Date(
      row.updatedAt.getTime() + POS_LOYALTY_RETRY_AFTER_MS + 1_000,
    );
    assert.equal(await service.retryPending(later), 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.reference, "pos:sale-1");
    assert.equal([...rows.values()][0]!.state, "DONE");
    assert.equal(
      await service.retryPending(later),
      0,
      "a finished row is not retried",
    );
  });

  it("the ledger refuses the customer (404): skipped NO_MEDUSA_CUSTOMER; a ledger outage keeps it pending", async () => {
    const missing = build({
      adjust: async () => {
        throw new PosLoyaltyShopError("no_customer", "HTTP 404");
      },
    });
    assert.equal(
      (await missing.service.accrueForSale(sale))?.reason,
      "NO_MEDUSA_CUSTOMER",
    );
    const down = build({
      adjust: async () => {
        throw new PosLoyaltyShopError("transient", "HTTP 502");
      },
    });
    assert.deepEqual(await down.service.accrueForSale(sale), {
      state: "PENDING",
      points: 0,
      reason: null,
    });
  });

  it("the settings read failing is transient too: pending, not skipped", async () => {
    const { service } = build({
      settings: new PosLoyaltyShopError("transient", "HTTP 503"),
    });
    assert.equal((await service.accrueForSale(sale))?.state, "PENDING");
  });

  it("gives up after a day of rounds, and says so (GAVE_UP), so it does not retry for ever", async () => {
    const { service, rows } = build({
      settings: new PosLoyaltyShopError("transient", "HTTP 503"),
    });
    await service.accrueForSale(sale);
    const id = [...rows.keys()][0]!;
    for (let i = 1; i < POS_LOYALTY_MAX_ATTEMPTS - 1; i += 1)
      await service.attempt(id);
    assert.equal(rows.get(id)!.state, "PENDING");
    assert.deepEqual(await service.attempt(id), {
      state: "SKIPPED",
      points: 0,
      reason: "GAVE_UP",
    });
  });
});

describe("the till's customer field with a US-layout scanner on a Hungarian Mac (acrobot 65688)", () => {
  /*
    WHAT TURNS RED: the scanner's 0 (typed as ö) or dash (typed as ü) not turned back, the upper-case or the decomposed form
    (o + combining diaeresis) missed, a number typed right looked up a second time, a text without ö or ü changed, or the
    changed number tried BEFORE the typed one.
  */
  it("turns ö back into 0 and ü into a dash, only when one is there", () => {
    assert.equal(
      huLayoutScanCandidate("VEVOü2ö2612ö3ü1ö153öüöA3F"),
      "VEVO-20261203-101530-0A3F",
    );
    assert.equal(huLayoutScanCandidate("VEVOÜ2Ö26"), "VEVO-2026");
    assert.equal(huLayoutScanCandidate("VEVOu\u0308 2o\u0308"), "VEVO- 20");
    assert.equal(huLayoutScanCandidate("VEVO-20261203-101530-0A3F"), null);
    assert.equal(huLayoutScanCandidate("Kovács"), null);
  });

  it("finds the customer from what the scanner typed, after the typed number found none, and asks once when it is right", async () => {
    const { service, customers, repo } = build({});
    customers.set("os-cus-9", {
      id: "os-cus-9",
      customerNumber: "VEVO-20261203-101530-0A3F",
      displayName: "Teszt Vevő",
      email: "teszt@example.com",
    });
    const asked: string[] = [];
    const find = repo.customerByNumber.bind(repo);
    repo.customerByNumber = async (number: string) => {
      asked.push(number);
      return find(number);
    };
    const scanned = await service.lookup(" VEVOü2ö2612ö3ü1ö153öüöA3F ");
    assert.equal(scanned?.customerNumber, "VEVO-20261203-101530-0A3F");
    assert.deepEqual(asked, [
      "VEVOü2ö2612ö3ü1ö153öüöA3F",
      "VEVO-20261203-101530-0A3F",
    ]);
    asked.length = 0;
    assert.equal(
      (await service.lookup("VEVO-20261203-101530-0A3F"))?.id,
      "os-cus-9",
    );
    assert.deepEqual(asked, ["VEVO-20261203-101530-0A3F"]);
    asked.length = 0;
    assert.equal(await service.lookup("VEVO-19990101-000000-0000"), null);
    assert.deepEqual(asked, ["VEVO-19990101-000000-0000"]);
  });
});

describe("PosLoyaltyService.lookup: the till's customer field", () => {
  it("finds a customer by number without case, with the balance when there is a link", async () => {
    const { service, customers, links } = build({});
    customers.set("os-cus-1", {
      id: "os-cus-1",
      customerNumber: "VEVO-0001",
      displayName: "Teszt Vevő",
      email: "teszt@example.com",
    });
    links.set("os-cus-1", "cus_1");
    assert.deepEqual(await service.lookup(" vevo-0001 "), {
      id: "os-cus-1",
      customerNumber: "VEVO-0001",
      name: "Teszt Vevő",
      email: "teszt@example.com",
      loyaltyBalance: 120,
      // a bolti beváltás kapcsolója alapból KI: nincs beváltás-mező
      redemption: null,
    });
  });

  it("the redemption rules arrive only with the store switch on, the webshop's redemption on, and a balance to spend", async () => {
    const saved = process.env.POS_LOYALTY_REDEMPTION;
    try {
      process.env.POS_LOYALTY_REDEMPTION = "on";
      const withBalance = build({});
      withBalance.customers.set("os-cus-1", {
        id: "os-cus-1",
        customerNumber: "VEVO-0001",
        displayName: "Teszt Vevő",
        email: "teszt@example.com",
      });
      withBalance.links.set("os-cus-1", "cus_1");
      assert.deepEqual(
        (await withBalance.service.lookup("VEVO-0001"))!.redemption,
        {
          pointValueHuf: 1,
          minPoints: 100,
          minOrderHuf: 5000,
          maxPercent: 50,
        },
      );

      const empty = build({ balance: async () => 0 });
      empty.customers.set("os-cus-1", {
        id: "os-cus-1",
        customerNumber: "VEVO-0001",
        displayName: "Teszt Vevő",
        email: null,
      });
      empty.links.set("os-cus-1", "cus_1");
      assert.equal((await empty.service.lookup("VEVO-0001"))!.redemption, null);

      const shopOff = build({
        settings: {
          accrualEnabled: true,
          percent: 3,
          onSaleItems: false,
          pointValueHuf: 1,
          redemption: { ...REDEMPTION_ON, enabled: false },
        },
      });
      shopOff.customers.set("os-cus-1", {
        id: "os-cus-1",
        customerNumber: "VEVO-0001",
        displayName: "Teszt Vevő",
        email: null,
      });
      shopOff.links.set("os-cus-1", "cus_1");
      assert.equal(
        (await shopOff.service.lookup("VEVO-0001"))!.redemption,
        null,
      );
    } finally {
      if (saved === undefined) delete process.env.POS_LOYALTY_REDEMPTION;
      else process.env.POS_LOYALTY_REDEMPTION = saved;
    }
  });

  it("the balance is read for the link the linker resolves (the merged guest followed), not for the row the repository holds", async () => {
    const asked: Array<string | undefined> = [];
    const { service, customers, links } = build({
      existing: async () => "cus_registered",
      balance: async (id) => {
        asked.push(id);
        return 77;
      },
    });
    customers.set("os-cus-1", {
      id: "os-cus-1",
      customerNumber: "VEVO-0001",
      displayName: "Teszt Vevő",
      email: "teszt@example.com",
    });
    links.set("os-cus-1", "cus_guest");
    assert.equal((await service.lookup("VEVO-0001"))!.loyaltyBalance, 77);
    assert.deepEqual(asked, ["cus_registered"]);
  });

  it("a slow webshop does not hold the till's customer field: after the limit the customer is found without a balance, and a late failure is not unhandled", async () => {
    let fail: (error: Error) => void = () => undefined;
    const hanging = new Promise<number>((_resolve, reject) => {
      fail = reject;
    });
    const { service, customers, links } = build({ balance: () => hanging });
    customers.set("os-cus-1", {
      id: "os-cus-1",
      customerNumber: "VEVO-0001",
      displayName: "Teszt Vevő",
      email: "teszt@example.com",
    });
    links.set("os-cus-1", "cus_1");
    const started = Date.now();
    const found = await service.lookup("VEVO-0001");
    assert.equal(found!.loyaltyBalance, null);
    assert.equal(found!.customerNumber, "VEVO-0001");
    const waited = Date.now() - started;
    assert.ok(
      waited >= POS_LOYALTY_LOOKUP_TIMEOUT_MS - 200 &&
        waited < POS_LOYALTY_LOOKUP_TIMEOUT_MS + 1500,
      `waited ${waited} ms, the limit is ${POS_LOYALTY_LOOKUP_TIMEOUT_MS}`,
    );
    fail(new Error("late webshop failure"));
    await new Promise((resolve) => setImmediate(resolve));
  });

  it("a fast answer is the answer: the limit does not turn it into null", async () => {
    const { service, customers, links } = build({ balance: async () => 42 });
    customers.set("os-cus-1", {
      id: "os-cus-1",
      customerNumber: "VEVO-0001",
      displayName: "Teszt Vevő",
      email: "teszt@example.com",
    });
    links.set("os-cus-1", "cus_1");
    const started = Date.now();
    assert.equal((await service.lookup("VEVO-0001"))!.loyaltyBalance, 42);
    assert.ok(Date.now() - started < 1000);
  });

  it("the redemption rules share the lookup's one limit: a hanging settings call leaves the balance and no rules, after about three seconds in all", async () => {
    const saved = process.env.POS_LOYALTY_REDEMPTION;
    process.env.POS_LOYALTY_REDEMPTION = "on";
    try {
      const fixture = build({});
      const hung = new Promise<never>(() => undefined);
      (fixture.service as unknown as { shop: PosLoyaltyShop }).shop.settings =
        () => hung;
      fixture.customers.set("os-cus-1", {
        id: "os-cus-1",
        customerNumber: "VEVO-0001",
        displayName: "Teszt Vevő",
        email: "teszt@example.com",
      });
      fixture.links.set("os-cus-1", "cus_1");
      const started = Date.now();
      const found = await fixture.service.lookup("VEVO-0001");
      const waited = Date.now() - started;
      assert.equal(found!.loyaltyBalance, 120, "the balance is still shown");
      assert.equal(found!.redemption, null);
      assert.ok(
        waited >= POS_LOYALTY_LOOKUP_TIMEOUT_MS - 200 &&
          waited < POS_LOYALTY_LOOKUP_TIMEOUT_MS + 1500,
        `waited ${waited} ms for one limit of ${POS_LOYALTY_LOOKUP_TIMEOUT_MS}`,
      );
    } finally {
      if (saved === undefined) delete process.env.POS_LOYALTY_REDEMPTION;
      else process.env.POS_LOYALTY_REDEMPTION = saved;
    }
  });

  it("no link, or an unreachable webshop: the customer is still found, with no balance; an unknown number is null", async () => {
    const { service, customers, links } = build({
      balance: async () => {
        throw new PosLoyaltyShopError("transient", "HTTP 503");
      },
    });
    customers.set("os-cus-1", {
      id: "os-cus-1",
      customerNumber: "VEVO-0001",
      displayName: "Teszt Vevő",
      email: null,
    });
    assert.equal((await service.lookup("VEVO-0001"))!.loyaltyBalance, null);
    links.set("os-cus-1", "cus_1");
    const down = await service.lookup("VEVO-0001");
    assert.equal(down!.loyaltyBalance, null);
    assert.equal(down!.email, null);
    assert.equal(await service.lookup("NINCS"), null);
  });
});

describe("PosLoyaltyScheduler.tick", () => {
  it("retries the due rows, answers the credited count, and one round's failure does not leave the scheduler", async () => {
    let calls = 0;
    const scheduler = new PosLoyaltyScheduler(
      {
        retryPending: async () => {
          calls += 1;
          if (calls === 2) throw new Error("db down");
          return 2;
        },
      } as unknown as PosLoyaltyService,
      {
        retryUnfinished: async () => 0,
      } as unknown as PosLoyaltyRedemptionService,
    );
    assert.equal(await scheduler.tick(), 2);
    assert.equal(await scheduler.tick(), 0);
    assert.equal(await scheduler.tick(), 2);
  });

  it("the points of the till returns go back whatever the other rounds do, and their failure stops none of them (3b24c63d)", async () => {
    let credits = 0;
    const scheduler = new PosLoyaltyScheduler(
      {
        retryPending: async () => {
          throw new Error("db down");
        },
      } as unknown as PosLoyaltyService,
      {
        retryUnfinished: async () => 0,
      } as unknown as PosLoyaltyRedemptionService,
      null,
      null,
      null,
      {
        retryPending: async () => {
          credits += 1;
          return 1;
        },
      },
    );
    await scheduler.tick();
    assert.equal(credits, 1);
    const failing = new PosLoyaltyScheduler(
      { retryPending: async () => 2 } as unknown as PosLoyaltyService,
      {
        retryUnfinished: async () => 0,
      } as unknown as PosLoyaltyRedemptionService,
      null,
      null,
      null,
      {
        retryPending: async () => {
          throw new Error("db down");
        },
      },
    );
    assert.equal(await failing.tick(), 2);
  });

  it("an overlapping round is skipped", async () => {
    let release: () => void = () => undefined;
    const slow = new Promise<number>((resolve) => {
      release = () => resolve(1);
    });
    const scheduler = new PosLoyaltyScheduler(
      {
        retryPending: () => slow,
      } as unknown as PosLoyaltyService,
      {
        retryUnfinished: async () => 0,
      } as unknown as PosLoyaltyRedemptionService,
    );
    const first = scheduler.tick();
    assert.equal(await scheduler.tick(), 0);
    release();
    assert.equal(await first, 1);
  });
});

describe("LOYALTY_CARD off (the live default until the release, acrobot 65143)", () => {
  it("a sale earns nothing and writes no row, the retries do nothing, and the customer field answers 404", async () => {
    const { service, calls, rows, customers } = build({ off: true });
    customers.set("os-cus-1", {
      id: "os-cus-1",
      customerNumber: "VEVO-0001",
      displayName: "Teszt Vevő",
      email: "teszt@example.com",
    });
    assert.equal(service.enabled, false);
    assert.equal(await service.accrueForSale(sale), undefined);
    assert.equal(rows.size, 0);
    assert.deepEqual(calls, []);
    assert.equal(await service.retryPending(new Date()), 0);
    await assert.rejects(service.lookup("VEVO-0001"), NotFoundException);
  });

  it("the retries leave a row written while the card was on alone", async () => {
    const { service, calls, repo, rows } = build({ off: true });
    await repo.ensureRow({
      salesOrderId: "sale-9",
      customerId: "os-cus-1",
      basisGross: "10000",
      leftOutLineIds: [],
    });
    assert.equal(
      await service.retryPending(new Date(Date.now() + 86_400_000)),
      0,
    );
    assert.deepEqual(calls, []);
    assert.equal([...rows.values()][0]?.state, "PENDING");
  });

  it("is on only for the exact word", () => {
    for (const [value, on] of [
      ["on", true],
      [" on ", true],
      ["off", false],
      ["true", false],
      ["ON", false],
      [undefined, false],
    ] as const)
      assert.equal(
        new PosLoyaltyService(
          memoryRows().repo,
          {} as PosLoyaltyShop,
          {} as never,
          value === undefined ? {} : { LOYALTY_CARD: value },
        ).enabled,
        on,
        String(value),
      );
  });
});

describe("PosLoyaltyService.lookup on the UNAS balance (c6607f50)", () => {
  const customer = {
    id: "os-cus-1",
    customerNumber: "VEVO-0001",
    displayName: "Teszt Vevő",
    email: "teszt@example.com",
  };

  it("answers the UNAS balance for the customer's address, offers no redemption, and never asks the webshop ledger", async () => {
    const asked: Array<string | null> = [];
    const { service, customers, calls } = build({
      unas: {
        config: {
          enabled: true,
          writeRequested: false,
          write: false,
          approval: null,
          percent: 3,
          redeemRequested: false,
          redeem: false,
          redemption: {
            pointValueHuf: 1,
            minOrderHuf: 30_000,
            minPoints: 100,
            maxPercent: 100,
          },
        },
        balanceFor: async (email: string | null) => {
          asked.push(email);
          return 1234;
        },
      },
      balance: async () => {
        throw new Error("the webshop ledger must not be asked");
      },
    });
    customers.set(customer.id, customer);
    const found = await service.lookup("VEVO-0001");
    assert.equal(found?.loyaltyBalance, 1234);
    assert.equal(found?.redemption, null);
    assert.deepEqual(asked, ["teszt@example.com"]);
    assert.deepEqual(calls, []);
  });

  it("in UNAS mode with its redemption switch on, offers the UNAS rule when there is a balance, and none at zero (e295215d)", async () => {
    const rule = {
      pointValueHuf: 1,
      minOrderHuf: 30_000,
      minPoints: 100,
      maxPercent: 100,
    };
    for (const [balance, expected] of [
      [1234, rule],
      [0, null],
      [null, null],
    ] as const) {
      const { service, customers, calls } = build({
        unas: {
          config: {
            enabled: true,
            writeRequested: true,
            write: true,
            approval: "Balázs, teszt",
            percent: 3,
            redeemRequested: true,
            redeem: true,
            redemption: rule,
          },
          balanceFor: async () => balance,
        },
        balance: async () => {
          throw new Error("the webshop ledger must not be asked");
        },
      });
      customers.set(customer.id, customer);
      const found = await service.lookup("VEVO-0001");
      assert.deepEqual(found?.redemption, expected, String(balance));
      assert.deepEqual(calls, []);
    }
  });

  it("switched off, the webshop ledger answers as before", async () => {
    const { service, customers, links } = build({
      unas: {
        config: {
          enabled: false,
          writeRequested: false,
          write: false,
          approval: null,
          percent: 3,
          redeemRequested: false,
          redeem: false,
          redemption: {
            pointValueHuf: 1,
            minOrderHuf: 30_000,
            minPoints: 100,
            maxPercent: 100,
          },
        },
        balanceFor: async () => {
          throw new Error("must not be asked");
        },
      },
      balance: async () => 77,
    });
    customers.set(customer.id, customer);
    links.set(customer.id, "cus_1");
    assert.equal((await service.lookup("VEVO-0001"))?.loyaltyBalance, 77);
  });
});

describe("PosLoyaltyScheduler.tick: the UNAS rows (c6607f50)", () => {
  it("retries the UNAS rows in the same round, and their failure does not take the round", async () => {
    let unasCalls = 0;
    const scheduler = new PosLoyaltyScheduler(
      { retryPending: async () => 1 } as unknown as PosLoyaltyService,
      {
        retryUnfinished: async () => 0,
      } as unknown as PosLoyaltyRedemptionService,
      {
        retryPending: async () => {
          unasCalls += 1;
          if (unasCalls === 1) throw new Error("unas down");
          return 1;
        },
      },
    );
    assert.equal(await scheduler.tick(), 1);
    assert.equal(await scheduler.tick(), 1);
    assert.equal(unasCalls, 2);
  });
});
