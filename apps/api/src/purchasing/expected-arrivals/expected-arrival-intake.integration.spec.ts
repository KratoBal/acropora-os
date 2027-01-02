import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";
import type { SupplierInvoiceImportResult } from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import type { SupplierLineSuggestionService } from "../line-suggestions/supplier-line-suggestion.service.js";
import { SupplierInvoiceImportError } from "../supplier-invoice-import/supplier-invoice-import.error.js";
import type { SupplierInvoiceImportService } from "../supplier-invoice-import/supplier-invoice-import.service.js";
import { ExpectedArrivalIntakeService } from "./expected-arrival-intake.service.js";
import { ExpectedArrivalService } from "./expected-arrival.service.js";
import {
  SupplierInvoiceMailError,
  type SupplierInvoiceMail,
  type SupplierInvoiceMailClient,
} from "./supplier-invoice-mail.client.js";

// What only a database can prove about the intake: a proforma and its invoice
// land on ONE arrival and the invoice names it; the known supplier gets the
// line suggestions kept with the document; a re-attached invoice is a
// duplicate, an unreadable PDF is kept with its code; a mail seen is not
// fetched again, one that could not be fetched is tried again.
const gate = integrationDatabaseGate(process.env);

const PREFIX = "earr-it-";
const REREAD_EMAIL_DOMAIN = "earr-intake-reread.invalid";
const SUITE_START = new Date();

describe(
  "Expected arrival intake integration",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = String(Date.now()).slice(-6);
    const vat = `FR99${suffix}`;
    const id = (n: number) => `${PREFIX}${suffix}-${n}`;
    const pdf = (tag: string) => ({
      fileName: `${tag}.pdf`,
      buffer: Buffer.from(`%PDF ${tag} ${suffix}`),
    });

    const doc = (extra: Record<string, unknown>) =>
      ({
        format: "PDF",
        supplier: { name: "Aquarioom teszt", vatId: vat, country: "FR" },
        invoiceNumber: null,
        invoiceDate: "2026-09-30",
        dueDate: null,
        currency: "EUR",
        netTotal: 30,
        lines: [
          {
            lineNumber: 1,
            supplierSku: "A-FA1M",
            ean: null,
            description: "Filter bags",
            quantity: 1,
            unit: null,
            unitNet: 10,
            discountPercent: null,
            lineNet: 10,
            isCharge: false,
          },
          {
            lineNumber: 2,
            supplierSku: null,
            ean: null,
            description: "Shipping",
            quantity: 1,
            unit: null,
            unitNet: 20,
            discountPercent: null,
            lineNet: 20,
            isCharge: true,
          },
        ],
        warnings: [],
        ...extra,
      }) as unknown as SupplierInvoiceImportResult;

    // a reading can also be a function: it runs while the PDF is "being read" (the re-read's race test)
    const readings = new Map<
      string,
      | SupplierInvoiceImportResult
      | SupplierInvoiceImportError
      | (() => Promise<SupplierInvoiceImportResult>)
    >([
      [
        `proforma ${suffix}`,
        doc({
          documentKind: "PROFORMA",
          orderReference: "13858",
          invoiceNumber: "CM9201",
        }),
      ],
      [
        `invoice ${suffix}`,
        doc({
          documentKind: "INVOICE",
          orderReference: "13858",
          invoiceNumber: "FA00009139",
        }),
      ],
      [
        `resend ${suffix}`,
        doc({
          documentKind: "INVOICE",
          orderReference: "13858",
          invoiceNumber: "FA00009139",
        }),
      ],
      [
        `unknown ${suffix}`,
        new SupplierInvoiceImportError("PDF_LAYOUT_UNKNOWN"),
      ],
    ]);
    const reader = {
      adapters: [
        { key: "aquarioom-teszt", senders: ["contact@aquarioom.com"] },
      ],
      read: async (
        bytes: Uint8Array,
        options?: { allowProforma?: boolean },
      ) => {
        const reading = readings.get(
          Buffer.from(bytes).toString().replace("%PDF ", ""),
        );
        if (!reading) throw new Error("unexpected bytes");
        if (reading instanceof SupplierInvoiceImportError) throw reading;
        if (typeof reading === "function") return reading();
        // as the real adapters do: a proforma only when asked for
        if (reading.documentKind === "PROFORMA" && !options?.allowProforma)
          throw new SupplierInvoiceImportError("PROFORMA");
        return reading;
      },
    } as unknown as SupplierInvoiceImportService;

    const suggested: string[] = [];
    const suggestions = {
      suggest: async (request: {
        clientOperationId: string;
        lineKey: string;
      }) => {
        suggested.push(
          `${request.clientOperationId.split(":")[0]}:${request.lineKey}`,
        );
        return {
          enabled: true,
          decisionRunId: `run-${request.lineKey}`,
          suggestion: null,
          conflict: false,
          blocked: false,
        };
      },
    } as unknown as SupplierLineSuggestionService;

    const mail = (n: number, tag: string): SupplierInvoiceMail => ({
      id: id(n),
      receivedAt: new Date("2026-09-30T05:54:00Z"),
      subject: tag,
      sender: "contact@aquarioom.com",
      senderVerified: true,
      pdfs: [pdf(tag)],
      xmls: [],
    });
    const messages = new Map<string, SupplierInvoiceMail | "unreachable">([
      [id(1), mail(1, "proforma")],
      [id(2), mail(2, "invoice")],
      [id(3), mail(3, "resend")],
      [id(4), mail(4, "unknown")],
      [id(5), "unreachable"],
    ]);
    const fetched: string[] = [];
    const client = {
      listMessageIds: async () => [...messages.keys()],
      getMessage: async (messageId: string) => {
        fetched.push(messageId);
        const message = messages.get(messageId)!;
        if (message === "unreachable")
          throw new SupplierInvoiceMailError("SUPPLIER_INVOICE_MAIL_HTTP_500");
        return message;
      },
    } as unknown as SupplierInvoiceMailClient;

    // the key the pull checks for, handed in: this spec reads no variable of its own
    const intake = new ExpectedArrivalIntakeService(
      client,
      reader,
      suggestions,
      {
        GMAIL_SUPPLIER_INVOICE_CLIENT_ID: "it-client",
        GMAIL_SUPPLIER_INVOICE_CLIENT_SECRET: "it-secret",
        GMAIL_SUPPLIER_INVOICE_REFRESH_TOKEN: "it-refresh",
      },
    );
    let supplierId = "";
    let rereadUser = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      rereadUser = (
        await prisma.user.create({
          data: {
            email: `${PREFIX}${suffix}@${REREAD_EMAIL_DOMAIN}`,
            displayName: "Ujraolvasas teszt",
            role: "OWNER",
            isActive: true,
          },
        })
      ).id;
      supplierId = (
        await prisma.supplier.create({
          data: {
            code: `${PREFIX}${suffix}`,
            name: "Aquarioom teszt",
            taxNumber: vat,
            isSupplier: true,
            isService: false,
          },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "IncomingSupplierDocument by message prefix",
          darab: await prisma.incomingSupplierDocument.count({
            where: { gmailMessageId: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "SupplierInvoiceMailMessage by message prefix",
          darab: await prisma.supplierInvoiceMailMessage.count({
            where: { gmailMessageId: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "ExpectedArrival by supplier key",
          darab: await prisma.expectedArrival.count({
            where: { supplierKey: vat },
          }),
        },
        {
          nev: "User by the re-read test domain",
          darab: await prisma.user.count({
            where: { email: { endsWith: `@${REREAD_EMAIL_DOMAIN}` } },
          }),
        },
        {
          nev: "Supplier by code prefix",
          darab: await prisma.supplier.count({
            where: { code: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "SupplierInvoiceMailSyncRun since the suite started",
          darab: await prisma.supplierInvoiceMailSyncRun.count({
            where: { startedAt: { gte: SUITE_START } },
          }),
        },
      ]);
    });

    async function removeLeftovers() {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: `@${REREAD_EMAIL_DOMAIN}` } },
        select: { id: true },
      });
      await prisma.auditLog.deleteMany({
        where: { userId: { in: users.map((u) => u.id) } },
      });
      await prisma.user.deleteMany({
        where: { email: { endsWith: `@${REREAD_EMAIL_DOMAIN}` } },
      });
      await prisma.incomingSupplierDocument.deleteMany({
        where: { gmailMessageId: { startsWith: PREFIX } },
      });
      await prisma.supplierInvoiceMailMessage.deleteMany({
        where: { gmailMessageId: { startsWith: PREFIX } },
      });
      await prisma.expectedArrival.deleteMany({ where: { supplierKey: vat } });
      await prisma.supplier.deleteMany({
        where: { code: { startsWith: PREFIX } },
      });
      // integration specs run one at a time: the runs since the start are ours
      await prisma.supplierInvoiceMailSyncRun.deleteMany({
        where: { startedAt: { gte: SUITE_START } },
      });
    }

    it("a proforma and its invoice make ONE arrival; a re-sent invoice is a duplicate; an unreadable PDF is kept with its code", async () => {
      const run = await intake.sync("MANUAL");
      assert.deepEqual(
        [
          run.status,
          run.messagesSeen,
          run.documentsRead,
          run.duplicateCount,
          run.failedCount,
        ],
        ["APPLIED", 5, 2, 1, 2],
      );

      const arrivals = await prisma.expectedArrival.findMany({
        where: { supplierKey: vat },
        include: { documents: true },
      });
      assert.equal(arrivals.length, 1);
      const [arrival] = arrivals;
      assert.deepEqual(
        [
          arrival!.arrivalKey,
          arrival!.orderReference,
          arrival!.invoiceNumber,
          arrival!.supplierId,
          arrival!.status,
        ],
        ["order:13858", "13858", "FA00009139", supplierId, "OPEN"],
      );
      assert.deepEqual(
        arrival!.documents.map((d) => [d.subject, d.status, d.kind]).sort(),
        [
          ["invoice", "READ", "INVOICE"],
          ["proforma", "READ", "PROFORMA"],
          ["resend", "DUPLICATE", "INVOICE"],
        ],
      );

      const failed = await prisma.incomingSupplierDocument.findFirst({
        where: { gmailMessageId: id(4) },
      });
      assert.deepEqual(
        [failed?.status, failed?.errorCode, failed?.expectedArrivalId],
        ["FAILED", "PDF_LAYOUT_UNKNOWN", null],
      );
      assert.equal(
        Buffer.from(failed!.content).toString(),
        `%PDF unknown ${suffix}`,
      );
    });

    it("the known supplier's lines get suggestions, kept with the document; charge lines get none", async () => {
      // one suggestion per non-charge line, for the proforma and the invoice
      assert.deepEqual(suggested, ["arrival:import-0-1", "arrival:import-0-1"]);
      const invoice = await prisma.incomingSupplierDocument.findFirst({
        where: { gmailMessageId: id(2) },
      });
      assert.deepEqual(
        (
          invoice?.lineSuggestions as Array<{
            lineKey: string;
            result: { decisionRunId: string };
          }>
        ).map((answer) => [answer.lineKey, answer.result.decisionRunId]),
        [["import-0-1", "run-import-0-1"]],
      );
    });

    it("a mail seen is not fetched again; the one that failed to arrive is tried again", async () => {
      fetched.length = 0;
      const run = await intake.sync("SCHEDULED");
      assert.deepEqual(fetched, [id(5)]);
      assert.equal(run.failedCount, 1);
      const recorded = await prisma.supplierInvoiceMailMessage.count({
        where: { gmailMessageId: { startsWith: PREFIX } },
      });
      assert.equal(recorded, 4);

      const status = await intake.status();
      // the adapter's sender, the XML e-invoice sender that has no adapter
      // to name it (XML_INVOICE_SENDERS, CoralSands), and the shared
      // invoicing platform (SHARED_INVOICE_PLATFORM_SENDERS, Exact Online)
      assert.deepEqual(
        [status.canRunNow, status.senders],
        [
          true,
          ["contact@aquarioom.com", "info@coralsands.de", "no-reply@exact.com"],
        ],
      );
      assert.equal(status.lastScheduledRun?.trigger, "SCHEDULED");
    });

    // THE CORRECTED INVOICE (acrobot, 2026-09-30 10:42): the same number with
    // other content from a LATER mail replaces the kept version; one from an
    // EARLIER mail, read after it (the mailbox lists the newest first), is the
    // replaced one. What must fail: the correction dropped as a duplicate, or
    // the older version winning because it was read last.
    it("a corrected invoice from a later mail replaces the invoice; an older version read after it does not", async () => {
      const corrected = doc({
        documentKind: "INVOICE",
        orderReference: "13858",
        invoiceNumber: "FA00009139",
        netTotal: 104.4,
        lines: [
          ...(doc({}) as unknown as { lines: unknown[] }).lines,
          {
            lineNumber: 3,
            supplierSku: "MJ-L230R",
            ean: null,
            description: "Jump LED",
            quantity: 1,
            unit: null,
            unitNet: 74.4,
            discountPercent: null,
            lineNet: 74.4,
            isCharge: false,
          },
        ],
      });
      readings.set(`corrected ${suffix}`, corrected);
      readings.set(
        `stale ${suffix}`,
        doc({
          documentKind: "INVOICE",
          orderReference: "13858",
          invoiceNumber: "FA00009139",
          netTotal: 25,
        }),
      );
      messages.set(id(6), {
        ...mail(6, "corrected"),
        receivedAt: new Date("2026-09-30T06:10:00Z"),
      });
      messages.set(id(7), {
        ...mail(7, "stale"),
        receivedAt: new Date("2026-09-30T05:00:00Z"),
      });

      const run = await intake.sync("MANUAL");
      assert.deepEqual(
        [run.documentsRead, run.duplicateCount, run.failedCount],
        [1, 1, 1],
      );
      const documents = await prisma.incomingSupplierDocument.findMany({
        where: { gmailMessageId: { in: [id(2), id(3), id(6), id(7)] } },
        select: { subject: true, status: true },
      });
      assert.deepEqual(documents.map((d) => [d.subject, d.status]).sort(), [
        ["corrected", "READ"],
        ["invoice", "SUPERSEDED"],
        ["resend", "DUPLICATE"],
        ["stale", "SUPERSEDED"],
      ]);
      const arrival = await prisma.expectedArrival.findFirstOrThrow({
        where: { supplierKey: vat },
        include: {
          documents: {
            where: { status: "READ", kind: "INVOICE" },
            select: { subject: true },
          },
        },
      });
      assert.deepEqual(
        arrival.documents.map((d) => d.subject),
        ["corrected"],
      );
    });

    it("one mail's unexpected error does not keep the mails behind it out, and the run is a failed one", async () => {
      readings.set(`broken ${suffix}`, () =>
        Promise.reject(new TypeError("unexpected")),
      );
      readings.set(
        `behind ${suffix}`,
        new SupplierInvoiceImportError("NO_LINES"),
      );
      messages.set(id(40), mail(40, "broken"));
      messages.set(id(41), mail(41, "behind"));
      const recorded = async () =>
        (
          await prisma.supplierInvoiceMailMessage.findMany({
            where: { gmailMessageId: { in: [id(40), id(41)] } },
            select: { gmailMessageId: true },
          })
        ).map((row) => row.gmailMessageId);
      await assert.rejects(intake.sync("MANUAL"), /unexpected/);
      assert.deepEqual(await recorded(), [id(41)]);
      const run = await prisma.supplierInvoiceMailSyncRun.findFirstOrThrow({
        orderBy: { startedAt: "desc" },
      });
      // with the unreachable mail (id 5)
      assert.deepEqual([run.status, run.failedCount], ["FAILED", 3]);
      messages.delete(id(40));
      messages.delete(id(41));
    });

    /*
      XML ES PDF EGY LEVELBEN (acrobot dontese, 2026-09-30): a CoralSands minden
      szamlajat e-szamla XML-kent ES PDF-kent is kuldi. Az XML nyer, es egy
      szamlabol egy dokumentum lesz, nem ketto.
      MI PIROSIT: ha a PDF is beolvasodik (a masodik dokumentum DUPLICATE-kent
      megjelenik), vagy ha az XML helyett a PDF lesz a dokumentum.
    */
    it("a payment reminder with the invoice attached opens NO arrival, and says why", async () => {
      // the De Jong shape (2026-09-30): the reminder and the original invoice
      // side by side; the invoice alone WOULD open an arrival
      readings.set(
        `inv-reminded ${suffix}`,
        doc({ documentKind: "INVOICE", invoiceNumber: "26007910" }),
      );
      messages.set(id(9), {
        ...mail(9, "x"),
        subject: "Reminder for invoice 26007910 of De Jong Marinelife B.V.",
        pdfs: [
          {
            fileName: "First reminder 11069-26007910.pdf",
            buffer: Buffer.from(`%PDF unknown ${suffix}`),
          },
          {
            fileName: "inv26007910.pdf",
            buffer: Buffer.from(`%PDF inv-reminded ${suffix}`),
          },
        ],
      });

      const run = await intake.sync("MANUAL");
      assert.deepEqual(
        [run.documentsRead, run.failedCount, run.reminderCount],
        [0, 1, 1],
      );
      assert.equal(
        await prisma.incomingSupplierDocument.count({
          where: { gmailMessageId: id(9) },
        }),
        0,
      );
      assert.equal(
        await prisma.expectedArrival.count({
          where: { supplierKey: vat, invoiceNumber: "26007910" },
        }),
        0,
      );
      const message = await prisma.supplierInvoiceMailMessage.findUnique({
        where: { gmailMessageId: id(9) },
        select: { errorCode: true, documentCount: true },
      });
      assert.deepEqual(message, {
        errorCode: "PAYMENT_REMINDER",
        documentCount: 0,
      });
    });

    it("a mail with the invoice as XML and as PDF makes ONE document, from the XML", async () => {
      const xml = `<rsm:CrossIndustryInvoice xmlns:rsm="urn:x">xml-pair ${suffix}</rsm:CrossIndustryInvoice>`;
      const same = doc({
        documentKind: "INVOICE",
        orderReference: "13999",
        invoiceNumber: "RE66912",
      });
      readings.set(xml, same);
      readings.set(`pdf-pair ${suffix}`, same);
      messages.set(id(8), {
        ...mail(8, "pdf-pair"),
        xmls: [
          { fileName: "X-Rechnung RE66912.xml", buffer: Buffer.from(xml) },
        ],
      });

      const run = await intake.sync("MANUAL");
      assert.deepEqual(
        [run.documentsRead, run.duplicateCount, run.failedCount],
        [1, 0, 1],
      );
      const documents = await prisma.incomingSupplierDocument.findMany({
        where: { gmailMessageId: id(8) },
        select: { fileName: true, status: true },
      });
      assert.deepEqual(
        documents.map((d) => [d.fileName, d.status]),
        [["X-Rechnung RE66912.xml", "READ"]],
      );
    });

    /*
      EXACT ONLINE (2026-10-27): De Jong sends from no-reply@exact.com, the
      address every Exact user's invoices come from. The invoice is read by
      its content; a PDF no adapter recognises is another issuer's.
      MI PIROSIT: a document (or its bytes) kept for the unknown PDF, the
      unknown PDF counted as a failure, its mail fetched again on the next
      run, or the De Jong invoice not read because of the sender.
    */
    it("from Exact Online: the invoice an adapter reads is READ; another issuer's PDF is not kept, and not fetched again", async () => {
      readings.set(
        `exact-dejong ${suffix}`,
        doc({ documentKind: "INVOICE", invoiceNumber: "26009990" }),
      );
      const exact = (n: number, tag: string): SupplierInvoiceMail => ({
        ...mail(n, tag),
        sender: "no-reply@exact.com",
      });
      messages.set(id(10), exact(10, "exact-dejong"));
      // the "unknown" bytes: the reader throws PDF_LAYOUT_UNKNOWN for them
      messages.set(id(11), exact(11, "unknown"));

      const run = await intake.sync("MANUAL");
      // the one failure is still the unreachable mail (id 5)
      assert.deepEqual(
        [run.documentsRead, run.duplicateCount, run.failedCount],
        [1, 0, 1],
      );
      const documents = await prisma.incomingSupplierDocument.findMany({
        where: { gmailMessageId: { in: [id(10), id(11)] } },
        select: { gmailMessageId: true, status: true },
      });
      assert.deepEqual(
        documents.map((d) => [d.gmailMessageId, d.status]),
        [[id(10), "READ"]],
      );
      const messageRows = await prisma.supplierInvoiceMailMessage.findMany({
        where: { gmailMessageId: { in: [id(10), id(11)] } },
        select: { gmailMessageId: true, errorCode: true, documentCount: true },
        orderBy: { gmailMessageId: "asc" },
      });
      assert.deepEqual(messageRows, [
        { gmailMessageId: id(10), errorCode: null, documentCount: 1 },
        {
          gmailMessageId: id(11),
          errorCode: "SHARED_SENDER_UNKNOWN_PDF",
          documentCount: 0,
        },
      ]);

      fetched.length = 0;
      await intake.sync("MANUAL");
      assert.deepEqual(fetched, [id(5)]);
    });

    /*
      A SENDER NOBODY VOUCHES FOR (acrobot, 2027-01-01). MI PIROSIT: such a mail's second invoice replaces the first or gets
      into the editor; it is not offered to a person; the person's yes does not put it in place, or the no does; the decision is
      not audited; or the list does not say either the unverified sender or the waiting version.
    */
    it("a second invoice from an unvouched sender waits beside the first: a person accepts it, or sends it away", async () => {
      const list = new ExpectedArrivalService();
      const invoice = (order: string, number: string, netTotal: number) =>
        doc({
          documentKind: "INVOICE",
          orderReference: order,
          invoiceNumber: number,
          netTotal,
        });
      const unvouched = (n: number, tag: string, minute: number) => ({
        ...mail(n, tag),
        senderVerified: false,
        receivedAt: new Date(Date.UTC(2026, 9, 1, 8, minute)),
      });
      const row = async (order: string) =>
        (await list.list()).items.find(
          (item) => item.supplierName && item.orderReference === order,
        );
      const waiting = async (n: number) =>
        (await intake.unreadDocuments()).find(
          (document) => document.fileName === `${n}-second.pdf`,
        );
      for (const [n, order] of [
        [30, `W${suffix}1`],
        [32, `W${suffix}2`],
      ] as const) {
        readings.set(`${n}-first ${suffix}`, invoice(order, `F${n}`, 100));
        readings.set(`${n}-second ${suffix}`, invoice(order, `S${n}`, 200));
        messages.set(id(n), unvouched(n, `${n}-first`, 1));
        messages.set(id(n + 1), unvouched(n + 1, `${n}-second`, 2));
      }
      await intake.sync("MANUAL");

      for (const order of [`W${suffix}1`, `W${suffix}2`]) {
        const shown = await row(order);
        assert.deepEqual(
          [
            shown?.stage,
            shown?.netTotal,
            shown?.senderNotVerified,
            shown?.waitingVersions,
          ],
          ["INVOICE", 100, true, 1],
        );
        assert.equal((await list.detail(shown!.id)).importResult.netTotal, 100);
      }
      const [yes, no] = [await waiting(30), await waiting(32)];
      assert.equal(yes?.errorCode, "SENDER_NOT_VERIFIED");
      assert.deepEqual(yes?.waitsBeside, {
        supplierName: "Aquarioom teszt",
        orderReference: `W${suffix}1`,
        invoiceNumber: "F30",
      });

      assert.deepEqual(await intake.reread(yes!.id, rereadUser), {
        outcome: "READ",
      });
      const accepted = (await row(`W${suffix}1`))!;
      assert.deepEqual(
        [accepted.senderNotVerified, accepted.waitingVersions],
        [false, 0],
      );
      assert.equal((await list.detail(accepted.id)).importResult.netTotal, 200);

      await intake.reject(no!.id, rereadUser);
      const kept = (await row(`W${suffix}2`))!;
      assert.equal(kept.waitingVersions, 0);
      assert.equal((await list.detail(kept.id)).importResult.netTotal, 100);
      assert.equal(await waiting(32), undefined);

      // a vouched mail with the same number takes the unvouched one's place, though it was sent earlier
      readings.set(`34-vouched ${suffix}`, invoice(`W${suffix}2`, "F32", 300));
      messages.set(id(34), {
        ...mail(34, "34-vouched"),
        receivedAt: new Date(Date.UTC(2026, 9, 1, 8, 0)),
      });
      await intake.sync("MANUAL");
      const replaced = (await row(`W${suffix}2`))!;
      assert.equal(replaced.senderNotVerified, false);
      assert.equal((await list.detail(replaced.id)).importResult.netTotal, 300);
      await assert.rejects(
        intake.reject(no!.id, rereadUser),
        /már nem vár döntésre/,
      );
      assert.deepEqual(
        (
          await prisma.auditLog.findMany({
            where: { entityId: { in: [yes!.id, no!.id] } },
            select: { action: true },
            orderBy: { createdAt: "asc" },
          })
        ).map((entry) => entry.action),
        [
          "purchasing.supplier-document.reread",
          "purchasing.supplier-document.rejected",
        ],
      );
    });

    /*
      ÚJRAOLVASÁS (card bc73bb39). MI PIROSIT: a re-read that creates a second row or deletes the kept one, a fixed PDF that does
      not join its arrival, no audit row, a second click that writes again, a still unreadable PDF that loses its row, a document
      the missing-invoice collection already handled (or one already read) written over, or such a document offered in the list.
    */
    it("after an adapter fix, an unread mail document is read again IN PLACE: READ, joined to its arrival, audited; a second click is a conflict", async () => {
      readings.set(
        `later ${suffix}`,
        new SupplierInvoiceImportError("PDF_LAYOUT_UNKNOWN"),
      );
      messages.set(id(20), mail(20, "later"));
      await intake.sync("MANUAL");
      const failed = await prisma.incomingSupplierDocument.findFirstOrThrow({
        where: { gmailMessageId: id(20) },
      });
      assert.deepEqual(
        [failed.status, failed.errorCode],
        ["FAILED", "PDF_LAYOUT_UNKNOWN"],
      );
      assert.ok(
        (await intake.unreadDocuments()).some((d) => d.id === failed.id),
      );

      // the adapter is fixed: the same bytes now read as an invoice of a new order
      readings.set(
        `later ${suffix}`,
        doc({
          documentKind: "INVOICE",
          orderReference: "13990",
          invoiceNumber: "FA00009490",
        }),
      );
      assert.deepEqual(await intake.reread(failed.id, rereadUser), {
        outcome: "READ",
      });

      const rows = await prisma.incomingSupplierDocument.findMany({
        where: { gmailMessageId: id(20) },
        include: { expectedArrival: true },
      });
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.deepEqual(
        [
          row!.id,
          row!.status,
          row!.errorCode,
          row!.kind,
          row!.expectedArrival?.orderReference,
          row!.expectedArrival?.invoiceNumber,
        ],
        [failed.id, "READ", null, "INVOICE", "13990", "FA00009490"],
      );
      assert.equal(
        Buffer.from(row!.content).toString(),
        `%PDF later ${suffix}`,
      );

      const audit = await prisma.auditLog.findMany({
        where: {
          entityId: failed.id,
          action: "purchasing.supplier-document.reread",
        },
        select: { userId: true, metadata: true },
      });
      assert.deepEqual(audit, [
        {
          userId: rereadUser,
          metadata: {
            previousErrorCode: "PDF_LAYOUT_UNKNOWN",
            outcome: "READ",
          },
        },
      ]);

      await assert.rejects(
        intake.reread(failed.id, rereadUser),
        /unread \(FAILED\)/,
      );
      assert.equal(
        await prisma.auditLog.count({ where: { entityId: failed.id } }),
        1,
      );
      assert.ok(
        !(await intake.unreadDocuments()).some((d) => d.id === failed.id),
      );
    });

    it("a PDF still unknown stays the same unread row with its code; a handled or an already read document is refused and left as it was", async () => {
      readings.set(
        `still ${suffix}`,
        new SupplierInvoiceImportError("PDF_LAYOUT_UNKNOWN"),
      );
      messages.set(id(21), mail(21, "still"));
      await intake.sync("MANUAL");
      const still = await prisma.incomingSupplierDocument.findFirstOrThrow({
        where: { gmailMessageId: id(21) },
      });
      readings.set(
        `still ${suffix}`,
        new SupplierInvoiceImportError("NO_LINES"),
      );
      assert.deepEqual(await intake.reread(still.id, rereadUser), {
        outcome: "NO_LINES",
      });
      const after = await prisma.incomingSupplierDocument.findMany({
        where: { gmailMessageId: id(21) },
        select: { id: true, status: true, errorCode: true },
      });
      assert.deepEqual(after, [
        { id: still.id, status: "FAILED", errorCode: "NO_LINES" },
      ]);

      // the missing-invoice collection took a decision on it: no re-read, nothing written, not offered
      await prisma.incomingSupplierDocument.update({
        where: { id: still.id },
        data: { reviewState: "NOT_INVOICE" },
      });
      readings.set(
        `still ${suffix}`,
        doc({
          documentKind: "INVOICE",
          orderReference: "13991",
          invoiceNumber: "FA00009491",
        }),
      );
      await assert.rejects(
        intake.reread(still.id, rereadUser),
        /already handled/,
      );
      const handled = await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id: still.id },
        select: { status: true, errorCode: true, expectedArrivalId: true },
      });
      assert.deepEqual(handled, {
        status: "FAILED",
        errorCode: "NO_LINES",
        expectedArrivalId: null,
      });
      assert.ok(
        !(await intake.unreadDocuments()).some((d) => d.id === still.id),
      );
      assert.equal(
        await prisma.expectedArrival.count({
          where: { supplierKey: vat, orderReference: "13991" },
        }),
        0,
      );

      // a decision taken WHILE the PDF is being read wins: the re-read writes nothing, and opens no arrival for it
      readings.set(
        `race ${suffix}`,
        new SupplierInvoiceImportError("PDF_LAYOUT_UNKNOWN"),
      );
      messages.set(id(22), mail(22, "race"));
      await intake.sync("MANUAL");
      const raced = await prisma.incomingSupplierDocument.findFirstOrThrow({
        where: { gmailMessageId: id(22) },
      });
      readings.set(`race ${suffix}`, async () => {
        await prisma.incomingSupplierDocument.update({
          where: { id: raced.id },
          data: { reviewState: "NOT_INVOICE" },
        });
        return doc({
          documentKind: "INVOICE",
          orderReference: "13992",
          invoiceNumber: "FA00009492",
        });
      });
      await assert.rejects(
        intake.reread(raced.id, rereadUser),
        /no longer unread/,
      );
      assert.deepEqual(
        await prisma.incomingSupplierDocument.findUniqueOrThrow({
          where: { id: raced.id },
          select: {
            status: true,
            reviewState: true,
            expectedArrivalId: true,
            importResult: true,
          },
        }),
        {
          status: "FAILED",
          reviewState: "NOT_INVOICE",
          expectedArrivalId: null,
          importResult: null,
        },
      );
      assert.equal(
        await prisma.expectedArrival.count({
          where: { supplierKey: vat, orderReference: "13992" },
        }),
        0,
      );

      const read = await prisma.incomingSupplierDocument.findFirstOrThrow({
        where: { gmailMessageId: id(2) },
        select: { id: true, status: true },
      });
      await assert.rejects(
        intake.reread(read.id, rereadUser),
        /unread \(FAILED\)/,
      );
      assert.equal(
        (
          await prisma.incomingSupplierDocument.findUniqueOrThrow({
            where: { id: read.id },
          })
        ).status,
        read.status,
      );
    });
  },
);
