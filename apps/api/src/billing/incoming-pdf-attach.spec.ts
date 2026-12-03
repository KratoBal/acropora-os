import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { IncomingBillingDocumentsController } from "./incoming-billing-documents.controller.js";
import {
  ATTACH_PREFIX,
  assignDocumentToIncomingRow,
  attachedPdfIds,
  attachIncomingPdf,
} from "./incoming-pdf-attach.js";
import type { PdfNumberCheck } from "./incoming-pdf-number-check.js";

/**
 * PDF CSATOLÁSA EGY BEJÖVŐ SZÁMLÁHOZ (acrobot 34672, PS2026/01452). Kitalált
 * számok. MI PIROSÍT: ha nem PDF is bekerül; ha egy PDF-es sorhoz második
 * kerül; ha a tárolt dokumentum kulcsa nem a sort nevezi meg, vagy az olvasata
 * nem a sor számát és adószámát viszi (akkor a lista és a banki párosítás nem
 * találná meg); ha nincs napló.
 */
const ROW = {
  id: "in-1",
  documentNumber: "PS2026/01452",
  supplierTaxNumber: "12345678-2-13",
  supplierName: "Kitalált Kft.",
  grossAmount: new Prisma.Decimal(0),
  currency: "HUF",
  kindCode: "SZ",
};
const PDF = {
  originalname: "kompress.pdf",
  buffer: Buffer.from("%PDF-1.4 kitalalt"),
};

function database(row: typeof ROW | null) {
  const created: Record<string, unknown>[] = [];
  const logs: Record<string, unknown>[] = [];
  const db = {
    incomingBillingDocument: { findUnique: async () => row },
    incomingSupplierDocument: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: "doc-1" };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) =>
        void logs.push(data),
    },
    $transaction: async (work: (tx: unknown) => unknown) => work(db),
  };
  return { db: db as never, created, logs };
}

describe("attaching a PDF to an incoming invoice", () => {
  it("stores it under the row's key, carrying the row's number and tax number, with a log", async () => {
    const { db, created, logs } = database(ROW);
    assert.deepEqual(
      await attachIncomingPdf(db, {
        rowId: "in-1",
        file: PDF,
        userId: "u-1",
        hasPdf: false,
        // a számellenőrzésnek saját specje van; itt a fájl a sorhoz illik
        checkNumber: check({ kind: "match" }),
      }),
      {
        documentId: "doc-1",
      },
    );
    const stored = created[0]!;
    assert.match(
      String(stored.gmailMessageId),
      new RegExp(`^${ATTACH_PREFIX}in-1:[0-9a-f]{64}$`),
    );
    assert.deepEqual(
      [stored.origin, stored.kind, stored.fileName, stored.uploadedByUserId],
      ["UPLOAD", "INVOICE", "kompress.pdf", "u-1"],
    );
    assert.deepEqual(stored.textReading, {
      invoiceNumber: "PS2026/01452",
      numberFrom: null,
      supplierTaxNumber: "12345678-2-13",
      supplierName: "Kitalált Kft.",
      gross: "0.00",
      currency: "HUF",
    });
    assert.deepEqual(
      [logs[0]!.action, logs[0]!.entityId],
      ["billing.incoming-pdf.attached", "in-1"],
    );
  });

  it("refuses a missing row, a file that is not a PDF, and a row that has a PDF already", async () => {
    await assert.rejects(
      attachIncomingPdf(database(null).db, {
        rowId: "x",
        file: PDF,
        userId: "u-1",
        hasPdf: false,
      }),
      NotFoundException,
    );
    const notPdf = { originalname: "kep.png", buffer: Buffer.from("\x89PNG") };
    await assert.rejects(
      attachIncomingPdf(database(ROW).db, {
        rowId: "in-1",
        file: notPdf,
        userId: "u-1",
        hasPdf: false,
      }),
      BadRequestException,
    );
    const { db, created } = database(ROW);
    await assert.rejects(
      attachIncomingPdf(db, {
        rowId: "in-1",
        file: PDF,
        userId: "u-1",
        hasPdf: true,
      }),
      ConflictException,
    );
    assert.equal(created.length, 0);
  });

  it("finds the attachments by row, oldest first", async () => {
    const map = await attachedPdfIds({
      incomingSupplierDocument: {
        findMany: async () => [
          { id: "a", gmailMessageId: `${ATTACH_PREFIX}in-1:x` },
          { id: "b", gmailMessageId: `${ATTACH_PREFIX}in-2:y` },
          { id: "c", gmailMessageId: `${ATTACH_PREFIX}in-1:z` },
        ],
      },
    } as never);
    assert.deepEqual(
      [...map],
      [
        ["in-1", ["a", "c"]],
        ["in-2", ["b"]],
      ],
    );
  });
});

/*
  A PDF SZÁMA A SORÉVAL EGYEZZEN (kártya c6e8632f, FCSM 224565SZC26: a 11-20-án csatolt PDF az októberi számla volt, és a rendszer a
  fájl olvasatát a SOR számára írta, tehát csendben elfogadta). MI PIROSIT: ha az eltérő számú PDF kérdés nélkül bekerül (a hiba maga);
  ha az eltérés 409-e nem a `PDF_NUMBER_MISMATCH` kódot és a két számot viszi (a felület ebből kér megerősítést); ha az eltérésnél
  csonka állapot marad (dokumentum vagy napló sor); ha a kifejezett megerősítés nem engedi át, vagy nem kerül a naplóba; ha az egyező
  vagy nem ellenőrizhető PDF-et is megállítja; ha a hozzárendelés (assign) nem ugyanezt teszi.
*/
const check = (result: PdfNumberCheck) => async () => result;
const MISMATCH: PdfNumberCheck = {
  kind: "mismatch",
  foundNumber: "203609SZC26",
};

describe("a csatolt PDF száma a sor számával", () => {
  it("eltérésnél 409 PDF_NUMBER_MISMATCH a két számmal, és semmi nem keletkezik", async () => {
    const { db, created, logs } = database(ROW);
    await assert.rejects(
      attachIncomingPdf(db, {
        rowId: "in-1",
        file: PDF,
        userId: "u-1",
        hasPdf: false,
        checkNumber: check(MISMATCH),
      }),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        assert.deepEqual(
          { ...(error.getResponse() as Record<string, unknown>) },
          {
            code: "PDF_NUMBER_MISMATCH",
            message: (error.getResponse() as { message: string }).message,
            rowNumber: "PS2026/01452",
            foundNumber: "203609SZC26",
          },
        );
        assert.match(
          (error.getResponse() as { message: string }).message,
          /203609SZC26.*PS2026\/01452/,
        );
        return true;
      },
    );
    assert.equal(created.length, 0);
    assert.equal(logs.length, 0);
  });

  it("kifejezett megerősítéssel átmegy, és a napló rögzíti a talált számot és a megerősítést", async () => {
    const { db, created, logs } = database(ROW);
    await attachIncomingPdf(db, {
      rowId: "in-1",
      file: PDF,
      userId: "u-1",
      hasPdf: false,
      confirmNumberCheck: true,
      checkNumber: check(MISMATCH),
    });
    assert.equal(created.length, 1);
    assert.deepEqual(logs[0]!.metadata, {
      documentId: "doc-1",
      fileName: "kompress.pdf",
      numberCheck: "mismatch",
      foundNumber: "203609SZC26",
      numberCheckConfirmed: true,
    });
  });

  it("az egyező PDF megy, a napló az ellenőrzés kimenetével, megerősítés nélkül", async () => {
    const { db, created, logs } = database(ROW);
    await attachIncomingPdf(db, {
      rowId: "in-1",
      file: PDF,
      userId: "u-1",
      hasPdf: false,
      checkNumber: check({ kind: "match" }),
    });
    assert.equal(created.length, 1);
    assert.deepEqual(logs[0]!.metadata, {
      documentId: "doc-1",
      fileName: "kompress.pdf",
      numberCheck: "match",
      numberCheckConfirmed: false,
    });
  });

  /*
    A NEM ELLENŐRIZHETŐ PDF IS RÁKÉRDEZ (acrobot döntése a #3078 review után, 2026-11-30): a mai hiba egy nem nézett kézi csatolás volt, és a
    kattintás olcsó. MI PIROSIT: ha a beszkennelt vagy olvashatatlan PDF kérdés nélkül bekerül; ha a 409 nem a `PDF_NUMBER_UNVERIFIED` kódot
    viszi (a felület ebből kér másik szöveggel megerősítést); ha a megerősítés nem engedi át, vagy a nem ellenőrzött jelölés kimarad a naplóból.
  */
  it("a nem ellenőrizhető PDF 409 PDF_NUMBER_UNVERIFIED, és semmi nem keletkezik; megerősítéssel átmegy, a napló megőrzi", async () => {
    for (const reason of [
      "NO_TEXT_LAYER",
      "NO_NUMBER",
      "UNREADABLE",
    ] as const) {
      const blocked = database(ROW);
      await assert.rejects(
        attachIncomingPdf(blocked.db, {
          rowId: "in-1",
          file: PDF,
          userId: "u-1",
          hasPdf: false,
          checkNumber: check({ kind: "unverified", reason }),
        }),
        (error: unknown) =>
          error instanceof ConflictException &&
          (error.getResponse() as { code: string; rowNumber: string }).code ===
            "PDF_NUMBER_UNVERIFIED" &&
          (error.getResponse() as { rowNumber: string }).rowNumber ===
            "PS2026/01452",
        reason,
      );
      assert.equal(blocked.created.length, 0, reason);
      assert.equal(blocked.logs.length, 0, reason);

      const { db, created, logs } = database(ROW);
      await attachIncomingPdf(db, {
        rowId: "in-1",
        file: PDF,
        userId: "u-1",
        hasPdf: false,
        confirmNumberCheck: true,
        checkNumber: check({ kind: "unverified", reason }),
      });
      assert.equal(created.length, 1, reason);
      assert.deepEqual(logs[0]!.metadata, {
        documentId: "doc-1",
        fileName: "kompress.pdf",
        numberCheck: "unverified",
        numberCheckReason: reason,
        numberCheckConfirmed: true,
      });
    }
  });
});

describe("a hozzárendelt fájl száma a sor számával", () => {
  const DOCUMENT = {
    id: "doc-9",
    fileName: "szamla_20261021_203609SZC26.pdf",
    sha256: "a".repeat(64),
    gmailMessageId: "gmail-1",
    content: new Uint8Array(Buffer.from("%PDF-1.4 kitalalt")),
  };
  function assignDatabase() {
    const updates: Record<string, unknown>[] = [];
    const logs: Record<string, unknown>[] = [];
    const db = {
      incomingBillingDocument: { findUnique: async () => ROW },
      incomingSupplierDocument: {
        findFirst: async () => DOCUMENT,
        count: async () => 0,
        updateMany: async (args: Record<string, unknown>) => {
          updates.push(args);
          return { count: 1 };
        },
      },
      invoiceCollectionItem: { updateMany: async () => ({ count: 0 }) },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) =>
          void logs.push(data),
      },
      $transaction: async (work: (tx: unknown) => unknown) => work(db),
    };
    return { db: db as never, updates, logs };
  }
  const input = {
    rowId: "in-1",
    documentId: "doc-9",
    userId: "u-1",
    hasPdf: false,
  };

  it("eltérésnél 409 PDF_NUMBER_MISMATCH, és a fájl kulcsa és olvasata érintetlen marad", async () => {
    const { db, updates, logs } = assignDatabase();
    await assert.rejects(
      assignDocumentToIncomingRow(db, {
        ...input,
        checkNumber: check(MISMATCH),
      }),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code: string }).code ===
          "PDF_NUMBER_MISMATCH",
    );
    assert.equal(updates.length, 0);
    assert.equal(logs.length, 0);
  });

  it("megerősítéssel átmegy, és a napló rögzíti; egyező számnál megerősítés nélkül is", async () => {
    const confirmed = assignDatabase();
    await assignDocumentToIncomingRow(confirmed.db, {
      ...input,
      confirmNumberCheck: true,
      checkNumber: check(MISMATCH),
    });
    assert.equal(confirmed.updates.length, 1);
    assert.equal(confirmed.logs[0]!.action, "billing.incoming-pdf.assigned");
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(
          confirmed.logs[0]!.metadata as Record<string, unknown>,
        ).filter(([key]) => key.startsWith("number") || key === "foundNumber"),
      ),
      {
        numberCheck: "mismatch",
        foundNumber: "203609SZC26",
        numberCheckConfirmed: true,
      },
    );
    const same = assignDatabase();
    await assignDocumentToIncomingRow(same.db, {
      ...input,
      checkNumber: check({ kind: "match" }),
    });
    assert.equal(same.updates.length, 1);
  });
});

describe("a végpont az élő hiba alakján (valódi PDF, valódi ellenőrzés)", () => {
  // a sor a NOVEMBERI számla, a feltöltött PDF az OKTÓBERI (FCSM 224565SZC26 / 203609SZC26)
  const row = {
    ...ROW,
    documentNumber: "224565SZC26",
    hasPdf: false,
    sourceDocumentId: null,
  };
  async function octoberPdf(): Promise<Buffer> {
    const document = await PDFDocument.create();
    const font = await document.embedFont(StandardFonts.Helvetica);
    const page = document.addPage([595, 842]);
    [
      "Számla száma: 203609SZC26",
      "Kitalalt Szolgaltato Kft. Adoszam: 12345678-2-13",
      "Fizetesi hatarido: 2026.10.31. Fizetendo osszeg: 27 329 Ft",
      "Banki atutalas, kozlemeny: a szamla szama. Koszonjuk.",
    ].forEach((line, index) =>
      page.drawText(line, { x: 50, y: 780 - index * 22, size: 12, font }),
    );
    return Buffer.from(await document.save());
  }
  function endpoint() {
    const created: unknown[] = [];
    const database = {
      incomingBillingDocument: { findUnique: async () => row },
      incomingSupplierDocument: {
        findMany: async () => [],
        create: async ({ data }: { data: unknown }) => {
          created.push(data);
          return { id: "doc-1" };
        },
      },
      auditLog: { create: async () => undefined },
      $transaction: async (work: (tx: unknown) => unknown) => work(database),
    };
    const subject = new IncomingBillingDocumentsController(
      {} as never,
      {} as never,
    );
    Object.defineProperty(subject, "database", { value: database });
    Object.defineProperty(subject, "detail", { value: async () => ({}) });
    return { subject, created };
  }
  const user = { id: "u-1" } as never;

  it("a kézi csatolás az októberi PDF-fel 409 PDF_NUMBER_MISMATCH, a megerősítő mezővel átmegy", async () => {
    const file = {
      originalname: "szamla_20261021_203609SZC26.pdf",
      buffer: await octoberPdf(),
    } as Express.Multer.File;
    const blocked = endpoint();
    await assert.rejects(
      blocked.subject.attachPdf("in-1", file, user),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code: string; foundNumber: string }).code ===
          "PDF_NUMBER_MISMATCH" &&
        (error.getResponse() as { foundNumber: string }).foundNumber ===
          "203609SZC26",
    );
    assert.equal(blocked.created.length, 0);
    // a multipart mező szövege "true": csak ez a pontos érték erősít meg
    const wrong = endpoint();
    await assert.rejects(
      wrong.subject.attachPdf("in-1", file, user, "1"),
      ConflictException,
    );
    const confirmed = endpoint();
    await confirmed.subject.attachPdf("in-1", file, user, "true");
    assert.equal(confirmed.created.length, 1);
  });

  it("a kézi csatolás olvashatatlan PDF-fel 409 PDF_NUMBER_UNVERIFIED, a megerősítő mezővel átmegy", async () => {
    const garbage = {
      originalname: "szkennelt.pdf",
      buffer: Buffer.from("%PDF-1.4 kitalalt"),
    } as Express.Multer.File;
    const blocked = endpoint();
    await assert.rejects(
      blocked.subject.attachPdf("in-1", garbage, user),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code: string }).code ===
          "PDF_NUMBER_UNVERIFIED",
    );
    assert.equal(blocked.created.length, 0);
    const confirmed = endpoint();
    await confirmed.subject.attachPdf("in-1", garbage, user, "true");
    assert.equal(confirmed.created.length, 1);
  });
});
