import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import type { MedusaOrderOverviewRow } from "../../integrations/medusa/medusa-admin.client.js";
import { WebshopOrderListQueryDto } from "./dto/webshop-order-list-query.dto.js";
import {
  NO_FACTS,
  applyFilters,
  confirmationLetterOf,
  confirmationMissingOf,
  needsConfirmationLetter,
  placementLetterUnsent,
  queuedLetterOf,
  shortageCountsOf,
  countersOf,
  inView,
  isStale,
  isStorePickupMethod,
  storePickupOptionIdFrom,
  factsOf,
  matchesSearch,
  orderPaymentProviderId,
  paymentMethodLabel,
  paymentStateOf,
  proformaMissingOf,
  sortItems,
  stageOf,
  toListItem,
  type ConfirmationLetter,
} from "./webshop-orders.rules.js";

/*
  A WEBSHOP RENDELÉSLISTA SZABÁLYAI (Balázs, 2026-10-05). MI PIROSÍT: a zárolt
  kártyás fizetés levontnak vagy a részben visszatérített teljesen
  visszatérítettnek látszik; az elavulás egy perccel a küszöb előtt vagy a
  végállapotban is jelez; számla nélkül „Feladásra vár” lesz, vagy a bolti
  átvétel csomagot vár; a keresés a rendelésszámot részletben is egyezőnek
  veszi (a #3 a #38-at); az éjfél körüli rendelés a rossz napra esik; a
  számlálók a szűrt halmazon számolódnak.
*/
const NOW = new Date("2026-10-05T12:00:00.000Z");
const hoursAgo = (hours: number) =>
  new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const row = (
  over: Partial<MedusaOrderOverviewRow> & { id: string },
): MedusaOrderOverviewRow => ({
  display_id: 38,
  created_at: "2026-10-05T10:00:00.000Z",
  total: 26390,
  email: "emese@example.hu",
  currency_code: "huf",
  customer_name: "Nagy Emese",
  phone: "+36 30 555 0137",
  business_status: {
    code: "confirmed",
    label: "Visszaigazolva",
    changed_at: hoursAgo(1),
  },
  shipping_method: "Foxpost csomagpont",
  pickup_point: { id: "HU1", name: "FOXPOST Allee" },
  payment: {
    provider_id: "pp_stripe_stripe",
    status: "authorized",
    amount: 26390,
    captured_amount: 0,
    refunded_amount: 0,
  },
  related_order: null,
  customer_signals: {
    is_new_customer: true,
    unsuccessful_closed_order_count: 0,
    has_other_open_order: false,
    purchased_without_registration: false,
  },
  ...over,
});
const item = (over: Partial<MedusaOrderOverviewRow> & { id: string }) =>
  toListItem(row(over), NO_FACTS, NOW);

/*
  NINCS VISSZAIGAZOLVA (kártya b0720d6d): a szerződés a visszaigazoló levéllel jön létre. MI PIROSÍT: a jel 24 óra előtt is áll, vagy utána
  sem; a levél nélkül visszaigazolt vagy a lépést átugró rendelésen nem áll; az újraküldött levél után is áll; olyanon is áll, amiről nem
  tudjuk, mi lett a levéllel.
*/
describe("the missing confirmation (b0720d6d)", () => {
  const moved = (
    to: string,
    mail?: object,
    from = to === "confirmed" ? "pending_processing" : "confirmed",
  ) => ({
    action: "webshop-order.status-changed",
    metadata: { from, to, ...(mail && { mail }) },
  });
  const resent = (status: string, sent = true) => ({
    action: "webshop-order.status-mail-resent",
    metadata: { sent, status },
  });
  const failed = { sent: false, reason: "failed" };

  it("reads from the audit what became of the letter", () => {
    for (const [name, traces, expected] of [
      ["nothing recorded", [], null],
      ["went", [moved("confirmed", { sent: true })], "gone"],
      [
        "waits in the shop's queue",
        [moved("confirmed", { sent: false, reason: "queued" })],
        "queued",
      ],
      ["failed", [moved("confirmed", failed)], "missing"],
      [
        "not asked for, then the next step",
        [
          moved("confirmed", { sent: false, reason: "not_requested" }),
          moved("stocking"),
        ],
        "missing",
      ],
      [
        "failed, then sent again",
        [moved("confirmed", failed), resent("confirmed")],
        "gone",
      ],
      [
        "sent again without success",
        [moved("confirmed", failed), resent("confirmed", false)],
        "missing",
      ],
      [
        "another status' letter sent again",
        [moved("confirmed", failed), moved("stocking"), resent("stocking")],
        "missing",
      ],
      [
        "the step was skipped",
        [moved("stocking", undefined, "pending_processing")],
        "missing",
      ],
      // the shop confirmed it, the OS has no row of that (barracuda 85619)
      ["confirmed, but not known here", [moved("stocking")], null],
      [
        "confirmed, not known here, its letter sent again",
        [resent("confirmed"), moved("stocking")],
        "gone",
      ],
      [
        "closed, then reopened, never confirmed",
        [
          moved("closed_unsuccessfully", undefined, "pending_processing"),
          moved("stocking", undefined, "closed_unsuccessfully"),
        ],
        "missing",
      ],
      ["confirmed before the letter was recorded", [moved("confirmed")], null],
    ] as const)
      assert.equal(confirmationLetterOf(traces), expected, name);
  });

  it("a queued letter is stuck, thrown away, or gone since", () => {
    const of = (id: string) =>
      queuedLetterOf(id, new Set(["a", "both"]), new Set(["b", "both"]));
    assert.deepEqual(["a", "b", "both", "c"].map(of), [
      "stuck",
      "missing",
      "stuck",
      "gone",
    ]);
  });

  it("marks from the 24th hour, until the order leaves the shop", () => {
    const mark = (
      code: string | null,
      hours: number,
      gone: ConfirmationLetter = "missing",
      cancelled = false,
    ) =>
      confirmationMissingOf(
        { code, createdAt: hoursAgo(hours), cancelled },
        gone,
        NOW,
      );
    assert.deepEqual(
      [mark("pending_processing", 23.9), mark("pending_processing", 24)],
      [null, "status"],
    );
    assert.deepEqual(
      ["confirmed", "stocking"].map((code) => [
        mark(code, 23.9),
        mark(code, 24),
        mark(code, 24, "gone"),
        mark(code, 24, null),
        mark(code, 24, "queued"),
        mark(code, 24, "stuck"),
      ]),
      [
        [null, "letter", null, null, null, "queue"],
        [null, "letter", null, null, null, "queue"],
      ],
    );
    for (const code of [
      "out_for_delivery",
      "ready_for_pickup",
      "closed",
      "closed_unsuccessfully",
      null,
    ])
      assert.equal(mark(code, 100), null, String(code));
    assert.equal(mark("pending_processing", 100, "missing", true), null);
    assert.equal(needsConfirmationLetter("confirmed", hoursAgo(24), NOW), true);
    assert.equal(
      needsConfirmationLetter("pending_processing", hoursAgo(24), NOW),
      false,
    );
  });
});

describe("the order's payment provider (bb3a6bd5)", () => {
  /*
    A FÜGGŐ FIZETÉSNEK NINCS REKORDJA (mérve a stage-en 2026-10-06; Medusa
    payment 2.20.1). MI PIROSÍT: csak a rekordot olvassa; a rekord helyett a
    munkamenet nyer; egy törölt vagy hibás munkamenet is számít; az előre
    utalás nem kap nevet.
  */
  it("the record when there is one, otherwise the live session", () => {
    assert.equal(
      orderPaymentProviderId({
        payments: [{ provider_id: "pp_stripe_stripe" }],
        payment_sessions: [
          { provider_id: "pp_acropora_cod", status: "pending" },
        ],
      }),
      "pp_stripe_stripe",
    );
    assert.equal(
      orderPaymentProviderId({
        payments: [],
        payment_sessions: [
          { provider_id: "pp_stripe_stripe", status: "canceled" },
          { provider_id: "pp_acropora_cod", status: "pending_authorization" },
        ],
      }),
      "pp_acropora_cod",
    );
    assert.equal(
      orderPaymentProviderId({
        payments: [],
        payment_sessions: [{ provider_id: "pp_acropora_cod", status: "error" }],
      }),
      null,
    );
    assert.equal(orderPaymentProviderId(null), null);
    assert.equal(orderPaymentProviderId({ payments: [] }), null);
  });

  it("prepayment by bank transfer has a name", () => {
    assert.equal(paymentMethodLabel("pp_acropora_transfer"), "Előre utalás");
  });

  // The shop's own pay-at-pickup method: the storefront names this id the same way, and the
  // list used to print it raw ("Egyéb (pp_system_default)").
  it("pay at pickup has a name", () => {
    assert.equal(paymentMethodLabel("pp_system_default"), "Fizetés átvételkor");
  });
});

describe("payment", () => {
  it("held, captured, partly and fully refunded, canceled, awaiting", () => {
    const of = (
      payment: Partial<NonNullable<MedusaOrderOverviewRow["payment"]>>,
    ) =>
      paymentStateOf({
        provider_id: "pp_stripe_stripe",
        status: "authorized",
        amount: 1000,
        captured_amount: 0,
        refunded_amount: 0,
        ...payment,
      });
    assert.deepEqual(
      [
        of({}),
        of({ status: "completed", captured_amount: 1000 }),
        of({
          status: "completed",
          captured_amount: 1000,
          refunded_amount: 350,
        }),
        of({
          status: "completed",
          captured_amount: 1000,
          refunded_amount: 1000,
        }),
        of({ status: "canceled" }),
        of({ status: "not_paid" }),
        paymentStateOf(null),
      ],
      [
        "AUTHORIZED",
        "CAPTURED",
        "PARTIALLY_REFUNDED",
        "REFUNDED",
        "CANCELED",
        "AWAITING",
        null,
      ],
    );
  });

  // WHAT TURNS IT RED: an order paid on receipt reads held („Zárolva”) or awaiting, or its taken, refunded or cancelled money is hidden.
  it("cash on delivery and pay at the store read paid on receipt, until money moved or the payment ended", () => {
    for (const provider_id of ["pp_acropora_cod", "pp_system_default"])
      for (const [payment, state] of [
        [{ status: "authorized" }, "ON_RECEIPT"],
        [{ status: "awaiting" }, "ON_RECEIPT"],
        [{ status: "not_paid" }, "ON_RECEIPT"],
        [{ status: "completed", captured_amount: 1000 }, "CAPTURED"],
        [{ captured_amount: 1000, refunded_amount: 1000 }, "REFUNDED"],
        [{ status: "canceled" }, "CANCELED"],
      ] as const)
        assert.equal(
          paymentStateOf({
            provider_id,
            status: "authorized",
            amount: 1000,
            captured_amount: 0,
            refunded_amount: 0,
            ...payment,
          }),
          state,
          `${provider_id} ${JSON.stringify(payment)}`,
        );
  });

  /*
    AN ADVANCE BY TRANSFER (card d31a66a3, 2b). WHAT TURNS IT RED: a transfer order with only its advance captured reads paid
    ("Levonva", and the switch's "már kifizették" stops being the reason it is); the balance captured does not read paid; a card
    order captured for less than its hold after an order edit (paid in full) reads as an advance.
  */
  it("a transfer with its advance captured reads as an advance; with the balance, paid; a card captured below its hold, paid", () => {
    const transfer = (captured: number) =>
      paymentStateOf({
        provider_id: "pp_acropora_transfer",
        status: captured >= 4800 ? "completed" : "partially_captured",
        amount: 4800,
        captured_amount: captured,
        refunded_amount: 0,
      });
    assert.equal(transfer(1920), "PARTIALLY_CAPTURED");
    assert.equal(transfer(4800), "CAPTURED");
    assert.equal(
      paymentStateOf({
        provider_id: "pp_stripe_stripe",
        status: "partially_captured",
        amount: 14000,
        captured_amount: 12000,
        refunded_amount: 0,
      }),
      "CAPTURED",
    );
  });

  it("names only the providers it knows, and says the rest as they are", () => {
    assert.deepEqual(
      [
        paymentMethodLabel("pp_stripe_stripe"),
        paymentMethodLabel("pp_acropora_cod"),
        paymentMethodLabel("pp_valami_uj"),
        paymentMethodLabel(null),
      ],
      ["Stripe", "Utánvét", "Egyéb (pp_valami_uj)", null],
    );
  });
});

describe("the GLS point's kind on the list", () => {
  it("comes from the overview's pickup point type", () => {
    assert.equal(
      item({
        id: "g1",
        pickup_point: { id: "1", name: "Mammut", type: "parcel-locker" },
      }).shipping.pointKind,
      "parcel-locker",
    );
    assert.equal(item({ id: "g2" }).shipping.pointKind, null);
  });
});

describe("the hold's expiry on the list", () => {
  it("carries the webshop's expiry and warns within two days; an old webshop without it does not", () => {
    const soon = item({
      id: "o1",
      payment: {
        ...row({ id: "x" }).payment!,
        hold_expires_at: "2026-10-06T12:00:00.000Z",
      },
    });
    assert.deepEqual(soon.payment, {
      method: "Stripe",
      state: "AUTHORIZED",
      holdExpiresAt: "2026-10-06T12:00:00.000Z",
      holdWarning: "soon",
    });
    const old = item({ id: "o2" });
    assert.deepEqual(
      [old.payment.holdExpiresAt, old.payment.holdWarning],
      [null, null],
    );
  });
});

describe("stale", () => {
  it("at the threshold, not a minute before; never for a status without one", () => {
    assert.equal(isStale("pending_processing", hoursAgo(4), NOW), true);
    assert.equal(
      isStale("pending_processing", hoursAgo(4 - 1 / 60), NOW),
      false,
    );
    assert.equal(isStale("stocking", hoursAgo(8), NOW), true);
    assert.equal(isStale("out_for_delivery", hoursAgo(71), NOW), false);
    assert.equal(isStale("confirmed", hoursAgo(500), NOW), false);
    assert.equal(isStale("closed", hoursAgo(500), NOW), false);
  });
});

describe("the proforma that was never issued (P1/6)", () => {
  const DAY = 24 * 3_600_000;
  const base = {
    providerId: "pp_acropora_transfer",
    statusCode: "confirmed",
    createdAt: new Date(NOW.getTime() - 3 * DAY).toISOString(),
    proformaStatus: undefined as string | null | undefined,
    transferReceived: false,
    now: NOW,
  };

  it("is true for a transfer order two days old with no issued proforma", () => {
    assert.equal(proformaMissingOf(base), true);
    // a draft, one being issued and a failed issue are not an issued proforma
    for (const proformaStatus of ["DRAFT", "ISSUING", "ISSUE_FAILED", null])
      assert.equal(
        proformaMissingOf({ ...base, proformaStatus }),
        true,
        String(proformaStatus),
      );
  });

  it("is false while the order is younger than two days, true at exactly two (not the proforma's eight: with no proforma that deadline never started)", () => {
    const young = new Date(NOW.getTime() - 1 * DAY).toISOString();
    assert.equal(proformaMissingOf({ ...base, createdAt: young }), false);
    const justUnder = new Date(NOW.getTime() - 2 * DAY + 60_000).toISOString();
    assert.equal(proformaMissingOf({ ...base, createdAt: justUnder }), false);
    const exactly = new Date(NOW.getTime() - 2 * DAY).toISOString();
    assert.equal(proformaMissingOf({ ...base, createdAt: exactly }), true);
    // eight days is long past the new threshold
    const eight = new Date(NOW.getTime() - 8 * DAY).toISOString();
    assert.equal(proformaMissingOf({ ...base, createdAt: eight }), true);
  });

  it("is false when a proforma was issued (the expiry flag handles it), the money came, or the order is closed", () => {
    assert.equal(
      proformaMissingOf({ ...base, proformaStatus: "ISSUED" }),
      false,
    );
    assert.equal(proformaMissingOf({ ...base, transferReceived: true }), false);
    for (const statusCode of ["closed", "closed_unsuccessfully"])
      assert.equal(
        proformaMissingOf({ ...base, statusCode }),
        false,
        statusCode,
      );
  });

  it("is false for any other payment method, or an unreadable date", () => {
    for (const providerId of [
      "pp_stripe_stripe",
      "pp_acropora_cod",
      "pp_system_default",
      null,
    ])
      assert.equal(
        proformaMissingOf({ ...base, providerId }),
        false,
        String(providerId),
      );
    assert.equal(proformaMissingOf({ ...base, createdAt: "nem dátum" }), false);
  });

  it("the paid fact wins in factsOf: a received transfer is never 'missing'", () => {
    const facts = factsOf(undefined, null, false, true, null, true);
    assert.equal(facts.proformaMissing, false);
    assert.equal(
      factsOf(undefined, null, false, false, null, true).proformaMissing,
      true,
    );
  });
});

describe("stage", () => {
  it("invoice before parcel; a shop pickup waits for no parcel", () => {
    const noInvoice = NO_FACTS;
    const invoiced = {
      invoiceNumber: "ACR-2026-1",
      invoice: null,
      hasParcel: false,
      parcel: null,
      proformaExpired: false,
      transferReceived: false,
      proformaMissing: false,
      stockShortage: null,
    };
    const shipped = {
      invoiceNumber: "ACR-2026-1",
      invoice: null,
      hasParcel: true,
      parcel: null,
      proformaExpired: false,
      transferReceived: false,
      proformaMissing: false,
      stockShortage: null,
    };
    assert.deepEqual(
      [
        stageOf("pending_processing", false, noInvoice),
        stageOf("confirmed", false, noInvoice),
        stageOf("stocking", false, invoiced),
        stageOf("stocking", true, invoiced),
        stageOf("stocking", false, shipped),
        stageOf("ready_for_pickup", true, invoiced),
        stageOf("out_for_delivery", false, noInvoice),
        stageOf(null, false, noInvoice),
      ],
      ["processing", "invoice", "dispatch", null, null, "pickup", null, null],
    );
  });

  it("a shop pickup is the seed's Bolti átvétel, nothing else", () => {
    assert.equal(
      item({ id: "a", shipping_method: "Bolti átvétel" }).shipping.storePickup,
      true,
    );
    assert.equal(
      item({ id: "b", shipping_method: "GLS csomagpont" }).shipping.storePickup,
      false,
    );
  });
});

describe("search and filters", () => {
  it("the order number whole, never a part of it; name, e-mail and phone digits", () => {
    const order = item({ id: "a", display_id: 38 });
    assert.deepEqual(
      [
        "#38",
        "38",
        "3",
        "nagy em",
        "EMESE@",
        "30 555 0137",
        "+36305550137",
        "555",
      ].map((q) => matchesSearch(order, q)),
      [true, true, false, true, true, true, true, false],
    );
  });

  /*
    THE PARCEL NUMBER IS SEARCHABLE (the prompt, point 2): a carrier's call
    names the parcel, not the order.
  */
  it("the parcel number finds its order, case-insensitively", () => {
    const shipped = toListItem(
      row({ id: "p" }),
      factsOf(undefined, {
        carrier: "GLS",
        reference: "38",
        parcelNumber: "CLFOX0000000042",
        stub: false,
        size: null,
        codHuf: null,
        createdAt: "2026-10-05T12:00:00.000Z",
        trackingUrl: null,
      }),
      NOW,
    );
    assert.equal(shipped.parcelNumber, "CLFOX0000000042");
    assert.deepEqual(
      ["clfox0000000042", "CLFOX00000000", "CLFOX9"].map((q) =>
        matchesSearch(shipped, q),
      ),
      [true, true, false],
    );
    assert.equal(item({ id: "q" }).parcelNumber, null);
  });

  it("the day is Budapest's: 22:30 UTC on the 4th is the 5th", () => {
    const late = item({ id: "late", created_at: "2026-10-04T22:30:00.000Z" });
    assert.deepEqual(
      [
        applyFilters([late], { from: "2026-10-05", to: "2026-10-05" }).length,
        applyFilters([late], { to: "2026-10-04" }).length,
      ],
      [1, 0],
    );
  });

  it("guest, new customer, invoice, payment state and the stale stage filter as named", () => {
    const items = [
      item({
        id: "guest",
        customer_signals: {
          ...row({ id: "x" }).customer_signals,
          purchased_without_registration: true,
          is_new_customer: false,
        },
      }),
      item({
        id: "stale",
        business_status: {
          code: "pending_processing",
          label: null,
          changed_at: hoursAgo(5),
        },
      }),
    ];
    const ids = (query: Parameters<typeof applyFilters>[1]) =>
      applyFilters(items, query).map((each) => each.id);
    assert.deepEqual(
      [
        ids({ customerType: "guest" }),
        ids({ customerType: "registered" }),
        ids({ newCustomer: true }),
        ids({ stage: "stale" }),
        ids({ invoice: "issued" }),
        ids({ paymentState: "AUTHORIZED" }).length,
      ],
      [["guest"], ["stale"], ["stale"], ["stale"], [], 2],
    );
  });
});

describe("view, counters and sort", () => {
  it("counters on the view, not on the filtered set; the open view hides the two terminals", () => {
    const items = [
      item({
        id: "p",
        business_status: {
          code: "pending_processing",
          label: null,
          changed_at: hoursAgo(5),
        },
      }),
      item({
        id: "c",
        business_status: {
          code: "confirmed",
          label: null,
          changed_at: hoursAgo(1),
        },
      }),
      item({
        id: "r",
        business_status: {
          code: "ready_for_pickup",
          label: null,
          changed_at: hoursAgo(1),
        },
      }),
      item({
        id: "done",
        business_status: {
          code: "closed",
          label: null,
          changed_at: hoursAgo(1),
        },
      }),
      item({
        id: "fail",
        business_status: {
          code: "closed_unsuccessfully",
          label: null,
          changed_at: hoursAgo(1),
        },
      }),
    ];
    const open = inView(items, "open");
    assert.deepEqual(
      open.map((each) => each.id),
      ["p", "c", "r"],
    );
    assert.equal(inView(items, "all").length, 5);
    assert.deepEqual(countersOf(open), {
      processing: 1,
      invoice: 1,
      dispatch: 0,
      pickup: 1,
      stale: 1,
    });
  });

  it("status sorts by the workflow order, equal keys by the newest first", () => {
    const items = [
      item({
        id: "old-stock",
        created_at: "2026-10-01T10:00:00.000Z",
        business_status: { code: "stocking", label: null, changed_at: null },
      }),
      item({
        id: "pending",
        business_status: {
          code: "pending_processing",
          label: null,
          changed_at: null,
        },
      }),
      item({
        id: "new-stock",
        created_at: "2026-10-03T10:00:00.000Z",
        business_status: { code: "stocking", label: null, changed_at: null },
      }),
    ];
    assert.deepEqual(
      sortItems(items, "status", "asc").map((each) => each.id),
      ["pending", "new-stock", "old-stock"],
    );
    assert.deepEqual(
      sortItems(items, "createdAt", "asc").map((each) => each.id),
      ["old-stock", "new-stock", "pending"],
    );
  });
});

describe("the store pickup marker follows the option id (task t-20261116-bolti-jelolo-id)", () => {
  /*
    MI PIROSÍT: az azonosító nem számít (csak a név); a név tartalékként
    kiesik; a név hamisat mond egy azonosítóval jelölt opcióra; a beállítás
    nélküli környezet nem a név-egyezésre esik vissza hibásan.
  */
  const PICKUP_ID = "so_pickup";

  it("the id matches: pickup, whatever the name was renamed to", () => {
    assert.equal(
      isStorePickupMethod(
        { shippingOptionId: PICKUP_ID, name: "Átvétel az üzletben" },
        PICKUP_ID,
      ),
      true,
    );
  });

  it("one side of the id missing: the name decides, the fallback", () => {
    assert.equal(
      isStorePickupMethod({ name: "Bolti átvétel" }, PICKUP_ID),
      true,
    );
    assert.equal(
      isStorePickupMethod(
        { shippingOptionId: "so_any", name: "Bolti átvétel" },
        null,
      ),
      true,
    );
    assert.equal(
      isStorePickupMethod({ shippingOptionId: PICKUP_ID }, null),
      false,
    );
  });

  it("neither matches: not a pickup", () => {
    assert.equal(
      isStorePickupMethod(
        { shippingOptionId: "so_gls", name: "GLS csomagpont" },
        PICKUP_ID,
      ),
      false,
    );
    assert.equal(isStorePickupMethod({}, PICKUP_ID), false);
    // the id is known on both sides: another option renamed to the old name is NOT a pickup
    assert.equal(
      isStorePickupMethod(
        { shippingOptionId: "so_other", name: "Bolti átvétel" },
        PICKUP_ID,
      ),
      false,
    );
  });

  it("a blank or missing variable is no id", () => {
    assert.equal(storePickupOptionIdFrom({}), null);
    assert.equal(storePickupOptionIdFrom({ ACROPORA_SO_PICKUP: "  " }), null);
    assert.equal(
      storePickupOptionIdFrom({ ACROPORA_SO_PICKUP: " so_pickup " }),
      "so_pickup",
    );
  });

  it("the list row: a renamed pickup is a pickup and waits for no parcel", () => {
    const before = process.env.ACROPORA_SO_PICKUP;
    process.env.ACROPORA_SO_PICKUP = PICKUP_ID;
    try {
      const renamed = item({
        id: "r",
        shipping_method: "Átvétel az üzletben",
        shipping_option_id: PICKUP_ID,
      });
      assert.equal(renamed.shipping.storePickup, true);
      const gls = item({
        id: "g",
        shipping_method: "GLS csomagpont",
        shipping_option_id: "so_gls",
      });
      assert.equal(gls.shipping.storePickup, false);
      const impostor = item({
        id: "i",
        shipping_method: "Bolti átvétel",
        shipping_option_id: "so_gls",
      });
      assert.equal(impostor.shipping.storePickup, false);
    } finally {
      if (before === undefined) delete process.env.ACROPORA_SO_PICKUP;
      else process.env.ACROPORA_SO_PICKUP = before;
    }
  });
});

describe("the active stock shortage on the list item (card ac167fc2)", () => {
  it("toListItem carries the facts' shortage, and no fact means null", () => {
    assert.equal(
      toListItem(row({ id: "x" }), NO_FACTS, NOW).stockShortage,
      null,
    );
    assert.deepEqual(
      toListItem(
        row({ id: "x" }),
        { ...NO_FACTS, stockShortage: { open: 1, agreed: 2 } },
        NOW,
      ).stockShortage,
      { open: 1, agreed: 2 },
    );
  });

  it("the shortage filter keeps only the items with an active shortage, and no filter keeps all", () => {
    const withShortage = toListItem(
      row({ id: "a" }),
      { ...NO_FACTS, stockShortage: { open: 1, agreed: 0 } },
      NOW,
    );
    const without = toListItem(row({ id: "b" }), NO_FACTS, NOW);
    assert.deepEqual(
      applyFilters([withShortage, without], { shortage: "active" }).map(
        (item) => item.id,
      ),
      ["a"],
    );
    assert.equal(applyFilters([withShortage, without], {}).length, 2);
  });
});

describe("the counts of the active stock shortages by order (card ac167fc2)", () => {
  it("folds the grouped rows into open and agreed per order, merging an order's rows", () => {
    const counts = shortageCountsOf([
      { orderId: "a", status: "OPEN", _count: { _all: 2 } },
      { orderId: "a", status: "AGREED", _count: { _all: 1 } },
      { orderId: "b", status: "AGREED", _count: { _all: 3 } },
    ]);
    assert.deepEqual(Object.fromEntries(counts), {
      a: { open: 2, agreed: 1 },
      b: { open: 0, agreed: 3 },
    });
  });

  it("only OPEN and AGREED count: a done or withdrawn row is no active shortage even if it were handed in", () => {
    const counts = shortageCountsOf([
      { orderId: "a", status: "DONE", _count: { _all: 4 } },
      { orderId: "b", status: "WITHDRAWN", _count: { _all: 1 } },
      { orderId: "c", status: "OPEN", _count: { _all: 1 } },
    ]);
    assert.deepEqual([...counts.keys()], ["c"]);
  });
});

describe("a row paid in full by credits (card 50df4bfe)", () => {
  const paidBy = (over: Partial<MedusaOrderOverviewRow>) =>
    item({ id: "g", total: 0, payment: null, ...over }).payment;

  it("shows the gift card as paid, only when nothing is left to pay", () => {
    assert.deepEqual(
      [
        paidBy({ gift_card_total: 10700 }).method,
        paidBy({ gift_card_total: 10700 }).state,
      ],
      ["Ajándékkártya", "CAPTURED"],
    );
    assert.equal(paidBy({ loyalty_total: 500 }).method, "Hűségpont");
    // an older webshop sends neither field, and a partly covered order is not paid by it
    assert.equal(paidBy({}).state, null);
    assert.equal(paidBy({ total: 500, gift_card_total: 10700 }).state, null);
    assert.equal(
      paidBy({
        gift_card_total: 10700,
        business_status: {
          code: "closed_unsuccessfully",
          label: "Sikertelen",
          changed_at: hoursAgo(1),
        },
      }).state,
      null,
    );
  });
});

describe("a covered row that keeps its old reading (card 50df4bfe)", () => {
  const covered = { id: "g", total: 0, gift_card_total: 10700 };

  it("keeps the card hold and its warning", () => {
    const { payment } = item({
      ...covered,
      payment: {
        provider_id: "pp_stripe_stripe",
        status: "authorized",
        amount: 100,
        captured_amount: 0,
        refunded_amount: 0,
        hold_expires_at: hoursAgo(-1),
      },
    });
    assert.equal(payment.state, "AUTHORIZED");
    assert.equal(payment.holdWarning, "soon");
  });

  it("an order cancelled in the shop is not paid by gift card", () => {
    const { payment } = item({
      ...covered,
      payment: null,
      status: "canceled",
    });
    assert.equal(payment.method, null);
  });
});

// card ec19e178. RED when: a called-off transfer row says the money was refunded (the shop's own booking on cancel), or a
// card row or an open row loses its state
describe("the payment state of a called off transfer row", () => {
  const refunded = (provider_id: string) => ({
    provider_id,
    status: "completed",
    amount: 16500,
    captured_amount: 16500,
    refunded_amount: 16500,
  });
  const stateOf = (over: Partial<MedusaOrderOverviewRow>) =>
    item({ id: "t", ...over }).payment.state;
  const unsuccessful = {
    code: "closed_unsuccessfully",
    label: "Sikertelen",
    changed_at: hoursAgo(1),
  };

  it("names the method alone on a canceled or unsuccessfully closed one", () => {
    const payment = refunded("pp_acropora_transfer");
    assert.equal(stateOf({ payment, status: "canceled" }), null);
    assert.equal(stateOf({ payment, business_status: unsuccessful }), null);
    assert.equal(
      stateOf({
        payment: { ...payment, refunded_amount: 500 },
        status: "canceled",
      }),
      null,
    );
    assert.equal(
      item({ id: "t", payment, status: "canceled" }).payment.method,
      "Előre utalás",
    );
  });

  it("keeps the state of a card row and of an open transfer row", () => {
    assert.equal(
      stateOf({
        payment: refunded("pp_stripe_stripe"),
        status: "canceled",
      }),
      "REFUNDED",
    );
    assert.equal(
      stateOf({ payment: refunded("pp_acropora_transfer") }),
      "REFUNDED",
    );
  });
});

/*
  A WEBSHOPBAN LEMONDOTT RENDELÉS A LISTÁN (kártya cc4a8ccb). MI PIROSÍT: a sor a régi üzleti státuszt írja; nyitottnak vagy
  számlálóban teendőnek számít; a régi státuszára szűrve előjön; díjbekérő-hiányt jelez. A tárolt kód nem íródik át.
*/
describe("an order canceled in the shop, on the list", () => {
  // pending_processing has a stale threshold (4 hours), so the control below can be stale and wait in a stage
  const stale = {
    code: "pending_processing",
    label: "Feldolgozásra vár",
    changed_at: hoursAgo(24 * 30),
  };
  const gone = toListItem(
    row({ id: "gone", status: "canceled", business_status: stale }),
    { ...NO_FACTS, proformaMissing: true },
    NOW,
  );
  const open = item({ id: "open", business_status: stale });
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it("reads Lemondva, waits for nothing and keeps its stored code", () => {
    assert.equal(gone.cancelled, true);
    assert.deepEqual(gone.status, {
      code: "pending_processing",
      label: "Lemondva",
      changedAt: null,
      stale: false,
    });
    assert.equal(gone.stage, null);
    assert.equal(gone.proformaMissing, false);
    // the open order beside it, the same in all else, is stale and waits
    assert.equal(open.cancelled, undefined);
    assert.equal(open.status.stale, true);
    assert.equal(open.stage, "processing");
  });

  it("is not open: out of the open view and of every counter", () => {
    assert.deepEqual(ids(inView([gone, open], "open")), ["open"]);
    assert.deepEqual(ids(inView([gone, open], "all")), ["gone", "open"]);
    assert.deepEqual(countersOf([gone]), {
      processing: 0,
      invoice: 0,
      dispatch: 0,
      pickup: 0,
      stale: 0,
    });
  });

  it("is not found under the status it was left in", () => {
    assert.deepEqual(
      ids(applyFilters([gone, open], { status: "pending_processing" })),
      ["open"],
    );
  });

  it("is found under the Lemondva filter, and only it", () => {
    assert.deepEqual(ids(applyFilters([gone, open], { status: "cancelled" })), [
      "gone",
    ]);
  });

  it("the list query accepts the Lemondva filter", async () => {
    const problems = async (status: string) =>
      (
        await validate(plainToInstance(WebshopOrderListQueryDto, { status }))
      ).map((error) => error.property);
    assert.deepEqual(await problems("cancelled"), []);
    assert.deepEqual(await problems("gone"), ["status"]);
  });

  it("sorts by status with the unsuccessful ones, not where it was left", () => {
    const delivering = item({
      id: "out",
      business_status: { ...stale, code: "out_for_delivery" },
    });
    assert.deepEqual(ids(sortItems([gone, delivering], "status", "asc")), [
      "out",
      "gone",
    ]);
  });

  it("an unsuccessful close keeps its own words, canceled by that close", () => {
    const closed = item({
      id: "c",
      status: "canceled",
      business_status: { ...stale, code: "closed_unsuccessfully" },
    });
    assert.equal(closed.cancelled, undefined);
    assert.equal(closed.status.label, "Sikertelenül lezárt rendelés");
  });
});

/*
  A LEADÁSKOR MENŐ LEVÉL (kártya fbc6ccc7). MI PIROSÍT: a hetven perc előtt szól, amikor a levél még úton lehet; a kiment vagy a teszt bolt
  gyűjtőjében álló levélről is szól; az elbukottról, a küldés alatt ragadtról vagy a nyomtalanról nem; a sikertelenül lezárt rendelésnél is
  szól; a leadás sora nélküli (ismeretlen) történetből állít valamit.
*/
describe("the letter sent at placing has not gone out", () => {
  const now = new Date("2026-12-30T12:00:00.000Z");
  const unsent = (
    letter: string | null,
    over: Partial<Parameters<typeof placementLetterUnsent>[0]> = {},
  ) =>
    placementLetterUnsent(
      {
        code: "confirmed",
        createdAt: "2026-12-30T10:50:00.000Z",
        cancelled: false,
        withoutOwnLetter: false,
        history: [
          {
            from_status: null,
            notification: letter === null ? null : { status: letter },
          },
          {
            from_status: "pending_processing",
            notification: { status: "sent" },
          },
        ],
        ...over,
      },
      now,
    );

  it("is said seventy minutes after the placing, by that row's own letter", () => {
    assert.deepEqual(
      [null, "failed", "pending", "sent", "collected"].map((letter) =>
        unsent(letter),
      ),
      [true, true, true, false, false],
    );
    assert.equal(
      unsent(null, { createdAt: "2026-12-30T10:50:00.001Z" }),
      false,
    );
  });

  it("stands until the order is called off, also after the parcel went", () => {
    for (const code of ["pending_processing", "out_for_delivery", "closed"])
      assert.equal(unsent(null, { code }), true, code);
    assert.equal(unsent(null, { code: "closed_unsuccessfully" }), false);
    assert.equal(unsent(null, { code: null }), false);
    assert.equal(unsent(null, { cancelled: true }), false);
    assert.equal(unsent(null, { withoutOwnLetter: true }), false);
    assert.equal(unsent(null, { history: [] }), false);
  });
});
