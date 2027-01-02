import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthenticatedUser, WebshopOrderDetail } from "@acropora/types";

import {
  CarrierError,
  type TrackingEvent,
} from "../../integrations/carriers/carrier.types.js";
import { MplNothingToCloseError } from "../../integrations/carriers/mpl-api.client.js";
import type {
  CreateWebshopParcelInput,
  ParcelCancelled,
  WebshopParcelService,
  WebshopParcelView,
} from "../../integrations/carriers/webshop-parcel.service.js";
import type {
  MedusaOrderBusinessStatus,
  MedusaOrderDetailRow,
  MedusaOrderPayment,
  MedusaShippingNotice,
} from "../../integrations/medusa/medusa-admin.client.js";
import {
  stubNoticeAllowed,
  WebshopOrderParcelService,
} from "./webshop-order-parcel.service.js";
import type { MplDayClosesService } from "./mpl-day-closes.service.js";
import type {
  WebshopOrderInvoiceRow,
  WebshopOrdersRepository,
} from "./webshop-orders.repository.js";
import type { WebshopOrdersService } from "./webshop-orders.service.js";

/*
  A CSOMAGFELADÁS A RENDELÉS OLDALÁRÓL. MI PIROSÍT: számla nélkül a szállító
  hívódik; a teszt-csomagszám (`STUB-`) a webshop levelébe kerül; a levél
  hibája elveszíti a már létrejött csomagot; a szállító hibája 500 vagy nyers
  szöveg, nem a kollegának szóló mondat; a feloldás nem kerül auditba, vagy
  sikertelen feloldás is auditba kerül.
*/
const USER = { id: "user_1" } as AuthenticatedUser;

const ORDER = {
  id: "order_38",
  display_id: 38,
  email: "emese@example.hu",
  total: 20840,
  shipping_address: {
    first_name: "Emese",
    last_name: "Nagy",
    phone: "+36 30 555 0137",
  },
  billing_address: null,
  shipping_methods: [
    {
      name: "Foxpost csomagpont",
      data: { foxpost_pickup_point: { id: "HU12345", name: "FOXPOST Allee" } },
    },
  ],
  payment_collections: [],
} as unknown as MedusaOrderDetailRow;

const ISSUED: WebshopOrderInvoiceRow = {
  id: "webshop-order_38",
  status: "ISSUED",
  number: "E-1",
};

function setup(
  over: {
    invoice?: WebshopOrderInvoiceRow;
    /** A Számlázz.hu számlája, a rendeléshez kötve (előre utalás, bb3a6bd5). */
    external?: { id: string; number: string; kindCode?: string };
    parcelNumber?: string;
    createError?: CarrierError;
    noticeError?: Error;
    releaseError?: CarrierError;
    orderPayment?: MedusaOrderPayment | null;
    order?: MedusaOrderDetailRow;
    status?: string;
    tracking?: TrackingEvent[];
    trackingError?: CarrierError;
    /** a táblába írás hibája (az audit nem változtathatja meg a választ) */
    auditError?: Error;
    /** d2: what the carrier side gives for the MPL day's close (null: not the Posta's connection) */
    closed?: {
      manifests: Buffer[];
      parcels: { trackingNumber: string; price: number | null }[];
      refused: number;
    } | null;
    closeError?: CarrierError;
    /** The order's parcel now, as the cancel sees it, and the day's close that took it. */
    active?: { carrier: string; parcelNumber: string | null };
    dayClosedAt?: Date;
    cancelError?: CarrierError;
    cancelResult?: ParcelCancelled;
    forgetError?: Error;
    /** What the saving of the close could not do, said to the page. */
    saveError?: string;
  } = {},
) {
  const calls: string[] = [];
  const created: CreateWebshopParcelInput[] = [];
  const recorded: Record<string, unknown>[] = [];
  const notices: MedusaShippingNotice[] = [];
  const orders = {
    source: async () => ({
      order: over.order ?? ORDER,
      status: {
        status: over.status ?? "stocking",
      } as MedusaOrderBusinessStatus,
    }),
    detail: async (id: string) => ({ id }) as WebshopOrderDetail,
    adminClient: async () => ({
      orderPayment: async () => over.orderPayment ?? null,
    }),
    sendShippingNotice: async (_id: string, notice: MedusaShippingNotice) => {
      notices.push(notice);
      if (over.noticeError) throw over.noticeError;
      return { sent: true as const };
    },
    forgetParcelNumber: async (id: string, parcelNumber: string) => {
      calls.push(`forget ${id} ${parcelNumber}`);
      if (over.forgetError) throw over.forgetError;
    },
  } as unknown as WebshopOrdersService;
  const repository = {
    // the order's invoice, or its issued final invoice (S4): the fake's own invoices here
    settlingInvoices(
      this: { invoices: (ids: string[]) => unknown },
      ids: string[],
    ) {
      return this.invoices(ids);
    },
    invoices: async (ids: string[]) =>
      new Map(over.invoice ? [[ids[0]!, over.invoice]] : []),
    externalInvoices: async (ids: string[]) =>
      new Map(
        over.external
          ? [
              [
                ids[0]!,
                {
                  kindCode: "SZ",
                  ...over.external,
                  link: "ORDER_NUMBER",
                  paid: true,
                },
              ],
            ]
          : [],
      ),
    recordCarrierUnexpectedResponse: async (input: Record<string, unknown>) => {
      if (over.auditError) throw over.auditError;
      recorded.push(input);
    },
    mplDayClosedAt: async () => over.dayClosedAt ?? null,
    recordParcelCancelled: async (input: {
      orderId: string;
      parcelNumber: string;
      carrier: string;
      how?: string;
      said?: string;
    }) => {
      calls.push(
        `audit cancel ${input.orderId} ${input.parcelNumber}` +
          (input.how ? ` ${input.carrier} ${input.how}` : "") +
          (input.said ? ` (${input.said})` : ""),
      );
    },
    recordParcelCancelUncertain: async (input: {
      orderId: string;
      carrier: string;
      code: string;
    }) => {
      calls.push(
        `audit uncertain ${input.orderId} ${input.carrier} ${input.code}`,
      );
    },
    recordParcelReleased: async (input: { orderId: string }) => {
      calls.push(`audit release ${input.orderId}`);
    },
  } as unknown as WebshopOrdersRepository;
  const parcels = {
    createParcel: async (input: CreateWebshopParcelInput) => {
      created.push(input);
      if (over.createError) throw over.createError;
      const parcelNumber = over.parcelNumber ?? "CLFOX0000012345";
      return {
        id: "pc_1",
        commerceOrderId: input.commerceOrderId,
        carrier: input.carrier,
        reference: "38",
        parcelNumber,
        stub: parcelNumber.startsWith("STUB-"),
        size: input.size ?? null,
        codHuf: input.codHuf ?? null,
        createdAt: new Date(),
      } satisfies WebshopParcelView;
    },
    activeParcelsFor: async ([id]: string[]) =>
      over.active ? { [id!]: over.active } : {},
    cancelParcel: async (id: string) => {
      calls.push(`cancel ${id}`);
      if (over.cancelError) throw over.cancelError;
      return over.cancelResult;
    },
    markDeletedAtCarrier: async (id: string, seen: string) => {
      calls.push(`deleted there ${id} ${seen}`);
      if (over.cancelError) throw over.cancelError;
      return over.cancelResult;
    },
    labelPdf: async () => Buffer.from("%PDF"),
    tracking: async () => {
      if (over.trackingError) throw over.trackingError;
      return over.tracking ?? [];
    },
    closeMplDay: async () => {
      if (over.closeError) throw over.closeError;
      return over.closed === undefined ? null : over.closed;
    },
    releaseUnconfirmed: async (id: string) => {
      calls.push(`release ${id}`);
      if (over.releaseError) throw over.releaseError;
    },
  } as unknown as WebshopParcelService;
  const dayCloses = {
    save: async (closed: { parcels: unknown[] }, userId: string, at: Date) => {
      calls.push(
        `save close ${closed.parcels.length} ${userId} ${at.toISOString()}`,
      );
      return over.saveError ?? null;
    },
  } as unknown as MplDayClosesService;
  return {
    calls,
    created,
    notices,
    recorded,
    service: new WebshopOrderParcelService(
      orders,
      repository,
      parcels,
      dayCloses,
    ),
  };
}

describe("WebshopOrderParcelService", () => {
  it("a canceled order gets no parcel: nothing is asked of the carrier", async () => {
    const { created, notices, service } = setup({
      invoice: ISSUED,
      order: { ...ORDER, status: "canceled" },
    });
    await assert.rejects(service.create("order_38", { size: "m" }, USER), {
      status: 409,
      message: /le van mondva a webshopban/,
    });
    assert.deepEqual(created, []);
    assert.deepEqual(notices, []);
  });

  it("a Foxpost parcel goes with the fixed size, asked or not (2d34bba5)", async () => {
    for (const request of [{}, { size: "xl" as const }]) {
      const { created, service } = setup({ invoice: ISSUED });
      await service.create("order_38", request, USER);
      assert.deepEqual(
        created.map((parcel) => parcel.size),
        ["s"],
      );
    }
  });

  it("creates the parcel from the order, then asks the webshop for the shipped mail", async () => {
    const { created, notices, service } = setup({ invoice: ISSUED });
    const result = await service.create("order_38", { size: "m" }, USER);
    assert.deepEqual(created, [
      {
        commerceOrderId: "order_38",
        displayId: 38,
        carrier: "foxpost",
        recipient: {
          name: "Nagy Emese",
          phone: "+36 30 555 0137",
          email: "emese@example.hu",
        },
        destination: { kind: "point", pointId: "HU12345" },
        size: "s",
        labelContent: "Rendelés #38",
        createdByUserId: "user_1",
      },
    ]);
    assert.deepEqual(notices, [
      {
        carrier: "foxpost",
        tracking_number: "CLFOX0000012345",
        parcel_id: "pc_1",
      },
    ]);
    assert.deepEqual(result.notice, { sent: true });
  });

  /*
    THE TRACKING ADDRESS GOES TO THE CUSTOMER'S MAIL ONLY WHEN CONFIGURED
    (acrobot 26620): never guessed.
  */
  it("a configured tracking address goes with the shipped mail", async () => {
    const before = process.env.FOXPOST_TRACKING_URL;
    process.env.FOXPOST_TRACKING_URL =
      "https://track.example/?code={parcelNumber}";
    try {
      const { notices, service } = setup({ invoice: ISSUED });
      await service.create("order_38", { size: "m" }, USER);
      assert.equal(
        notices[0]?.tracking_url,
        "https://track.example/?code=CLFOX0000012345",
      );
    } finally {
      if (before === undefined) delete process.env.FOXPOST_TRACKING_URL;
      else process.env.FOXPOST_TRACKING_URL = before;
    }
  });

  it("tracking: the carrier's states newest first; its failure is the colleague's sentence", async () => {
    const { service } = setup({
      tracking: [
        {
          status: "CREATE",
          statusText: "Létrehozva",
          at: new Date("2026-10-05T10:00:00.000Z"),
        },
        {
          status: "HDINTRANSIT",
          statusText: "Úton",
          at: new Date("2026-10-06T08:00:00.000Z"),
        },
        { status: "X", statusText: "Időpont nélkül", at: null },
      ],
    });
    const answer = await service.tracking(
      "order_38",
      new Date("2026-10-06T09:00:00.000Z"),
    );
    assert.deepEqual(answer, {
      events: [
        { status: "HDINTRANSIT", text: "Úton", at: "2026-10-06T08:00:00.000Z" },
        {
          status: "CREATE",
          text: "Létrehozva",
          at: "2026-10-05T10:00:00.000Z",
        },
        { status: "X", text: "Időpont nélkül", at: null },
      ],
      checkedAt: "2026-10-06T09:00:00.000Z",
    });
    const down = setup({
      trackingError: new CarrierError("SERVICE_UNAVAILABLE", "gls"),
    });
    await assert.rejects(down.service.tracking("order_38"), { status: 503 });
  });

  it("cash on delivery: the invoice number goes as the COD reference (Balázs, emlék 2109)", async () => {
    const { created, service } = setup({
      invoice: ISSUED,
      order: {
        ...ORDER,
        payment_collections: [
          {
            payments: [{ id: "p", provider_id: "pp_acropora_cod", data: null }],
          },
        ],
      } as unknown as MedusaOrderDetailRow,
    });
    await service.create("order_38", {}, USER);
    assert.deepEqual(
      [created[0]!.codHuf, created[0]!.codReference, created[0]!.labelContent],
      [20840, "E-1", "Rendelés #38"],
    );
  });

  /*
    THE COURIER NOTE (commerce #493): from the order's metadata to the
    carrier, after the order number on the label, and as its own field.
  */
  it("the courier note goes on the label after the order number, and to the carrier", async () => {
    const { created, service } = setup({
      invoice: ISSUED,
      order: {
        ...ORDER,
        metadata: { acropora_carrier_note: "Csengess kétszer" },
      } as unknown as MedusaOrderDetailRow,
    });
    await service.create("order_38", {}, USER);
    assert.deepEqual(
      [created[0]!.labelContent, created[0]!.courierNote],
      ["Rendelés #38 · Csengess kétszer", "Csengess kétszer"],
    );
  });

  it("a stub parcel number never reaches the webshop's mail", async () => {
    const { notices, service } = setup({
      invoice: ISSUED,
      parcelNumber: "STUB-FOXPOST-1",
    });
    const result = await service.create("order_38", {}, USER);
    assert.deepEqual(notices, []);
    assert.deepEqual(result.notice, { sent: false, reason: "stub" });
  });

  /*
    THE TEST SWITCH (nautilus B6, acrobot 76051). MI PIROSÍT: a kapcsoló nélkül a stub csomagszám levele kimegy (egy kitalált szám a vevőnek); a kapcsolóval
    nem megy ki a levél, így a teljes út nem próbálható; a kapcsoló nem pontosan a `true` értéknél is nyit; a levél a stub számot és a követési linket nem viszi.
  */
  it("with the test switch a stub parcel number is mailed with its tracking number, and only the exact value of `true` opens it", async () => {
    const before = process.env.WEBSHOP_PARCEL_NOTICE_STUB;
    try {
      for (const off of [undefined, "", "false", "TRUE", "1", "yes"]) {
        if (off === undefined) delete process.env.WEBSHOP_PARCEL_NOTICE_STUB;
        else process.env.WEBSHOP_PARCEL_NOTICE_STUB = off;
        const { notices, service } = setup({
          invoice: ISSUED,
          parcelNumber: "STUB-GLS-1",
        });
        const result = await service.create("order_38", {}, USER);
        assert.deepEqual(notices, [], String(off));
        assert.deepEqual(result.notice, { sent: false, reason: "stub" });
      }
      process.env.WEBSHOP_PARCEL_NOTICE_STUB = "true";
      assert.equal(stubNoticeAllowed(), true);
      const { notices, service } = setup({
        invoice: ISSUED,
        parcelNumber: "STUB-GLS-1",
      });
      const result = await service.create("order_38", {}, USER);
      assert.equal(notices.length, 1);
      assert.equal(notices[0]!.tracking_number, "STUB-GLS-1");
      assert.equal(result.notice.sent, true);
    } finally {
      if (before === undefined) delete process.env.WEBSHOP_PARCEL_NOTICE_STUB;
      else process.env.WEBSHOP_PARCEL_NOTICE_STUB = before;
    }
  });

  it("a failed mail keeps the parcel: the answer is the page and the reason", async () => {
    const { created, service } = setup({
      invoice: ISSUED,
      noticeError: new Error("HTTP 503"),
    });
    const result = await service.create("order_38", {}, USER);
    assert.equal(created.length, 1);
    assert.deepEqual(result.order, { id: "order_38" });
    assert.deepEqual(result.notice, { sent: false, reason: "failed" });
  });

  it("without an issued invoice the carrier is not called", async () => {
    for (const invoice of [
      undefined,
      { ...ISSUED, status: "DRAFT" as const, number: null },
    ]) {
      const { created, service } = setup({ invoice });
      await assert.rejects(service.create("order_38", {}, USER), {
        status: 409,
        message: "Előbb állítsd ki a számlát.",
      });
      assert.equal(created.length, 0);
    }
  });

  // stage-próba 2026-10-07 (#56): előre utalásnál a mondat nem kiállításra küld
  it("a prepaid order without its Számlázz.hu invoice is told to wait for the payment", async () => {
    const { created, service } = setup({
      order: {
        ...ORDER,
        payment_collections: [
          {
            payment_sessions: [
              { provider_id: "pp_acropora_transfer", status: "pending" },
            ],
          },
        ],
      } as unknown as MedusaOrderDetailRow,
    });
    await assert.rejects(service.create("order_38", {}, USER), {
      status: 409,
      message:
        "Előre utalásnál a számla az utalás beérkezése után állítható ki; a csomag utána adható fel.",
    });
    assert.equal(created.length, 0);
  });

  it("the Számlázz.hu invoice of a prepaid order lets the parcel go (bb3a6bd5)", async () => {
    const { created, service } = setup({
      external: { id: "ext_1", number: "E-ACR-2026-77" },
    });
    await service.create("order_38", {}, USER);
    assert.equal(created.length, 1);
  });

  /*
    AZ ELŐLEGSZÁMLA NEM ENGEDI EL A CSOMAGOT (d31a66a3, S2). MI PIROSÍT: egy Számlázz.hu előlegszámla (ES) a rendelés számlájaként
    elengedi a csomagot, pedig a rendelés hátraléka még nincs számlázva.
  */
  it("a Számlázz.hu advance invoice (ES) does not let the parcel go", async () => {
    const { created, service } = setup({
      external: { id: "ext_2", number: "E-ACR-2026-78", kindCode: "ES" },
    });
    await assert.rejects(service.create("order_38", {}, USER), {
      status: 409,
    });
    assert.equal(created.length, 0);
  });

  it("after a released hold, no parcel until the link is paid", async () => {
    const { created, service } = setup({
      invoice: ISSUED,
      orderPayment: {
        state: "link_sent",
        hold: null,
        link: null,
        paid_at: null,
      },
    });
    await assert.rejects(service.create("order_38", {}, USER), {
      status: 409,
      message: /fizetési link kifizetése után/,
    });
    assert.equal(created.length, 0);
  });

  it("a carrier error is the colleague's sentence with its own status", async () => {
    const duplicate = setup({
      invoice: ISSUED,
      createError: new CarrierError("DUPLICATE", "foxpost"),
    });
    await assert.rejects(duplicate.service.create("order_38", {}, USER), {
      status: 409,
      message: /már tartozik csomag/,
    });
    const point = setup({
      invoice: ISSUED,
      createError: new CarrierError(
        "INVALID_POINT",
        "foxpost",
        "raw provider text",
      ),
    });
    await assert.rejects(
      point.service.create("order_38", {}, USER),
      (error) => {
        assert.equal((error as { status: number }).status, 422);
        assert.doesNotMatch((error as Error).message, /raw provider text/);
        return true;
      },
    );
  });

  it("an unexpected carrier answer is kept in the table, and nothing else is", async () => {
    const keys =
      "no barcode in the create answer; answer keys: valid, parcels; parcel keys: clFox=set";
    const unexpected = setup({
      invoice: ISSUED,
      createError: new CarrierError("UNEXPECTED_RESPONSE", "foxpost", keys),
    });
    await assert.rejects(unexpected.service.create("order_38", {}, USER), {
      status: 503,
    });
    assert.deepEqual(unexpected.recorded, [
      {
        userId: "user_1",
        orderId: "order_38",
        operation: "create",
        carrier: "foxpost",
        detail: keys,
      },
    ]);

    const other = setup({
      invoice: ISSUED,
      createError: new CarrierError("DUPLICATE", "foxpost", "x"),
    });
    await assert.rejects(other.service.create("order_38", {}, USER), {
      status: 409,
    });
    assert.deepEqual(other.recorded, []);

    // the label and tracking calls pass no audit context: the table gets only the create answer
    const tracking = setup({
      trackingError: new CarrierError("UNEXPECTED_RESPONSE", "foxpost", "t"),
    });
    await assert.rejects(tracking.service.tracking("order_38"), {
      status: 503,
    });
    assert.deepEqual(tracking.recorded, []);
  });

  it("the audit detail is cut to 500 characters, and a failed audit write does not change the answer", async () => {
    const long = setup({
      invoice: ISSUED,
      createError: new CarrierError(
        "UNEXPECTED_RESPONSE",
        "foxpost",
        "k".repeat(900),
      ),
    });
    await assert.rejects(long.service.create("order_38", {}, USER), {
      status: 503,
    });
    assert.equal((long.recorded[0]!.detail as string).length, 500);

    const failing = setup({
      invoice: ISSUED,
      createError: new CarrierError("UNEXPECTED_RESPONSE", "foxpost", "k"),
      auditError: new Error("db down"),
    });
    await assert.rejects(
      failing.service.create("order_38", {}, USER),
      (error) => {
        assert.equal((error as { status: number }).status, 503);
        assert.doesNotMatch((error as Error).message, /db down/);
        return true;
      },
    );
  });

  it("a release is audited only when it happened", async () => {
    const done = setup();
    await done.service.release("order_38", USER);
    assert.deepEqual(done.calls, [
      "release order_38",
      "audit release order_38",
    ]);

    const refused = setup({
      releaseError: new CarrierError("UNCONFIRMED", "foxpost"),
    });
    await assert.rejects(refused.service.release("order_38", USER), {
      status: 409,
    });
    assert.deepEqual(refused.calls, ["release order_38"]);
  });
});

/*
  AN MPL PARCEL CANCELLED (card 0588e52b; acrobot 84897). RED WHEN: a GLS or Foxpost parcel, or one the day's close took, reaches the
  carrier; a cancel the Posta refused is written down as done; the sentence speaks of making a parcel.
*/
describe("WebshopOrderParcelService, cancelling an MPL parcel", () => {
  const active = { carrier: "mpl", parcelNumber: "PNRB250000092" };

  it("cancels at the Posta, then writes down who and which number", async () => {
    const { calls, service } = setup({ active });
    assert.deepEqual(await service.cancel("order_38", USER), {
      order: { id: "order_38" },
    });
    assert.deepEqual(calls, [
      "cancel order_38",
      "audit cancel order_38 PNRB250000092",
      "forget order_38 PNRB250000092",
    ]);
  });

  it("a shop that cannot be told does not undo the cancel, and the page hears of it", async () => {
    const { calls, service } = setup({
      active,
      forgetError: new Error("HTTP 503"),
    });
    assert.deepEqual(await service.cancel("order_38", USER), {
      order: { id: "order_38" },
      trackingLeft: true,
    });
    assert.equal(calls.length, 3);
  });

  it("asks nobody after the day's close", async () => {
    const { calls, service } = setup({ active, dayClosedAt: new Date() });
    await assert.rejects(service.cancel("order_38", USER), {
      status: 409,
      message: /már lezárta, nem törölhető/,
    });
    assert.deepEqual(calls, []);
  });

  it("a refusal is said in the cancel's own words, and nothing is written down", async () => {
    for (const [code, status, message] of [
      ["REJECTED", 422, /nem törölte a csomagot/],
      ["TIMEOUT", 503, /már törölve lehet/],
      ["SERVICE_UNAVAILABLE", 503, /már törölve lehet: nézd meg a Posta/],
      // the parcel is ours and known: „még nincs csomag” would be untrue
      ["NO_PARCEL", 404, /nem törölte a csomagot/],
    ] as const) {
      const { calls, service } = setup({
        active,
        cancelError: new CarrierError(code, "mpl"),
      });
      await assert.rejects(service.cancel("order_38", USER), {
        status,
        message,
      });
      assert.deepEqual(calls, ["cancel order_38"]);
    }
  });
});

/*
  A GLS OR FOXPOST PARCEL CANCELLED (card c66f0758). RED WHEN: a parcel made since the page was opened is cancelled in the seen one's place;
  the refusal speaks of the Posta; an uncertain cancel leaves no trace; a cancel that did not happen here is written down.
*/
describe("WebshopOrderParcelService, cancelling a GLS or Foxpost parcel", () => {
  const active = { carrier: "gls", parcelNumber: "5000000001" };
  const seen = active.parcelNumber;

  it("cancels the parcel on the page, and writes down how", async () => {
    const { calls, service } = setup({
      active,
      cancelResult: { how: "deleted" },
    });
    await service.cancel("order_38", USER, seen);
    assert.deepEqual(calls, [
      "cancel order_38",
      "audit cancel order_38 5000000001 gls deleted",
      "forget order_38 5000000001",
    ]);
  });

  it("another parcel in the seen one's place, or none, is not touched", async () => {
    for (const over of [
      { active: { ...active, parcelNumber: "5000000002" } },
      {},
    ]) {
      const { calls, service } = setup(over);
      for (const call of [
        service.cancel("order_38", USER, seen),
        service.cancelledAtCarrier("order_38", USER, seen),
      ])
        await assert.rejects(call, {
          status: 409,
          message: /közben megváltozott/,
        });
      assert.deepEqual(calls, []);
    }
  });

  it("says each refusal in the carrier's own name, and writes down only the uncertain ones", async () => {
    for (const [carrier, code, status, message, audited] of [
      ["gls", "MOVED", 409, /már elindult/, false],
      // not asked: later it may be; answered without deciding: never, so the other button is named
      [
        "gls",
        "STANDING_UNKNOWN",
        503,
        /nem történt semmi. Próbáld újra/,
        false,
      ],
      [
        "gls",
        "STANDING_UNDECIDED",
        409,
        /^A GLS válaszolt, de .* nem történt semmi. Nézd meg a GLS felületén: .*„Már törölték a szállítónál” gombbal jelezd\.$/,
        false,
      ],
      ["gls", "REJECTED", 422, /^A GLS nem törölte a csomagot/, false],
      ["gls", "TIMEOUT", 503, /a GLS felületén, mielőtt/, true],
      ["foxpost", "SERVICE_UNAVAILABLE", 503, /^A Foxpost rendszere/, true],
      ["foxpost", "UNEXPECTED_RESPONSE", 503, /a Foxpost felületén/, true],
      ["foxpost", "PARCEL_CHANGED", 409, /közben megváltozott/, false],
    ] as const) {
      const { calls, service } = setup({
        active: { ...active, carrier },
        cancelError: new CarrierError(code, carrier),
      });
      await assert.rejects(service.cancel("order_38", USER, seen), {
        status,
        message,
      });
      assert.deepEqual(calls, [
        "cancel order_38",
        ...(audited ? [`audit uncertain order_38 ${carrier} ${code}`] : []),
      ]);
    }
  });

  it("a parcel deleted on the carrier's page is closed here with what the carrier said", async () => {
    const { calls, service } = setup({
      active,
      cancelResult: { how: "by-hand", said: "tracking: empty" },
    });
    assert.deepEqual(await service.cancelledAtCarrier("order_38", USER, seen), {
      order: { id: "order_38" },
    });
    assert.deepEqual(calls, [
      "deleted there order_38 5000000001",
      "audit cancel order_38 5000000001 gls by-hand (tracking: empty)",
      "forget order_38 5000000001",
    ]);
  });

  // RED WHEN: a delivered order's old parcel is asked for, so that a carrier that forgot it takes its number off the customer's page
  it("a closed order's parcel stays; of a called-off or unsuccessful one it can go, and MPL is as before", async () => {
    for (const [carrier, status, medusa, open] of [
      ["gls", "closed", "pending", false],
      ["foxpost", "closed", "completed", false],
      ["foxpost", "closed_unsuccessfully", "canceled", true],
      // the shop could not cancel it beside the unsuccessful close
      ["foxpost", "closed_unsuccessfully", "pending", true],
      ["gls", "closed", "canceled", true],
      ["gls", "out_for_delivery", "pending", true],
    ] as const) {
      const over = {
        active: { ...active, carrier },
        status,
        order: { ...ORDER, status: medusa } as MedusaOrderDetailRow,
      };
      for (const call of ["cancel", "cancelledAtCarrier"] as const) {
        const { calls, service } = setup(over);
        const done = service[call]("order_38", USER, seen);
        if (open) await done;
        else
          await assert.rejects(done, {
            status: 409,
            message: /lezárva, teljesült/,
          });
        assert.equal(calls.length > 0, open, `${carrier} ${status} ${call}`);
      }
    }
    const mpl = setup({
      active: { ...active, carrier: "mpl" },
      status: "closed",
    });
    await mpl.service.cancel("order_38", USER, seen);
    assert.equal(mpl.calls[0], "cancel order_38");
  });

  it("refused, it is not written down; and never for MPL", async () => {
    const refused = setup({
      active,
      cancelError: new CarrierError("STILL_THERE", "gls"),
    });
    await assert.rejects(
      refused.service.cancelledAtCarrier("order_38", USER, seen),
      { status: 409, message: /még megvan/ },
    );
    assert.deepEqual(refused.calls, ["deleted there order_38 5000000001"]);

    const mpl = setup({ active: { ...active, carrier: "mpl" } });
    await assert.rejects(
      mpl.service.cancelledAtCarrier("order_38", USER, seen),
      { status: 409, message: /a napi zárásig/ },
    );
    assert.deepEqual(mpl.calls, []);
  });
});

/*
  THE MPL DAY'S CLOSE (card 0588e52b, d2). MI PIROSÍT: a zárás csendben semmit sem csinál, ha a kapcsolat nem a Posta (stub, Packli,
  csak olvasó), ahelyett hogy megmondaná; a feladójegyzék nem PDF-ként (base64) jön vissza; a szállító hibája nem a kollegának szóló
  mondattal és a saját státuszával jön.
*/
describe("WebshopOrderParcelService, the MPL day's close", () => {
  it("says why when the connection is not the Posta's, and closes nothing", async () => {
    const { service } = setup({ closed: null });
    await assert.rejects(service.closeMplDay(USER), (error: unknown) => {
      assert.equal((error as { status?: number }).status, 409);
      assert.match(
        String((error as Error).message),
        /csak a Posta-kapcsolattal/,
      );
      return true;
    });
  });

  it("returns the handover lists as base64 PDF and the parcels with their price", async () => {
    const pdf = Buffer.from("%PDF-1.4 jegyzek");
    // a close in part (refused) is said, a whole one does not carry the field
    for (const [refused, extra] of [
      [0, {}],
      [2, { refused: 2 }],
    ] as const) {
      const { service } = setup({
        closed: {
          manifests: [pdf],
          parcels: [{ trackingNumber: "PB1", price: 1250 }],
          refused,
        },
      });
      const result = await service.closeMplDay(
        USER,
        new Date("2026-12-12T18:00:00Z"),
      );
      assert.deepEqual(result, {
        manifests: [pdf.toString("base64")],
        parcels: [{ trackingNumber: "PB1", price: 1250 }],
        ...extra,
        closedAt: "2026-12-12T18:00:00.000Z",
      });
    }
  });

  it("saves the close, and a failed save still gives the lists, with the problem said", async () => {
    const pdf = Buffer.from("%PDF-1.4 jegyzek");
    for (const saveError of [undefined, "nem sikerült"]) {
      const { calls, service } = setup({
        closed: {
          manifests: [pdf],
          parcels: [{ trackingNumber: "PB1", price: 1250 }],
          refused: 0,
        },
        saveError,
      });
      const at = new Date("2026-12-12T18:00:00Z");
      const result = await service.closeMplDay(USER, at);
      assert.deepEqual(calls, ["save close 1 user_1 2026-12-12T18:00:00.000Z"]);
      assert.deepEqual(result.manifests, [pdf.toString("base64")]);
      assert.equal(result.saveError, saveError);
    }
  });

  it("no open parcel is said so, with the Posta's last close: it may be one whose answer was lost", async () => {
    for (const [last, message] of [
      [null, "Nincs nyitott MPL-csomag, nincs mit lezárni."],
      [
        { day: "2026. 12. 28.", time: "18:31", parcels: 4 },
        /zárás 2026\. 12\. 28\. 18:31-kor volt, 4 csomaggal\. Ha ez nincs a Korábbi/,
      ],
    ] as const) {
      const { calls, service } = setup({
        closeError: new MplNothingToCloseError(last),
      });
      await assert.rejects(service.closeMplDay(USER), { status: 422, message });
      assert.deepEqual(calls, []);
    }
  });

  it("a refused close speaks of the day, not of a parcel's data", async () => {
    const { calls, service } = setup({
      closeError: new CarrierError("REJECTED", "mpl"),
    });
    await assert.rejects(service.closeMplDay(USER), {
      status: 422,
      message: /nem zárta le a napot/,
    });
    assert.deepEqual(calls, []);
  });

  it("a carrier error is the colleague's sentence with its own status", async () => {
    const { service } = setup({
      closeError: new CarrierError(
        "SERVICE_UNAVAILABLE",
        "mpl",
        "closeDay: HTTP 503",
      ),
    });
    await assert.rejects(service.closeMplDay(USER), (error: unknown) => {
      assert.equal((error as { status?: number }).status, 503);
      assert.match(
        String((error as Error).message),
        /már lezárva lehet: nézd meg a Posta/,
      );
      return true;
    });
  });
});

/*
  AN MPL PARCEL (card 0588e52b, slice d1). MI PIROSÍT: az MPL-csomag súly vagy MPL-méret nélkül, vagy XL-lel a szállítóig jut; a súly
  nem megy tovább; a webshop "Feladtuk" levelét MPL-lel is kérjük, holott a webshop ma csak Foxpostot és GLS-t ismer benne.
*/
describe("WebshopOrderParcelService, MPL", () => {
  const MPL_ORDER = {
    ...ORDER,
    shipping_methods: [
      {
        name: "MPL Postapont",
        data: {
          mpl_pickup_point: {
            id: "PP-77",
            kind: "postapont",
            service_point_type: "PP",
            name: "MOL Teréz krt.",
            zip: "1062",
            city: "Budapest",
            street: "Teréz krt. 51.",
          },
        },
      },
    ],
  } as unknown as MedusaOrderDetailRow;

  it("asks the weight and an MPL size before the carrier is called", async () => {
    for (const request of [
      {},
      { size: "m" as const },
      { weightKg: 2 },
      { size: "xl" as const, weightKg: 2 },
      { size: "m" as const, weightKg: 0.05 },
    ]) {
      const { created, service } = setup({
        invoice: ISSUED,
        order: MPL_ORDER,
        parcelNumber: "PB1",
      });
      await assert.rejects(service.create("order_38", request, USER), {
        name: "UnprocessableEntityException",
      });
      assert.deepEqual(created, []);
    }
  });

  it("sends the weight and the size to the carrier, and asks the webshop's shipped mail with carrier mpl", async () => {
    const { created, notices, service } = setup({
      invoice: ISSUED,
      order: MPL_ORDER,
      parcelNumber: "PB123",
    });
    const result = await service.create(
      "order_38",
      { size: "m", weightKg: 2.5 },
      USER,
    );
    assert.equal(created.length, 1);
    assert.equal(created[0]!.carrier, "mpl");
    assert.equal(created[0]!.size, "m");
    assert.equal(created[0]!.weightKg, 2.5);
    assert.deepEqual(created[0]!.destination, {
      kind: "point",
      pointId: "PP-77",
      pointKind: "postapont",
      postaPointType: "PP",
      pointAddress: {
        zip: "1062",
        city: "Budapest",
        address: "Teréz krt. 51.",
      },
    });
    // since commerce #980 the shop's shipped mail knows MPL (card 0588e52b): the notice goes, with the Posta's number
    assert.deepEqual(notices, [
      { carrier: "mpl", tracking_number: "PB123", parcel_id: "pc_1" },
    ]);
    assert.equal(result.notice.sent, true);
  });

  it("a Foxpost parcel still sends no weight", async () => {
    const { created, service } = setup({ invoice: ISSUED });
    await service.create("order_38", { size: "m", weightKg: 2.5 }, USER);
    assert.equal(created[0]!.weightKg, undefined);
  });
});
