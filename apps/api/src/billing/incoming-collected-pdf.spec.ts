import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ConflictException,
  NotFoundException,
  StreamableFile,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";

import { IncomingBillingDocumentsController } from "./incoming-billing-documents.controller.js";
import { ATTACH_PREFIX } from "./incoming-pdf-attach.js";
import {
  collectedPdfIds,
  collectedPdfIndex,
  type CollectedDocument,
} from "./incoming-collected-pdf.js";

/**
 * A BEGYŰJTÖTT PDF A BEJÖVŐ SZÁMLÁHOZ (Balázs, 2026-10-04: a KS26/11679
 * „nincs PDF”-et mutatott, holott a levélből be volt gyűjtve). Kitalált
 * számok és adószámok; a 12805637 az élő esetet utánozza, de csak alakra.
 *
 * MI PIROSÍT: ha a párosítás csak a számlaszámot nézi (egy másik szállító
 * azonos számú számlája kiadódna); ha a feed saját dokumentuma begyűjtöttnek
 * számít; ha a feed PDF-je nem kap elsőbbséget; ha egy nem PDF tartalom
 * kimegy; ha a lista vagy a végpont nem látja a begyűjtött PDF-et.
 */

const doc = (over: Partial<CollectedDocument> = {}): CollectedDocument => ({
  id: "col-1",
  fileName: "KS2611679.pdf",
  createdAt: new Date("2026-10-02T08:00:00Z"),
  textReading: {
    invoiceNumber: "KS26/11679",
    numberFrom: "LABEL",
    supplierTaxNumber: "12805637-2-13",
  },
  importResult: null,
  ...over,
});

const bill = {
  documentNumber: "KS26/11679",
  supplierTaxNumber: "12805637-2-13",
  sourceDocumentId: "feed-1",
};

describe("collectedPdfIds", () => {
  /*
    A FIZETÉSI FELSZÓLÍTÁS NEM A SZÁMLA PDF-JE (kártya 67fb09ca; a GLS dunning@ levelei élesen ugyanazt a számlaszámot olvassák ki).
    MI PIROSÍT: a korábban érkezett felszólítás áll elöl a számla PDF-jeként; a feladó "Név <cím>" alakja átmegy; a fájlnév-alapú
    felszólítás jelölt marad; egy a szót csak a domainben viselő feladó kimarad.
  */
  it("leaves out a payment reminder, by its sender or its file name, though it arrived first", () => {
    const reminder = doc({
      id: "dunning-1",
      fileName: "100031291_20261210.pdf",
      createdAt: new Date("2026-10-01T08:00:00Z"),
      sender: "GLS Hungary <dunning@gls-hungary.com>",
    });
    const named = doc({
      id: "reminder-2",
      fileName: "Payment_Reminder_KS2611679.pdf",
      createdAt: new Date("2026-10-01T09:00:00Z"),
    });
    const invoice = doc({ sender: "szamlamelleklet@gls-hungary.com" });
    assert.deepEqual(
      collectedPdfIds(bill, collectedPdfIndex([reminder, named, invoice])),
      ["col-1"],
    );
    // the word only in the domain says nothing about the letter
    const domain = doc({ id: "col-2", sender: "szamla@dunning-tools.hu" });
    assert.deepEqual(collectedPdfIds(bill, collectedPdfIndex([domain])), [
      "col-2",
    ]);
  });

  // MI PIROSÍT: egy nem igazolt feladójú levél fájlja egy számla PDF-jeként jön ki; vagy amit ember elfogadott, az kimarad.
  it("leaves out a file whose sender nobody vouched for, until a person accepts it", () => {
    const index = (senderCheck: string) =>
      collectedPdfIds(bill, collectedPdfIndex([doc({ senderCheck })]));
    assert.deepEqual(index("NOT_VERIFIED"), []);
    assert.deepEqual(index("ACCEPTED"), ["col-1"]);
  });

  /*
    A LEZÁRT MÁSOLAT (kártya 92b141d0) azé a soré, amit ember nevezett meg. MI PIROSÍT: ha a rosszul olvasott száma szerint egy másik számla
    PDF-je lenne; ha a sor saját PDF-je elé állna; ha magyar adószám nélküli számlánál nem találnánk.
  */
  it("a closed copy stands last at the row a person named, and nowhere else", () => {
    const index = collectedPdfIndex([
      doc({
        id: "copy-1",
        createdAt: new Date("2026-10-01T08:00:00Z"),
        reviewState: "COPY",
        reviewReason: "SAME_INVOICE",
        mainDocumentId: "row-1",
      }),
      doc(),
    ]);
    assert.deepEqual(collectedPdfIds({ ...bill, id: "row-1" }, index), [
      "col-1",
      "copy-1",
    ]);
    assert.deepEqual(collectedPdfIds({ ...bill, id: "row-2" }, index), [
      "col-1",
    ]);
    assert.deepEqual(
      collectedPdfIds(
        { ...bill, id: "row-1", documentNumber: "X", supplierTaxNumber: null },
        index,
      ),
      ["copy-1"],
    );
  });

  it("párosít számlaszám és adószám-törzs szerint", () => {
    assert.deepEqual(collectedPdfIds(bill, collectedPdfIndex([doc()])), [
      "col-1",
    ]);
  });

  it("más szállító azonos számú számlája NEM párosul", () => {
    const masik = doc({
      textReading: {
        invoiceNumber: "KS26/11679",
        supplierTaxNumber: "99999999-2-41",
      },
    });
    assert.deepEqual(collectedPdfIds(bill, collectedPdfIndex([masik])), []);
  });

  it("adószám nélkül nincs párosítás, egyik oldalon sem", () => {
    const nincsAdoszam = doc({ textReading: { invoiceNumber: "KS26/11679" } });
    assert.deepEqual(
      collectedPdfIds(bill, collectedPdfIndex([nincsAdoszam])),
      [],
    );
    assert.deepEqual(
      collectedPdfIds(
        { ...bill, supplierTaxNumber: null },
        collectedPdfIndex([doc()]),
      ),
      [],
    );
  });

  it("az adószám alakja nem számít (teljes, törzs, közösségi), a szám szóköze és betűmérete sem", () => {
    const index = collectedPdfIndex([
      doc({
        id: "col-hu",
        textReading: null,
        importResult: {
          invoiceNumber: "ks26/11679",
          supplier: { vatId: "HU12805637" },
        },
      }),
    ]);
    assert.deepEqual(
      collectedPdfIds(
        {
          ...bill,
          documentNumber: "KS26/ 11679",
          supplierTaxNumber: "12805637",
        },
        index,
      ),
      ["col-hu"],
    );
  });

  /*
    A JAVASOLT FÁJL NEM JELÖLT (kártya c6e8632f, barracuda 63706). MI PIROSIT: ha egy `SUGGESTED` fájl a számla PDF-je lesz, csak mert a
    tárolt olvasatának száma illik (a Jev javaslata még nincs elfogadva); ha az ELFOGADOTT (reviewState nélküli) fájl is kimarad.
  */
  it("a javasolt (SUGGESTED) fájl nem jelölt, az elfogadott és a párosítatlan igen", () => {
    const javasolt = doc({ id: "sugg", reviewState: "SUGGESTED" });
    assert.deepEqual(collectedPdfIds(bill, collectedPdfIndex([javasolt])), []);
    // ISMERT POZITÍV KONTROLL: ugyanaz a fájl elfogadva (reviewState törölve), vagy párosítatlanként, jelölt
    for (const reviewState of [null, undefined, "UNASSIGNED"])
      assert.deepEqual(
        collectedPdfIds(
          bill,
          collectedPdfIndex([doc({ id: "ok", reviewState })]),
        ),
        ["ok"],
        String(reviewState),
      );
    // a javasolt mellett álló, valódi jelölt marad az egyetlen
    assert.deepEqual(
      collectedPdfIds(
        bill,
        collectedPdfIndex([javasolt, doc({ id: "ok", reviewState: null })]),
      ),
      ["ok"],
    );
  });

  it("a feed saját dokumentuma és a nem PDF fájl kimarad; a legrégebbi gyűjtés elöl", () => {
    const index = collectedPdfIndex([
      doc({ id: "feed-1", fileName: "feed.xml" }),
      doc({ id: "feed-1" }),
      doc({ id: "col-uj", createdAt: new Date("2026-10-03T08:00:00Z") }),
      doc({ id: "col-regi", createdAt: new Date("2026-10-01T08:00:00Z") }),
      doc({ id: "col-xml", fileName: "KS2611679.xml" }),
    ]);
    assert.deepEqual(collectedPdfIds(bill, index), ["col-regi", "col-uj"]);
  });
});

const PDF = Buffer.from("%PDF-1.4 kitalalt");
const XML = Buffer.from("<?xml version='1.0'?><szamla/>");

/** A vezérlő a saját `prisma` mezőjén olvas; a teszt ezt cseréli. */
function controller(input: {
  billRow: Record<string, unknown> | null;
  contents: Record<string, Buffer>;
  collected: CollectedDocument[];
  /** the documents attached to a row by hand (`incoming-pdf-attach.ts`) */
  attached?: { id: string; gmailMessageId: string }[];
}) {
  const read: string[] = [];
  const database = {
    incomingBillingDocument: {
      findUnique: async () => input.billRow,
      findMany: async () => (input.billRow ? [input.billRow] : []),
    },
    incomingSupplierDocument: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        read.push(where.id);
        const content = input.contents[where.id];
        return content ? { content: new Uint8Array(content) } : null;
      },
      // the attached-PDF lookup asks by key prefix, the closed copies by their reason (none here); every other query is the collected index
      findMany: async (args?: { where?: unknown }) =>
        JSON.stringify(args?.where ?? {}).includes("SAME_INVOICE")
          ? []
          : JSON.stringify(args?.where ?? {}).includes(ATTACH_PREFIX)
            ? (input.attached ?? [])
            : input.collected,
    },
    // the list also asks for the recorded purchase invoices (card 83f31a95)
    purchaseInvoice: { findMany: async () => [] },
    navIncomingInvoice: { findMany: async () => [] },
    // the carriers' set-off lookup (`incoming-set-off.loader.ts`): no settlement, no letter
    foxpostSettlement: { findMany: async () => [] },
    glsCompensationLetter: { findMany: async () => [] },
  };
  const subject = new IncomingBillingDocumentsController(
    {
      documentPairings: async () => new Map(),
    } as never,
    { pendingReadings: async () => new Map() } as never,
  );
  Object.defineProperty(subject, "database", { value: database });
  return { subject, read };
}

describe("a bejövő számla PDF-végpontja", () => {
  const billRow = { ...bill };

  it("a feed PDF-je elsőbbséget kap", async () => {
    const { subject, read } = controller({
      billRow,
      contents: { "feed-1": PDF, "col-1": PDF },
      collected: [doc()],
    });
    assert.ok((await subject.pdf("in-1")) instanceof StreamableFile);
    assert.deepEqual(read, ["feed-1"]);
  });

  it("a kézzel csatolt PDF a feed után, a begyűjtött előtt jön (acrobot 34672)", async () => {
    const { subject, read } = controller({
      billRow: { ...billRow, id: "in-1" },
      contents: { "feed-1": XML, "att-1": PDF, "col-1": PDF },
      collected: [doc()],
      attached: [{ id: "att-1", gmailMessageId: `${ATTACH_PREFIX}in-1:abc` }],
    });
    assert.ok((await subject.pdf("in-1")) instanceof StreamableFile);
    assert.deepEqual(read, ["feed-1", "att-1"]);
  });

  it("ha a feed nem PDF-et hozott, a begyűjtött PDF megy ki", async () => {
    const { subject, read } = controller({
      billRow,
      contents: { "feed-1": XML, "col-1": PDF },
      collected: [doc()],
    });
    assert.ok((await subject.pdf("in-1")) instanceof StreamableFile);
    assert.deepEqual(read, ["feed-1", "col-1"]);
  });

  it("nem PDF tartalmú begyűjtött fájl nem megy ki; ha nincs más, 409", async () => {
    const { subject } = controller({
      billRow,
      contents: { "feed-1": XML, "col-1": XML },
      collected: [doc()],
    });
    await assert.rejects(subject.pdf("in-1"), ConflictException);
  });

  /**
   * A KÉT KUDARC KÜLÖN VÁLASZ (kártya f7df5354): a nem létező számla 404, a
   * PDF nélküli 409. Sutyerák 2026-10-06-án mindkettőre 404-et kapott.
   */
  it("nem létező számlára 404, nem 409", async () => {
    const { subject, read } = controller({
      billRow: null,
      contents: {},
      collected: [doc()],
    });
    await assert.rejects(subject.pdf("nincs"), NotFoundException);
    assert.deepEqual(read, []);
  });
});

describe("a lista és az adatlap a begyűjtött PDF-et is jelzi", () => {
  const fullRow = {
    id: "in-1",
    ...bill,
    source: "SZAMLAZZ",
    externalId: "1",
    kindCode: "SZ",
    electronic: true,
    cancelled: false,
    supplierName: "Kitalált Kft.",
    issueDate: new Date("2026-10-01T00:00:00Z"),
    fulfillmentDate: null,
    dueDate: null,
    paymentMethod: "Átutalás",
    currency: "HUF",
    exchangeRate: null,
    exchangeBank: null,
    supplierAddress: null,
    supplierEuTaxNumber: null,
    supplierBankAccount: null,
    buyerName: null,
    buyerTaxNumber: null,
    netAmount: new Prisma.Decimal(100),
    vatAmount: new Prisma.Decimal(27),
    grossAmount: new Prisma.Decimal(127),
    paidAmount: new Prisma.Decimal(0),
    paymentsKnown: false,
    lastPaymentDate: null,
    lines: [],
    vatSummary: [],
    payments: [],
    note: null,
    orderNumber: null,
    referencedInvoiceNumber: null,
    referencedProformaNumber: null,
    versionCount: 1,
    feedReceivedAt: new Date("2026-10-01T08:00:00Z"),
    hasPdf: false,
  };

  it("hasPdf igaz, ha csak begyűjtött PDF van; hamis, ha az sincs", async () => {
    const vele = controller({
      billRow: fullRow,
      contents: {},
      collected: [doc()],
    }).subject;
    const nelkule = controller({
      billRow: fullRow,
      contents: {},
      collected: [],
    }).subject;
    assert.equal((await vele.detail("in-1")).hasPdf, true);
    assert.equal((await nelkule.detail("in-1")).hasPdf, false);
    assert.equal(
      (await vele.list({ page: 1, pageSize: 20 } as never)).items[0]!.hasPdf,
      true,
    );
    assert.equal(
      (await nelkule.list({ page: 1, pageSize: 20 } as never)).items[0]!.hasPdf,
      false,
    );
  });

  it("egy kézzel csatolt PDF a magyar adószám nélküli sornál is jelez; egy MÁSIK sorhoz csatolt nem", async () => {
    const foreign = {
      ...fullRow,
      supplierTaxNumber: null,
      supplierEuTaxNumber: "IE9999999XX",
    };
    const mine = controller({
      billRow: foreign,
      contents: {},
      collected: [],
      attached: [{ id: "att-1", gmailMessageId: `${ATTACH_PREFIX}in-1:abc` }],
    }).subject;
    const other = controller({
      billRow: foreign,
      contents: {},
      collected: [],
      attached: [{ id: "att-2", gmailMessageId: `${ATTACH_PREFIX}in-2:abc` }],
    }).subject;
    assert.equal((await mine.detail("in-1")).hasPdf, true);
    assert.equal(
      (await mine.list({ page: 1, pageSize: 20 } as never)).items[0]!.hasPdf,
      true,
    );
    assert.equal(
      (await other.list({ page: 1, pageSize: 20 } as never)).items[0]!.hasPdf,
      false,
    );
  });
});
