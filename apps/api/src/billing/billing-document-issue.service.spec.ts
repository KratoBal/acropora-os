import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { budapestDayKey } from "../dashboard/budapest-day.js";
import type { SzamlazzAgentClient } from "../integrations/szamlazz/szamlazz-agent.client.js";
import type { SzamlazzAgentResponse } from "../integrations/szamlazz/szamlazz-agent-xml.js";
import type { SzamlazzCredentialProvider } from "../integrations/szamlazz/szamlazz-credential.provider.js";
import {
  DocumentStoreNotReadyError,
  type DocumentStore,
} from "../service-assets/document-store/document-store.js";
import type { PosSaleInvoiceFact, PosSaleRow } from "./billing-pos-sale.js";
import type { WebshopOrderInvoiceFact } from "./billing-document-issue.js";
import type { BillingDocumentIssueRepository } from "./billing-document-issue.repository.js";
import type { BillingDocumentStockRepository } from "./billing-document-stock.repository.js";
import { BillingDocumentIssueService } from "./billing-document-issue.service.js";
import type {
  BillingDocumentRow,
  BillingDocumentsRepository,
} from "./billing-documents.repository.js";

/** The advance invoice's own issued line (2026-12-16): the final invoice deducts it rate by rate (`advanceDeductionLines`). */
const advanceLines = (net: string, rate = "27") => [
  {
    kind: "ITEM",
    quantity: new Prisma.Decimal("1"),
    unitNet: new Prisma.Decimal(net),
    netAmount: new Prisma.Decimal(net),
    vatRatePercent: new Prisma.Decimal(rate),
  },
];

/**
 * A KIÁLLÍTÁS SZOLGÁLTATÁSA, HAMIS SZÁMLÁZZ.HU-VAL. A feltételes foglalást és a
 * sorok visszaírását a valódi adatbázis méri (integrációs spec); ez azt, hogy a
 * szolgáltatás minden kimenetre helyesen dönt, és a Számlázz.hu-t legfeljebb
 * EGYSZER hívja.
 *
 * Mi pirosít: hívás kikapcsolt kapcsolóval; hívás egy kiállított vagy kiállítás
 * alatti bizonylatra; második hívás, ha a foglalás nem sikerült; elutasítás,
 * ami nem ISSUE_FAILED; ismeretlen kimenet, ami nem marad ISSUING-ben; siker,
 * ami nem a kiküldött összegeket és a vevő-snapshotot írja vissza.
 */
const USER = { id: "user-1" } as AuthenticatedUser;
// the final invoice's own switch on too (2026-12-16): the tests below measure the final invoice's checks; its pause has its own test
const ON = {
  BILLING_ISSUE_ENABLED: "true",
  BILLING_FINAL_INVOICE_ISSUE_ENABLED: "true",
};
const d = (value: string) => new Prisma.Decimal(value);

function row(status = "DRAFT", invoiceFormat = "ELECTRONIC") {
  return {
    id: "doc-1",
    status,
    emailStatus: null,
    invoiceNumber: status === "ISSUED" ? "E-1" : null,
    documentType: "INVOICE",
    invoiceFormat,
    fulfillmentDate: new Date("2026-09-30T00:00:00Z"),
    dueDate: new Date("2026-10-08T00:00:00Z"),
    paymentMethod: "Átutalás",
    currency: "HUF",
    language: "hu",
    reference: null,
    note: null,
    sourceType: "MANUAL",
    sourceId: null,
    customerId: "cust-1",
    netAmount: d("1000"),
    vatAmount: d("270"),
    grossAmount: d("1270"),
    customer: {
      id: "cust-1",
      customerNumber: "C-1",
      displayName: "Kitalált Kft.",
      companyName: null,
      taxNumber: "12345678-2-42",
      email: "vevo@example.com",
      addresses: [
        {
          type: "BILLING",
          isDefault: true,
          country: "HU",
          postalCode: "1011",
          city: "Budapest",
          line1: "Fő utca 1.",
          line2: null,
        },
      ],
    },
    lines: [
      {
        id: "line-1",
        position: 0,
        kind: "ITEM",
        parentLineId: null,
        productId: null,
        description: "Munkadíj",
        quantity: d("1"),
        unit: "db",
        unitNet: d("1000"),
        vatRatePercent: d("27"),
        discountPercent: null,
        netAmount: d("1000"),
        vatAmount: d("270"),
        grossAmount: d("1270"),
        comment: null,
      },
    ],
    mailDeliveries: [],
    createdAt: new Date("2026-09-30T10:00:00Z"),
    updatedAt: new Date("2026-09-30T10:00:00Z"),
  } as unknown as BillingDocumentRow;
}

function setup(
  options: {
    /** The advance invoice a final invoice deducts, as `find` reads it (barracuda N3b); absent: `find` answers the row itself. */
    advanceLines?: { vatRatePercent: string; unitNet: string }[];
    /** The webshop order's cancel state as the shared issue reads it (card ba6b8256); absent: not cancelled. */
    cancellation?: { of: (orderId: string) => Promise<string | null> };
    status?: string;
    format?: string;
    claim?: boolean;
    env?: NodeJS.ProcessEnv;
    respond?: () => Promise<SzamlazzAgentResponse>;
    stockFails?: boolean;
    /** the document store is not ready and refuses the write (card 3e5e85d0) */
    storeRefuses?: boolean;
    over?: Record<string, unknown>;
    /** The buyer's payment days (`customerPaymentDueDays`); null: none set. */
    paymentDueDays?: number | null;
    partnerHint?: { partnerName: string; taxNumber: string } | null;
    feedCancelled?: boolean;
    /** These invoice numbers only are stornoed on Számlázz.hu (`feedTwinCancelled`). */
    feedCancelledNumbers?: string[];
    /** An issued advance of the same work with no live final invoice (`openAdvanceOf`, L6); absent: none. */
    openAdvance?: {
      invoiceNumber: string | null;
      reference: string | null;
    } | null;
    /** The buyer's open advances for any work (`openAdvancesOfCustomer`, the soft warning); absent: none. */
    customerAdvances?: {
      invoiceNumber: string | null;
      reference: string | null;
    }[];
    /**
     * What the Számlázz.hu feed knows about the proforma's payment (`proformaPaymentFacts`): the paid amount (the draft's gross is 1270),
     * optionally another currency or a cancelled flag; null: no feed row (the default).
     */
    proformaFacts?: {
      paid: string;
      currency?: string;
      cancelled?: boolean;
    } | null;
    /** A foglalás UTÁN látszó előleg-sztornó (OS: ISSUING/ISSUED; feed). */
    stornoAfterClaim?: "OS" | "FEED";
    /** A forrás-szerződés tételei és a MÁSHOL számlázott sorai, a foglalás előtt / után. */
    contractFacts?: (afterClaim: boolean) => {
      items: Array<{ id: string; quantity: string }>;
      billed: Array<{ contractItemId: string; quantity: string }>;
    };
    /** The till sale the invoice was made from (159ffef1), and its other invoices before / after the claim. */
    posSale?: PosSaleRow | null;
    posSaleInvoices?: (afterClaim: boolean) => PosSaleInvoiceFact[];
    /** The webshop order's other invoices (d31a66a3, S1), before / after the claim. */
    webshopInvoices?: (afterClaim: boolean) => WebshopOrderInvoiceFact[];
    /** The webshop transfer that paid the proforma (d31a66a3, S1); null: none (the default). */
    transfer?: { amount: string; advance?: boolean } | null;
    /** The webshop order's recorded balance after an advance (S3); absent: none. */
    balance?: { amount: string };
    /** Számlázz.hu feed invoices of the order the OS did not issue (the Autokassza check, barracuda on #2884). */
    foreign?: string[];
  } = {},
) {
  const calls = {
    generate: 0,
    claim: 0,
    stock: 0,
    issued: [] as unknown[],
    failed: [] as string[],
    unknown: [] as string[],
    pdf: [] as unknown[],
    resolve: 0,
    excluded: [] as string[][],
    openAdvanceFor: [] as unknown[],
    xml: [] as string[],
    paymentDaysFor: [] as string[],
    proformaFactsFor: [] as string[],
    webshopAsked: [] as string[],
    posSaleAsked: [] as string[],
  };
  let current = {
    ...row(options.status, options.format),
    ...options.over,
  } as BillingDocumentRow;
  const documents = {
    find: async (id: string) =>
      options.advanceLines && id === "adv-1"
        ? ({
            ...row(),
            id: "adv-1",
            documentType: "ADVANCE_INVOICE",
            lines: options.advanceLines.map((line, index) => ({
              ...row().lines[0]!,
              id: `adv-line-${index}`,
              unitNet: d(line.unitNet),
              netAmount: d(line.unitNet),
              vatRatePercent: d(line.vatRatePercent),
            })),
          } as unknown as BillingDocumentRow)
        : current,
    partnerTaxHint: async () => options.partnerHint ?? null,
    customerPaymentDueDays: async (id: string) => {
      calls.paymentDaysFor.push(id);
      return options.paymentDueDays === undefined ? 30 : options.paymentDueDays;
    },
    proformaPaymentFacts: async (number: string) => {
      calls.proformaFactsFor.push(number);
      const facts = options.proformaFacts;
      return facts
        ? {
            paidAmount: d(facts.paid),
            grossAmount: d("1270"),
            currency: facts.currency ?? "HUF",
            cancelled: facts.cancelled ?? false,
          }
        : null;
    },
    openAdvancesOfCustomer: async () => options.customerAdvances ?? [],
    openAdvanceOf: async (input: unknown) => {
      calls.openAdvanceFor.push(input);
      return options.openAdvance ?? null;
    },
    feedTwinCancelled: async (invoiceNumber: string) =>
      (options.feedCancelled ?? false) ||
      (options.feedCancelledNumbers ?? []).includes(invoiceNumber) ||
      (options.stornoAfterClaim === "FEED" && calls.claim > 0),
    stornoStarted: async () =>
      options.stornoAfterClaim === "OS" && calls.claim > 0,
    contractBillingFacts: async (_contractId: string, exclude: string[]) => {
      calls.excluded.push(exclude);
      return (
        options.contractFacts?.(calls.claim > 0) ?? { items: [], billed: [] }
      );
    },
    posSale: async (saleId: string) => {
      calls.posSaleAsked.push(saleId);
      return options.posSale ?? null;
    },
    posSaleInvoices: async (saleId: string, excludeId: string) => {
      calls.posSaleAsked.push(`${saleId} without ${excludeId}`);
      return options.posSaleInvoices?.(calls.claim > 0) ?? [];
    },
    webshopOrderInvoices: async (orderId: string, excludeId: string) => {
      calls.webshopAsked.push(`invoices ${orderId} without ${excludeId}`);
      return options.webshopInvoices?.(calls.claim > 0) ?? [];
    },
    webshopForeignFeedInvoices: async (orderId: string, proformaId: string) => {
      calls.webshopAsked.push(`feed ${orderId} ${proformaId}`);
      return options.foreign ?? [];
    },
    webshopBalanceFacts: async (orderId: string) => {
      calls.webshopAsked.push(`balance ${orderId}`);
      return options.balance
        ? { amount: d(options.balance.amount), currency: "HUF" }
        : null;
    },
    webshopTransferFacts: async (orderId: string, proformaId: string) => {
      calls.webshopAsked.push(`transfer ${orderId} ${proformaId}`);
      return options.transfer
        ? {
            amount: d(options.transfer.amount),
            currency: "HUF",
            advance: options.transfer.advance ?? false,
          }
        : null;
    },
  } as unknown as BillingDocumentsRepository;
  const repository = {
    claim: async () => {
      calls.claim++;
      return options.claim === false ? ("stale" as const) : ("ok" as const);
    },
    markIssued: async (input: unknown) => {
      calls.issued.push(input);
      current = row("ISSUED");
    },
    setPdf: async (_id: string, key: string) => calls.pdf.push(key),
    markFailed: async (_id: string, reason: string) => {
      calls.failed.push(reason);
    },
    markOutcomeUnknown: async (_id: string, note: string) => {
      calls.unknown.push(note);
    },
  } as unknown as BillingDocumentIssueRepository;
  const credentials = {
    resolve: async () => ({
      ...(calls.resolve++, {}),
      agentKey: "test-key",
      source: "database",
      revision: "db:1",
    }),
  } as unknown as SzamlazzCredentialProvider;
  const store = {
    put: async (key: unknown) => {
      if (options.storeRefuses)
        throw new DocumentStoreNotReadyError({
          state: "not-configured",
          reason: "A jelölő fájl hiányzik",
        });
      calls.pdf.push(key);
    },
  } as unknown as DocumentStore;
  const stock = {
    postIssuedInvoice: async () => {
      calls.stock++;
      if (options.stockFails) throw new Error("adatbázis nem elérhető");
      return { alreadyPosted: false, movedLines: 1 };
    },
  } as unknown as BillingDocumentStockRepository;
  const client: SzamlazzAgentClient = {
    generateInvoice: async (xml: string) => {
      calls.generate++;
      calls.xml.push(xml);
      assert.match(xml, /<sendEmail>false<\/sendEmail>/);
      assert.match(xml, /<szamlaKulsoAzon>doc-1<\/szamlaKulsoAzon>/);
      assert.doesNotMatch(xml, /elonezetpdf/);
      return (
        options.respond?.() ??
        Promise.resolve({
          successful: true,
          invoiceNumber: "E-TEST-2026-1",
          netTotal: 1000,
          grossTotal: 1270,
          pdf: Buffer.from("%PDF-1.4 kiallitott"),
        })
      );
    },
  };
  const service = new BillingDocumentIssueService(
    documents,
    repository,
    credentials,
    store,
    stock,
    (options.cancellation ?? { of: async () => null }) as never,
    client,
    options.env ?? ON,
  );
  return { service, calls };
}

const issue = (service: BillingDocumentIssueService) =>
  service.issue("doc-1", "2026-09-30T10:00:00.000Z", USER);

// Feladat d510: egy beszerzési szerződésből jött számla, egy szerződés-tételre
// mutató sorral (2 egység a 3-ból).
const contractRow = {
  sourceType: "CONTRACT",
  sourceId: "contract-1",
  lines: [
    {
      ...(row().lines[0] as unknown as Record<string, unknown>),
      contractItemId: "ci-1",
      description: "Kitalált szivattyú",
      quantity: d("2"),
    },
  ],
};
const ONE_ITEM = [{ id: "ci-1", quantity: "3" }];

// Kártya d31a66a3, S1: a webshop rendelés számlája
const webshopRow = { sourceType: "WEBSHOP_ORDER", sourceId: "order_38" };

describe("BillingDocumentIssueService", () => {
  /*
    CSAK A MARADÉK (feladat d510). MI PIROSÍT: egy szerződés-tétel túlszámlázása
    eljut a Számlázz.hu-ig; a foglalás előtti őr foglal vagy hív; a foglalás után
    kiderülő verseny (egy másik, közben foglalt számla) nem ISSUE_FAILED-et ír,
    vagy mégis hív; a maradékon belüli számla nem megy ki.
  */
  it("CONTRACT-OVERBILL: more than the remainder is refused before the claim, Számlázz.hu is not called", async () => {
    const { service, calls } = setup({
      over: contractRow,
      contractFacts: () => ({
        items: ONE_ITEM,
        billed: [{ contractItemId: "ci-1", quantity: "2" }],
      }),
    });
    await assert.rejects(
      issue(service),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /csak 1 maradt számlázatlan/.test(error.message),
    );
    assert.deepEqual(
      [calls.claim, calls.generate, calls.failed.length],
      [0, 0, 0],
    );
  });

  it("CONTRACT-RACE: another invoice claimed meanwhile shows up after the claim: ISSUE_FAILED, no call", async () => {
    const { service, calls } = setup({
      over: contractRow,
      contractFacts: (afterClaim) => ({
        items: ONE_ITEM,
        billed: afterClaim ? [{ contractItemId: "ci-1", quantity: "2" }] : [],
      }),
    });
    await assert.rejects(issue(service), BadRequestException);
    assert.deepEqual([calls.claim, calls.generate], [1, 0]);
    assert.match(calls.failed[0] ?? "", /csak 1 maradt számlázatlan/);
  });

  /*
    AZ ELŐLEG (barracuda, #1699). MI PIROSÍT: egy előlegszámla kiállítása nem
    méri a szerződés maradékát (akkor egy rendes számla és az előleg együtt
    túlszámlázhatna); a végszámla a saját előlegét is „máshol számlázottnak”
    veszi, és önmagával ütközik.
  */
  it("CONTRACT-ADVANCE: an advance invoice is measured against the remainder too", async () => {
    const { service, calls } = setup({
      over: { ...contractRow, documentType: "ADVANCE_INVOICE" },
      contractFacts: () => ({
        items: ONE_ITEM,
        billed: [{ contractItemId: "ci-1", quantity: "2" }],
      }),
    });
    await assert.rejects(
      issue(service),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /csak 1 maradt számlázatlan/.test(error.message),
    );
    assert.deepEqual([calls.claim, calls.generate], [0, 0]);
  });

  it("CONTRACT-FINAL-OWN-ADVANCE: a final invoice leaves its own advance out of the elsewhere-billed lines", async () => {
    const { service, calls } = setup({
      over: {
        ...contractRow,
        documentType: "FINAL_INVOICE",
        referencedInvoiceId: "adv-1",
        referencedInvoice: {
          id: "adv-1",
          documentType: "ADVANCE_INVOICE",
          invoiceNumber: "E-ADV-1",
          grossAmount: d("381"),
          currency: "HUF",
          lines: advanceLines("300"),
          correctionInvoices: [],
        },
      },
      contractFacts: () => ({ items: ONE_ITEM, billed: [] }),
    });
    await issue(service).catch(() => undefined);
    assert.deepEqual(calls.excluded[0], ["doc-1", "adv-1"]);
  });

  /*
    ONE TILL SALE, ONE INVOICE (card 159ffef1). WHAT TURNS IT RED: a second invoice of the sale, or one with goods the sale did not
    have, reaches Számlázz.hu; the check before the claim claims; a race found after the claim still calls; the window opens for a
    document that would be refused; an invoice from another source asks about a till sale.
  */
  const posRow = { sourceType: "POS_TRANSACTION", sourceId: "sale-1" };
  const posSale = {
    id: "sale-1",
    orderNumber: "POS-1",
    channel: "POS",
    status: "COMPLETED",
    loyaltyRedeemedPoints: null,
    loyaltyRedeemedHuf: null,
    posReturns: [],
    lines: [
      {
        variantId: "v-1",
        description: "Só",
        quantity: d("1"),
        variant: { productId: "p-1" },
        posReturnLines: [],
      },
    ],
  } as unknown as PosSaleRow;
  const issuedBefore = {
    id: "doc-0",
    number: "E-ACR-5",
    cancelled: false,
    currency: "HUF",
    grossAmount: null,
    lines: [],
  };

  it("POS-SALE: goes out when the sale has no other live invoice, and another source never asks", async () => {
    const free = setup({
      over: posRow,
      posSale,
      posSaleInvoices: () => [{ ...issuedBefore, cancelled: true }],
    });
    assert.equal((await issue(free.service)).status, "ISSUED");
    assert.equal(free.calls.generate, 1);
    assert.ok(free.calls.posSaleAsked.includes("sale-1 without doc-1"));
    const manual = setup();
    await issue(manual.service);
    assert.deepEqual(manual.calls.posSaleAsked, []);
  });

  it("POS-SALE-TWICE: a second invoice stops before the claim, by the first one's number, and the window says it too", async () => {
    const { service, calls } = setup({
      over: posRow,
      posSale,
      posSaleInvoices: () => [issuedBefore],
    });
    await assert.rejects(issue(service), /POS-1.*E-ACR-5/);
    await assert.rejects(service.summary("doc-1"), /E-ACR-5/);
    assert.deepEqual([calls.claim, calls.generate], [0, 0]);
  });

  it("POS-SALE-RACE: another draft of the sale claimed meanwhile: ISSUE_FAILED, no call", async () => {
    const { service, calls } = setup({
      over: posRow,
      posSale,
      posSaleInvoices: (afterClaim) =>
        afterClaim ? [{ ...issuedBefore, number: null }] : [],
    });
    await assert.rejects(issue(service), ConflictException);
    assert.deepEqual([calls.claim, calls.generate], [1, 0]);
    assert.match(calls.failed[0] ?? "", /kiállítás alatt/);
  });

  it("POS-SALE-EXTRA: goods the sale did not have, or a sale that is gone, stop before the claim", async () => {
    const extra = setup({
      over: {
        ...posRow,
        lines: [{ ...row().lines[0]!, productId: "p-2", variantId: "v-2" }],
      },
      posSale,
    });
    await assert.rejects(issue(extra.service), /több van a számlán/);
    const gone = setup({ over: posRow, posSale: null });
    await assert.rejects(issue(gone.service), /nem található/);
    assert.deepEqual([extra.calls.claim, gone.calls.claim], [0, 0]);
  });

  // WHAT TURNS IT RED: a line typed by hand has no product to count by, and the invoice asks for the money given back (#3666)
  it("POS-SALE-RETURNED: a typed line that came back since the draft was saved stops before the claim, and the window says it too", async () => {
    const typed = {
      variantId: null,
      description: "Beüzemelés",
      quantity: d("1"),
      variant: null,
    };
    const setupWith = (posReturnLines: unknown[]) =>
      setup({
        over: {
          ...posRow,
          lines: [
            {
              ...row().lines[0]!,
              productId: null,
              variantId: null,
              description: "Beüzemelés",
              quantity: d("1"),
            },
          ],
        },
        posSale: {
          ...posSale,
          totalGross: d("1000000"),
          lines: [posSale.lines[0]!, { ...typed, posReturnLines }],
        } as unknown as PosSaleRow,
      });
    const back = setupWith([{ quantity: d("1"), gross: d("2000") }]);
    await assert.rejects(issue(back.service), /„Beüzemelés”.*visszavették/);
    await assert.rejects(back.service.summary("doc-1"), /visszavették/);
    assert.deepEqual([back.calls.claim, back.calls.generate], [0, 0]);
    const kept = setupWith([]);
    assert.equal((await issue(kept.service)).status, "ISSUED");
  });

  // WHAT TURNS IT RED: the points' line was deleted from the draft, and the invoice asks for money that was paid with points
  it("POS-SALE-POINTS: a draft that is not the sum paid, either way, stops before the claim, and the window says it too", async () => {
    // the draft's gross is 1270
    const paidOf = (money: number) =>
      setup({
        over: posRow,
        posSale: {
          ...posSale,
          totalGross: d(String(money + 500)),
          loyaltyRedeemedPoints: 500,
          loyaltyRedeemedHuf: d("500"),
        } as unknown as PosSaleRow,
      });
    for (const [money, said] of [
      [770, /több, mint.*hűségponttal fizette/],
      [1770, /kevesebb, mint.*hűségponttal fizette/],
    ] as const) {
      const wrong = paidOf(money);
      await assert.rejects(issue(wrong.service), said);
      await assert.rejects(wrong.service.summary("doc-1"), said);
      assert.deepEqual([wrong.calls.claim, wrong.calls.generate], [0, 0]);
    }
    assert.equal((await issue(paidOf(1270).service)).status, "ISSUED");
  });

  /*
    EGY WEBSHOP RENDELÉS EGYSZER (kártya d31a66a3, S1). MI PIROSÍT: egy második „teljes” bizonylat eljut a Számlázz.hu-ig; a
    foglalás előtti őr foglal; a foglalás után kiderülő verseny (egy közben foglalt előleg) nem ISSUE_FAILED, vagy mégis hív; egy
    nem webshop bizonylat is a webshop rendelést kérdezi.
  */
  it("WEBSHOP-OVERBILL: an invoice beside the order's advance is refused before the claim, by its number", async () => {
    const { service, calls } = setup({
      over: webshopRow,
      webshopInvoices: () => [
        {
          documentType: "ADVANCE_INVOICE",
          status: "ISSUED",
          number: "E-ACR-9",
          cancelled: false,
        },
      ],
    });
    await assert.rejects(
      issue(service),
      (error: unknown) =>
        error instanceof ConflictException && /E-ACR-9/.test(error.message),
    );
    assert.deepEqual([calls.claim, calls.generate], [0, 0]);
    assert.deepEqual(calls.webshopAsked, ["invoices order_38 without doc-1"]);
  });

  it("WEBSHOP-RACE: an advance claimed meanwhile shows up after the claim: ISSUE_FAILED, no call", async () => {
    const { service, calls } = setup({
      over: webshopRow,
      webshopInvoices: (afterClaim) =>
        afterClaim
          ? [
              {
                documentType: "ADVANCE_INVOICE",
                status: "ISSUING",
                number: null,
                cancelled: false,
              },
            ]
          : [],
    });
    await assert.rejects(issue(service), ConflictException);
    assert.deepEqual([calls.claim, calls.generate], [1, 0]);
    assert.match(calls.failed[0] ?? "", /előlegszámla \(kiállítás alatt\)/);
  });

  it("WEBSHOP-PAID: the transfer-paid invoice goes out paid, with the proforma's number, due on its issue day", async () => {
    const { service, calls } = setup({
      over: {
        ...webshopRow,
        proformaInvoice: { id: "p-38", invoiceNumber: "D-ACR-12" },
      },
      transfer: { amount: "1270" },
    });
    assert.equal((await issue(service)).status, "ISSUED");
    const xml = calls.xml[0] ?? "";
    assert.match(xml, /<dijbekeroSzamlaszam>D-ACR-12<\/dijbekeroSzamlaszam>/);
    assert.match(xml, /<fizetve>true<\/fizetve>/);
    assert.match(
      xml,
      new RegExp(`<fizetesiHataridoDatum>${budapestDayKey(new Date())}<`),
    );
    assert.ok(calls.webshopAsked.includes("transfer order_38 p-38"));
  });

  /*
    A SZERKESZTŐBŐL KIÁLLÍTOTT WEBSHOP-SZÁMLA (barracuda a #2884-en, CHANGES A). A rendelés oldalának őrzői a vázlat mentésekor
    futnak; ugyanaz a vázlat a Számlázás szerkesztőjéből a közös kiállításon át is kimehet. MI PIROSÍT: egy szerkesztett (más
    bruttójú) számla kimegy, fizetve vagy anélkül; egy nem OS-es Számlázz.hu-számla mellé kimegy; egy előleg-beérkezésre teljes
    számla megy ki; beérkezés nélkül megáll, vagy egy nem webshop bizonylat a webshopot kérdezi.
  */
  const linkedWebshop = {
    ...webshopRow,
    proformaInvoice: { id: "p-38", invoiceNumber: "D-ACR-12" },
  };

  it("WEBSHOP-EDITOR-AMOUNT: a gross that is not the transfer is refused before the claim, paid or not", async () => {
    for (const amount of ["1300", "1200"]) {
      const { service, calls } = setup({
        over: linkedWebshop,
        transfer: { amount },
      });
      await assert.rejects(
        issue(service),
        (error: unknown) =>
          error instanceof ConflictException &&
          /nem egyezik a rendelés beérkezett utalásával/.test(error.message),
      );
      assert.deepEqual([calls.claim, calls.generate], [0, 0], amount);
    }
  });

  it("WEBSHOP-EDITOR-FOREIGN: a Számlázz.hu invoice the OS did not issue stops it, by its number", async () => {
    const { service, calls } = setup({
      over: linkedWebshop,
      transfer: { amount: "1270" },
      foreign: ["E-ACR-77"],
    });
    await assert.rejects(
      issue(service),
      (error: unknown) =>
        error instanceof ConflictException && /E-ACR-77/.test(error.message),
    );
    assert.deepEqual([calls.claim, calls.generate], [0, 0]);
    assert.ok(calls.webshopAsked.includes("feed order_38 p-38"));
  });

  it("WEBSHOP-EDITOR-ADVANCE: an advance transfer gets no whole invoice", async () => {
    const { service, calls } = setup({
      over: linkedWebshop,
      transfer: { amount: "1270", advance: true },
    });
    await assert.rejects(
      issue(service),
      (error: unknown) =>
        error instanceof ConflictException && /előleg/.test(error.message),
    );
    assert.deepEqual([calls.claim, calls.generate], [0, 0]);
  });

  it("WEBSHOP-EDITOR-ADVANCE-INVOICE (S2): the advance invoice of an advance transfer is checked the same way, and goes out paid", async () => {
    const advanceRow = { ...linkedWebshop, documentType: "ADVANCE_INVOICE" };
    const off = setup({
      over: advanceRow,
      transfer: { amount: "1300", advance: true },
    });
    await assert.rejects(
      issue(off.service),
      (error: unknown) =>
        error instanceof ConflictException &&
        /nem egyezik a rendelés beérkezett utalásával/.test(error.message),
    );
    assert.deepEqual([off.calls.claim, off.calls.generate], [0, 0]);
    const whole = setup({ over: advanceRow, transfer: { amount: "1270" } });
    await assert.rejects(
      issue(whole.service),
      (error: unknown) =>
        error instanceof ConflictException &&
        /teljes összegét/.test(error.message),
    );
    const ok = setup({
      over: advanceRow,
      transfer: { amount: "1270", advance: true },
    });
    assert.equal((await issue(ok.service)).status, "ISSUED");
    assert.match(ok.calls.xml[0] ?? "", /<fizetve>true<\/fizetve>/);
  });

  /*
    A WEBSHOP VÉGSZÁMLÁJA A HÁTRALÉKRA, A KÖZÖS KIÁLLÍTÁSON (S4; acrobot 62375). MI PIROSÍT: hátralék nélkül, vagy egy fillérre nem
    egyező fizetendővel kimegy (a szerkesztőből is), vagy egyező hátraléknál nem "fizetve" megy.
  */
  const webshopFinal = {
    documentType: "FINAL_INVOICE",
    sourceType: "WEBSHOP_ORDER",
    sourceId: "order_38",
    referencedInvoiceId: "adv-1",
    referencedInvoice: {
      id: "adv-1",
      documentType: "ADVANCE_INVOICE",
      invoiceNumber: "E-ELO-1",
      grossAmount: d("270"),
      lines: advanceLines("212.6"),
      currency: "HUF",
      correctionInvoices: [],
    },
  };

  it("WEBSHOP-FINAL (S4): it goes out paid when it leaves the balance to pay; without the balance or 1 Ft off it stops before the claim", async () => {
    const none = setup({ over: webshopFinal });
    await assert.rejects(
      issue(none.service),
      (error: unknown) =>
        error instanceof ConflictException &&
        /hátralék beérkezése után/.test(error.message),
    );
    const off = setup({ over: webshopFinal, balance: { amount: "999" } });
    await assert.rejects(
      issue(off.service),
      (error: unknown) =>
        error instanceof ConflictException &&
        /eltérés 1\.00 HUF/.test(error.message),
    );
    assert.deepEqual(
      [none.calls.claim, off.calls.claim, off.calls.generate],
      [0, 0, 0],
    );
    // the draft's gross (1270) minus the advance (270): the balance of 1000
    const ok = setup({ over: webshopFinal, balance: { amount: "1000" } });
    assert.equal((await issue(ok.service)).status, "ISSUED");
    assert.match(ok.calls.xml[0] ?? "", /<fizetve>true<\/fizetve>/);
  });

  /*
    AZ ELŐLEG KULCSONKÉNT A VÉGSZÁMLÁN (barracuda N3b): az előleg után szerkesztett rendelésen egy kulcs tétele kikerült, és a Számlázz.hu
    ott negatív sorral vonná le az előleget. MI PIROSÍT: a végszámla mégis foglal vagy kimegy; a lefedett kulcsú előleg megáll.
  */
  it("WEBSHOP-FINAL-RATES (barracuda N3b): an advance rate the final invoice does not cover stops before the claim; a covered one goes", async () => {
    // the final: 1270 at 27%; the advance 270 gross: 127 at 27% and 143 at 5% (the 5% item left the order)
    const uncovered = setup({
      over: webshopFinal,
      balance: { amount: "1000" },
      advanceLines: [
        { vatRatePercent: "27", unitNet: "100" },
        { vatRatePercent: "5", unitNet: "136.19" },
      ],
    });
    await assert.rejects(
      issue(uncovered.service),
      (error: unknown) =>
        error instanceof ConflictException &&
        /előleg 5%-os része 143\.00 HUF/.test(error.message) &&
        /5%-os tételei csak 0\.00 HUF/.test(error.message),
    );
    assert.deepEqual([uncovered.calls.claim, uncovered.calls.generate], [0, 0]);
    // the same advance all at 27%: covered by the final's 1270
    const covered = setup({
      over: webshopFinal,
      balance: { amount: "1000" },
      advanceLines: [{ vatRatePercent: "27", unitNet: "212.60" }],
    });
    assert.equal((await issue(covered.service)).status, "ISSUED");
  });

  /*
    A LEMONDOTT RENDELÉS VÉGSZÁMLÁJA A SZERKESZTŐBŐL (kártya ba6b8256, barracuda a #2992-n). MI PIROSÍT: a lemondás előtt kész vázlat a
    lemondás után kimegy; olvashatatlan webshopnál kimegy; nem webshopos végszámlánál a webshopot olvassa.
  */
  it("WEBSHOP-FINAL-CANCELLED (ba6b8256): a cancelled order's final draft stops before the claim, also when the shop cannot be read", async () => {
    const asked: string[] = [];
    for (const [state, pattern] of [
      ["canceled", /le van mondva a webshopban: végszámla nem állítható ki/],
      [
        "closed_unsuccessfully",
        /sikertelenül lezárt: végszámla nem állítható ki/,
      ],
      ["unreadable", /a webshop nem olvasható/i],
    ] as const) {
      const s = setup({
        over: webshopFinal,
        balance: { amount: "1000" },
        cancellation: {
          of: async (orderId: string) => {
            asked.push(orderId);
            return state;
          },
        },
      });
      await assert.rejects(issue(s.service), pattern, state);
      assert.deepEqual([s.calls.claim, s.calls.generate], [0, 0], state);
    }
    assert.deepEqual(asked, ["order_38", "order_38", "order_38"]);
    // a plain final invoice (no webshop order) does not ask the shop
    const plain = setup({
      over: { documentType: "FINAL_INVOICE" },
      cancellation: {
        of: async (orderId: string) => {
          asked.push(`plain ${orderId}`);
          return "canceled";
        },
      },
    });
    await issue(plain.service).catch(() => undefined);
    assert.equal(asked.length, 3);
  });

  // kártya cc4a8ccb. MI PIROSÍT: a lemondás előtt mentett számla-, előleg- vagy díjbekérő-vázlat a Számlázásból kiállítható; a
  // sztornó vagy a helyesbítő is a zárba akad (azoknak a lemondott rendelésen is mennie kell)
  it("WEBSHOP-CANCELLED: no invoice, advance or proforma goes out for a canceled order; a correction is not asked", async () => {
    for (const [documentType, name] of [
      ["INVOICE", "számla"],
      ["ADVANCE_INVOICE", "előlegszámla"],
      ["PROFORMA", "díjbekérő"],
      ["DELIVERY_NOTE", "szállítólevél"],
    ] as const) {
      const s = setup({
        over: { ...webshopRow, documentType },
        cancellation: { of: async () => "canceled" },
      });
      await assert.rejects(
        issue(s.service),
        {
          status: 409,
          message: `A rendelés le van mondva a webshopban: ${name} nem állítható ki. Ha már érkezett rá pénz, azt kézzel kell visszautalni.`,
        },
        documentType,
      );
      assert.deepEqual([s.calls.claim, s.calls.generate], [0, 0], documentType);
    }
    for (const documentType of ["CORRECTION", "STORNO"]) {
      const asked: string[] = [];
      const s = setup({
        over: { ...webshopRow, documentType },
        cancellation: {
          of: async (orderId: string) => {
            asked.push(orderId);
            return "canceled";
          },
        },
      });
      await issue(s.service).catch(() => undefined);
      assert.deepEqual(asked, [], documentType);
    }
  });

  it("WEBSHOP-CANCELLED-UNREADABLE: the refusal says „az előlegszámla”", async () => {
    const s = setup({
      over: { ...webshopRow, documentType: "ADVANCE_INVOICE" },
      cancellation: { of: async () => "unreadable" },
    });
    await assert.rejects(issue(s.service), {
      status: 503,
      message: /a rendelés: az előlegszámla most nem megy ki/,
    });
  });

  it("WEBSHOP-FINAL-RELABELLED (barracuda on #2980): a final invoice written to MANUAL still meets the balance and claims nothing", async () => {
    const relabelled = {
      ...webshopFinal,
      sourceType: "MANUAL",
      sourceId: null,
      referencedInvoice: {
        ...webshopFinal.referencedInvoice,
        sourceType: "WEBSHOP_ORDER",
        sourceId: "order_38",
      },
    };
    const off = setup({ over: relabelled, balance: { amount: "999" } });
    await assert.rejects(
      issue(off.service),
      (error: unknown) =>
        error instanceof ConflictException &&
        /eltérés 1\.00 HUF/.test(error.message),
    );
    assert.deepEqual([off.calls.claim, off.calls.generate], [0, 0]);
    assert.ok(off.calls.webshopAsked.includes("balance order_38"));
    // the order's other invoices are asked for this order too (the overbilling guard)
    assert.ok(
      off.calls.webshopAsked.some((asked) =>
        asked.startsWith("invoices order_38"),
      ),
      off.calls.webshopAsked.join(" | "),
    );
  });

  /*
    A SZERKESZTŐBEN MANUAL-RA ÁTÍRT WEBSHOP-VÁZLAT (S2 követés). A szerkesztő a forrást és a típust menti, a díjbekérő-kötést nem;
    a kiállított díjbekérő forrása megmarad. MI PIROSÍT: az átírt vázlat kikerül az összeg-, az előleg-, az Autokassza- vagy a
    túlszámlázás-őrzőből, vagy nem a díjbekérő rendelését kérdezi.
  */
  const relabelled = {
    sourceType: "MANUAL",
    sourceId: null,
    proformaInvoice: {
      id: "p-38",
      invoiceNumber: "D-ACR-12",
      sourceType: "WEBSHOP_ORDER",
      sourceId: "order_38",
    },
  };

  it("WEBSHOP-RELABELLED: a MANUAL draft naming the order's proforma keeps every webshop guard", async () => {
    const amount = setup({ over: relabelled, transfer: { amount: "1300" } });
    await assert.rejects(
      issue(amount.service),
      (error: unknown) =>
        error instanceof ConflictException &&
        /nem egyezik a rendelés beérkezett utalásával/.test(error.message),
    );
    assert.ok(amount.calls.webshopAsked.includes("transfer order_38 p-38"));
    const foreign = setup({
      over: relabelled,
      transfer: { amount: "1270" },
      foreign: ["E-ACR-77"],
    });
    await assert.rejects(issue(foreign.service), /E-ACR-77/);
    const twice = setup({
      over: relabelled,
      webshopInvoices: () => [
        {
          documentType: "INVOICE",
          status: "ISSUED",
          number: "E-ACR-1",
          cancelled: false,
        },
      ],
    });
    await assert.rejects(issue(twice.service), /E-ACR-1/);
    assert.ok(
      twice.calls.webshopAsked.includes("invoices order_38 without doc-1"),
    );
    for (const run of [amount, foreign, twice])
      assert.deepEqual([run.calls.claim, run.calls.generate], [0, 0]);
  });

  it("WEBSHOP-UNPAID: without a transfer for the proforma it goes out as before, unpaid; a contract invoice never asks", async () => {
    const { service, calls } = setup({ over: linkedWebshop, transfer: null });
    assert.equal((await issue(service)).status, "ISSUED");
    assert.doesNotMatch(calls.xml[0] ?? "", /fizetve/);
    const contract = setup({
      over: contractRow,
      contractFacts: () => ({ items: ONE_ITEM, billed: [] }),
    });
    await issue(contract.service);
    assert.deepEqual(contract.calls.webshopAsked, []);
  });

  it("CONTRACT-OK: within the remainder the invoice goes out", async () => {
    const { service, calls } = setup({
      over: contractRow,
      contractFacts: () => ({
        items: ONE_ITEM,
        billed: [{ contractItemId: "ci-1", quantity: "1" }],
      }),
    });
    assert.equal((await issue(service)).status, "ISSUED");
    assert.deepEqual(
      [calls.claim, calls.generate, calls.failed.length],
      [1, 1, 0],
    );
  });

  /*
    AZ ÁLSZÁMLÁZÓ (Webshop / Rendelések, 4. PR). MI PIROSÍT: a teszt-szerveren a
    kiállítás a Számlázz.hu-t hívja vagy a tárolt (esetleg éles) kulcsot
    olvassa; a sorszám nem ismerhető fel teszt-sorszámként; a két kapcsoló
    együtt bármelyik úton kiállít.
  */
  it("the stub issues a TESZT number with a PDF, without Számlázz.hu and without reading the stored key", async () => {
    const { service, calls } = setup({ env: { SZAMLAZZ_AGENT_MODE: "stub" } });
    const detail = await issue(service);
    assert.equal(detail.status, "ISSUED");
    const [issued] = calls.issued as Array<Record<string, unknown>>;
    assert.match(String(issued!.invoiceNumber), /^TESZT-\d{4}-[0-9A-F]{8}$/);
    assert.deepEqual([calls.generate, calls.resolve], [0, 0]);
    assert.ok(calls.pdf.length > 0);
  });

  it("the live switch and the stub together is a contradiction: nothing is issued", async () => {
    const { service, calls } = setup({
      env: { BILLING_ISSUE_ENABLED: "true", SZAMLAZZ_AGENT_MODE: "stub" },
    });
    await assert.rejects(() => issue(service), /ellentmondásos/);
    assert.deepEqual([calls.claim, calls.generate, calls.resolve], [0, 0, 0]);
  });

  /*
    A VÉGSZÁMLA SZÜNETEL A VALÓDI SZÁMLÁZZ.HU-N (éles hiba, 2026-12-16: az E-CRPR-2026-37-en a Számlázz.hu nem vonta le az
    előleget). MI PIROSÍT: valódi kiállításnál a végszámla a saját kapcsolója nélkül eljut a foglalásig vagy a Számlázz.hu-ig,
    vagy a megerősítő ablak nem mondja meg; egy számla, vagy az álszámlázós végszámla megáll; a kapcsolóval nem megy ki.
  */
  it("FINAL-PAUSED: a live final invoice without its own switch is refused in the window and at the issue, before any call", async () => {
    const final = {
      documentType: "FINAL_INVOICE",
      referencedInvoice: {
        id: "adv-1",
        documentType: "ADVANCE_INVOICE",
        invoiceNumber: "E-ELO-1",
        grossAmount: d("381"),
        currency: "HUF",
        lines: advanceLines("300"),
        correctionInvoices: [] as { id: string }[],
      },
    };
    for (const env of [
      { BILLING_ISSUE_ENABLED: "true" },
      {
        BILLING_ISSUE_ENABLED: "true",
        BILLING_FINAL_INVOICE_ISSUE_ENABLED: "1",
      },
    ]) {
      const paused = setup({ over: final, env });
      await assert.rejects(
        () => paused.service.summary("doc-1", new Date("2026-11-11T09:00:00Z")),
        /végszámla kiállítása átmenetileg szünetel/,
      );
      await assert.rejects(
        () => issue(paused.service),
        /végszámla kiállítása átmenetileg szünetel/,
      );
      assert.deepEqual(
        [paused.calls.claim, paused.calls.generate, paused.calls.resolve],
        [0, 0, 0],
      );
    }
    // a plain invoice on the same switch goes, and the switch lets the final invoice go
    const invoice = setup({ env: { BILLING_ISSUE_ENABLED: "true" } });
    assert.equal((await issue(invoice.service)).status, "ISSUED");
    const on = setup({ over: final });
    assert.equal((await issue(on.service)).status, "ISSUED");
    assert.equal(on.calls.generate, 1);
    // with the switch the final invoice goes WITH its deduction line (#3532): the advance's 381 is taken off
    assert.match(
      on.calls.xml[0]!,
      /<megnevezes>Előleg levonása \(E-ELO-1, 27% ÁFA\)<\/megnevezes>[\s\S]*?<bruttoErtek>-381<\/bruttoErtek>/,
    );
  });

  it("FINAL-PAUSED: the stub (test server) issues a final invoice without the switch", async () => {
    const { service } = setup({
      over: {
        documentType: "FINAL_INVOICE",
        referencedInvoice: {
          id: "adv-1",
          documentType: "ADVANCE_INVOICE",
          invoiceNumber: "E-ELO-1",
          grossAmount: d("381"),
          currency: "HUF",
          lines: advanceLines("300"),
          correctionInvoices: [] as { id: string }[],
        },
      },
      env: { SZAMLAZZ_AGENT_MODE: "stub" },
    });
    assert.equal((await issue(service)).status, "ISSUED");
  });

  /*
    AZ ELŐLEGEZETT MUNKA SIMA SZÁMLÁJA (L6, barracuda 75050; acrobot 75051): ugyanarra a munkára már van kiállított előleg élő
    végszámla nélkül. MI PIROSÍT: a sima számla a teljes összegre mégis eljut a foglalásig vagy a Számlázz.hu-ig, vagy a megerősítő
    ablak nem mondja meg; a kérdés nem a vevővel, a projekttel és a hivatkozással megy; egy végszámla vagy egy előleg is megáll; a
    Számlázz.hu felületén sztornózott előleg mellett is megáll.
  */
  it("L6: a plain invoice for work with an open advance is refused in the window and at the issue, before any call", async () => {
    const open = { invoiceNumber: "E-ELO-7", reference: "AJ-2026-0015" };
    const blocked = setup({
      openAdvance: open,
      over: {
        sourceType: "PROJECT",
        sourceId: "proj-1",
        reference: "AJ-2026-0015",
      },
    });
    await assert.rejects(
      () => blocked.service.summary("doc-1", new Date("2026-11-11T09:00:00Z")),
      /AJ-2026-0015.*E-ELO-7.*végszámla kell/,
    );
    await assert.rejects(() => issue(blocked.service), /E-ELO-7.*kétszer/);
    assert.deepEqual(
      [blocked.calls.claim, blocked.calls.generate, blocked.calls.resolve],
      [0, 0, 0],
    );
    assert.deepEqual(blocked.calls.openAdvanceFor[0], {
      id: "doc-1",
      customerId: "cust-1",
      projectId: "proj-1",
      reference: "AJ-2026-0015",
    });
    // no open advance: it goes
    const free = setup({});
    assert.equal((await issue(free.service)).status, "ISSUED");
    // the advance was stornoed on Számlázz.hu (feed): it goes
    const feed = setup({ openAdvance: open, feedCancelled: true });
    assert.equal((await issue(feed.service)).status, "ISSUED");
  });

  it("L6: only a plain invoice asks; an advance invoice does not", async () => {
    const advance = setup({
      openAdvance: { invoiceNumber: "E-ELO-7", reference: null },
      over: { documentType: "ADVANCE_INVOICE" },
    });
    assert.equal((await issue(advance.service)).status, "ISSUED");
    assert.equal(advance.calls.openAdvanceFor.length, 0);
  });

  /*
    A VÉGSZÁMLA ELŐLEGE KÖZBEN SZTORNÓZHATÓ (barracuda, #1672). MI PIROSÍT: egy
    sztornózott előleget levonó végszámla elmegy a Számlázz.hu-ra.
  */
  it("a final invoice whose advance was stornoed meanwhile, in the OS or on Számlázz.hu, is not sent", async () => {
    const advance = {
      id: "adv-1",
      documentType: "ADVANCE_INVOICE",
      invoiceNumber: "E-ELO-1",
      grossAmount: d("381"),
      lines: advanceLines("300"),
      currency: "HUF",
      correctionInvoices: [] as { id: string }[],
    };
    const final = (over: Record<string, unknown>) => ({
      documentType: "FINAL_INVOICE",
      referencedInvoice: { ...advance, ...over },
    });
    for (const s of [
      setup({ over: final({ correctionInvoices: [{ id: "st-1" }] }) }),
      setup({ over: final({}), feedCancelled: true }),
    ]) {
      await assert.rejects(() => issue(s.service), /E-ELO-1.*sztornózták/);
      assert.deepEqual([s.calls.claim, s.calls.generate], [0, 0]);
    }
    const ok = setup({ over: final({}) });
    assert.equal((await issue(ok.service)).status, "ISSUED");
    assert.equal(ok.calls.generate, 1);
  });

  /*
    A FOGLALÁS UTÁNI VISSZAOLVASÁS (barracuda, #1674): a sztornó az őr és a
    foglalás között indult el. MI PIROSÍT: a végszámla ilyenkor is elmegy, vagy
    ISSUING-ben ragad ahelyett, hogy elutasítottra váltana.
  */
  it("a storno of the advance started between the guard and the claim stops the final invoice after its claim", async () => {
    const advance = {
      id: "adv-1",
      documentType: "ADVANCE_INVOICE",
      invoiceNumber: "E-ELO-1",
      grossAmount: d("381"),
      lines: advanceLines("300"),
      currency: "HUF",
      correctionInvoices: [] as { id: string }[],
    };
    for (const late of ["OS", "FEED"] as const) {
      const s = setup({
        over: { documentType: "FINAL_INVOICE", referencedInvoice: advance },
        stornoAfterClaim: late,
      });
      await assert.rejects(
        () => issue(s.service),
        /E-ELO-1.*sztornózása időközben elindult/,
        late,
      );
      assert.deepEqual([s.calls.claim, s.calls.generate], [1, 0], late);
      assert.equal(s.calls.failed.length, 1, late);
      assert.match(s.calls.failed[0]!, /időközben elindult/);
    }
    // nem végszámlán a visszaolvasás nem állít meg semmit
    const plain = setup({ stornoAfterClaim: "OS" });
    assert.equal((await issue(plain.service)).status, "ISSUED");
  });

  /*
    CÉGNEK ADÓSZÁM NÉLKÜL NINCS SZÁMLA (kártya aaf4f09d; Balázs, 2026-11-04). MI
    PIROSÍT: ha a céges, adószám nélküli vevő számlája foglal vagy Számlázz.hu-t
    hív; ha a magánszemély, a magyar vagy a közösségi adószámos cég elakad.
  */
  it("TAX-GATE: without a tax number only an explicitly marked person goes out; the rest is refused before the claim", async () => {
    const base = row().customer;
    const nincsAdo = { taxNumber: null, euTaxNumber: null };
    for (const [nev, customer] of [
      ["cég", { ...base, ...nincsAdo, type: "COMPANY", partner: null }],
      [
        "ismeretlen típus",
        { ...base, ...nincsAdo, type: undefined, partner: null },
      ],
      [
        "partner-tükör magánszemély típussal",
        {
          ...base,
          ...nincsAdo,
          displayName: "Fővárosi Állat- és Növénykert",
          type: "PERSON",
          partner: { id: "supplier-zoo" },
        },
      ],
      [
        "magánszemély cégformájú névvel",
        { ...base, ...nincsAdo, type: "PERSON", partner: null },
      ],
    ] as const) {
      const { service, calls } = setup({ over: { customer } });
      await assert.rejects(
        () => issue(service),
        (error: unknown) =>
          error instanceof BadRequestException &&
          error.message.startsWith("A vevőnek nincs adószáma:"),
        nev,
      );
      assert.deepEqual([calls.claim, calls.generate], [0, 0], nev);
    }
  });

  it("TAX-GATE: the reason names a same-named partner's tax number, where to copy it from", async () => {
    // Luca, 2026-11-04 13:53 UTC: the old customer row was picked, the partner had the number
    const { service, calls } = setup({
      over: {
        customer: {
          ...row().customer,
          displayName: "Fővárosi Állat- és Növénykert",
          taxNumber: null,
          euTaxNumber: null,
          type: "COMPANY",
          partner: null,
        },
      },
      partnerHint: {
        partnerName: "Fővárosi Állat- és Növénykert",
        taxNumber: "15490658-2-42",
      },
    });
    await assert.rejects(
      () => issue(service),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes(
          "A Partnerek között Fővárosi Állat- és Növénykert a(z) 15490658-2-42 adószámmal szerepel",
        ),
    );
    assert.deepEqual([calls.claim, calls.generate], [0, 0]);
  });

  it("TAX-GATE: an explicitly marked person, or a buyer with a Hungarian or an EU tax number, goes out", async () => {
    const base = row().customer;
    for (const customer of [
      {
        ...base,
        displayName: "Kovács Anna",
        type: "PERSON",
        taxNumber: null,
        euTaxNumber: null,
        partner: null,
      },
      {
        ...base,
        type: "COMPANY",
        taxNumber: "12345678-2-42",
        euTaxNumber: null,
      },
      {
        ...base,
        type: "COMPANY",
        taxNumber: null,
        euTaxNumber: "DE123456789",
        partner: { id: "supplier-1" },
      },
    ]) {
      const { service, calls } = setup({ over: { customer } });
      const detail = await issue(service);
      assert.equal(detail.status, "ISSUED", JSON.stringify(customer));
      assert.equal(calls.generate, 1, JSON.stringify(customer));
    }
  });

  it("does not call Számlázz.hu while the switch is off", async () => {
    const { service, calls } = setup({ env: {} });
    await assert.rejects(() => issue(service), ConflictException);
    assert.deepEqual([calls.claim, calls.generate], [0, 0]);
  });

  it("issues once: the number, the sent amounts, the buyer, the PDF, and an e-invoice waiting to be sent", async () => {
    const { service, calls } = setup();
    const detail = await issue(service);
    assert.equal(calls.generate, 1);
    assert.equal(detail.status, "ISSUED");
    const [issued] = calls.issued as Array<Record<string, unknown>>;
    assert.equal(issued!.invoiceNumber, "E-TEST-2026-1");
    assert.equal(issued!.emailStatus, "PENDING");
    assert.deepEqual(issued!.totals, {
      netAmount: "1000",
      vatAmount: "270",
      grossAmount: "1270",
    });
    assert.deepEqual(issued!.lines, [
      {
        lineId: "line-1",
        netAmount: "1000.00",
        vatAmount: "270.00",
        grossAmount: "1270.00",
      },
    ]);
    assert.equal((issued!.buyer as { zip: string }).zip, "1011");
    assert.equal(calls.pdf.length, 2); // stored, then its key written
  });

  it("books the stock once the document is issued", async () => {
    const { service, calls } = setup();
    await issue(service);
    assert.equal(calls.stock, 1);
  });

  /*
    A STORE THAT REFUSES THE PDF (card 3e5e85d0, acrobot 63239 (a)): the invoice exists at Számlázz.hu, so it must stay issued
    here, recorded, with its stock booked; only the PDF is missing, and the PDF endpoint fetches it again later. WHAT TURNS THIS
    RED: the refusal undoing or failing the issue, or a PDF key recorded for a file that was never written.
  */
  it("keeps the issued document, without a PDF key, when the document store refuses the PDF", async () => {
    const { service, calls } = setup({ storeRefuses: true });
    const detail = await issue(service);
    assert.equal(detail.status, "ISSUED");
    assert.equal(calls.issued.length, 1);
    assert.equal(calls.stock, 1);
    assert.deepEqual(calls.pdf, []);
  });

  it("keeps the issued document when the stock booking fails", async () => {
    const { service, calls } = setup({ stockFails: true });
    const detail = await issue(service);
    assert.equal(detail.status, "ISSUED");
    assert.equal(calls.issued.length, 1);
  });

  it("retries the stock booking on a second click, without a second Számlázz.hu call", async () => {
    const { service, calls } = setup({ status: "ISSUED" });
    await issue(service);
    assert.deepEqual([calls.stock, calls.generate], [1, 0]);
  });

  it("keeps Számlázz.hu's customer-account link for {document_link}, https only", async () => {
    const link = "https://www.szamlazz.hu/szamla/?page=vevoifiok&azon=abc";
    for (const [given, stored] of [
      [link, link],
      [undefined, null],
      ["http://www.szamlazz.hu/x", null],
      ["javascript:alert(1)", null],
    ] as const) {
      const { service, calls } = setup({
        respond: async () => ({
          successful: true,
          invoiceNumber: "E-TEST-2026-1",
          netTotal: 1000,
          grossTotal: 1270,
          customerAccountUrl: given,
        }),
      });
      await issue(service);
      assert.equal(
        (calls.issued[0] as { externalUrl: unknown }).externalUrl,
        stored,
        String(given),
      );
    }
  });

  it("marks a paper invoice as not needing an e-mail", async () => {
    const { service, calls } = setup({ format: "PAPER" });
    await issue(service);
    assert.equal(
      (calls.issued[0] as { emailStatus: string }).emailStatus,
      "NOT_REQUIRED",
    );
  });

  it("returns an issued document again without a second call", async () => {
    const { service, calls } = setup({ status: "ISSUED" });
    const detail = await issue(service);
    assert.equal(detail.status, "ISSUED");
    assert.deepEqual([calls.claim, calls.generate], [0, 0]);
  });

  it("refuses a document whose issue is already running, and one refused before, without a call", async () => {
    for (const status of ["ISSUING", "ISSUE_FAILED"]) {
      const { service, calls } = setup({ status });
      await assert.rejects(() => issue(service), ConflictException, status);
      assert.equal(calls.generate, 0, status);
    }
  });

  it("makes no call when the claim fails (saved since, or a second click)", async () => {
    const { service, calls } = setup({ claim: false });
    await assert.rejects(() => issue(service), ConflictException);
    assert.equal(calls.generate, 0);
  });

  it("marks a refusal as ISSUE_FAILED with Számlázz.hu's own reason", async () => {
    const { service, calls } = setup({
      respond: async () => ({
        successful: false,
        errorCode: "57",
        errorMessage: "XML beolvasási hiba.",
      }),
    });
    await assert.rejects(() => issue(service), BadRequestException);
    assert.equal(calls.failed.length, 1);
    assert.match(calls.failed[0]!, /57.*XML beolvasási hiba/);
    assert.equal(calls.issued.length, 0);
  });

  it("leaves an unknown outcome ISSUING for a person, and does not retry", async () => {
    const { service, calls } = setup({
      respond: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await assert.rejects(() => issue(service), ServiceUnavailableException);
    assert.deepEqual(
      [calls.generate, calls.unknown.length, calls.failed.length],
      [1, 1, 0],
    );
  });

  it("treats a success without a number as unknown, not as issued", async () => {
    const { service, calls } = setup({
      respond: async () => ({ successful: true }),
    });
    await assert.rejects(() => issue(service), ServiceUnavailableException);
    assert.deepEqual([calls.issued.length, calls.unknown.length], [0, 1]);
  });
});

/**
 * THE CONFIRMATION WINDOW (card 7ba97e0d; Balázs 2026-11-11 11:12-11:14 UTC). WHAT TURNS IT RED: the window shows
 * values the issue does not send; a buyer changed after the window opened is issued anyway; a future issue date or a
 * due date before it reaches Számlázz.hu; the confirmed dates do not reach the invoice (XML) or the stored document;
 * a card payment keeps a due date apart from the issue date; an internal caller without a window gets a changed request.
 */
/*
  NO NEGATIVE DOCUMENT FOR A WEBSHOP ORDER (card d305e78a). MI PIROSÍT: a saved webshop draft below zero reaches the claim or
  Számlázz.hu; the guard touches a draft that is not a webshop order's.
*/
describe("a webshop order's draft below zero", () => {
  const below = (over: Record<string, unknown>) => ({
    ...over,
    lines: [
      {
        ...(row().lines[0] as unknown as Record<string, unknown>),
        unitNet: d("-500"),
        netAmount: d("-500"),
        vatAmount: d("-135"),
        grossAmount: d("-635"),
      },
    ],
  });

  it("is refused before the claim, Számlázz.hu is not called", async () => {
    for (const documentType of ["INVOICE", "PROFORMA"]) {
      const { service, calls } = setup({
        over: below({ ...webshopRow, documentType }),
      });
      await assert.rejects(
        issue(service),
        (error: unknown) =>
          error instanceof ConflictException &&
          /végösszege negatív/.test(error.message),
      );
      assert.deepEqual([calls.claim, calls.generate], [0, 0]);
    }
  });

  it("leaves a document of no webshop order alone", async () => {
    const { service, calls } = setup({ over: below({}) });
    await issue(service);
    assert.equal(calls.generate, 1);
  });
});

describe("the invoice confirmation (card 7ba97e0d)", () => {
  const NOW = new Date("2026-11-11T09:00:00Z");
  const tag = (xml: string, name: string) =>
    new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1] ?? null;

  // card 24a40d20: a webshop document whose lines name no product (the final invoice made in Számlázás) takes no stock
  it("a webshop invoice with no product on any line says it takes nothing from stock, only with the switch on", async () => {
    const webshop = { sourceType: "WEBSHOP_ORDER", sourceId: "order_38" };
    const off = await setup({ over: webshop }).service.summary("doc-1", NOW);
    assert.equal(off.stockWarnings, undefined);
    const env = { ...ON, WEBSHOP_STOCK_SETTLE: "on" };
    const warned = await setup({ over: webshop, env }).service.summary(
      "doc-1",
      NOW,
    );
    assert.equal(warned.stockWarnings?.length, 1);
    const manual = await setup({ env }).service.summary("doc-1", NOW);
    assert.equal(manual.stockWarnings, undefined);
    const withProduct = await setup({
      over: {
        ...webshop,
        lines: row().lines.map((line) => ({ ...line, productId: "p1" })),
      },
      env,
    }).service.summary("doc-1", NOW);
    assert.equal(withProduct.stockWarnings, undefined);
  });

  // the test server's stub issuer (75969): the window says no real document is made; the live one says nothing new
  it("the stub issuer marks the summary as the test issuer; the live one does not", async () => {
    const stub = await setup({
      env: { SZAMLAZZ_AGENT_MODE: "stub" },
    }).service.summary("doc-1", NOW);
    assert.equal(stub.testIssuer, true);
    const live = await setup().service.summary("doc-1", NOW);
    assert.equal("testIssuer" in live, false);
  });

  it("the summary is the builder's: buyer, address, tax number, today as the issue date, the draft's dates and method; a past due date from today", async () => {
    const { service } = setup();
    const summary = await service.summary("doc-1", NOW);
    assert.deepEqual(
      { ...summary, fingerprint: summary.fingerprint.length },
      {
        buyerName: "Kitalált Kft.",
        buyerAddress: "1011 Budapest, Fő utca 1.",
        buyerTaxNumber: "12345678-2-42",
        buyerEuTaxNumber: null,
        // no billing e-mail on the partner: the e-mail it has (S2, the send address)
        buyerEmail: "vevo@example.com",
        issueDate: "2026-11-11",
        fulfillmentDate: "2026-09-30",
        // the draft's 2026-10-08 is past: today plus the buyer's 30 days (acrobot 47091)
        dueDate: "2026-12-11",
        paymentMethod: "Átutalás",
        showsPaymentFields: true,
        dueDateFollowsIssueDate: false,
        fingerprint: 64,
      },
    );
  });

  it("the proposed due date: the draft's when not past; past, today plus the buyer's days, or eight without them", async () => {
    const later = setup({
      over: { dueDate: new Date("2026-11-25T00:00:00Z") },
    });
    assert.equal(
      (await later.service.summary("doc-1", NOW)).dueDate,
      "2026-11-25",
    );
    const none = setup({ paymentDueDays: null });
    assert.equal(
      (await none.service.summary("doc-1", NOW)).dueDate,
      "2026-11-19",
    );
    assert.deepEqual(none.calls.paymentDaysFor, ["cust-1"]);
  });

  it("the summary refuses what the issue would refuse, with the issue's own sentence", async () => {
    await assert.rejects(
      () => setup({ status: "ISSUED" }).service.summary("doc-1", NOW),
      ConflictException,
    );
    await assert.rejects(
      () => setup({ over: { customer: null } }).service.summary("doc-1", NOW),
      /A bizonylathoz nincs partner rendelve\./,
    );
  });

  /*
    A VEVŐ MÁS NYITOTT ELŐLEGE, LÁGY JELZÉS (barracuda 75116, acrobot 75119): egy sima számla, aminek a hivatkozása és a projektje
    NEM egyezik a vevő nyitott előlegével (a kolléga a nulláról írja). MI PIROSÍT: az ablak nem nevezi meg az előleget; a "másik
    munka" jelölés nélkül az ablakos kiállítás eljut a foglalásig; a jelöléssel nem megy ki; a webshop-számla vagy egy ablak nélküli
    belső hívó is megáll; a Számlázz.hu felületén sztornózott előleg is megjelenik.
  */
  it("SOFT: a plain invoice next to the buyer's other open advance names it in the window and goes only with 'másik munka'", async () => {
    const advances = [{ invoiceNumber: "E-ELO-9", reference: "AJ-MASIK" }];
    const asked = setup({ customerAdvances: advances });
    const summary = await asked.service.summary("doc-1", NOW);
    assert.deepEqual(summary.openAdvances, advances);
    const confirmation = {
      issueDate: summary.issueDate,
      fulfillmentDate: summary.fulfillmentDate,
      dueDate: summary.dueDate,
      fingerprint: summary.fingerprint,
    };
    await assert.rejects(
      () =>
        asked.service.issue(
          "doc-1",
          "2026-09-30T10:00:00.000Z",
          USER,
          confirmation,
          NOW,
        ),
      /E-ELO-9.*jelöld az ablakban/,
    );
    assert.deepEqual([asked.calls.claim, asked.calls.generate], [0, 0]);
    const marked = setup({ customerAdvances: advances });
    const issued = await marked.service.issue(
      "doc-1",
      "2026-09-30T10:00:00.000Z",
      USER,
      { ...confirmation, otherWorkConfirmed: true },
      NOW,
    );
    assert.equal(issued.status, "ISSUED");
    // no window (an internal caller): it goes, as before
    assert.equal(
      (await issue(setup({ customerAdvances: advances }).service)).status,
      "ISSUED",
    );
  });

  it("SOFT: no question for a webshop order's invoice, an advance invoice, or an advance stornoed on Számlázz.hu", async () => {
    const advances = [{ invoiceNumber: "E-ELO-9", reference: null }];
    const webshop = setup({
      customerAdvances: advances,
      over: { sourceType: "WEBSHOP_ORDER", sourceId: "order_1" },
    });
    assert.equal(
      (await webshop.service.summary("doc-1", NOW)).openAdvances,
      undefined,
    );
    const advance = setup({
      customerAdvances: advances,
      over: { documentType: "ADVANCE_INVOICE" },
    });
    assert.equal(
      (await advance.service.summary("doc-1", NOW)).openAdvances,
      undefined,
    );
    const feed = setup({ customerAdvances: advances, feedCancelled: true });
    assert.equal(
      (await feed.service.summary("doc-1", NOW)).openAdvances,
      undefined,
    );
  });

  /*
    SOK NYITOTT ELŐLEG (barracuda kapu 6.2, acrobot 75249): az ablak legfeljebb ötöt nevezett meg, a LEGRÉGEBBIEKET, és nem mondta, hogy
    van még. MI PIROSÍT: nem az első öt (a tároló a legújabbat adja elöl) áll a listán; a Számlázz.hu-n sztornózott elfoglal egy helyet;
    a többi száma hiányzik vagy rossz; öt vagy kevesebb előlegnél megjelenik a szám.
  */
  it("SOFT: many open advances: the newest five named, a stornoed one skipped, the rest counted", async () => {
    const advances = Array.from({ length: 8 }, (_, index) => ({
      invoiceNumber: `E-ELO-${8 - index}`,
      reference: null,
    }));
    const many = setup({
      customerAdvances: advances,
      feedCancelledNumbers: ["E-ELO-6"],
    });
    const summary = await many.service.summary("doc-1", NOW);
    assert.deepEqual(
      summary.openAdvances?.map((advance) => advance.invoiceNumber),
      ["E-ELO-8", "E-ELO-7", "E-ELO-5", "E-ELO-4", "E-ELO-3"],
    );
    assert.equal(summary.openAdvancesMore, 2);
    const five = setup({ customerAdvances: advances.slice(0, 5) });
    const fewer = await five.service.summary("doc-1", NOW);
    assert.equal(fewer.openAdvances?.length, 5);
    assert.equal(fewer.openAdvancesMore, undefined);
  });

  it("the confirmed dates go into the invoice and the stored document; an earlier issue day is stored at its noon", async () => {
    const { service, calls } = setup();
    const { fingerprint } = await service.summary("doc-1", NOW);
    await service.issue(
      "doc-1",
      "2026-09-30T10:00:00.000Z",
      USER,
      {
        issueDate: "2026-11-10",
        fulfillmentDate: "2026-11-05",
        dueDate: "2026-11-20",
        fingerprint,
      },
      NOW,
    );
    const xml = calls.xml[0]!;
    assert.deepEqual(
      [
        tag(xml, "keltDatum"),
        tag(xml, "teljesitesDatum"),
        tag(xml, "fizetesiHataridoDatum"),
      ],
      ["2026-11-10", "2026-11-05", "2026-11-20"],
    );
    // the XSD order: keltDatum is the header's first element
    assert.ok(xml.indexOf("<keltDatum>") < xml.indexOf("<teljesitesDatum>"));
    const stored = calls.issued[0] as {
      issueDate: Date;
      fulfillmentDate: Date;
      dueDate: Date;
    };
    assert.deepEqual(
      [
        stored.issueDate.toISOString(),
        stored.fulfillmentDate.toISOString(),
        stored.dueDate.toISOString(),
      ],
      [
        "2026-11-10T12:00:00.000Z",
        "2026-11-05T00:00:00.000Z",
        "2026-11-20T00:00:00.000Z",
      ],
    );
  });

  it("today as the issue date keeps the moment of the issue, as before", async () => {
    const { service, calls } = setup();
    const { fingerprint } = await service.summary("doc-1", NOW);
    const before = Date.now();
    await service.issue(
      "doc-1",
      "2026-09-30T10:00:00.000Z",
      USER,
      {
        issueDate: "2026-11-11",
        fulfillmentDate: "2026-09-30",
        dueDate: "2026-11-19",
        fingerprint,
      },
      NOW,
    );
    assert.ok(
      (calls.issued[0] as { issueDate: Date }).issueDate.getTime() >= before,
    );
  });

  it("a buyer changed after the window opened stops the issue before Számlázz.hu", async () => {
    const { fingerprint } = await setup().service.summary("doc-1", NOW);
    const changed = setup({
      over: {
        customer: { ...(row().customer as object), companyName: "Másik Kft." },
      },
    });
    await assert.rejects(
      () =>
        changed.service.issue(
          "doc-1",
          "2026-09-30T10:00:00.000Z",
          USER,
          {
            issueDate: "2026-11-11",
            fulfillmentDate: "2026-09-30",
            dueDate: "2026-10-08",
            fingerprint,
          },
          NOW,
        ),
      /megváltoztak, mióta megnyitottad/,
    );
    assert.deepEqual([changed.calls.generate, changed.calls.claim], [0, 0]);
  });

  it("an e-mail changed after the window opened stops the issue too: the window showed where it sends", async () => {
    const { fingerprint } = await setup().service.summary("doc-1", NOW);
    const changed = setup({
      over: {
        customer: {
          ...(row().customer as object),
          billingEmail: "masik@example.com",
        },
      },
    });
    await assert.rejects(
      () =>
        changed.service.issue(
          "doc-1",
          "2026-09-30T10:00:00.000Z",
          USER,
          {
            issueDate: "2026-11-11",
            fulfillmentDate: "2026-09-30",
            dueDate: "2026-11-19",
            fingerprint,
          },
          NOW,
        ),
      /megváltoztak, mióta megnyitottad/,
    );
    assert.equal(changed.calls.generate, 0);
  });

  it("with a send address of its own (the webshop proforma), the window and the digest are that address, not the buyer's", async () => {
    const ORDER = "rendeles@example.com";
    const summary = await setup().service.summary("doc-1", NOW, ORDER);
    assert.equal(summary.buyerEmail, ORDER);
    const confirmed = {
      issueDate: "2026-11-11",
      fulfillmentDate: "2026-09-30",
      dueDate: "2026-11-19",
      fingerprint: summary.fingerprint,
    };
    // the buyer's billing address changed: not the one the window named, so the issue goes on
    const billingChanged = setup({
      over: {
        customer: {
          ...(row().customer as object),
          billingEmail: "masik@example.com",
        },
      },
    });
    await billingChanged.service.issue(
      "doc-1",
      "2026-09-30T10:00:00.000Z",
      USER,
      confirmed,
      NOW,
      ORDER,
    );
    assert.equal(billingChanged.calls.generate, 1);
    // the address the window named changed: the issue stops before Számlázz.hu
    const orderChanged = setup();
    await assert.rejects(
      () =>
        orderChanged.service.issue(
          "doc-1",
          "2026-09-30T10:00:00.000Z",
          USER,
          confirmed,
          NOW,
          "uj-cim@example.com",
        ),
      /megváltoztak, mióta megnyitottad/,
    );
    assert.equal(orderChanged.calls.generate, 0);
  });

  it("dates the rule refuses never reach Számlázz.hu", async () => {
    const { service, calls } = setup();
    const { fingerprint } = await service.summary("doc-1", NOW);
    for (const dates of [
      {
        issueDate: "2026-11-12",
        fulfillmentDate: "2026-11-11",
        dueDate: "2026-11-20",
      },
      {
        issueDate: "2026-11-11",
        fulfillmentDate: "2026-11-11",
        dueDate: "2026-11-10",
      },
    ])
      await assert.rejects(
        () =>
          service.issue(
            "doc-1",
            "2026-09-30T10:00:00.000Z",
            USER,
            { ...dates, fingerprint },
            NOW,
          ),
        BadRequestException,
        JSON.stringify(dates),
      );
    assert.equal(calls.generate, 0);
  });

  it("a card payment is due on the issue date, whatever due date came", async () => {
    const { service, calls } = setup({ over: { paymentMethod: "Bankkártya" } });
    const summary = await service.summary("doc-1", NOW);
    assert.equal(summary.dueDateFollowsIssueDate, true);
    await service.issue(
      "doc-1",
      "2026-09-30T10:00:00.000Z",
      USER,
      {
        issueDate: "2026-11-10",
        fulfillmentDate: "2026-11-10",
        dueDate: "2026-12-31",
        fingerprint: summary.fingerprint,
      },
      NOW,
    );
    assert.equal(tag(calls.xml[0]!, "fizetesiHataridoDatum"), "2026-11-10");
  });

  it("an internal caller without a window issues as before: no keltDatum, the draft's dates", async () => {
    const { service, calls } = setup();
    await issue(service);
    const xml = calls.xml[0]!;
    assert.deepEqual(
      [
        tag(xml, "keltDatum"),
        tag(xml, "teljesitesDatum"),
        tag(xml, "fizetesiHataridoDatum"),
      ],
      [null, "2026-09-30", "2026-10-08"],
    );
    assert.equal("fulfillmentDate" in (calls.issued[0] as object), false);
  });
  /*
    A KIFIZETETT DÍJBEKÉRŐBŐL KÉSZÜLŐ ELŐLEGSZÁMLA (kártya 00926d89, Balázs kérése; barracuda #2638: a `fizetve` a TELJES kiegyenlítést
    állítja). MI PIROSÍT: ha a jelző kimarad egy teljesen kifizetett díjbekérőből; ha RÉSZFIZETÉSNÉL, más pénznemnél, sztornózott vagy
    ismeretlen állapotú díjbekérőnél is menne (a "van rajta fizetés" alak); ha a határidő a vázlaté marad; ha a nem előleg-bizonylat
    (számla) egyáltalán megkérdezné a feedet; ha az ablak összesítője nem követné a kiállítás napját.
  */
  const advance = (over: Record<string, unknown> = {}) => ({
    documentType: "ADVANCE_INVOICE",
    proformaInvoice: { invoiceNumber: "D-CRPR-7" },
    ...over,
  });
  const confirmed = (fingerprint: string) => ({
    issueDate: "2026-11-10",
    fulfillmentDate: "2026-11-10",
    dueDate: "2026-12-31",
    fingerprint,
  });

  it("an advance whose gross the proforma's payment REACHES (exact or more): fizetve, due on the confirmed issue date", async () => {
    for (const paid of ["1270", "2000"]) {
      const { service, calls } = setup({
        over: advance(),
        proformaFacts: { paid },
      });
      const summary = await service.summary("doc-1", NOW);
      assert.equal(summary.dueDateFollowsIssueDate, true, paid);
      assert.equal(summary.dueDate, summary.issueDate, paid);
      await service.issue(
        "doc-1",
        "2026-09-30T10:00:00.000Z",
        USER,
        confirmed(summary.fingerprint),
        NOW,
      );
      const xml = calls.xml[0]!;
      assert.equal(tag(xml, "fizetve"), "true", paid);
      assert.equal(tag(xml, "fizetesiHataridoDatum"), "2026-11-10", paid);
      assert.equal(tag(xml, "elolegszamla"), "true", paid);
      assert.deepEqual(calls.proformaFactsFor, ["D-CRPR-7", "D-CRPR-7"], paid);
      assert.equal(
        (calls.issued[0] as { dueDate: Date }).dueDate
          .toISOString()
          .slice(0, 10),
        "2026-11-10",
        paid,
      );
    }
  });

  it("a part payment, another currency, a cancelled proforma or no feed row: nothing changes (no fizetve, the draft's due date)", async () => {
    const cases = [
      { name: "part payment", facts: { paid: "1000" } },
      { name: "one forint short", facts: { paid: "1269.99" } },
      { name: "nothing paid", facts: { paid: "0" } },
      { name: "other currency", facts: { paid: "1270", currency: "EUR" } },
      { name: "cancelled", facts: { paid: "1270", cancelled: true } },
      { name: "no feed row", facts: null },
    ];
    for (const { name, facts } of cases) {
      const { service, calls } = setup({
        over: advance(),
        proformaFacts: facts,
      });
      const summary = await service.summary("doc-1", NOW);
      assert.equal(summary.dueDateFollowsIssueDate, false, name);
      await service.issue(
        "doc-1",
        "2026-09-30T10:00:00.000Z",
        USER,
        confirmed(summary.fingerprint),
        NOW,
      );
      const xml = calls.xml[0]!;
      assert.equal(tag(xml, "fizetve"), null, name);
      assert.equal(tag(xml, "fizetesiHataridoDatum"), "2026-12-31", name);
    }
  });

  it("an internal caller without a window: a fully paid advance is dated today all the same", async () => {
    const { service, calls } = setup({
      over: advance(),
      proformaFacts: { paid: "1270" },
    });
    await service.issue(
      "doc-1",
      "2026-09-30T10:00:00.000Z",
      USER,
      undefined,
      NOW,
    );
    const xml = calls.xml[0]!;
    assert.equal(tag(xml, "fizetve"), "true");
    assert.equal(tag(xml, "fizetesiHataridoDatum"), budapestDayKey(NOW));
  });

  it("an invoice (not an advance) never asks the feed and never carries fizetve", async () => {
    const { service, calls } = setup({
      over: { proformaInvoice: { invoiceNumber: "D-CRPR-7" } },
      proformaFacts: { paid: "1270" },
    });
    await issue(service);
    assert.deepEqual(calls.proformaFactsFor, []);
    assert.equal(tag(calls.xml[0]!, "fizetve"), null);
  });
});
