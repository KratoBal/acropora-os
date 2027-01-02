import { createHash } from "node:crypto";

import { Prisma, prisma, type SyncRunTrigger } from "@acropora/database";
import { postedPurchaseForArrival } from "../../billing/purchase-incoming.js";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type {
  SupplierDocumentUnread,
  SupplierInvoiceImportResult,
  SupplierInvoiceMailSyncRunSummary,
  SupplierInvoiceMailSyncState,
  SupplierInvoiceMailSyncStatus,
} from "@acropora/types";

import { SupplierLineSuggestionService } from "../line-suggestions/supplier-line-suggestion.service.js";
import { errorKind, goOnAfter } from "../../integrations/google/mail-pull.js";
import { SupplierInvoiceImportError } from "../supplier-invoice-import/supplier-invoice-import.error.js";
import { SupplierInvoiceImportService } from "../supplier-invoice-import/supplier-invoice-import.service.js";
import {
  adapterSenders,
  arrivalIdentity,
  documentContent,
  invoiceFiles,
  isPaymentReminder,
  keepsUnreadFile,
  placeDocument,
  supplierIdByTaxKey,
  SENDER_NOT_VERIFIED,
} from "./expected-arrival.intake.js";
import {
  SupplierInvoiceMailClient,
  SupplierInvoiceMailError,
  type SupplierInvoiceMail,
} from "./supplier-invoice-mail.client.js";
import {
  supplierInvoiceMailCredentials,
  supplierInvoiceMailIntervalMinutes,
  supplierInvoiceMailQuery,
  supplierInvoiceMailSenders,
  SHARED_INVOICE_PLATFORM_SENDERS,
  XML_INVOICE_SENDERS,
  supplierInvoiceMailSwitch,
} from "./supplier-invoice-mail.config.js";

/** Injectable for tests: the environment the switch and the key are read from. */
export const SUPPLIER_INVOICE_MAIL_ENV = Symbol("SUPPLIER_INVOICE_MAIL_ENV");

const ACTIVE_KEY = "SUPPLIER_INVOICE_MAIL_SYNC";
const STALE_RUN_AFTER_MS = 30 * 60_000;
/** A PDF from a shared invoicing platform that no adapter recognises: not kept. */
const SHARED_SENDER_UNKNOWN_PDF = "SHARED_SENDER_UNKNOWN_PDF";

/** A FAILED document nobody has handled since: the only one a re-read may write (`reread`), checked again at the write. */
const REREADABLE = {
  status: "FAILED",
  origin: "MAILBOX",
  purchaseInvoiceId: null,
  reviewState: null,
  mainDocumentId: null,
  acceptedByRuleId: null,
} as const;

/** A kept file's own facts: what the mail pull stores with every document, and what a re-read keeps. */
type DocumentBase = {
  gmailMessageId: string;
  fileName: string;
  sender: string | null;
  subject: string | null;
  receivedAt: Date | null;
  sizeBytes: number;
  sha256: string;
  content: Uint8Array;
  /** VERIFIED, NOT_VERIFIED, ACCEPTED (a person), or null for a document from before the check. */
  senderCheck: string | null;
};

/** Where a PDF went, or the code it failed with. */
type IngestOutcome =
  "READ" | "DUPLICATE" | "SUPERSEDED" | "LATE_CORRECTION" | (string & {});

type Counts = {
  messagesSeen: number;
  documentsRead: number;
  duplicateCount: number;
  failedCount: number;
  reminderCount: number;
};

/**
 * VÁRHATÓ BEÉRKEZÉSEK, THE INTAKE (Balázs, 2026-09-30: "előre elkezdi a
 * rendszer feldolgozni").
 *
 * Each run lists the watched senders' PDF mails in the info@ mailbox, skips
 * the ones already seen, and for each PDF:
 *   1. keeps the file (bytes and hash) with the mail's facts;
 *   2. reads it with the same reader as the manual upload;
 *   3. opens the expected arrival for its order, or joins the one there
 *      (a proforma first, the invoice later), unless it is a duplicate;
 *   4. when the supplier is known (by VAT id), runs the line suggestion
 *      (P-026) on every line and keeps the answers, so the editor opens with
 *      them.
 * A PDF that cannot be read is kept as FAILED with its code: nothing is
 * guessed. The one exception is a shared invoicing platform's PDF that no
 * adapter recognises (`keepsUnreadFile`): another issuer's invoice, so
 * neither it nor its bytes is kept; the mail is, with the reason, so it is
 * not fetched again. A mail that could not be fetched is not recorded, so
 * the next run tries it again. Nothing here books anything: booking stays a
 * person's act.
 */
@Injectable()
export class ExpectedArrivalIntakeService {
  private readonly logger = new Logger(ExpectedArrivalIntakeService.name);

  constructor(
    private readonly mail: SupplierInvoiceMailClient,
    private readonly reader: SupplierInvoiceImportService,
    private readonly suggestions: SupplierLineSuggestionService,
    @Optional()
    @Inject(SUPPLIER_INVOICE_MAIL_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  senders(): string[] {
    return supplierInvoiceMailSenders(
      // the PDF adapters name theirs; an XML e-invoice sender has no adapter;
      // a shared platform's address names no supplier
      [
        ...adapterSenders(this.reader.adapters),
        ...XML_INVOICE_SENDERS,
        ...SHARED_INVOICE_PLATFORM_SENDERS,
      ],
      this.environment,
    );
  }

  state(): SupplierInvoiceMailSyncState {
    const switchState = supplierInvoiceMailSwitch(
      this.environment.SUPPLIER_INVOICE_MAIL_SYNC_ENABLED,
    );
    if (!switchState.on)
      return (
        {
          NOT_SET: "DISABLED_NOT_SET",
          OFF: "DISABLED_OFF",
          UNRECOGNISED: "DISABLED_UNRECOGNISED",
        } as const
      )[switchState.reason];
    if (!supplierInvoiceMailCredentials(this.environment)) return "NO_KEY";
    return this.senders().length ? "ENABLED" : "NO_SENDERS";
  }

  async status(): Promise<SupplierInvoiceMailSyncStatus> {
    const [last, lastScheduled] = await Promise.all([
      prisma.supplierInvoiceMailSyncRun.findFirst({
        orderBy: { startedAt: "desc" },
      }),
      prisma.supplierInvoiceMailSyncRun.findFirst({
        where: { trigger: "SCHEDULED" },
        orderBy: { startedAt: "desc" },
      }),
    ]);
    const senders = this.senders();
    return {
      state: this.state(),
      canRunNow:
        supplierInvoiceMailCredentials(this.environment) !== null &&
        senders.length > 0,
      intervalMinutes: supplierInvoiceMailIntervalMinutes(this.environment),
      senders,
      lastRun: last ? summary(last) : undefined,
      lastScheduledRun: lastScheduled ? summary(lastScheduled) : undefined,
    };
  }

  /** One pull. The trigger is required: the status counts SCHEDULED runs apart. */
  async sync(
    trigger: SyncRunTrigger,
  ): Promise<SupplierInvoiceMailSyncRunSummary> {
    const query = supplierInvoiceMailQuery(this.senders());
    if (!supplierInvoiceMailCredentials(this.environment))
      throw new BadRequestException(
        "Nincs Gmail-kulcs beállítva, a beszállítói leveleket nem lehet lehúzni.",
      );
    if (!query)
      throw new BadRequestException(
        "Nincs figyelt feladó: egy illesztő sem nevez meg egyet sem.",
      );

    const runId = await this.startRun(trigger);
    const counts: Counts = {
      messagesSeen: 0,
      documentsRead: 0,
      duplicateCount: 0,
      failedCount: 0,
      reminderCount: 0,
    };
    // not a failure, and not kept: only logged, and the mail's reason says it
    let notKept = 0;
    let unexpected: unknown;
    try {
      const ids = await this.mail.listMessageIds(query);
      counts.messagesSeen = ids.length;
      const known = new Set(
        (
          await prisma.supplierInvoiceMailMessage.findMany({
            where: { gmailMessageId: { in: ids } },
            select: { gmailMessageId: true },
          })
        ).map((message) => message.gmailMessageId),
      );
      for (const id of ids.filter((id) => !known.has(id))) {
        try {
          notKept += await this.pullMail(id, counts);
        } catch (error) {
          counts.failedCount++;
          // a mail that could not be fetched is not recorded: the next run tries it again
          if (error instanceof SupplierInvoiceMailError) {
            this.logger.warn(
              `Supplier invoice mail ${id} not fetched (${error.code})`,
            );
            continue;
          }
          await goOnAfter(error);
          unexpected ??= error;
          this.logger.error(
            `Supplier invoice mail ${id} could not be read (${errorKind(error)}); the next run tries it again`,
          );
        }
      }
      if (notKept)
        this.logger.log(
          `${notKept} PDF(s) from a shared invoicing platform matched no adapter; not kept`,
        );
      // the mails behind the one that failed are in; the run itself is a failed one
      if (unexpected) throw unexpected;
      return summary(
        await prisma.supplierInvoiceMailSyncRun.update({
          where: { id: runId },
          data: {
            ...counts,
            status: "APPLIED",
            activeKey: null,
            completedAt: new Date(),
          },
        }),
      );
    } catch (error) {
      await prisma.supplierInvoiceMailSyncRun.update({
        where: { id: runId },
        data: {
          ...counts,
          status: "FAILED",
          activeKey: null,
          completedAt: new Date(),
          errorCode:
            error instanceof SupplierInvoiceMailError
              ? error.code
              : "SUPPLIER_INVOICE_MAIL_SYNC_FAILED",
        },
      });
      throw error;
    }
  }

  /**
   * One new mail: its files read, the mail recorded. Returns how many of its files were not kept.
   */
  private async pullMail(id: string, counts: Counts): Promise<number> {
    const message = await this.mail.getMessage(id);
    // a payment reminder carries the old invoice beside it: none of its
    // files is read, and the mail is kept with its reason
    const reminder = isPaymentReminder(message);
    if (reminder) counts.reminderCount++;
    // the XML e-invoice wins over its PDF picture (`invoiceFiles`)
    const { files } = reminder
      ? { files: [] as SupplierInvoiceMail["pdfs"] }
      : invoiceFiles(message);
    let errorCode: string | null = reminder
      ? "PAYMENT_REMINDER"
      : files.length
        ? null
        : "NO_PDF";
    let notKeptHere = 0;
    for (const file of files) {
      const outcome = await this.ingest(message, file);
      // a late correction is read and shown; an older version is not new
      if (outcome === "READ" || outcome === "LATE_CORRECTION")
        counts.documentsRead++;
      else if (outcome === "DUPLICATE" || outcome === "SUPERSEDED")
        counts.duplicateCount++;
      else if (outcome === SHARED_SENDER_UNKNOWN_PDF) notKeptHere++;
      else {
        counts.failedCount++;
        errorCode = outcome;
      }
    }
    await prisma.supplierInvoiceMailMessage.create({
      data: {
        gmailMessageId: message.id,
        sender: message.sender,
        receivedAt: message.receivedAt,
        subject: message.subject,
        documentCount: files.length - notKeptHere,
        errorCode:
          errorCode ?? (notKeptHere ? SHARED_SENDER_UNKNOWN_PDF : null),
      },
    });
    return notKeptHere;
  }

  /**
   * One PDF of one mail. Returns where it went (READ, DUPLICATE, SUPERSEDED,
   * LATE_CORRECTION), the code it failed with, or SHARED_SENDER_UNKNOWN_PDF
   * when it is not kept (`keepsUnreadFile`).
   * Exported for the test through the class; the database calls are Prisma's.
   */
  async ingest(
    message: SupplierInvoiceMail,
    file: { fileName: string; buffer: Buffer },
  ): Promise<IngestOutcome> {
    const existing = await prisma.incomingSupplierDocument.findUnique({
      where: {
        gmailMessageId_fileName: {
          gmailMessageId: message.id,
          fileName: file.fileName,
        },
      },
      select: { status: true, errorCode: true },
    });
    if (existing)
      return existing.status === "FAILED"
        ? (existing.errorCode ?? "FAILED")
        : existing.status;

    const sha256 = createHash("sha256").update(file.buffer).digest("hex");
    const base = {
      gmailMessageId: message.id,
      fileName: file.fileName,
      sender: message.sender,
      subject: message.subject,
      receivedAt: message.receivedAt,
      sizeBytes: file.buffer.length,
      sha256,
      content: new Uint8Array(file.buffer),
      senderCheck: message.senderVerified ? "VERIFIED" : "NOT_VERIFIED",
    };

    let result: SupplierInvoiceImportResult;
    try {
      // a proforma opens the expected arrival, so the watcher reads it; the
      // manual upload keeps refusing it
      result = await this.reader.read(new Uint8Array(file.buffer), {
        allowProforma: true,
      });
    } catch (error) {
      if (!(error instanceof SupplierInvoiceImportError)) throw error;
      if (
        !keepsUnreadFile(
          message.sender,
          error.code,
          SHARED_INVOICE_PLATFORM_SENDERS,
        )
      )
        return SHARED_SENDER_UNKNOWN_PDF;
      await prisma.incomingSupplierDocument.create({
        data: { ...base, status: "FAILED", errorCode: error.code },
      });
      return error.code;
    }

    return this.place(base, result, null);
  }

  /** The unread mailbox documents nobody has handled since (`REREADABLE`), newest first: what the Re-read button is offered on. */
  async unreadDocuments(): Promise<SupplierDocumentUnread[]> {
    const rows = await prisma.incomingSupplierDocument.findMany({
      where: REREADABLE,
      orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
      take: 100,
      select: {
        id: true,
        fileName: true,
        sender: true,
        subject: true,
        receivedAt: true,
        errorCode: true,
        expectedArrival: {
          select: {
            supplierName: true,
            orderReference: true,
            invoiceNumber: true,
          },
        },
      },
    });
    return rows.map(({ expectedArrival, ...row }) => ({
      ...row,
      receivedAt: row.receivedAt?.toISOString() ?? null,
      waitsBeside:
        row.errorCode === SENDER_NOT_VERIFIED ? expectedArrival : null,
    }));
  }

  /**
   * ÚJRAOLVASÁS (card bc73bb39): a mailbox document that FAILED is read again from its kept bytes, e.g. after an adapter fix
   * (2026-12-15: the Aquarioom layout change left orders unread, and the only way back was deleting rows by hand). Only a FAILED
   * MAILBOX row; the row is UPDATED in place (its bytes, mail facts and id stay), never deleted and created again, so a failure
   * half way cannot lose the file. It goes where a fresh read would put it (READ, DUPLICATE, SUPERSEDED, LATE_CORRECTION); read
   * failing again, it stays FAILED with the new code. Every write is conditional on the row still being FAILED: a second click
   * (or a parallel one) gets a conflict and writes nothing. The mail's own row (SupplierInvoiceMailMessage) is left as it was: it
   * records what that mail's first pass found. Audited.
   *
   * A document that waits because nobody vouched for its sender (`SENDER_NOT_VERIFIED`) goes the same way: pressing the button IS
   * the person's word for it (`ACCEPTED`), so it may now replace what it waited beside. Any other unread file keeps its check, and
   * may end up waiting.
   */
  async reread(
    documentId: string,
    userId: string,
  ): Promise<{ outcome: IngestOutcome }> {
    const row = await prisma.incomingSupplierDocument.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        status: true,
        origin: true,
        errorCode: true,
        gmailMessageId: true,
        fileName: true,
        sender: true,
        subject: true,
        receivedAt: true,
        sizeBytes: true,
        sha256: true,
        content: true,
        senderCheck: true,
        purchaseInvoiceId: true,
        reviewState: true,
        mainDocumentId: true,
        acceptedByRuleId: true,
      },
    });
    if (!row) throw new NotFoundException("Supplier document not found");
    if (row.status !== "FAILED" || row.origin !== "MAILBOX")
      throw new ConflictException(
        "Only an unread (FAILED) mailbox document can be read again",
      );
    // the missing-invoice collection may have handled this unread copy already (a purchase invoice attached, a decision taken, a
    // rule accepted it, it is somebody's attachment): a re-read would overwrite that, so it is refused, not guessed around
    if (
      row.purchaseInvoiceId ||
      row.reviewState ||
      row.mainDocumentId ||
      row.acceptedByRuleId
    )
      throw new ConflictException(
        "The document was already handled in the missing invoices; it is not read again",
      );

    let outcome: IngestOutcome;
    try {
      const result = await this.reader.read(new Uint8Array(row.content), {
        allowProforma: true,
      });
      outcome = await this.place(
        {
          gmailMessageId: row.gmailMessageId,
          fileName: row.fileName,
          sender: row.sender,
          subject: row.subject,
          receivedAt: row.receivedAt,
          sizeBytes: row.sizeBytes,
          sha256: row.sha256,
          content: row.content,
          senderCheck:
            row.errorCode === SENDER_NOT_VERIFIED
              ? "ACCEPTED"
              : row.senderCheck,
        },
        result,
        row.id,
      );
    } catch (error) {
      if (!(error instanceof SupplierInvoiceImportError)) throw error;
      await this.writeDocument(prisma, row.id, null, {
        status: "FAILED",
        errorCode: error.code,
      });
      outcome = error.code;
    }
    await prisma.auditLog.create({
      data: {
        userId,
        action: "purchasing.supplier-document.reread",
        entityType: "IncomingSupplierDocument",
        entityId: row.id,
        metadata: { previousErrorCode: row.errorCode, outcome },
      },
    });
    return { outcome };
  }

  /**
   * The other answer to a waiting document: it does not replace anything. It stays with the arrival as a version that is not used
   * (SUPERSEDED), so the same file sent again is a copy and is not asked about twice. Audited.
   */
  async reject(documentId: string, userId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.incomingSupplierDocument.updateMany({
        where: {
          id: documentId,
          ...REREADABLE,
          errorCode: SENDER_NOT_VERIFIED,
        },
        data: { status: "SUPERSEDED", errorCode: null },
      });
      if (count !== 1)
        throw new ConflictException("Ez a változat már nem vár döntésre.");
      await tx.auditLog.create({
        data: {
          userId,
          action: "purchasing.supplier-document.rejected",
          entityType: "IncomingSupplierDocument",
          entityId: documentId,
          metadata: { reason: SENDER_NOT_VERIFIED },
        },
      });
    });
  }

  /**
   * Writes one document's outcome: a NEW row (the mail pull) or the given FAILED row updated in place (`reread`). The update is
   * conditional on the row still being FAILED; when it is not, nothing is written and the caller gets a conflict (inside a
   * transaction, that undoes the transaction's other writes too).
   */
  private async writeDocument(
    client: Prisma.TransactionClient | typeof prisma,
    target: string | null,
    base: DocumentBase | null,
    fields: Prisma.IncomingSupplierDocumentUncheckedUpdateManyInput,
  ): Promise<{ id: string }> {
    if (target) {
      const { count } = await client.incomingSupplierDocument.updateMany({
        where: { id: target, ...REREADABLE },
        data: { errorCode: null, importResult: Prisma.DbNull, ...fields },
      });
      if (count !== 1)
        throw new ConflictException(
          "The document is no longer unread: it was read again meanwhile",
        );
      return { id: target };
    }
    return client.incomingSupplierDocument.create({
      data: {
        ...base!,
        ...(fields as Prisma.IncomingSupplierDocumentUncheckedCreateInput),
      },
      select: { id: true },
    });
  }

  /** Steps 3 and 4 of the intake for a document that was READ by an adapter: where it goes, and what it opens or joins. */
  private async place(
    base: DocumentBase,
    result: SupplierInvoiceImportResult,
    target: string | null,
  ): Promise<IngestOutcome> {
    const identity = arrivalIdentity(result);
    if (!identity) {
      await this.writeDocument(prisma, target, base, {
        status: "FAILED",
        errorCode: "NO_ARRIVAL_KEY",
        importResult: result as unknown as Prisma.InputJsonValue,
      });
      return "NO_ARRIVAL_KEY";
    }

    const supplierId = await this.supplierIdFor(result.supplier.vatId);
    // the arrival, the placement and the document in ONE transaction: a re-read that loses its race (`writeDocument`) leaves no
    // arrival behind, opened for a document that was never written
    const { document, arrival, placement } = await prisma.$transaction(
      async (tx) => {
        const arrival = await tx.expectedArrival.upsert({
          where: {
            supplierKey_arrivalKey: {
              supplierKey: identity.supplierKey,
              arrivalKey: identity.arrivalKey,
            },
          },
          create: {
            supplierKey: identity.supplierKey,
            arrivalKey: identity.arrivalKey,
            supplierId,
            supplierName: identity.supplierName,
            orderReference: identity.orderReference,
            invoiceNumber: identity.invoiceNumber,
          },
          update: {},
          include: {
            documents: {
              // every version kept: a copy of a replaced one is still a copy
              where: {
                status: { in: ["READ", "SUPERSEDED", "LATE_CORRECTION"] },
              },
              select: {
                id: true,
                sha256: true,
                kind: true,
                importResult: true,
                receivedAt: true,
                createdAt: true,
                senderCheck: true,
              },
            },
          },
        });

        const placement = placeDocument(
          {
            sha256: base.sha256,
            kind: identity.kind,
            invoiceNumber: identity.invoiceNumber,
            content: documentContent(result),
            receivedAt: base.receivedAt ?? new Date(),
            trusted: base.senderCheck !== "NOT_VERIFIED",
          },
          arrival.documents.map((document) => {
            const reading =
              document.importResult as SupplierInvoiceImportResult | null;
            return {
              sha256: document.sha256,
              kind: document.kind,
              invoiceNumber:
                document.kind === "INVOICE"
                  ? (reading?.invoiceNumber ?? null)
                  : null,
              content: documentContent(reading),
              receivedAt: document.receivedAt ?? document.createdAt,
              trusted: document.senderCheck !== "NOT_VERIFIED",
            };
          }),
          arrival.status === "OPEN",
        );

        const replaced =
          placement.status === "READ"
            ? placement.supersedes.map((index) => arrival.documents[index]!.id)
            : [];
        // the document before the supersede: a re-read that lost its race writes nothing, and the whole transaction is undone
        const written = await this.writeDocument(tx, target, base, {
          status:
            placement.status === "SENDER_NOT_VERIFIED"
              ? "FAILED"
              : placement.status,
          errorCode:
            placement.status === "SENDER_NOT_VERIFIED"
              ? SENDER_NOT_VERIFIED
              : null,
          senderCheck: base.senderCheck,
          kind: identity.kind,
          importResult: result as unknown as Prisma.InputJsonValue,
          expectedArrivalId: arrival.id,
          // already recorded as a purchase: this copy is its document
          purchaseInvoiceId:
            placement.status === "READ"
              ? await postedPurchaseForArrival(tx, {
                  importResult: result,
                  textReading: null,
                  kind: identity.kind,
                })
              : null,
        });
        if (replaced.length > 0)
          await tx.incomingSupplierDocument.updateMany({
            where: { id: { in: replaced } },
            data: { status: "SUPERSEDED" },
          });
        return { document: written, arrival, placement };
      },
    );
    if (placement.status !== "READ") return placement.status;

    // The invoice arrives to an order the proforma opened: it names the invoice.
    if (
      (identity.invoiceNumber && !arrival.invoiceNumber) ||
      (supplierId && !arrival.supplierId)
    ) {
      await prisma.expectedArrival.update({
        where: { id: arrival.id },
        data: {
          invoiceNumber: arrival.invoiceNumber ?? identity.invoiceNumber,
          supplierId: arrival.supplierId ?? supplierId,
        },
      });
    }

    if (supplierId) {
      const lineSuggestions = await this.suggestLines(
        arrival.id,
        supplierId,
        result,
      );
      await prisma.incomingSupplierDocument.update({
        where: { id: document.id },
        data: {
          lineSuggestions: lineSuggestions as unknown as Prisma.InputJsonValue,
        },
      });
    }
    return "READ";
  }

  /**
   * The line suggestions (P-026), as the editor would ask for them: the same
   * line keys (`import-{i}-{lineNumber}`), under the arrival's operation id,
   * so the editor can close these runs on save instead of starting new ones.
   * Charge lines (shipping, fees) get none, as in the editor.
   */
  private async suggestLines(
    arrivalId: string,
    supplierId: string,
    result: SupplierInvoiceImportResult,
  ) {
    const answers = [];
    for (const [index, line] of result.lines.entries()) {
      if (line.isCharge) continue;
      const lineKey = `import-${index}-${line.lineNumber}`;
      answers.push({
        lineKey,
        lineNumber: line.lineNumber,
        result: await this.suggestions.suggest({
          clientOperationId: `arrival:${arrivalId}`,
          lineKey,
          supplierId,
          description: line.description,
          supplierSku: line.supplierSku ?? undefined,
          ean: line.ean ?? undefined,
        }),
      });
    }
    return answers;
  }

  /** The supplier with this tax id, when there is exactly one (not deleted). */
  private async supplierIdFor(
    vatId: string | null | undefined,
  ): Promise<string | null> {
    if (!vatId) return null;
    return supplierIdByTaxKey(
      vatId,
      await prisma.supplier.findMany({
        where: { deletedAt: null, taxNumber: { not: null } },
        select: { id: true, taxNumber: true },
      }),
    );
  }

  private async startRun(trigger: SyncRunTrigger): Promise<string> {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.supplierInvoiceMailSyncRun.updateMany({
          where: {
            activeKey: ACTIVE_KEY,
            status: "RUNNING",
            updatedAt: { lt: new Date(Date.now() - STALE_RUN_AFTER_MS) },
          },
          data: {
            activeKey: null,
            status: "FAILED",
            completedAt: new Date(),
            errorCode: "SUPPLIER_INVOICE_MAIL_SYNC_STALE",
          },
        });
        const run = await tx.supplierInvoiceMailSyncRun.create({
          data: { activeKey: ACTIVE_KEY, status: "RUNNING", trigger },
        });
        return run.id;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException(
          "SUPPLIER_INVOICE_MAIL_SYNC_ALREADY_RUNNING",
        );
      throw error;
    }
  }
}

function summary(run: {
  status: "RUNNING" | "APPLIED" | "FAILED";
  trigger: SyncRunTrigger;
  startedAt: Date;
  completedAt: Date | null;
  messagesSeen: number;
  documentsRead: number;
  duplicateCount: number;
  failedCount: number;
  reminderCount: number;
  errorCode: string | null;
}): SupplierInvoiceMailSyncRunSummary {
  return {
    status: run.status,
    trigger: run.trigger,
    startedAt: run.startedAt.toISOString(),
    completedAt: run.completedAt?.toISOString(),
    messagesSeen: run.messagesSeen,
    documentsRead: run.documentsRead,
    duplicateCount: run.duplicateCount,
    failedCount: run.failedCount,
    reminderCount: run.reminderCount,
    errorCode: run.errorCode ?? undefined,
  };
}
