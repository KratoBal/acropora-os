import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import type {
  PaymentMarkState,
  PaymentMarkStore,
} from "../integrations/szamlazz/outgoing-payment-marks.js";
import type { SzamlazzCredentialProvider } from "../integrations/szamlazz/szamlazz-credential.provider.js";
import type { SzamlazzAgentResponse } from "../integrations/szamlazz/szamlazz-agent-xml.js";
import {
  ManualOutgoingPaymentService,
  manualPaymentProblem,
  type ManualPaymentAuditRepository,
  type ManualPaymentInput,
} from "./manual-outgoing-payment.service.js";

/**
 * KÉZI KIFIZETÉS-RÖGZÍTÉS (kártya 2026/00083-86; acrobot 42564). SEMMILYEN TESZT NEM HÍV
 * VALÓDI SZÁMLÁZZ.HU-T: a kliens mindig kézzel írt hamis. MI PIROSÍT: ha nem a Számlázz.hu-ba
 * ír (a közös úton, `MANUAL` forrással); ha a nyitott összegnél többet enged; ha ugyanaz a
 * kérés kétszer ír; ha kikapcsolt írásnál hív; ha a teszt-szerveren a valódi klienst hívja;
 * ha a rögzítés nem kerül az auditnaplóba.
 */
const USER: AuthenticatedUser = {
  id: "user-1",
  email: "luca@acropora.local",
  displayName: "Luca",
  role: "ADMIN",
  customerId: null,
  supplierId: null,
};
const NOW = new Date("2026-11-04T17:00:00.000Z");
const input = (over: Partial<ManualPaymentInput> = {}): ManualPaymentInput => ({
  invoiceNumber: "ACRW-2026/00084",
  date: "2026-11-04",
  amount: "127000",
  requestId: "6f1b3c1e-1d2a-4c55-9a7e-111111111111",
  ...over,
});

function setup(
  options: {
    invoice?: { paidAmount: string; grossAmount?: string } | null;
    env?: NodeJS.ProcessEnv;
    answer?: SzamlazzAgentResponse | Error;
    /** the OS's own issued invoice by this number */
    issued?: { grossAmount: string; currency: string } | null;
    /** what the pull from Számlázz.hu brings into the feed (`invoice` from then on) */
    pullBrings?: { paidAmount: string; grossAmount: string } | null;
  } = {},
) {
  const calls: string[] = [];
  const pulls: string[] = [];
  let feed = options.invoice;
  const audits: unknown[] = [];
  const rows = new Map<
    string,
    {
      id: string;
      state: PaymentMarkState;
      invoiceNumber?: string;
      amount?: string;
    }
  >();
  const store: PaymentMarkStore = {
    async invoice() {
      if (feed === null) return null;
      return {
        paymentsKnown: true,
        paidAmount: feed?.paidAmount ?? "0",
        grossAmount: feed?.grossAmount ?? "127000",
        currency: "HUF",
      };
    },
    async logRow(source, number, ref) {
      return rows.get(`${source} ${number} ${ref}`) ?? null;
    },
    async create(row) {
      const key = `${row.source} ${row.invoiceNumber} ${row.sourceRef}`;
      if (rows.has(key)) return null;
      const created = {
        id: key,
        state: row.state,
        invoiceNumber: row.invoiceNumber,
        amount: row.amount,
      };
      rows.set(key, created);
      return { id: key };
    },
    async update(id, patch) {
      rows.set(id, { ...rows.get(id)!, id, state: patch.state });
    },
    async ownMarks(invoiceNumber, _since, excludeId) {
      let written = 0;
      let uncertain = 0;
      for (const row of rows.values())
        if (row.invoiceNumber === invoiceNumber && row.id !== excludeId)
          if (row.state === "WRITTEN") written += Number(row.amount);
          else if (row.state === "PLANNED" || row.state === "UNKNOWN")
            uncertain += 1;
      return { writtenSince: String(written), uncertain };
    },
  };
  const client = {
    async registerPayment(xml: string) {
      calls.push(xml);
      const answer = options.answer ?? { successful: true, outstanding: 0 };
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const credentials = {
    resolve: async () => ({ agentKey: "live-key" }),
  } as unknown as SzamlazzCredentialProvider;
  const audit = {
    record: async (row: unknown) => {
      audits.push(row);
    },
  } as unknown as ManualPaymentAuditRepository;
  const service = new ManualOutgoingPaymentService(
    credentials,
    audit,
    store,
    client,
    options.env ?? { BILLING_ISSUE_ENABLED: "true" },
    async () => options.issued ?? null,
    async (number, userId) => {
      pulls.push(`${number} ${userId}`);
      if (!options.pullBrings) return "NOT_FOUND";
      feed = options.pullBrings;
      return "STORED";
    },
  );
  return { service, calls, audits, rows, pulls };
}

describe("a kézi kifizetés bemenete", () => {
  it("dátum, összeg és megjegyzés: a hiba szövegét adja", () => {
    assert.equal(manualPaymentProblem(input(), NOW), null);
    assert.equal(manualPaymentProblem(input({ amount: "1000,5" }), NOW), null);
    for (const [over, text] of [
      [{ date: "2026-11-05" }, /nem lehet a mai napnál későbbi/],
      [{ date: "11/04/2026" }, /ÉÉÉÉ-HH-NN/],
      [{ amount: "0" }, /pozitív szám/],
      [{ amount: "-5" }, /pozitív szám/],
      [{ amount: "12.345" }, /két tizedessel/],
      [{ invoiceNumber: "  " }, /számlaszám kötelező/],
      [{ note: "x".repeat(201) }, /200 karakter/],
    ] as const)
      assert.match(manualPaymentProblem(input(over), NOW) ?? "", text);
  });
});

describe("ManualOutgoingPaymentService.record", () => {
  it("a Számlázz.hu-ba írja a közös úton, MANUAL forrással, és naplózza", async () => {
    const { service, calls, audits, rows } = setup();
    const result = await service.record(input(), USER, NOW);
    assert.equal(result.state, "WRITTEN");
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /<szamlaszam>ACRW-2026\/00084<\/szamlaszam>/);
    assert.match(calls[0]!, /<osszeg>127000(\.00)?<\/osszeg>/);
    assert.match(calls[0]!, /<szamlaagentkulcs>live-key<\/szamlaagentkulcs>/);
    assert.deepEqual(
      [...rows.keys()],
      ["MANUAL ACRW-2026/00084 6f1b3c1e-1d2a-4c55-9a7e-111111111111"],
    );
    assert.deepEqual(audits, [
      {
        userId: "user-1",
        invoiceNumber: "ACRW-2026/00084",
        metadata: {
          requestId: "6f1b3c1e-1d2a-4c55-9a7e-111111111111",
          date: "2026-11-04",
          amount: "127000.00",
          mode: "live",
          outcome: "WRITTEN",
        },
      },
    ]);
  });

  it("ugyanaz a kérés másodszor nem ír", async () => {
    const { service, calls } = setup();
    await service.record(input(), USER, NOW);
    const again = await service.record(input(), USER, NOW);
    assert.equal(again.state, "ALREADY_RECORDED");
    assert.equal(calls.length, 1);
  });

  // barracuda (#2168): two forms (two request ids), the full amount twice, the feed unchanged
  it("két külön kérés teljes összeggel: a második nem ír, mert a nyitott összeg már nulla", async () => {
    const { service, calls } = setup();
    await service.record(input(), USER, NOW);
    await assert.rejects(
      () =>
        service.record(
          input({ requestId: "6f1b3c1e-1d2a-4c55-9a7e-333333333333" }),
          USER,
          NOW,
        ),
      (e: unknown) =>
        e instanceof BadRequestException &&
        e.message.replace(/\s/g, " ").includes("nyitott összege (0 Ft)"),
    );
    assert.equal(
      calls.length,
      1,
      "the second request never reaches Számlázz.hu",
    );
  });

  it("egy függő (bizonytalan) jelölés mellett nem ír, bizonytalant mond", async () => {
    const { service, calls } = setup({ answer: new Error("timeout") });
    await assert.rejects(
      () => service.record(input(), USER, NOW),
      BadGatewayException,
    );
    await assert.rejects(
      () =>
        service.record(
          input({ requestId: "6f1b3c1e-1d2a-4c55-9a7e-444444444444" }),
          USER,
          NOW,
        ),
      (e: unknown) =>
        e instanceof BadGatewayException && e.message.includes("bizonytalan"),
    );
    assert.equal(calls.length, 1);
  });

  it("részben fizetett számlára a nyitott összegig, többet nem", async () => {
    const { service, calls } = setup({ invoice: { paidAmount: "27000" } });
    await assert.rejects(
      () => service.record(input({ amount: "100003" }), USER, NOW),
      (e: unknown) =>
        e instanceof BadRequestException &&
        // forintban, nem gépi számként (kártya 1826a465)
        e.message
          .replace(/\s/g, " ")
          .includes("több, mint a számla nyitott összege (100 000 Ft)"),
    );
    assert.equal(calls.length, 0);
    const ok = await service.record(
      input({
        amount: "100000",
        requestId: "6f1b3c1e-1d2a-4c55-9a7e-222222222222",
      }),
      USER,
      NOW,
    );
    assert.equal(ok.state, "WRITTEN");
  });

  it("kifizetett, ismeretlen vagy elutasított számla: érthető hiba, kettős írás nincs", async () => {
    await assert.rejects(
      () =>
        setup({ invoice: { paidAmount: "127000" } }).service.record(
          input(),
          USER,
          NOW,
        ),
      ConflictException,
    );
    await assert.rejects(
      () => setup({ invoice: null }).service.record(input(), USER, NOW),
      NotFoundException,
    );
    await assert.rejects(
      () =>
        setup({
          answer: {
            successful: false,
            errorCode: "7",
            errorMessage: "nincs ilyen számla",
          },
        }).service.record(input(), USER, NOW),
      (e: unknown) =>
        e instanceof BadGatewayException && e.message.includes("(7)"),
    );
    await assert.rejects(
      () =>
        setup({ answer: new Error("timeout") }).service.record(
          input(),
          USER,
          NOW,
        ),
      (e: unknown) =>
        e instanceof BadGatewayException && e.message.includes("bizonytalan"),
    );
  });

  it("kikapcsolt írásnál nem hív, a teszt-szerveren az álszámlázóval megy", async () => {
    const off = setup({ env: {} });
    await assert.rejects(
      () => off.service.record(input(), USER, NOW),
      ServiceUnavailableException,
    );
    assert.equal(off.calls.length, 0);
    const stub = setup({ env: { SZAMLAZZ_AGENT_MODE: "stub" } });
    const result = await stub.service.record(input(), USER, NOW);
    assert.equal(result.state, "WRITTEN");
    assert.equal(
      stub.calls.length,
      0,
      "the real client is never called on stage",
    );
    assert.match(result.message, /Teszt-szerver/);
  });
});

/*
  AZ OS ÁLTAL KIÁLLÍTOTT, A FEEDBEN MÉG NEM LÁTSZÓ SZÁMLA (Balázs élesben, 2026-12-16, E-CRPR-2026-39; acrobot 75227). MI PIROSÍT:
  élesben a feed hiánya megállítja a rögzítést, vagy a behúzás nélkül a saját bruttóból írna (a Számlázz.hu-ban rögzített
  kifizetést nem látná); a behúzás nem hozta, és a hiba nem mondja, hogy a lista frissülésére vár; az álszámlázón a saját bruttó
  fölé enged; egy nem az OS által kiállított, ismeretlen számnál lekérdez, vagy más szöveget ad.
*/
describe("a feedben még nem látszó, az OS által kiállított számla", () => {
  const STUB = { SZAMLAZZ_AGENT_MODE: "stub" };
  const ISSUED = { grossAmount: "785006.0000", currency: "HUF" };

  it("élesben előbb behúzza a Számlázz.hu-ból, és a nyitott összeget abból méri", async () => {
    const { service, calls, pulls } = setup({
      invoice: null,
      issued: ISSUED,
      pullBrings: { paidAmount: "0", grossAmount: "785006" },
    });
    const result = await service.record(
      input({ invoiceNumber: "E-CRPR-2026-39", amount: "785006" }),
      USER,
      NOW,
    );
    assert.equal(result.state, "WRITTEN");
    assert.deepEqual(pulls, ["E-CRPR-2026-39 user-1"]);
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /<szamlaszam>E-CRPR-2026-39<\/szamlaszam>/);
  });

  it("élesben a behúzott számla kifizetéseit is számolja: a Számlázz.hu-ban rögzített rész után a többit nem engedi", async () => {
    const { service, calls } = setup({
      invoice: null,
      issued: ISSUED,
      pullBrings: { paidAmount: "500000", grossAmount: "785006" },
    });
    await assert.rejects(
      service.record(
        input({ invoiceNumber: "E-CRPR-2026-39", amount: "785006" }),
        USER,
        NOW,
      ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /nyitott összege \(285\s006\sFt\)/.test(error.message),
    );
    assert.equal(calls.length, 0);
  });

  it("ha a behúzás sem hozta, nem ír, és azt mondja, hogy a lista frissülésére vár", async () => {
    const { service, calls, pulls } = setup({
      invoice: null,
      issued: ISSUED,
      pullBrings: null,
    });
    await assert.rejects(
      service.record(input({ invoiceNumber: "E-CRPR-2026-39" }), USER, NOW),
      (error: unknown) =>
        error instanceof NotFoundException &&
        /az OS állította ki/.test(error.message) &&
        /frissülésére vár/.test(error.message),
    );
    assert.equal(pulls.length, 1);
    assert.equal(calls.length, 0);
  });

  it("az álszámlázón a saját kiállítás bruttója a nyitott összeg, behúzás nélkül", async () => {
    const ok = setup({ invoice: null, issued: ISSUED, env: STUB });
    const result = await ok.service.record(
      input({ invoiceNumber: "TESZT-2026-47722D04", amount: "785006" }),
      USER,
      NOW,
    );
    assert.equal(result.state, "WRITTEN");
    assert.equal(ok.pulls.length, 0);
    const over = setup({ invoice: null, issued: ISSUED, env: STUB });
    await assert.rejects(
      over.service.record(
        input({ invoiceNumber: "TESZT-2026-47722D04", amount: "785100" }),
        USER,
        NOW,
      ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /nyitott összege \(785\s006\sFt\)/.test(error.message),
    );
  });

  it("egy nem az OS által kiállított, ismeretlen számnál nem kérdez le, és a régi szöveget adja", async () => {
    const { service, calls, pulls } = setup({ invoice: null, issued: null });
    await assert.rejects(
      service.record(input(), USER, NOW),
      (error: unknown) =>
        error instanceof NotFoundException &&
        /csak a Számlázz.hu-ban kiállított számlára/.test(error.message),
    );
    assert.equal(pulls.length, 0);
    assert.equal(calls.length, 0);
  });
});
