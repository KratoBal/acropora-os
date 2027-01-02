import assert from "node:assert/strict";
import { ServiceUnavailableException } from "@nestjs/common";
import { describe, it } from "node:test";

import type {
  AuthenticatedUser,
  BillingDocumentDetail,
  WebshopOrderDetail,
  WebshopOrderTaxCheck,
} from "@acropora/types";

import type { BillingDocumentIssueService } from "../../billing/billing-document-issue.service.js";
import type { BillingDocumentsService } from "../../billing/billing-documents.service.js";
import type { CustomersRepository } from "../../customers/customers.repository.js";
import type {
  MedusaOrderBusinessStatus,
  MedusaOrderDetailRow,
} from "../../integrations/medusa/medusa-admin.client.js";
import type {
  MedusaGiftCardClient,
  MedusaGiftCardRow,
} from "../../webshop-gift-cards/webshop-gift-cards.client.js";
import { WebshopOrderInvoiceService } from "./webshop-order-invoice.service.js";
import type {
  WebshopOrderInvoiceRow,
  WebshopOrdersRepository,
} from "./webshop-orders.repository.js";
import type { WebshopOrdersService } from "./webshop-orders.service.js";

/*
  A WEBSHOP RENDELÉS SZÁMLÁJA, A MELLÉKHATÁSOKKAL. MI PIROSÍT: kikapcsolt
  kiállításnál mégis partner vagy vázlat keletkezik; a kiállított számla
  második kattintásra újra kiállítódik; a kiállítás alatti vagy elutasított
  számla mellé új készül; a vendég nem kap partnert és kötést; az azonos
  e-mailű partnerek közül a szolgáltatás választ; régi címmel álló partnerre
  kiállítunk; a meglévő vázlat helyett második készül; két egyidejű kattintás
  két partnert hoz létre.
*/
const USER = { id: "user_1" } as AuthenticatedUser;
const NOW = new Date("2026-10-05T12:00:00.000Z");

const ORDER: MedusaOrderDetailRow = {
  id: "order_38",
  display_id: 38,
  created_at: "2026-10-05T11:21:00.000Z",
  email: "emese@example.hu",
  currency_code: "huf",
  customer_id: null,
  metadata: null,
  total: 18900,
  subtotal: 18900,
  discount_total: 0,
  shipping_total: 0,
  shipping_address: null,
  billing_address: {
    first_name: "Emese",
    last_name: "Nagy",
    address_1: "Fehérvári út 24.",
    city: "Budapest",
    postal_code: "1117",
    country_code: "hu",
  },
  items: [
    {
      id: "i1",
      title: "Reef Salt Pro 20 kg",
      product_title: "Reef Salt Pro 20 kg",
      variant_title: null,
      variant_sku: "RSP-20",
      quantity: 1,
      unit_price: 18900,
      is_tax_inclusive: true,
      total: 18900,
      metadata: null,
      tax_lines: [{ rate: 27 }],
    },
  ],
  shipping_methods: [],
  payment_collections: [],
};

const SAME_BUYER = {
  name: "Nagy Emese",
  taxNumber: null as string | null,
  postalCode: "1117",
  city: "Budapest",
  line: "Fehérvári út 24.",
};

function setup(
  over: {
    mode?: "live" | "stub" | "off" | "conflict";
    invoice?: WebshopOrderInvoiceRow;
    status?: string;
    linked?: string | null;
    byEmail?: { id: string; displayName: string; linked: boolean }[];
    byTax?: {
      id: string;
      displayName: string;
      linked: boolean;
      partnerMirror?: boolean;
    }[];
    /** A rendelés (alapból a magánszemélyes ORDER). */
    orderOverride?: MedusaOrderDetailRow;
    buyer?: typeof SAME_BUYER;
    /** The issue's partner carries company data (a tax number or a company name; barracuda 75994). */
    companyData?: boolean;
    /** The partner after the silent fill of its empty fields (75969); absent: the same `buyer`. */
    buyerAfterFill?: typeof SAME_BUYER;
    /** A rendelés fizetési munkamenetének szolgáltatója (függő fizetés). */
    provider?: string;
    /** The summary's send address (card 7ba97e0d, S2); null: the partner has none. */
    buyerEmail?: string | null;
    /** The mail service throws (a closed gate, a provider error). */
    sendFails?: boolean;
    sendError?: Error;
    /** The NAV check of the order's tax number (c977aed2, P2); alapból NONE. */
    taxCheck?: WebshopOrderTaxCheck;
    /** The prepaid order's recorded transfer (d31a66a3, S1); absent: none recorded. */
    receipt?: { amount: string; advance?: boolean; receivedOn?: string };
    /** Számlázz.hu feed invoices of the order not issued by the OS (the Autokassza check). */
    foreign?: string[];
    /** The saved draft's gross (alapból 18900.00). */
    gross?: string;
    /** The order's advance invoice row (d31a66a3, S2); absent: none. */
    advanceInvoice?: WebshopOrderInvoiceRow;
    /** The order's final invoice row (S4); absent: none. */
    finalInvoice?: WebshopOrderInvoiceRow;
    /** The balance after the advance (S3); absent: none recorded. */
    balance?: { amount: string; receivedOn?: string };
    /** The advance invoice's gross (S4), alapból 4800.00. */
    advanceGross?: string;
    /** The advance invoice's and the drafts' lines (barracuda N3b), alapból one 27% line each (4800 and 18900 gross). */
    advanceLines?: { vatRatePercent: string; unitNet: string }[];
    draftLines?: { vatRatePercent: string; unitNet: string }[];
    /** Medusa's own order state (barracuda N3a). */
    orderStatus?: string;
    /** The gift card sale's advance invoice on the order's invoice id (S5); absent: none. */
    giftCardSale?: WebshopOrderInvoiceRow;
    /** The shop's gift cards by id (S5 redemption); absent: none. */
    giftCards?: Record<string, MedusaGiftCardRow>;
    /** The order the `giftCardSale` belongs to (S5 redemption); absent: any order asked. */
    giftCardSaleOrder?: string;
    /** The sale document's gross (S5), alapból 5000.00, and whether it was cancelled. */
    saleGross?: string;
    saleCancelled?: boolean;
    /** The order's storno'd invoice (card 24a40d20); absent: none. */
    cancelled?: { id: string; number: string | null; feedOnly: boolean };
    /** Its stock and reservation are not yet restored. */
    restorePending?: boolean;
  } = {},
) {
  const calls: string[] = [];
  let filled = false;
  const orders = {
    source: async () => {
      calls.push("source");
      const order = over.provider
        ? {
            ...(over.orderOverride ?? ORDER),
            payment_collections: [
              {
                payments: [],
                payment_sessions: [
                  {
                    provider_id: over.provider,
                    status: "pending_authorization",
                  },
                ],
              },
            ],
          }
        : (over.orderOverride ?? ORDER);
      return {
        order: over.orderStatus
          ? { ...order, status: over.orderStatus }
          : order,
        status: {
          status: over.status ?? "confirmed",
        } as MedusaOrderBusinessStatus,
      };
    },
    detail: async (id: string) => {
      calls.push(`detail ${id}`);
      return { id } as WebshopOrderDetail;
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
    invoices: async (ids: string[], type?: string) =>
      type === "ADVANCE_INVOICE"
        ? new Map(over.advanceInvoice ? [[ids[0]!, over.advanceInvoice]] : [])
        : type === "FINAL_INVOICE"
          ? new Map(over.finalInvoice ? [[ids[0]!, over.finalInvoice]] : [])
          : new Map(over.invoice ? [[ids[0]!, over.invoice]] : []),
    unitsBySku: async (skus: string[]) => {
      // only what the goods of the order ask for
      const known = new Map([["RSP-20", "kg"]]);
      return new Map(
        skus.flatMap((sku) =>
          known.has(sku) ? [[sku, known.get(sku)!] as const] : [],
        ),
      );
    },
    cancelledInvoices: async (ids: string[]) =>
      new Map(over.cancelled ? [[ids[0]!, over.cancelled]] : []),
    pendingInvoiceStock: async () =>
      over.restorePending ? [{ id: "inv-1", missing: "restore" }] : [],
    nextInvoiceDraftId: async (orderId: string) => `webshop-${orderId}-2`,
    // keyed by the sale's order when the test names it (S5 redemption: the redeeming order has no sale of its own)
    giftCardSaleInvoices: async (ids: string[]) =>
      new Map(
        over.giftCardSale &&
          (!over.giftCardSaleOrder || ids[0] === over.giftCardSaleOrder)
          ? [[ids[0]!, over.giftCardSale]]
          : [],
      ),
    balanceReceipts: async (ids: string[]) =>
      new Map(
        over.balance
          ? [
              [
                ids[0]!,
                {
                  source: "MANUAL",
                  receivedOn: over.balance.receivedOn ?? "2026-10-09",
                  reference: "UT-38-B",
                  amount: over.balance.amount,
                  currency: "HUF",
                  recordedBy: null,
                },
              ],
            ]
          : [],
      ),
    customerByKey: async (key: string) => {
      calls.push(`customerByKey ${key}`);
      return over.linked ?? null;
    },
    customersByEmail: async () => {
      calls.push("customersByEmail");
      return over.byEmail ?? [];
    },
    customersByTaxKey: async (key: { kind: string; value: string }) => {
      calls.push(`customersByTaxKey ${key.kind} ${key.value}`);
      return (over.byTax ?? []).map((row) => ({
        partnerMirror: false,
        ...row,
      }));
    },
    linkCustomer: async (customerId: string, key: string) => {
      calls.push(`link ${customerId} ${key}`);
      return customerId;
    },
    customerBuyer: async () =>
      filled && over.buyerAfterFill
        ? over.buyerAfterFill
        : (over.buyer ?? SAME_BUYER),
    fillCustomerBuyer: async (
      customerId: string,
      fill: {
        address?: { postalCode: string; city: string; line1: string };
        taxNumber?: string;
      },
    ) => {
      filled = true;
      calls.push(
        `fill ${customerId}${fill.address ? ` cim ${fill.address.postalCode} ${fill.address.city} ${fill.address.line1}` : ""}${fill.taxNumber ? ` adoszam ${fill.taxNumber}` : ""}`,
      );
    },
    customerHasCompanyData: async () => over.companyData ?? false,
    moveCustomerKey: async (
      key: string,
      from: string,
      to: string,
      _meta: unknown,
      tx?: unknown,
    ) => {
      calls.push(`move key ${key} ${from} -> ${to}${tx ? " in tx" : ""}`);
    },
    syncCustomerBuyer: async (
      customerId: string,
      wanted: {
        type: string;
        displayName: string;
        companyName?: string;
        taxNumber?: string;
        address: { postalCode: string; line1: string };
      },
    ) => {
      calls.push(
        `sync ${customerId} ${wanted.type} ${wanted.companyName ?? wanted.displayName} ${wanted.taxNumber ?? "-"} ${wanted.address.postalCode} ${wanted.address.line1}`,
      );
    },
    transferReceipts: async (ids: string[]) => {
      calls.push("transferReceipts");
      return new Map(
        over.receipt
          ? [
              [
                ids[0]!,
                {
                  source: "MANUAL",
                  receivedOn: over.receipt.receivedOn ?? "2026-10-03",
                  reference: "UT-38",
                  amount: over.receipt.amount,
                  currency: "HUF",
                  recordedBy: "Teszt Elek",
                  advance: over.receipt.advance ?? false,
                },
              ],
            ]
          : [],
      );
    },
    transferReceiptProforma: async () => ({
      id: "proforma_38",
      number: "D-ACR-2026-12",
      reference: "Webshop rendelés #38",
      issuedOn: new Date("2026-10-01T09:00:00.000Z"),
    }),
    foreignFeedInvoices: async (
      orderId: string,
      proforma: { number: string },
    ) => {
      calls.push(`foreignFeedInvoices ${orderId} ${proforma.number}`);
      return over.foreign ?? [];
    },
    linkInvoiceProforma: async (invoiceId: string, proformaId: string) => {
      calls.push(`link proforma ${proformaId} to ${invoiceId}`);
      return true;
    },
    setDraftDays: async (invoiceId: string, day: string) => {
      calls.push(`days ${invoiceId} ${day}`);
      return true;
    },
  } as unknown as WebshopOrdersRepository;
  const customers = {
    create: async (
      input: { displayName: string },
      _actorId: string,
      within?: (tx: unknown, customerId: string) => Promise<void>,
    ) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      calls.push(`create customer ${input.displayName}`);
      // the in-transaction step runs inside the create (barracuda 76076)
      if (within) await within("tx", "cust_new");
      return { id: "cust_new" };
    },
  } as unknown as CustomersRepository;
  const line = (l: { vatRatePercent: string; unitNet: string }) => ({
    kind: "ITEM",
    quantity: "1",
    unitNet: l.unitNet,
    netAmount: l.unitNet,
    vatRatePercent: l.vatRatePercent,
  });
  const doc = (id: string) =>
    ({
      id,
      updatedAt: "2026-10-05T12:00:01.000Z",
      currency: "HUF",
      lines: (id.startsWith("adv-")
        ? (over.advanceLines ?? [{ vatRatePercent: "27", unitNet: "3779.53" }])
        : (over.draftLines ?? [{ vatRatePercent: "27", unitNet: "14881.89" }])
      ).map(line),
      totals: {
        netAmount: "14882.00",
        vatAmount: "4018.00",
        grossAmount: over.gross ?? "18900.00",
      },
    }) as BillingDocumentDetail;
  const createdLines: string[] = [];
  const createdUnits: (string | undefined)[] = [];
  /** The created drafts' payment methods (the pay-at-store pick, 2026-12-17). */
  const methods: string[] = [];
  const drafts: {
    fulfillmentDate: string;
    dueDate: string;
    documentType?: string;
  }[] = [];
  const documents = {
    advanceFromProforma: async (proformaId: string) => {
      calls.push(`advance from ${proformaId}`);
      return { ...doc("advance-proforma_38"), status: "DRAFT" };
    },
    create: async (input: {
      id: string;
      customerId: string;
      sourceId: string;
      paymentMethod?: string;
      fulfillmentDate: string;
      dueDate: string;
      documentType: string;
      lines?: { description: string }[];
    }) => {
      calls.push(
        `create draft ${input.id} for ${input.customerId} from ${input.sourceId}`,
      );
      createdLines.push(...(input.lines ?? []).map((row) => row.description));
      createdUnits.push(
        ...(input.lines ?? []).map((row) => (row as { unit?: string }).unit),
      );
      methods.push(input.paymentMethod ?? "");
      drafts.push({
        fulfillmentDate: input.fulfillmentDate,
        dueDate: input.dueDate,
        // only a gift card sale's type is recorded (S5): every other draft is an invoice, and the old expectations stay as they were
        ...(input.documentType === "INVOICE"
          ? {}
          : { documentType: input.documentType }),
      });
      return doc(input.id);
    },
    // the advance invoice (S4) has its own gross; every other document the draft's
    detail: async (id: string) =>
      id === over.giftCardSale?.id && over.giftCardSaleOrder
        ? {
            ...doc(id),
            totals: {
              ...doc(id).totals,
              grossAmount: over.saleGross ?? "5000.00",
            },
            cancellation: over.saleCancelled ? { number: "S-1" } : null,
          }
        : id.startsWith("adv-")
          ? {
              ...doc(id),
              customer: { id: "cust_adv" },
              totals: {
                ...doc(id).totals,
                grossAmount: over.advanceGross ?? "4800.00",
              },
            }
          : doc(id),
    finalFromAdvance: async (
      advanceId: string,
      _user: unknown,
      options: { lines?: unknown[] },
    ) => {
      calls.push(
        `final from ${advanceId} with ${options.lines?.length ?? "its own"} lines`,
      );
      return { ...doc(`final-${advanceId}`), status: "DRAFT" };
    },
    update: async (id: string, input: { expectedUpdatedAt: string }) => {
      calls.push(`update draft ${id} at ${input.expectedUpdatedAt}`);
      return doc(id);
    },
  } as unknown as BillingDocumentsService;
  const confirmations: unknown[] = [];
  const sent: unknown[] = [];
  const issuing = {
    issueMode: () => over.mode ?? "stub",
    issue: async (
      id: string,
      expected: string,
      _user: unknown,
      confirmation?: unknown,
    ) => {
      calls.push(`issue ${id} ${expected}`);
      confirmations.push(confirmation);
    },
    summary: async (id: string) => {
      calls.push(`summary ${id}`);
      return {
        buyerName: "Nagy Emese",
        buyerEmail:
          over.buyerEmail === undefined ? "emese@example.hu" : over.buyerEmail,
        issueDate: "2026-10-05",
        fulfillmentDate: "2026-10-05",
        dueDate: "2026-10-13",
        fingerprint: "f".repeat(64),
      };
    },
  } as unknown as BillingDocumentIssueService;
  const email = {
    send: async (id: string, input: unknown) => {
      calls.push(`send ${id}`);
      if (over.sendError) throw over.sendError;
      if (over.sendFails)
        throw new Error("A levelezés ezen a szerveren ki van kapcsolva.");
      sent.push(input);
    },
  };
  const emailDrafts = {
    templateDraft: async (_language: string, text = "MANUAL") => ({
      subject: `${text} {{document_number}}`,
      body: "Csatolva.",
      bodyHtml: null,
    }),
  };
  return {
    calls,
    confirmations,
    sent,
    drafts,
    createdLines,
    createdUnits,
    methods,
    service: new WebshopOrderInvoiceService(
      orders,
      repository,
      customers,
      documents,
      issuing,
      email as never,
      emailDrafts as never,
      {
        check: async () => {
          return (
            over.taxCheck ?? {
              state: "NONE",
              taxNumber: null,
              navName: null,
              nameMatches: null,
            }
          );
        },
      } as never,
      // the shop's gift cards behind a redemption (S5), by id; an unknown id fails as the shop's 404 would
      // only `get` is asked for a redemption; the rest of the client is the gift card page's
      async () =>
        ({
          get: async (id: string) => {
            calls.push(`card ${id}`);
            const card = over.giftCards?.[id];
            if (!card) throw new Error(`no gift card ${id}`);
            return { ...card, transactions: [] };
          },
        }) as unknown as MedusaGiftCardClient,
    ),
  };
}

/**
 * A NAV-ELLENŐRZÉS A SZÁMLA ELŐTT (kártya c977aed2, P2). MI PIROSÍT: ha a NAV által ismeretlen vagy hibás alakú adószámra számla
 * indul; ha emiatt előbb már OS-partner vagy vázlat jött létre; ha a NAV kiesése megállítja a számlát.
 */
describe("WebshopOrderInvoiceService: the tax number check", () => {
  const check = (
    state: WebshopOrderTaxCheck["state"],
    taxNumber: string | null = "12345678-2-41",
  ): WebshopOrderTaxCheck => ({
    state,
    taxNumber,
    navName: null,
    nameMatches: null,
  });

  for (const state of ["INVALID", "MALFORMED"] as const)
    it(`${state}: 409 that names the number, before any partner or draft is created`, async () => {
      const { calls, service } = setup({ taxCheck: check(state) });
      await assert.rejects(
        service.issue("order_38", USER, NOW),
        (error: unknown) => {
          assert.equal((error as { status: number }).status, 409);
          assert.match((error as Error).message, /12345678-2-41/);
          return true;
        },
      );
      assert.deepEqual(calls, ["source"]);
    });

  it("the summary window asks the same question, and stops the same way", async () => {
    const { calls, service } = setup({ taxCheck: check("INVALID") });
    await assert.rejects(service.invoiceSummary("order_38", USER, NOW), {
      status: 409,
    });
    assert.deepEqual(calls, ["source"]);
  });

  for (const state of ["VALID", "UNAVAILABLE", "NONE"] as const)
    it(`${state}: the invoice goes on (NAV being down does not stop an invoice)`, async () => {
      const { calls, service } = setup({ taxCheck: check(state) });
      await service.issue("order_38", USER, NOW);
      assert.ok(calls.some((call) => call.startsWith("issue ")));
    });
});

describe("WebshopOrderInvoiceService", () => {
  it("a canceled order gets no invoice: no partner, no draft", async () => {
    const { calls, service } = setup({ orderStatus: "canceled" });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      status: 409,
      message: /le van mondva a webshopban/,
    });
    assert.deepEqual(calls, ["source"]);
  });

  it("a guest gets a partner and a link, then one draft and one issue", async () => {
    const { calls, service } = setup();
    await service.issue("order_38", USER, NOW);
    assert.deepEqual(calls, [
      "source",
      "customerByKey guest:emese@example.hu",
      "customersByEmail",
      "create customer Nagy Emese",
      "link cust_new guest:emese@example.hu",
      "create draft webshop-order_38 for cust_new from order_38",
      "issue webshop-order_38 2026-10-05T12:00:01.000Z",
      "detail order_38",
    ]);
  });

  it("the draft's goods lines say their OS unit, with the stock switch off", async () => {
    const { service, createdUnits } = setup();
    await service.issue("order_38", USER, NOW);
    assert.deepEqual(createdUnits, ["kg"]);
  });

  it("with issuing off or contradictory, nothing is created", async () => {
    for (const mode of ["off", "conflict"] as const) {
      const { calls, service } = setup({ mode });
      await assert.rejects(service.issue("order_38", USER, NOW), {
        status: 409,
      });
      assert.deepEqual(calls, []);
    }
  });

  it("an issued invoice is returned, not issued again; issuing or failed stops", async () => {
    const issued = setup({
      invoice: { id: "webshop-order_38", status: "ISSUED", number: "E-1" },
    });
    await issued.service.issue("order_38", USER, NOW);
    assert.deepEqual(issued.calls, ["detail order_38"]);

    for (const status of ["ISSUING", "ISSUE_FAILED"] as const) {
      const { calls, service } = setup({
        invoice: { id: "webshop-order_38", status, number: null },
      });
      await assert.rejects(service.issue("order_38", USER, NOW), {
        status: 409,
      });
      assert.deepEqual(calls, []);
    }
  });

  const CANCELLED = {
    id: "webshop-order_38",
    number: "E-1",
    feedOnly: false,
  };

  it("a storno'd invoice is followed by a new one, on the next id", async () => {
    const { calls, service } = setup({
      cancelled: CANCELLED,
      linked: "cust_7",
    });
    await service.issue("order_38", USER, NOW);
    assert.deepEqual(
      calls.filter((call) => /^(create draft|issue)/.test(call)),
      [
        "create draft webshop-order_38-2 for cust_7 from order_38",
        "issue webshop-order_38-2 2026-10-05T12:00:01.000Z",
      ],
    );
  });

  it("no new invoice while the storno'd one's stock is not restored, only with the switch on", async () => {
    const owed = () =>
      setup({ cancelled: CANCELLED, restorePending: true, linked: "cust_7" });
    process.env["WEBSHOP_STOCK_SETTLE"] = "on";
    process.env["WEBSHOP_STOCK_SETTLE_SINCE"] = "2026-01-01T00:00:00Z";
    try {
      const { calls, service } = owed();
      await assert.rejects(service.issue("order_38", USER, NOW), {
        status: 409,
        message: /nincs visszaállítva/,
      });
      assert.deepEqual(calls, []);
    } finally {
      delete process.env["WEBSHOP_STOCK_SETTLE"];
      delete process.env["WEBSHOP_STOCK_SETTLE_SINCE"];
    }
    const off = owed();
    await off.service.issue("order_38", USER, NOW);
    assert.ok(off.calls.some((call) => call.startsWith("create draft")));
  });

  it("an earlier draft is refreshed from the order and issued, not doubled", async () => {
    const { calls, service } = setup({
      invoice: { id: "webshop-order_38", status: "DRAFT", number: null },
      linked: "cust_7",
    });
    await service.issue("order_38", USER, NOW);
    assert.deepEqual(calls.slice(2), [
      "update draft webshop-order_38 at 2026-10-05T12:00:01.000Z",
      "issue webshop-order_38 2026-10-05T12:00:01.000Z",
      "detail order_38",
    ]);
  });

  /*
    ELŐRE UTALÁSNÁL AZ OS ÁLLÍTJA KI, A BEÉRKEZÉS UTÁN (d31a66a3, S1; az Autokassza ki van kapcsolva). MI PIROSÍT: beérkezés
    nélkül, előleg-beérkezésre vagy egy már meglévő, nem OS-es Számlázz.hu-számla mellé kiállít, vagy közben partnert hoz
    létre; a kifizetett számla nem a beérkezés napjával, nem a díjbekérőre hivatkozva, vagy más összeggel megy ki.
  */
  const TRANSFER = "pp_acropora_transfer";

  it("a prepaid order without a recorded transfer gets no invoice, and no partner", async () => {
    const { calls, service } = setup({ provider: TRANSFER });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      status: 409,
      message: /beérkezése után állítható ki/,
    });
    assert.deepEqual(calls, ["source", "transferReceipts"]);
  });

  // MI PIROSÍT: a teljesen fedezett (0 Ft) előre utalásos rendelés számlája utalásra vár (kártya 50df4bfe)
  it("a prepaid order with nothing left to pay does not wait for a transfer", async () => {
    const { calls, service } = setup({
      provider: TRANSFER,
      orderOverride: {
        ...ORDER,
        total: 0,
        discount_total: 26390,
        items: ORDER.items.map((item) => ({ ...item, total: 0 })),
        shipping_methods: [],
      },
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(
      calls.some((call) => call.startsWith("issue webshop-order_38")),
      calls.join(),
    );
  });

  it("an advance transfer is not invoiced as the whole order", async () => {
    const { calls, service } = setup({
      provider: TRANSFER,
      receipt: { amount: "5670.0000", advance: true },
    });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      status: 409,
      message: /előleg érkezett/,
    });
    assert.deepEqual(calls, ["source", "transferReceipts"]);
  });

  it("a Számlázz.hu invoice the OS did not issue stops it, by its number", async () => {
    const { calls, service } = setup({
      provider: TRANSFER,
      receipt: { amount: "18900.0000" },
      foreign: ["E-ACR-2026-77"],
    });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      status: 409,
      message: /E-ACR-2026-77/,
    });
    assert.deepEqual(calls, [
      "source",
      "transferReceipts",
      "foreignFeedInvoices order_38 D-ACR-2026-12",
    ]);
  });

  it("a paid transfer is invoiced on its day, settling the proforma", async () => {
    const { calls, drafts, service } = setup({
      provider: TRANSFER,
      receipt: { amount: "18900.0000", receivedOn: "2026-10-03" },
    });
    await service.issue("order_38", USER, NOW);
    assert.deepEqual(drafts, [
      { fulfillmentDate: "2026-10-03", dueDate: "2026-10-03" },
    ]);
    assert.deepEqual(calls.slice(-4), [
      "create draft webshop-order_38 for cust_new from order_38",
      "link proforma proforma_38 to webshop-order_38",
      "issue webshop-order_38 2026-10-05T12:00:01.000Z",
      "detail order_38",
    ]);
  });

  /*
    AZ ELŐLEGSZÁMLA AZ ELŐLEG BEÉRKEZÉSEKOR (d31a66a3, S2). MI PIROSÍT: beérkezés nélkül, egy TELJES utalásra vagy egy idegen
    Számlázz.hu-számla mellett előlegszámla készül; az előlegszámla nem az előleg-díjbekérőből, nem a beérkezés napjával, vagy más
    összeggel megy ki; a visszaigazolatlan rendelés előlege nem számlázható; egy kiállított előlegszámla mellé új készül.
  */
  it("an advance invoice needs the advance in, and no partner is made before", async () => {
    const none = setup({ provider: TRANSFER });
    await assert.rejects(none.service.issueAdvance("order_38", USER, NOW), {
      status: 409,
      message: /előleg beérkezése után/,
    });
    assert.deepEqual(none.calls, ["source", "transferReceipts"]);
    const whole = setup({
      provider: TRANSFER,
      receipt: { amount: "18900.0000" },
    });
    await assert.rejects(whole.service.issueAdvance("order_38", USER, NOW), {
      status: 409,
      message: /teljes összeg érkezett/,
    });
  });

  // kártya cc4a8ccb. MI PIROSÍT: lemondott rendelésre előlegszámla készül (a gomb eltűnt, a szerver nem nézte)
  it("no advance invoice for a canceled order", async () => {
    const { calls, service } = setup({
      provider: TRANSFER,
      orderStatus: "canceled",
      receipt: {
        amount: "18900.0000",
        advance: true,
        receivedOn: "2026-10-03",
      },
    });
    await assert.rejects(service.issueAdvance("order_38", USER, NOW), {
      status: 409,
      message: /le van mondva a webshopban: előlegszámla nem állítható ki/,
    });
    assert.ok(!calls.some((c) => c.startsWith("issue")), calls.join(" | "));
  });

  it("the advance is invoiced from its proforma, on its day, also before the order is confirmed", async () => {
    const { calls, service } = setup({
      provider: TRANSFER,
      status: "pending_processing",
      receipt: {
        amount: "18900.0000",
        advance: true,
        receivedOn: "2026-10-03",
      },
    });
    await service.issueAdvance("order_38", USER, NOW);
    assert.deepEqual(calls.slice(-5), [
      "foreignFeedInvoices order_38 D-ACR-2026-12",
      "advance from proforma_38",
      "days advance-proforma_38 2026-10-03",
      "issue advance-proforma_38 2026-10-05T12:00:01.000Z",
      "detail order_38",
    ]);
  });

  it("an advance invoice whose gross is not the advance, or beside a foreign one, is not issued", async () => {
    const off = setup({
      provider: TRANSFER,
      receipt: { amount: "5670.0000", advance: true },
    });
    await assert.rejects(off.service.issueAdvance("order_38", USER, NOW), {
      status: 409,
      message: /Az előlegszámla bruttója .* nem egyezik/,
    });
    assert.ok(!off.calls.some((call) => call.startsWith("issue ")));
    const foreign = setup({
      provider: TRANSFER,
      receipt: { amount: "18900.0000", advance: true },
      foreign: ["E-ACR-2026-78"],
    });
    await assert.rejects(foreign.service.issueAdvance("order_38", USER, NOW), {
      status: 409,
      message: /E-ACR-2026-78/,
    });
    assert.ok(!foreign.calls.some((call) => call.startsWith("advance from")));
  });

  it("an issued advance invoice is answered, not issued again", async () => {
    const { calls, service } = setup({
      provider: TRANSFER,
      receipt: { amount: "18900.0000", advance: true },
      advanceInvoice: {
        id: "advance-proforma_38",
        status: "ISSUED",
        number: "E-ACR-2026-80",
      },
    });
    await service.issueAdvance("order_38", USER, NOW);
    assert.deepEqual(calls, ["detail order_38"]);
  });

  it("a draft whose gross is not the transfer is not issued", async () => {
    const { calls, service } = setup({
      provider: TRANSFER,
      receipt: { amount: "18900.0000" },
      gross: "19350.00",
    });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      status: 409,
      message: /nem egyezik a beérkezett utalással \(18900 HUF\)/,
    });
    assert.ok(!calls.some((call) => call.startsWith("issue ")));
  });

  it("an unconfirmed order is refused before any partner is made", async () => {
    const { calls, service } = setup({ status: "pending_processing" });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      message: /visszaigazolás után/,
    });
    assert.deepEqual(calls, ["source"]);
  });

  it("one partner with the e-mail is linked; several are not chosen between", async () => {
    const one = setup({
      byEmail: [{ id: "cust_3", displayName: "Nagy Emese", linked: false }],
    });
    await one.service.issue("order_38", USER, NOW);
    assert.ok(one.calls.includes("link cust_3 guest:emese@example.hu"));
    assert.ok(!one.calls.some((call) => call.startsWith("create customer")));

    const several = setup({
      byEmail: [
        { id: "cust_3", displayName: "Nagy Emese", linked: false },
        { id: "cust_4", displayName: "Nagy E.", linked: true },
      ],
    });
    await assert.rejects(several.service.issue("order_38", USER, NOW), {
      message: /több partner.*Nagy Emese, Nagy E\./,
    });
    assert.ok(!several.calls.some((call) => call.startsWith("create")));
  });

  it("a partner with another address is not invoiced to", async () => {
    const { calls, service } = setup({
      linked: "cust_7",
      buyer: { ...SAME_BUYER, line: "Bartók Béla út 1." },
    });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      status: 409,
      message: /eltérnek/,
    });
    assert.ok(!calls.some((call) => call.includes("draft")));
  });

  /*
    A CÉGET AZ ADÓSZÁM AZONOSÍTJA, NEM AZ E-MAIL (kártya c499739d, Balázs 2026-11-11 10:54 UTC). MI PIROSÍT: egy céges rendelés más
    e-mail címmel új vevő-sort hoz létre a meglévő helyett; az adószámos rendelésnél az e-mail dönt; több azonos adószámú vevőnél a
    szolgáltatás választ; nincs adószám-találat, mégis az e-mail alapján köt; a magánszemély nem az adószám útján megy.
  */
  const COMPANY_ORDER = (taxId: string): MedusaOrderDetailRow => ({
    ...ORDER,
    email: "rendeles.kiss.anna@example.hu",
    billing_address: {
      ...ORDER.billing_address!,
      company: "Fővárosi Állat- és Növénykert",
      metadata: { tax_id: taxId },
    },
  });

  /*
    AZ ÜRES PARTNER-MEZŐ HIÁNYZÓ ADAT, NEM ELTÉRÉS (Balázs 2026-12-17, acrobot 75969-75971; a teszt #210-es rendelése: a kulcs egy cím
    nélküli "Acropora Kft." partnerhez kötötte). MI PIROSÍT: az üres cím vagy adószám eltérésként tiltja a kiállítást; a kitöltés egy
    meglévő, más értéket felülír; egy céges rendelés a kulcs szerinti MAGÁN-partnerre megy, ha annak más (vagy nincs) adószáma; a
    "Partner frissítése" nem a rendelés adatait írja a kiállítás partnerére.
  */
  it("a partner without an address and tax number: both filled from the order, the invoice goes on", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      linked: "cust_acropora",
      byTax: [
        {
          id: "cust_acropora",
          displayName: "Fővárosi Állat- és Növénykert",
          linked: true,
        },
      ],
      buyer: {
        name: "Fővárosi Állat- és Növénykert",
        taxNumber: null,
        postalCode: null,
        city: null,
        line: null,
      } as never,
      buyerAfterFill: {
        ...SAME_BUYER,
        name: "Fővárosi Állat- és Növénykert",
        taxNumber: "15509246-2-41",
      },
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(
      calls.includes(
        "fill cust_acropora cim 1117 Budapest Fehérvári út 24. adoszam 15509246-2-41",
      ),
      calls.join(" | "),
    );
    assert.ok(
      calls.some(
        (c) => c.startsWith("create draft") && c.includes("for cust_acropora"),
      ),
    );
  });

  it("a partner with an OTHER address: nothing overwritten, the mismatch stays (409)", async () => {
    const { calls, service } = setup({
      buyer: {
        ...SAME_BUYER,
        postalCode: "1106",
        city: "Budapest",
        line: "Pesti Gábor utca 35",
      },
    });
    await assert.rejects(service.invoiceSummary("order_38", USER, NOW), {
      status: 409,
      message: /Az OS-partner adatai eltérnek a rendelés számlázási adataitól/,
    });
    assert.equal(
      calls.some((c) => c.startsWith("fill")),
      false,
    );
  });

  it("a company order whose key holds a partner with another tax number: the tax number decides, the key is not relinked", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      linked: "cust_privat",
      byTax: [
        {
          id: "cust_fank",
          displayName: "Fővárosi Állat- és Növénykert",
          linked: false,
        },
      ],
      buyer: {
        ...SAME_BUYER,
        name: "Fővárosi Állat- és Növénykert",
        taxNumber: "15509246-2-41",
      },
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(
      calls.some(
        (c) => c.startsWith("create draft") && c.includes("for cust_fank"),
      ),
      calls.join(" | "),
    );
    assert.equal(
      calls.some((c) => c.startsWith("link ")),
      false,
    );
  });

  it("Partner frissítése a rendelés adataival: the issue's partner takes the order's name, tax number and billing address", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      linked: "cust_fank",
      byTax: [{ id: "cust_fank", displayName: "Régi név", linked: true }],
    });
    assert.deepEqual(await service.syncBuyer("order_38", USER), {
      customerId: "cust_fank",
    });
    assert.ok(
      calls.includes(
        "sync cust_fank COMPANY Fővárosi Állat- és Növénykert 15509246-2-41 1117 Fehérvári út 24.",
      ),
      calls.join(" | "),
    );
  });

  /*
    MAGÁNSZEMÉLY RENDELÉSE CÉGADATOS PARTNEREN (barracuda 75994). MI PIROSÍT: ha a gomb a céges partnert írja át (a cég adószáma
    elveszne, és a cégnév miatt a név-eltérés meg is maradna); ha az új partner nem jön létre, vagy a rendelés kulcsa nem kerül rá.
  */
  it("Partner frissítése on a person's order whose partner is a company: a person partner of its own, the key moves, the company stays", async () => {
    const { calls, service } = setup({
      byEmail: [
        { id: "cust_ceg", displayName: "Valódi Cég Kft.", linked: true },
      ],
      companyData: true,
    });
    assert.deepEqual(await service.syncBuyer("order_38", USER), {
      customerId: "cust_new",
    });
    assert.ok(
      calls.some((c) => c.startsWith("create customer ")),
      calls.join(" | "),
    );
    assert.ok(
      // inside the new partner's transaction (barracuda 76076): a failed move leaves no key-less partner
      calls.includes(
        "move key guest:emese@example.hu cust_ceg -> cust_new in tx",
      ),
      calls.join(" | "),
    );
    assert.equal(
      calls.some((c) => c.startsWith("sync ")),
      false,
    );
  });

  it("Partner frissítése on a person's order whose partner is a person: the partner itself is updated, no new one", async () => {
    const { calls, service } = setup({
      byEmail: [{ id: "cust_emese", displayName: "Régi Emese", linked: true }],
    });
    assert.deepEqual(await service.syncBuyer("order_38", USER), {
      customerId: "cust_emese",
    });
    assert.ok(
      calls.some((c) => c.startsWith("sync cust_emese PERSON ")),
      calls.join(" | "),
    );
    assert.equal(
      calls.some(
        (c) => c.startsWith("create customer ") || c.startsWith("move key "),
      ),
      false,
    );
  });

  it("an Állatkert-shaped order: a different e-mail, the SAME tax number: the existing customer row, no new one", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      byTax: [
        {
          id: "cust_fank",
          displayName: "Fővárosi Állat- és Növénykert",
          linked: false,
        },
      ],
      buyer: {
        ...SAME_BUYER,
        name: "Fővárosi Állat- és Növénykert",
        taxNumber: "15509246-2-41",
      },
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(calls.includes("customersByTaxKey HU 15509246"));
    assert.ok(
      calls.includes("link cust_fank guest:rendeles.kiss.anna@example.hu"),
    );
    assert.ok(
      calls.some(
        (c) => c.startsWith("create draft") && c.includes("for cust_fank"),
      ),
    );
    assert.equal(
      calls.some((c) => c.startsWith("create customer")),
      false,
      "no new customer",
    );
    assert.equal(
      calls.includes("customersByEmail"),
      false,
      "the e-mail does not decide when there is a tax number",
    );
  });

  it("the Hungarian key is the first eight digits: any stored shape of the same company is one key", async () => {
    for (const taxId of [
      "15509246-2-41",
      "15509246241",
      "HU15509246",
      "hu 15509246-2-41",
    ]) {
      const { calls, service } = setup({
        orderOverride: COMPANY_ORDER(taxId),
        byTax: [{ id: "cust_fank", displayName: "FANK", linked: true }],
        buyer: {
          ...SAME_BUYER,
          name: "Fővárosi Állat- és Növénykert",
          taxNumber: taxId,
        },
      });
      await service.issue("order_38", USER, NOW);
      assert.ok(calls.includes("customersByTaxKey HU 15509246"), taxId);
    }
  });

  it("a community tax number is its own kind of key, with the country code (never the Hungarian eight digits)", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("DE 123 456 789"),
      byTax: [{ id: "cust_de", displayName: "Aquaristik GmbH", linked: true }],
      buyer: {
        ...SAME_BUYER,
        name: "Fővárosi Állat- és Növénykert",
        taxNumber: "DE 123 456 789",
      },
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(calls.includes("customersByTaxKey EU DE123456789"));
    assert.equal(
      calls.some((c) => c.includes("customersByTaxKey HU")),
      false,
    );
  });

  it("several customers on the same tax key: NO invoice, the reason names them, nothing is created or linked", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      byTax: [
        { id: "cust_a", displayName: "FANK régi sor", linked: false },
        { id: "cust_b", displayName: "FANK másik régi sor", linked: true },
      ],
    });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      status: 409,
      message: /ezzel az adószámmal.*FANK régi sor, FANK másik régi sor/s,
    });
    assert.equal(
      calls.some((c) => c.startsWith("create") || c.startsWith("link")),
      false,
    );
  });

  it("THE MOTIVATING CASE: the old customer row and the partner's mirror on the same key: the MIRROR is the customer (the invoice's right buyer), no 409", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      byTax: [
        { id: "cust_old", displayName: "FANK régi vevő-sor", linked: false },
        {
          id: "cust_mirror",
          displayName: "FANK partner tükör",
          linked: false,
          partnerMirror: true,
        },
      ],
      buyer: {
        ...SAME_BUYER,
        name: "Fővárosi Állat- és Növénykert",
        taxNumber: "15509246-2-41",
      },
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(
      calls.includes("link cust_mirror guest:rendeles.kiss.anna@example.hu"),
    );
    assert.ok(
      calls.some(
        (c) => c.startsWith("create draft") && c.includes("for cust_mirror"),
      ),
    );
    assert.equal(
      calls.some((c) => c.includes("cust_old")),
      false,
    );
    assert.equal(
      calls.some((c) => c.startsWith("create customer")),
      false,
    );
  });

  it("the old row of a DELETED partner is no mirror (the repository says so): next to a plain old row it makes two plain rows, and the invoice is refused", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      byTax: [
        { id: "cust_old", displayName: "FANK régi vevő-sor", linked: false },
        {
          id: "cust_deleted",
          displayName: "FANK megszűnt partner sora",
          linked: false,
          partnerMirror: false,
        },
      ],
    });
    await assert.rejects(service.issue("order_38", USER, NOW), {
      status: 409,
      message: /ezzel az adószámmal/,
    });
    assert.equal(
      calls.some((c) => c.startsWith("create") || c.startsWith("link")),
      false,
    );
  });

  it("the mirror rule needs EXACTLY ONE mirror: two mirrors, or several rows and no mirror, are still refused", async () => {
    for (const rows of [
      [
        {
          id: "m1",
          displayName: "FANK tükör 1",
          linked: false,
          partnerMirror: true,
        },
        {
          id: "m2",
          displayName: "FANK tükör 2",
          linked: false,
          partnerMirror: true,
        },
      ],
      [
        { id: "a", displayName: "FANK régi A", linked: false },
        { id: "b", displayName: "FANK régi B", linked: false },
      ],
      [
        {
          id: "m1",
          displayName: "FANK tükör",
          linked: false,
          partnerMirror: true,
        },
        {
          id: "m2",
          displayName: "FANK tükör 2",
          linked: false,
          partnerMirror: true,
        },
        { id: "old", displayName: "FANK régi", linked: false },
      ],
    ]) {
      const { calls, service } = setup({
        orderOverride: COMPANY_ORDER("15509246-2-41"),
        byTax: rows,
      });
      await assert.rejects(service.issue("order_38", USER, NOW), {
        status: 409,
        message: /ezzel az adószámmal/,
      });
      assert.equal(
        calls.some((c) => c.startsWith("create") || c.startsWith("link")),
        false,
      );
    }
  });

  it("an order WITH a tax number and no match makes a new customer: the e-mail is not asked, even if it matches somebody", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      byTax: [],
      byEmail: [
        { id: "cust_somebody", displayName: "Valaki Más", linked: false },
      ],
      buyer: {
        ...SAME_BUYER,
        name: "Fővárosi Állat- és Növénykert",
        taxNumber: "15509246-2-41",
      },
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(calls.some((c) => c.startsWith("create customer")));
    assert.equal(calls.includes("customersByEmail"), false);
  });

  it("an order WITHOUT a tax number (a private person) goes by e-mail as before, and never asks the tax lookup", async () => {
    const { calls, service } = setup({
      byEmail: [{ id: "cust_emese", displayName: "Nagy Emese", linked: false }],
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(calls.includes("customersByEmail"));
    assert.equal(
      calls.some((c) => c.startsWith("customersByTaxKey")),
      false,
    );
    assert.ok(calls.includes("link cust_emese guest:emese@example.hu"));
  });

  // narrowed on 2026-12-17 (75970, 1b): the linked key wins when its partner has the order's tax number; no e-mail lookup, no new
  // partner, no relink. Before, it won over everything, also with another (or no) tax number.
  it("an already linked order key wins when its partner carries the order's tax number: no e-mail lookup, no new partner", async () => {
    const { calls, service } = setup({
      orderOverride: COMPANY_ORDER("15509246-2-41"),
      linked: "cust_7",
      byTax: [
        {
          id: "cust_7",
          displayName: "Fővárosi Állat- és Növénykert",
          linked: true,
        },
      ],
      buyer: {
        ...SAME_BUYER,
        name: "Fővárosi Állat- és Növénykert",
        taxNumber: "15509246-2-41",
      },
    });
    await service.issue("order_38", USER, NOW);
    assert.equal(calls.includes("customersByEmail"), false);
    assert.equal(
      calls.some(
        (c) => c.startsWith("link ") || c.startsWith("create customer"),
      ),
      false,
    );
    assert.ok(
      calls.some(
        (c) => c.startsWith("create draft") && c.includes("for cust_7"),
      ),
    );
  });

  it("two clicks at once make one partner", async () => {
    let linkedKey: string | null = null;
    const { calls, service } = setup();
    const repository = (
      service as unknown as { repository: WebshopOrdersRepository }
    ).repository;
    Object.assign(repository, {
      customerByKey: async () => linkedKey,
      linkCustomer: async (id: string) => {
        linkedKey = id;
        return id;
      },
    });
    await Promise.all([
      service.issue("order_38", USER, NOW),
      service.issue("order_38", USER, NOW),
    ]);
    assert.equal(
      calls.filter((call) => call.startsWith("create customer")).length,
      1,
    );
  });
});

/**
 * THE CONFIRMATION WINDOW ON THE WEBSHOP INVOICE (card 7ba97e0d, S2; Balázs 2026-11-11 11:12-11:20). WHAT TURNS IT RED:
 * the summary is not the draft the issue makes; the confirmation does not reach the shared issuer; "Elküldöm e-mailben"
 * sends nowhere, somewhere else than the summary's address, before the issue, or without being asked; an order without
 * an address is issued anyway when sending was asked; an already issued invoice gets a new window.
 */
describe("WebshopOrderInvoiceService, the confirmation window (card 7ba97e0d)", () => {
  const CONFIRMED = {
    issueDate: "2026-10-05",
    fulfillmentDate: "2026-10-05",
    dueDate: "2026-10-13",
    fingerprint: "f".repeat(64),
  };

  /*
    A PAY-AT-STORE ORDER'S PAYMENT METHOD (Balázs, 2026-12-17 08:12:52 UTC): Készpénz by default, Bankkártya when picked in the
    window; the summary offers the two, and the issue makes its draft with the same pick. WHAT TURNS RED: the pick lost on the way
    to the draft (summary or issue); the choices not offered; a pick accepted on an order that offers none (it would change a
    card or a cash-on-delivery invoice), or a pick that is not offered.
  */
  it("a pay-at-store order: the summary offers Készpénz and Bankkártya, the pick reaches the draft in summary and issue", async () => {
    const plain = setup({ provider: "pp_system_default" });
    const summary = await plain.service.invoiceSummary("order_38", USER, NOW);
    assert.deepEqual(summary.paymentMethodChoices, ["Készpénz", "Bankkártya"]);
    assert.deepEqual(plain.methods, ["Készpénz"]);
    const picked = setup({ provider: "pp_system_default" });
    await picked.service.invoiceSummary("order_38", USER, NOW, "Bankkártya");
    await picked.service.issue("order_38", USER, NOW, {
      ...CONFIRMED,
      send: false,
      paymentMethod: "Bankkártya",
    });
    assert.deepEqual(picked.methods, ["Bankkártya", "Bankkártya"]);
  });

  it("a pick on an order that offers none, or one not offered: 400, before any partner or draft", async () => {
    for (const [provider, pick] of [
      ["pp_stripe_stripe", "Készpénz"],
      [undefined, "Bankkártya"],
      ["pp_system_default", "Átutalás"],
    ] as const) {
      const { calls, service } = setup(provider ? { provider } : {});
      await assert.rejects(
        service.invoiceSummary("order_38", USER, NOW, pick),
        { status: 400 },
        `${provider} ${pick}`,
      );
      assert.deepEqual(calls, ["source"], `${provider} ${pick}`);
    }
    const card = setup({ provider: "pp_stripe_stripe" });
    assert.equal(
      (await card.service.invoiceSummary("order_38", USER, NOW))
        .paymentMethodChoices,
      null,
    );
  });

  it("the summary is the issue's own draft, saved, and the shared summary of it, with the draft's id", async () => {
    const { calls, service } = setup();
    const summary = await service.invoiceSummary("order_38", USER, NOW);
    assert.equal(summary.documentId, "webshop-order_38");
    assert.equal(summary.buyerEmail, "emese@example.hu");
    assert.deepEqual(calls, [
      "source",
      "customerByKey guest:emese@example.hu",
      "customersByEmail",
      "create customer Nagy Emese",
      "link cust_new guest:emese@example.hu",
      "create draft webshop-order_38 for cust_new from order_38",
      "summary webshop-order_38",
    ]);
  });

  it("an issued invoice has nothing to confirm", async () => {
    const { calls, service } = setup({
      invoice: { id: "webshop-order_38", status: "ISSUED", number: "E-1" },
    });
    await assert.rejects(service.invoiceSummary("order_38", USER, NOW), {
      status: 409,
    });
    assert.deepEqual(calls, []);
  });

  it("the confirmation reaches the shared issuer; unchecked, nothing is sent", async () => {
    const { calls, confirmations, service } = setup();
    await service.issue("order_38", USER, NOW, { ...CONFIRMED, send: false });
    assert.deepEqual(confirmations, [{ ...CONFIRMED, send: false }]);
    assert.equal(
      calls.some((call) => call.startsWith("send")),
      false,
    );
  });

  it('"Elküldöm e-mailben": after the issue, to the summary\'s address, with the Levelezés template', async () => {
    // the partner's billing address, not the order's e-mail: the window showed this one
    const { calls, sent, service } = setup({
      buyerEmail: "szamlazas@nagyemese.hu",
    });
    await service.issue("order_38", USER, NOW, { ...CONFIRMED, send: true });
    const issueAt = calls.indexOf(
      "issue webshop-order_38 2026-10-05T12:00:01.000Z",
    );
    const sendAt = calls.indexOf("send webshop-order_38");
    assert.ok(issueAt >= 0 && sendAt > issueAt, calls.join(" | "));
    assert.deepEqual(
      (sent[0] as { to: string[]; mode: string; subject: string }).to,
      ["szamlazas@nagyemese.hu"],
    );
    assert.equal((sent[0] as { mode: string }).mode, "SEND");
    assert.equal(
      (sent[0] as { subject: string }).subject,
      // the invoice's own text: nothing in it is to be paid (card 71ec4c21)
      "WEBSHOP_ORDER {{document_number}}",
    );
  });

  it("sending asked with no address stops before the issue", async () => {
    const { calls, service } = setup({ buyerEmail: null });
    await assert.rejects(
      service.issue("order_38", USER, NOW, { ...CONFIRMED, send: true }),
      /nincs e-mail címe/,
    );
    assert.equal(
      calls.some((call) => call.startsWith("issue")),
      false,
    );
  });

  // barracuda on #2419: the invoice is issued before the letter; a failed send is reported, not thrown
  it("a failed send after the issue: the answer is the fresh order, the send's failure beside it", async () => {
    const { calls, service } = setup({ sendFails: true });
    const result = await service.issue("order_38", USER, NOW, {
      ...CONFIRMED,
      send: true,
    });
    assert.deepEqual(result.order, { id: "order_38" });
    assert.deepEqual(result.mail, {
      to: "emese@example.hu",
      sent: false,
      error: "A levelezés ezen a szerveren ki van kapcsolva.",
    });
    assert.ok(
      calls.includes("issue webshop-order_38 2026-10-05T12:00:01.000Z"),
    );
  });

  it("an unanswered send after the issue is marked so beside the order", async () => {
    const { service } = setup({
      sendError: new ServiceUnavailableException({
        code: "MAIL_OUTCOME_UNKNOWN",
        message: "Nem jött válasz.",
      }),
    });
    const result = await service.issue("order_38", USER, NOW, {
      ...CONFIRMED,
      send: true,
    });
    assert.deepEqual(result.mail, {
      to: "emese@example.hu",
      sent: false,
      error: "Nem jött válasz.",
      unanswered: true,
    });
  });

  it("a sent invoice says so beside the order; unasked, the mail outcome is null", async () => {
    const sent = await setup().service.issue("order_38", USER, NOW, {
      ...CONFIRMED,
      send: true,
    });
    assert.deepEqual(sent.mail, { to: "emese@example.hu", sent: true });
    const quiet = await setup().service.issue("order_38", USER, NOW, {
      ...CONFIRMED,
      send: false,
    });
    assert.equal(quiet.mail, null);
  });
});

/*
  A VÉGSZÁMLA A HÁTRALÉKRA (kártya d31a66a3, S4; acrobot 62375). MI PIROSÍT: hátralék, kiállított előlegszámla vagy előleg nélkül
  (teljes utalásnál) is készül; nem a rendelés teljes soraiból, nem a hátralék napjára, nem az előlegszámlából készül; egy fillérre
  nem egyező fizetendő mégis kiállításra kerül, vagy az üzenet nem nevezi meg a két összeget; a kiállított végszámla újra kimegy.
*/
describe("the final invoice on the balance (S4)", () => {
  // the order is 18900 gross: the advance invoice 4800, the balance 14100
  const ready = {
    receipt: { amount: "4800.0000", advance: true },
    balance: { amount: "14100.0000", receivedOn: "2026-10-09" },
    advanceInvoice: { id: "adv-1", status: "ISSUED", number: "E-1" },
    provider: "pp_acropora_transfer",
  } as const;

  it("made from the advance invoice with the whole order's lines, on the balance's day, then the window", async () => {
    const { service, calls } = setup({ ...ready });
    const summary = await service.finalSummary("order_38", USER, NOW);
    assert.equal(summary.documentId, "final-adv-1");
    assert.ok(
      // the order's own line (one item, no shipping), not the advance proforma's: invoiceDraftOf, not the default
      calls.includes("final from adv-1 with 1 lines"),
      calls.join(" | "),
    );
    assert.ok(calls.includes("days final-adv-1 2026-10-09"), calls.join(" | "));
    assert.ok(calls.includes("summary final-adv-1"));
  });

  it("needs the balance, the issued advance invoice and an advance transfer", async () => {
    for (const [over, pattern] of [
      [{ ...ready, balance: undefined }, /hátralék beérkezése után/],
      [
        { ...ready, advanceInvoice: undefined },
        /előbb állítsd ki az előlegszámlát/,
      ],
      [
        {
          ...ready,
          advanceInvoice: { id: "adv-1", status: "DRAFT", number: null },
        },
        /előbb állítsd ki az előlegszámlát/,
      ],
      [
        { ...ready, receipt: { amount: "18900.0000", advance: false } },
        /teljes összeg érkezett/,
      ],
    ] as const) {
      const { service, calls } = setup(over as never);
      await assert.rejects(
        service.finalSummary("order_38", USER, NOW),
        pattern,
      );
      assert.ok(!calls.some((call) => call.startsWith("final from")));
    }
  });

  it("a payable off the balance stops before the window, naming both amounts and the difference", async () => {
    const { service, calls } = setup({
      ...ready,
      balance: { amount: "14000.0000" },
    });
    await assert.rejects(
      service.finalSummary("order_38", USER, NOW),
      (error: Error) =>
        /fizetendője .*14100\.00 HUF/.test(error.message) &&
        /hátralék 14000\.00 HUF/.test(error.message) &&
        /eltérés 100\.00 HUF/.test(error.message),
    );
    assert.ok(!calls.some((call) => call.startsWith("summary")));
  });

  // barracuda N3a: a cancelled order gets no final invoice, whichever way it was cancelled
  it("a cancelled or unsuccessfully closed order gets no final invoice, and nothing is made", async () => {
    for (const over of [
      { orderStatus: "canceled" },
      { status: "closed_unsuccessfully" },
    ]) {
      const { service, calls } = setup({ ...ready, ...over });
      await assert.rejects(
        service.finalSummary("order_38", USER, NOW),
        /(le van mondva|sikertelenül lezárt).*végszámla nem állítható ki/,
        JSON.stringify(over),
      );
      assert.ok(!calls.some((call) => call.startsWith("final from")));
    }
  });

  // barracuda N3b: the order edited after the advance; the advance's 5% part has no 5% item left on the final invoice
  it("an advance rate the final invoice does not cover stops before the window, naming the rate and both amounts", async () => {
    const { service, calls } = setup({
      ...ready,
      // the advance: about 3000 at 27% and 1800 at 5%; the final: 18900 at 27% only
      advanceLines: [
        { vatRatePercent: "27", unitNet: "2362.20" },
        { vatRatePercent: "5", unitNet: "1714.29" },
      ],
    });
    await assert.rejects(
      service.finalSummary("order_38", USER, NOW),
      (error: Error) =>
        /előleg 5%-os része 1800\.00 HUF/.test(error.message) &&
        /5%-os tételei csak 0\.00 HUF/.test(error.message),
    );
    assert.ok(!calls.some((call) => call.startsWith("summary")));
  });

  it("an issued final invoice is answered, not issued again", async () => {
    const { service, calls } = setup({
      ...ready,
      finalInvoice: { id: "final-adv-1", status: "ISSUED", number: "V-1" },
    });
    await service.issueFinal("order_38", USER, NOW);
    assert.ok(!calls.some((call) => call.startsWith("issue ")));
    assert.ok(!calls.some((call) => call.startsWith("final from")));
  });
});

/*
  THE STOCK OF THE INVOICE (card 24a40d20). WHAT TURNS IT RED: with the switch off a line names a product (the invoice
  would take stock while the shop's reservation stays: twice); with it on the line names none, an existing final draft
  keeps its old lines, or the window says nothing about goods the invoice will not take.
*/
describe("WebshopOrderInvoiceService: the invoice's stock (WEBSHOP_STOCK_SETTLE)", () => {
  const rigged = (over: Parameters<typeof setup>[0] = {}) => {
    const rig = setup(over);
    const inner = rig.service as unknown as {
      repository: WebshopOrdersRepository;
      documents: BillingDocumentsService;
    };
    const skus: string[][] = [];
    Object.assign(inner.repository, {
      webshopStockProducts: async (wanted: string[]) => {
        skus.push(wanted);
        return new Map([["RSP-20", { productId: "p1", variantId: "v1" }]]);
      },
      webshopStockWarnings: async () => ["warned"],
    });
    const written: { productId: string | null; variantId?: string | null }[] =
      [];
    for (const name of ["create", "update"] as const) {
      const original = inner.documents[name] as (
        ...args: unknown[]
      ) => Promise<unknown>;
      Object.assign(inner.documents, {
        [name]: async (...args: unknown[]) => {
          const input = args[name === "create" ? 0 : 1] as {
            lines?: { productId: string | null; variantId?: string | null }[];
          };
          written.push(...(input.lines ?? []));
          return original.apply(inner.documents, args);
        },
      });
    }
    return { ...rig, skus, written };
  };
  const on = async (work: () => Promise<void>) => {
    process.env["WEBSHOP_STOCK_SETTLE"] = "on";
    try {
      await work();
    } finally {
      delete process.env["WEBSHOP_STOCK_SETTLE"];
    }
  };
  const ready = {
    receipt: { amount: "4800.0000", advance: true },
    balance: { amount: "14100.0000", receivedOn: "2026-10-09" },
    advanceInvoice: { id: "adv-1", status: "ISSUED", number: "E-1" },
    provider: "pp_acropora_transfer",
    finalInvoice: { id: "final-adv-1", status: "DRAFT", number: null },
  } as const;

  it("off: no line names a product, no SKU is looked up, the window says nothing", async () => {
    const { service, written, skus } = rigged();
    const summary = await service.invoiceSummary("order_38", USER, NOW);
    assert.ok(written.length > 0);
    assert.ok(written.every((line) => line.productId === null));
    assert.deepEqual(skus, []);
    assert.equal(summary.stockWarnings, undefined);
  });

  it("on: the goods line names its product and variant, and the window warns", async () => {
    await on(async () => {
      const { service, written, skus } = rigged();
      const summary = await service.invoiceSummary("order_38", USER, NOW);
      assert.deepEqual(skus, [["RSP-20"]]);
      assert.deepEqual(
        written.map((line) => [line.productId, line.variantId ?? null])[0],
        ["p1", "v1"],
      );
      assert.deepEqual(summary.stockWarnings, ["warned"]);
    });
  });

  it("on: after a storno made only on the Számlázz.hu site the window says the stock is taken again", async () => {
    await on(async () => {
      const { service } = rigged({
        cancelled: { id: "old", number: "E-7", feedOnly: true },
      } as never);
      const summary = await service.invoiceSummary("order_38", USER, NOW);
      assert.match(summary.stockWarnings?.[0] ?? "", /E-7 .*újra levonja/);
    });
  });

  it("on: an existing final draft is rewritten with the products; off: it is left as it is", async () => {
    const off = rigged({ ...ready } as never);
    await off.service.finalSummary("order_38", USER, NOW);
    assert.ok(!off.calls.some((call) => call.startsWith("update draft")));
    await on(async () => {
      const { service, calls, written } = rigged({ ...ready } as never);
      await service.finalSummary("order_38", USER, NOW);
      assert.ok(
        calls.some((call) => call.startsWith("update draft final-adv-1")),
        calls.join(" | "),
      );
      assert.equal(written[0]?.productId, "p1");
    });
  });
});

/*
  A KÁRTYA ELADÁSÁNAK BIZONYLATA (kártya fc2b3d19, S5; az A változat, acrobot 72148). MI PIROSÍT: a kártya-rendelésre rendes számla
  vázlata készül; egy kiállított eladási előlegszámla mellé új vázlat jön (a számla-lekérdezés nem látja); egy utalásos kártya-rendelés
  partnert vagy vázlatot hoz létre.
*/
describe("WebshopOrderInvoiceService: a gift card sale (S5)", () => {
  const CARD_ORDER = {
    ...ORDER,
    id: "order_175",
    display_id: 175,
    total: 5000,
    subtotal: 5000,
    items: [
      {
        id: "gc1",
        title: "Ajándékkártya",
        product_title: "Ajándékkártya",
        variant_title: null,
        variant_sku: null,
        quantity: 1,
        unit_price: 5000,
        is_tax_inclusive: true,
        total: 5000,
        metadata: { acropora_line_item_kind: "gift_card" },
        tax_lines: [{ rate: 27 }],
      },
    ],
    // the card's money is taken at its purchase (barracuda on #3489): the document is fulfilled that day
    payment_collections: [
      {
        status: "captured",
        amount: 5000,
        authorized_amount: 5000,
        captured_amount: 5000,
        refunded_amount: 0,
        payments: [
          {
            id: "pay_s",
            provider_id: "pp_stripe_stripe",
            data: null,
            captured_at: "2026-10-03T08:00:00.000Z",
          },
        ],
      },
    ],
  } as MedusaOrderDetailRow;

  it("a cancelled sale document is not followed by a second one", async () => {
    const { calls, service } = setup({
      orderOverride: CARD_ORDER as never,
      linked: "cust_7",
      cancelled: { id: "webshop-order_175", number: "E-9", feedOnly: false },
    });
    await assert.rejects(service.issue("order_175", USER, NOW), {
      status: 409,
      message: /kézzel kell rendezni/,
    });
    assert.ok(!calls.some((call) => call.startsWith("create")));
  });

  it("a card order gets one advance invoice draft on the order's invoice id, and it is issued", async () => {
    const { calls, drafts, service } = setup({ orderOverride: CARD_ORDER });
    await service.issue("order_175", USER, NOW);
    assert.deepEqual(drafts, [
      {
        fulfillmentDate: "2026-10-03",
        dueDate: "2026-10-03",
        documentType: "ADVANCE_INVOICE",
      },
    ]);
    assert.deepEqual(calls.slice(-3), [
      "create draft webshop-order_175 for cust_new from order_175",
      "issue webshop-order_175 2026-10-05T12:00:01.000Z",
      "detail order_175",
    ]);
  });

  it("an issued sale advance invoice is the order's invoice: returned, not issued again", async () => {
    const { calls, service } = setup({
      orderOverride: CARD_ORDER,
      giftCardSale: {
        id: "webshop-order_175",
        status: "ISSUED",
        number: "E-ELO-1",
      },
    });
    await service.issue("order_175", USER, NOW);
    assert.deepEqual(calls, ["detail order_175"]);
  });

  it("a card order paid by transfer is refused before any partner or draft", async () => {
    const { calls, service } = setup({
      orderOverride: CARD_ORDER,
      provider: "pp_acropora_transfer",
      receipt: { amount: "5000.0000" },
    });
    await assert.rejects(service.issue("order_175", USER, NOW), {
      status: 409,
      message: /csak bankkártyával/,
    });
    assert.ok(
      calls.every((call) => !call.startsWith("create")),
      calls.join(", "),
    );
  });
});

/*
  A KÁRTYA BEVÁLTÁSA (kártya fc2b3d19, S5 2. PR; az A változat, acrobot 72148). MI PIROSÍT: a beváltás a régi 0%-os fizetési sorral
  megy (az áru ÁFA-ja a kártyás részre újra felszámolódik); a levonás nem a kártya eladásának bizonylatát nevezi; ki nem állított vagy
  sztornózott eladás mellett mégis készül vázlat; egy OS-ből kiadott (ajándékba adott) kártya levonási sort kap.
*/
describe("WebshopOrderInvoiceService: a sold gift card's redemption (S5)", () => {
  const REDEEM = {
    ...ORDER,
    total: 13900,
    credit_lines: [
      {
        id: "cl_1",
        amount: 5000,
        reference: "gift_card",
        reference_id: "gcard_1",
        metadata: null,
      },
    ],
  } as MedusaOrderDetailRow;
  const SOLD: MedusaGiftCardRow = {
    id: "gcard_1",
    code_last4: "9Q71",
    initial_amount: 5000,
    balance: 0,
    status: "active",
    source: "sale",
    order_id: "order_175",
  };
  const SALE = {
    id: "webshop-order_175",
    status: "ISSUED" as const,
    number: "E-ELO-175",
  };

  it("the card part comes off at the sale's rate, naming the sale's document", async () => {
    const { calls, createdLines, service } = setup({
      orderOverride: REDEEM,
      giftCards: { gcard_1: SOLD },
      giftCardSale: SALE,
      giftCardSaleOrder: "order_175",
    });
    await service.issue("order_38", USER, NOW);
    assert.ok(calls.includes("card gcard_1"), calls.join(", "));
    assert.deepEqual(createdLines, [
      "Reef Salt Pro 20 kg",
      "Levont előleg: E-ELO-175 (ajándékkártya …9Q71)",
    ]);
    assert.ok(
      calls.includes("issue webshop-order_38 2026-10-05T12:00:01.000Z"),
    );
  });

  it("an unissued or cancelled sale stops it, naming the card, before any draft", async () => {
    for (const [over, pattern] of [
      [
        { giftCardSale: { ...SALE, status: "DRAFT" as const, number: null } },
        /még nincs kiállítva/,
      ],
      [{ giftCardSale: SALE, saleCancelled: true }, /sztornózták/],
    ] as const) {
      const { calls, service } = setup({
        orderOverride: REDEEM,
        giftCards: { gcard_1: SOLD },
        giftCardSaleOrder: "order_175",
        ...over,
      });
      await assert.rejects(service.issue("order_38", USER, NOW), {
        status: 409,
        message: pattern,
      });
      assert.ok(
        calls.every((call) => !call.startsWith("create draft")),
        calls.join(", "),
      );
    }
  });

  it("a card issued from the OS (no sale) keeps the 0% payment line", async () => {
    const { createdLines, service } = setup({
      orderOverride: REDEEM,
      giftCards: { gcard_1: { ...SOLD, source: null, order_id: null } },
    });
    await service.issue("order_38", USER, NOW);
    assert.deepEqual(createdLines, [
      "Reef Salt Pro 20 kg",
      "Ajándékkártyával kifizetve",
    ]);
  });
});
