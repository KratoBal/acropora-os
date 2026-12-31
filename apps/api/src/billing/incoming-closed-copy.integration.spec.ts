import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";
import {
  SAME_INVOICE_CODE,
  type AuthenticatedUser,
  type IncomingReviewInput,
} from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { BankStatementImportRepository } from "../missing-invoices/bank-statement-import.repository.js";
import { BankStatementImportService } from "../missing-invoices/bank-statement-import.service.js";
import { MissingInvoicesRepository } from "../missing-invoices/missing-invoices.repository.js";
import { MissingInvoicesService } from "../missing-invoices/missing-invoices.service.js";
import { undoWhere } from "../missing-invoices/collection/suggestion-sort.js";
import { SupplierInvoiceImportService } from "../purchasing/supplier-invoice-import/supplier-invoice-import.service.js";
import { IncomingReviewService } from "./foreign-invoice/incoming-review.service.js";
import { IncomingBillingDocumentsController } from "./incoming-billing-documents.controller.js";
import {
  closeAsCopy,
  loadClosedCopies,
  reopenCopy,
} from "./incoming-closed-copy.js";
import { mailboxOnlyPairings } from "./incoming-billing-documents.js";

/**
 * LEZÁRÁS MÁSOLATKÉNT, A VALÓDI PÁROSÍTÁSSAL (kártya 92b141d0). Egy számla két levélben érkezett; az egyiket jóváhagyták, a másik a szállító
 * más azonosítójával áll az átnézésben, és ő kapta a terhelést. Kitalált szállító és számok.
 *
 * MI PIROSÍT: ha a lezárt sor az átnézésben maradna; ha a terhelés nem menne vissza a bent lévő számlához; ha a lezárásból számla-sor
 * keletkezne, vagy a bent lévő sor változna; ha a visszavonás nem tenné vissza a sort; ha más számla lapjáról is visszavonható volna; ha egy
 * egyszerre érkező jóváhagyás és lezárás mindkettő átmenne; ha a számla egyetlen PDF-je a lezárással eltűnne a könyvelői csomagból; ha a
 * másolathoz KÉZZEL párosított terhelés a lezárás után számla nélkül „Megvan” maradna.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "closed-copy-it-";
const ACCOUNT = "9999000055557777";
const NUMBER = "LZM-2026-0815";
/** a másolat szövegéből rossz szám olvasódott ki (a rendelésé), a terhelés közleménye is ez: ezért állhat egyáltalán az átnézésben */
const WRONG_NUMBER = "LZR-774411";
const SUPPLIER = "Lezárásteszt Kft.";
const GOOD = `${PREFIX}good`;
const COPY = `${PREFIX}copy`;
const user = { id: `${PREFIX}user` } as AuthenticatedUser;

async function removeLeftovers() {
  await prisma.auditLog.deleteMany({ where: { userId: user.id } });
  await prisma.bankTransaction.deleteMany({
    where: { bankAccount: { accountNumber: ACCOUNT } },
  });
  await prisma.bankStatementImport.deleteMany({
    where: { importedByUserId: user.id },
  });
  await prisma.bankAccount.deleteMany({ where: { accountNumber: ACCOUNT } });
  await prisma.incomingDocumentReading.deleteMany({
    where: { documentId: { startsWith: PREFIX } },
  });
  await prisma.incomingBillingDocument.deleteMany({
    where: { externalId: { startsWith: PREFIX } },
  });
  await prisma.incomingSupplierDocument.deleteMany({
    where: { id: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({ where: { id: user.id } });
}

describe(
  "az átnézésre váró számla lezárása másolatként",
  { skip: gate.mode === "skip" },
  () => {
    const missingRows = new MissingInvoicesRepository();
    const missing = new MissingInvoicesService(
      missingRows,
      new SupplierInvoiceImportService(),
    );
    const reviews = new IncomingReviewService(missing);
    const controller = new IncomingBillingDocumentsController(missing, reviews);
    let good: { id: string; updatedAt: Date };

    /** a terhelést kapó dokumentum, és hogy a másolat az átnézésben áll-e */
    const state = async () => {
      const month = await missing.month("2026-09", { tab: "ALL" });
      const debit = month.items.find((item) =>
        item.account.name.startsWith(ACCOUNT),
      );
      const feed = await prisma.incomingBillingDocument.findMany({
        select: { sourceDocumentId: true, documentNumber: true },
      });
      return {
        debit: debit?.document?.id ?? null,
        waiting: mailboxOnlyPairings(feed, await missing.documentPairings())
          .map((pairing) => pairing.document.id)
          .filter((id) => id.startsWith(PREFIX)),
      };
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      await prisma.user.create({
        data: {
          id: user.id,
          email: `${PREFIX}user@example.invalid`,
          displayName: "Kitalált Könyvelő",
          role: "OWNER",
        },
      });
      await new BankStatementImportService(
        new BankStatementImportRepository(),
      ).import(
        {
          originalname: "export.csv",
          buffer: Buffer.from(
            `"${ACCOUNT}";T;-15900;HUF;20260922;20260922;;;"${SUPPLIER}";"${WRONG_NUMBER}";;;ÁTUTALÁS;;`,
          ),
        },
        user,
      );
      for (const [id, day, readNumber, supplierEuTaxNumber] of [
        [GOOD, "2026-09-10", NUMBER, "IE9999999XX"],
        [COPY, "2026-09-19", WRONG_NUMBER, null],
      ] as const) {
        await prisma.incomingSupplierDocument.create({
          data: {
            id,
            gmailMessageId: id,
            fileName: `${id}.pdf`,
            sender: "szamla@example.invalid",
            sizeBytes: 9,
            sha256: id,
            content: new Uint8Array(Buffer.from("%PDF-1.4 ")),
            status: "FAILED",
            kind: "INVOICE",
            payeeCheck: "COMPANY",
            origin: "COLLECTED_MAIL",
            receivedAt: new Date(`${day}T08:00:00Z`),
            textReading: {
              invoiceNumber: readNumber,
              numberFrom: "TEXT",
              supplierName: SUPPLIER,
              gross: "15900",
              currency: "HUF",
            },
          },
        });
        await prisma.incomingDocumentReading.create({
          data: {
            documentId: id,
            documentNumber: NUMBER,
            supplierName: SUPPLIER,
            supplierEuTaxNumber,
            issueDate: new Date("2026-09-09T00:00:00Z"),
            currency: "HUF",
            netAmount: new Prisma.Decimal("15900"),
            vatAmount: new Prisma.Decimal("0"),
            grossAmount: new Prisma.Decimal("15900"),
            sources: { grossAmount: "TEXT" },
            warnings: [],
            hasText: true,
          },
        });
      }
      good = await prisma.incomingBillingDocument.create({
        data: {
          source: "MAILBOX",
          externalId: GOOD,
          feedMessageId: GOOD,
          feedReceivedAt: new Date("2026-09-10T08:00:00Z"),
          kindCode: "SZ",
          documentNumber: NUMBER,
          electronic: false,
          issueDate: new Date("2026-09-09T00:00:00Z"),
          currency: "HUF",
          supplierName: SUPPLIER,
          supplierEuTaxNumber: "IE9999999XX",
          buyerName: "Acropora Kft.",
          netAmount: new Prisma.Decimal("15900"),
          vatAmount: new Prisma.Decimal("0"),
          grossAmount: new Prisma.Decimal("15900"),
          lines: [],
          vatSummary: [],
          payments: [],
          paymentsKnown: false,
          paidAmount: new Prisma.Decimal(0),
          sourceDocumentId: GOOD,
          hasPdf: true,
        },
        select: { id: true, updatedAt: true },
      });
    });

    after(removeLeftovers);

    const rows = () =>
      prisma.incomingBillingDocument.findMany({
        where: { externalId: { startsWith: PREFIX } },
        select: { id: true, updatedAt: true },
      });
    const logs = () =>
      prisma.auditLog.findMany({
        where: { userId: user.id, action: { startsWith: "billing.incoming" } },
        orderBy: { createdAt: "asc" },
        select: { action: true, entityId: true, metadata: true },
      });

    it("before: the copy waits for a review and holds the debit", async () => {
      assert.deepEqual(await state(), { debit: COPY, waiting: [COPY] });
      assert.equal((await controller.detail(good.id)).closedCopies, undefined);
    });

    it("no similar invoice is in: refused, nothing is written", async () => {
      const gross = (value: string) =>
        prisma.incomingBillingDocument.update({
          where: { id: good.id },
          data: { grossAmount: new Prisma.Decimal(value) },
        });
      await gross("15901");
      await assert.rejects(
        reviews.closeAsCopy(`mailbox:${COPY}`, user.id),
        /Már nincs bent hasonló számla/,
      );
      good = await gross("15900");
      assert.deepEqual(await state(), { debit: COPY, waiting: [COPY] });
      assert.deepEqual(await logs(), []);
    });

    it("an approved one, and a row from purchasing: refused", async () => {
      const set = (data: Prisma.IncomingDocumentReadingUncheckedUpdateInput) =>
        prisma.incomingDocumentReading.update({
          where: { documentId: COPY },
          data,
        });
      await set({
        state: "VERIFIED",
        reviewedAt: new Date(),
        incomingBillingDocumentId: good.id,
      });
      await assert.rejects(
        reviews.closeAsCopy(`mailbox:${COPY}`, user.id),
        /már jóvá van hagyva/,
      );
      await set({
        state: "TO_REVIEW",
        reviewedAt: null,
        incomingBillingDocumentId: null,
      });
      await assert.rejects(
        reviews.closeAsCopy("purchase:pi-1", user.id),
        /beszerzési számláját kell rendezni/,
      );
    });

    it("closes: off the review, the debit goes to the invoice that is in, which is not touched", async () => {
      assert.deepEqual(
        await controller.closeReviewAsCopy(`mailbox:${COPY}`, user),
        {
          invoiceId: good.id,
          documentNumber: NUMBER,
          supplierName: SUPPLIER,
        },
      );
      assert.deepEqual(await state(), { debit: GOOD, waiting: [] });
      assert.deepEqual(await rows(), [
        { id: good.id, updatedAt: good.updatedAt },
      ]);
      assert.deepEqual(await logs(), [
        {
          action: "billing.incoming-reading.closed-as-copy",
          entityId: good.id,
          metadata: {
            documentIds: [COPY],
            documentNumber: NUMBER,
            pairedDebits: 1,
          },
        },
      ]);
      const [copy, ...others] =
        (await controller.detail(good.id)).closedCopies ?? [];
      assert.deepEqual(
        [others.length, copy?.id, copy?.fileName, copy?.closedBy],
        [0, COPY, `${COPY}.pdf`, "Kitalált Könyvelő"],
      );
      assert.ok(copy?.closedAt);
      // the invoice's row, not its document: the document changes when the purchase's row gives way to another source's
      assert.equal(
        (
          await prisma.incomingSupplierDocument.findUniqueOrThrow({
            where: { id: COPY },
          })
        ).mainDocumentId,
        good.id,
      );
      // a second press: the row is gone from the review
      await assert.rejects(
        reviews.closeAsCopy(`mailbox:${COPY}`, user.id),
        /Nincs ilyen ellenőrizendő számla/,
      );
    });

    describe("the debit was paired to the copy by hand", () => {
      const pair = (bankTransactionId: string, documentId: string) =>
        prisma.bankTransactionMatch.create({
          data: {
            bankTransactionId,
            documentId,
            documentSource: "MAILBOX",
            pairedByUserId: user.id,
          },
        });
      const change = (
        data: Prisma.IncomingBillingDocumentUncheckedUpdateInput,
      ) =>
        prisma.incomingBillingDocument.update({ where: { id: good.id }, data });
      /** this account's debits: the day, the state, the document and the double payment's other side */
      const debits = async () => {
        const { items } = await missing.month("2026-09", { tab: "ALL" });
        return Promise.all(
          items
            .filter((item) => item.account.name.startsWith(ACCOUNT))
            .sort((a, b) => a.bookingDate.localeCompare(b.bookingDate))
            .map(async ({ id }) => {
              const item = await missing.item(id);
              return [
                item.bookingDate,
                item.state,
                item.document?.id ?? null,
                item.doublePaidWith.map((other) => other.bookingDate).join(),
              ];
            }),
        );
      };
      let first: string;

      before(async () => {
        await controller.reopenClosedCopy(good.id, COPY, user);
        first = (
          await prisma.bankTransaction.findFirstOrThrow({
            where: { bankAccount: { accountNumber: ACCOUNT } },
          })
        ).id;
        await pair(first, COPY);
        assert.deepEqual(await debits(), [["2026-09-22", "FOUND", COPY, ""]]);
        await controller.closeReviewAsCopy(`mailbox:${COPY}`, user);
      });
      after(async () => {
        await prisma.bankTransactionMatch.deleteMany({
          where: { pairedByUserId: user.id },
        });
        await prisma.bankTransaction.deleteMany({
          where: {
            bankAccount: { accountNumber: ACCOUNT },
            id: { not: first },
          },
        });
      });

      it("closed, it is at the invoice that is in; taken back, at the copy again; nothing is written on the pair", async () => {
        assert.deepEqual(await debits(), [["2026-09-22", "FOUND", GOOD, ""]]);
        const listed = (
          await controller.list({ page: 1, pageSize: 100 })
        ).items.find((item) => item.id === good.id);
        assert.equal(listed?.bankMatch.debits.length, 1);
        await controller.reopenClosedCopy(good.id, COPY, user);
        assert.deepEqual(await debits(), [["2026-09-22", "FOUND", COPY, ""]]);
        await controller.closeReviewAsCopy(`mailbox:${COPY}`, user);
        assert.deepEqual(
          (
            await prisma.bankTransactionMatch.findMany({
              where: { bankTransactionId: first },
            })
          ).map((match) => match.documentId),
          [COPY],
        );
      });

      it("the invoice that is in stops being a candidate: the debit is not found any more", async () => {
        await change({ notBookable: true });
        const marked = await debits();
        await change({ notBookable: false });
        assert.deepEqual(marked, [["2026-09-22", "NO_INVOICE", null, ""]]);
        // no document to follow to: the rules look for one, and here they find the invoice's own
        await change({ sourceDocumentId: null });
        const without = await debits();
        await change({ sourceDocumentId: GOOD });
        assert.deepEqual(without, [["2026-09-22", "FOUND", GOOD, ""]]);
        // the invoice's own document is closed too, as a copy of a third one
        const closed = (reviewState: string | null) =>
          prisma.incomingSupplierDocument.update({
            where: { id: GOOD },
            data: { reviewState },
          });
        await closed("COPY");
        assert.deepEqual(
          (await debits()).map(([, state, document]) => [state, document]),
          [["NO_INVOICE", null]],
        );
        await closed(null);
        assert.deepEqual(await debits(), [["2026-09-22", "FOUND", GOOD, ""]]);
      });

      it("paired to the invoice itself, and that is decided about later: the debit is not found with nothing behind it", async () => {
        const pairedTo = (documentId: string) =>
          prisma.bankTransactionMatch.updateMany({
            where: { bankTransactionId: first },
            data: { documentId },
          });
        const decided = (
          reviewState: string | null,
          mainDocumentId: string | null = null,
        ) =>
          prisma.incomingSupplierDocument.update({
            where: { id: GOOD },
            data: { reviewState, mainDocumentId },
          });
        const none = [["2026-09-22", "NO_INVOICE", null, ""]];
        await pairedTo(GOOD);
        assert.deepEqual(await debits(), [["2026-09-22", "FOUND", GOOD, ""]]);
        await change({ notBookable: true });
        assert.deepEqual(await debits(), none);
        await change({ notBookable: false });
        await decided("NOT_INVOICE");
        assert.deepEqual(await debits(), none);
        // a receipt or a copy sorted under its invoice: the pair is at that invoice
        await controller.reopenClosedCopy(good.id, COPY, user);
        await decided("RECEIPT", COPY);
        assert.deepEqual(await debits(), [["2026-09-22", "FOUND", COPY, ""]]);
        // the pair itself: the rules would find the same one
        assert.equal((await missing.item(first)).matchedBy, "MANUAL");
        await decided(null);
        await pairedTo(COPY);
        await controller.closeReviewAsCopy(`mailbox:${COPY}`, user);
        // only not loaded (an invoice older than the window): nobody decided about it, the pair stands
        await pairedTo("closed-copy-it-old");
        assert.deepEqual(await debits(), [["2026-09-22", "FOUND", null, ""]]);
        await pairedTo(COPY);
        assert.deepEqual(await debits(), [["2026-09-22", "FOUND", GOOD, ""]]);
      });

      it("the invoice that is in has its own payment: both debits say it is paid twice", async () => {
        await new BankStatementImportService(
          new BankStatementImportRepository(),
        ).import(
          {
            originalname: "masodik.csv",
            buffer: Buffer.from(
              `"${ACCOUNT}";T;-15900;HUF;20260912;20260912;;;"${SUPPLIER}";"${NUMBER}";;;ÁTUTALÁS;;`,
            ),
          },
          user,
        );
        const second = (
          await prisma.bankTransaction.findFirstOrThrow({
            where: {
              bankAccount: { accountNumber: ACCOUNT },
              id: { not: first },
            },
          })
        ).id;
        // its own pair comes from the rule: neither debit may stand quietly beside the other
        const byRule = await debits();
        assert.ok(
          byRule.some(([, state]) => state !== "FOUND"),
          JSON.stringify(byRule),
        );
        await pair(second, GOOD);
        assert.deepEqual(await debits(), [
          ["2026-09-12", "DOUBLE_PAID", GOOD, "2026-09-22"],
          ["2026-09-22", "DOUBLE_PAID", GOOD, "2026-09-12"],
        ]);
      });
    });

    it("only this invoice's page takes it back, and only what was closed here", async () => {
      const reopen = (id: string) =>
        reopenCopy(prisma, {
          documentId: COPY,
          of: { id, documentNumber: NUMBER },
          userId: user.id,
        });
      assert.equal(await reopen("masik"), false);
      const reason = (reviewReason: string | null) =>
        prisma.incomingSupplierDocument.update({
          where: { id: COPY },
          data: { reviewReason },
        });
      await reason("DUPLICATE_FILE");
      assert.equal(await reopen(good.id), false);
      assert.equal((await controller.detail(good.id)).closedCopies, undefined);
      // the sorting command's undo takes back every other copy, with a reason or without, and not this one
      const undone = () =>
        prisma.incomingSupplierDocument.count({ where: undoWhere([COPY]) });
      assert.equal(await undone(), 1);
      await reason(null);
      assert.equal(await undone(), 1);
      await reason("SAME_INVOICE");
      assert.equal(await undone(), 0);
      const detail = await controller.reopenClosedCopy(good.id, COPY, user);
      assert.equal(detail.closedCopies, undefined);
      assert.deepEqual(await state(), { debit: COPY, waiting: [COPY] });
      assert.deepEqual(
        await prisma.incomingSupplierDocument.findUnique({
          where: { id: COPY },
          select: {
            reviewState: true,
            reviewReason: true,
            mainDocumentId: true,
            reviewedAt: true,
            reviewedByUserId: true,
          },
        }),
        {
          reviewState: null,
          reviewReason: null,
          mainDocumentId: null,
          reviewedAt: null,
          reviewedByUserId: null,
        },
      );
      assert.equal(
        (await logs()).at(-1)?.action,
        "billing.incoming-reading.copy-reopened",
      );
      await assert.rejects(
        controller.reopenClosedCopy(good.id, COPY, user),
        /már nincs lezárva/,
      );
    });

    /** The reviewer's values, as the page sends them. */
    const values = (change: Partial<IncomingReviewInput> = {}) =>
      ({
        documentNumber: NUMBER,
        supplierName: SUPPLIER,
        supplierTaxNumber: null,
        supplierEuTaxNumber: null,
        issueDate: "2026-09-09",
        fulfillmentDate: null,
        dueDate: null,
        currency: "HUF",
        netAmount: "15900",
        vatAmount: "0",
        grossAmount: "15900",
        ...change,
      }) as IncomingReviewInput;
    const approve = (service: IncomingReviewService, input = values()) =>
      service.approve(`mailbox:${COPY}`, input, user.id, true);
    /** the other person's step, done while the last write of `service` is about to begin */
    const late = (writes: number, other: () => Promise<unknown>) => {
      const service = new IncomingReviewService(missing);
      let left = writes;
      Object.assign(service, {
        database: new Proxy(prisma, {
          get: (target, key) =>
            key === "$transaction"
              ? async (work: Parameters<typeof prisma.$transaction>[0]) => {
                  left -= 1;
                  if (left === 0) await other();
                  return prisma.$transaction(work);
                }
              : Reflect.get(target, key),
        }),
      });
      return service;
    };
    const undoApproval = async () => {
      await prisma.incomingDocumentReading.update({
        where: { documentId: COPY },
        data: {
          state: "TO_REVIEW",
          reviewedAt: null,
          incomingBillingDocumentId: null,
        },
      });
      await prisma.incomingBillingDocument.deleteMany({
        where: { externalId: COPY },
      });
    };

    it("an approval that finished first stops the closing, even under a corrected number", async () => {
      for (const documentNumber of [NUMBER, "LZM-2026-0999"]) {
        const service = late(1, () =>
          approve(reviews, values({ documentNumber })),
        );
        await assert.rejects(
          service.closeAsCopy(`mailbox:${COPY}`, user.id),
          /közben más döntött/,
        );
        assert.equal((await rows()).length, 2);
        assert.equal(
          (await controller.detail(good.id)).closedCopies,
          undefined,
        );
        await undoApproval();
      }
    });

    it("a closing that finished first stops the approval: no row from a closed copy", async () => {
      // the approval writes twice: the corrected values, then the row
      const service = late(2, () =>
        reviews.closeAsCopy(`mailbox:${COPY}`, user.id),
      );
      await assert.rejects(approve(service), /közben más döntött/);
      assert.equal((await rows()).length, 1);
      await controller.reopenClosedCopy(good.id, COPY, user);
    });

    it("both at once: one of them, never both", async () => {
      for (let round = 0; round < 6; round += 1) {
        const [closed, approved] = await Promise.allSettled([
          reviews.closeAsCopy(`mailbox:${COPY}`, user.id),
          approve(reviews, values({ documentNumber: `LZM-2026-10${round}` })),
        ]);
        const copies = (await controller.detail(good.id)).closedCopies;
        assert.deepEqual([closed.status, approved.status].sort(), [
          "fulfilled",
          "rejected",
        ]);
        assert.equal((await rows()).length, copies ? 1 : 2);
        if (copies) await controller.reopenClosedCopy(good.id, COPY, user);
        else await undoApproval();
        // the approval's first write stays: back to the number that is in
        await reviews.save(`mailbox:${COPY}`, values(), user.id);
      }
    });

    it("the invoice that is in has no PDF: the copy's is in the accountant's package, and opens from its row", async () => {
      const pdfs = async () =>
        (await missingRows.packageBillingRows("2026-09")).rows.find(
          (row) => row.id === good.id,
        )?.pdfIds;
      const bytes = async (documentId: string) =>
        (await controller.closedCopyPdf(good.id, documentId)).getHeaders()
          .disposition;
      assert.deepEqual(await pdfs(), [GOOD]);
      await prisma.incomingBillingDocument.update({
        where: { id: good.id },
        data: { hasPdf: false },
      });
      assert.deepEqual(await pdfs(), []);
      await reviews.closeAsCopy(`mailbox:${COPY}`, user.id);
      assert.deepEqual(await pdfs(), [COPY]);
      assert.equal((await controller.detail(good.id)).hasPdf, true);
      assert.equal(await bytes(COPY), `inline; filename="${COPY}.pdf"`);
      await assert.rejects(bytes(GOOD), /Nincs ilyen lezárt másolat/);
      // its own PDF is there again: that one goes first
      await prisma.incomingBillingDocument.update({
        where: { id: good.id },
        data: { hasPdf: true },
      });
      assert.deepEqual(await pdfs(), [GOOD, COPY]);
      await controller.reopenClosedCopy(good.id, COPY, user);
      assert.deepEqual(await pdfs(), [GOOD]);
    });

    it("the supplier is the same too: it cannot be approved, it can be closed; at another amount the number is to be checked", async () => {
      const same = { supplierEuTaxNumber: "IE9999999XX" };
      const code = (error: unknown) =>
        (
          error as { getResponse(): string | { code?: string } }
        ).getResponse() as { code?: string; message: string };
      await assert.rejects(
        approve(reviews, values({ ...same, netAmount: "1", grossAmount: "1" })),
        (error) =>
          code(error).code === undefined &&
          /Ellenőrizd a számot/.test(code(error).message),
      );
      await assert.rejects(
        reviews.closeAsCopy(`mailbox:${COPY}`, user.id),
        /Már nincs bent hasonló számla/,
      );
      await assert.rejects(
        approve(reviews, values(same)),
        (error) =>
          code(error).code === SAME_INVOICE_CODE &&
          /lezárhatod másolatként/.test(code(error).message),
      );
      assert.equal(
        (await reviews.closeAsCopy(`mailbox:${COPY}`, user.id)).invoiceId,
        good.id,
      );
      assert.equal((await rows()).length, 1);
      await controller.reopenClosedCopy(good.id, COPY, user);
    });

    it("who accepted the document and when comes back with it", async () => {
      const accepted = {
        reviewedAt: new Date("2026-09-20T09:30:00Z"),
        reviewedByUserId: "a-kolléga",
        acceptedByRuleId: "szabaly-1",
      };
      const now = () =>
        prisma.incomingSupplierDocument.findUniqueOrThrow({
          where: { id: COPY },
          select: {
            reviewedAt: true,
            reviewedByUserId: true,
            acceptedByRuleId: true,
          },
        });
      await prisma.incomingSupplierDocument.update({
        where: { id: COPY },
        data: accepted,
      });
      await reviews.closeAsCopy(`mailbox:${COPY}`, user.id);
      assert.equal((await now()).reviewedByUserId, user.id);
      await controller.reopenClosedCopy(good.id, COPY, user);
      assert.deepEqual(await now(), accepted);
    });

    it("a document someone decided on meanwhile, or the invoice's own document, is not closed", async () => {
      const close = (documentIds: string[], sourceDocumentId: string | null) =>
        closeAsCopy(prisma, {
          documentIds,
          pairedDebits: 0,
          of: {
            id: good.id,
            documentNumber: NUMBER,
            supplierName: SUPPLIER,
            sourceDocumentId,
          },
          userId: user.id,
          now: new Date(),
        });
      // an invoice that came without a document
      assert.equal(await close([COPY], null), true);
      assert.deepEqual(
        (await loadClosedCopies(prisma, good.id)).map((copy) => copy.id),
        [COPY],
      );
      await controller.reopenClosedCopy(good.id, COPY, user);
      const before = (await logs()).length;
      assert.equal(await close([COPY, GOOD], GOOD), false);
      await prisma.incomingSupplierDocument.update({
        where: { id: COPY },
        data: { reviewState: "NOT_INVOICE" },
      });
      assert.equal(await close([COPY], GOOD), false);
      assert.equal((await logs()).length, before);
      assert.equal(
        (
          await prisma.incomingSupplierDocument.findUniqueOrThrow({
            where: { id: COPY },
          })
        ).reviewState,
        "NOT_INVOICE",
      );
    });

    // the last one: the invoice that is in goes away
    it("the invoice goes away while we wait for it: refused, the copy keeps waiting for a review", async () => {
      await prisma.incomingSupplierDocument.update({
        where: { id: COPY },
        data: { reviewState: null },
      });
      let closing: Promise<unknown> = Promise.resolve();
      await prisma.$transaction(async (tx) => {
        await tx.incomingBillingDocument.delete({ where: { id: good.id } });
        closing = reviews.closeAsCopy(`mailbox:${COPY}`, user.id).then(
          () => "lezárva",
          (error: Error) => error.message,
        );
        for (let i = 0; i < 200; i += 1) {
          const [waiting] = await prisma.$queryRaw<{ n: bigint }[]>`
            SELECT count(*) AS n FROM pg_locks
            WHERE NOT granted AND locktype IN ('transactionid', 'tuple')`;
          if (Number(waiting?.n) > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      });
      assert.match(String(await closing), /Már nincs bent hasonló számla/);
      assert.equal(
        (
          await prisma.incomingSupplierDocument.findUniqueOrThrow({
            where: { id: COPY },
          })
        ).reviewState,
        null,
      );
    });
  },
);
