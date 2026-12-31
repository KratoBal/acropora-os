import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, prisma, type PrismaClient } from "@acropora/database";
import {
  ACROPORA_COMPANY,
  INCOMING_READING_FIELDS,
  INCOMING_READING_FIELD_LABELS,
  INCOMING_READING_REQUIRED,
  POSSIBLE_DUPLICATE_CODE,
  SAME_INVOICE_CODE,
  type IncomingClosedAsCopy,
  type IncomingDocumentReview,
  type IncomingReadingField,
  type IncomingReadingSource,
  type IncomingReadingValues,
  type IncomingReviewInput,
  type SupplierInvoiceImportResult,
} from "@acropora/types";

import {
  MissingInvoicesService,
  type DocumentPairing,
} from "../../missing-invoices/missing-invoices.service.js";
import { pdfTextLines } from "../../purchasing/supplier-invoice-import/pdf-text-lines.js";
import {
  inFeedTest,
  MAILBOX_ITEM_PREFIX,
  MAILBOX_KIND_CODE,
  mailboxOnlyPairings,
  mailboxOnlyPaidItems,
  mailboxPdfCandidates,
  readingDocumentIds,
  toIncomingListItem,
} from "../incoming-billing-documents.js";
import { loadCollectedPdfIndex } from "../incoming-collected-pdf.js";
import { attachedPdfIds } from "../incoming-pdf-attach.js";
import {
  closeAsCopy,
  lockInvoice,
  lockUndecided,
} from "../incoming-closed-copy.js";
import { incomingHasPdf } from "../incoming-pdf-state.js";
import {
  isEuNotHungarian,
  readForeignInvoice,
  type ForeignReading,
} from "./foreign-invoice-reading.js";
import {
  autoApproval,
  navFilledFields,
  type NavConfirmation,
} from "./auto-approval.js";
import { prismaErrorSummary } from "./error-summary.js";
import {
  knownSupplierName,
  supplierNameConflict,
  taxKey,
  type VerifiedSupplierRow,
} from "./known-supplier-name.js";
import { storedValues, type StoredReading } from "./reading-values.js";
import {
  loadManualPurchasePayments,
  loadPurchaseSubjects,
  incomingRowFor,
  lockIncomingKey,
  otherSourceRowFor,
  invoiceAlreadyIn,
  possibleDuplicateOf,
  PURCHASE_ITEM_PREFIX,
  PURCHASE_KIND_CODE,
  PURCHASE_SOURCE,
  purchaseListItem,
  purchaseReading,
  type PurchaseSubject,
} from "../purchase-incoming.js";

/**
 * A POSTAFIÓKOS (KÜLFÖLDI) SZÁMLA ELLENŐRZÉSE (kártya e4c3b0fb; terv:
 * agents/murena/megosztas/kulfoldi-szamla-terv-2026-10-07.md, acrobot 27599).
 *
 * KÉT LÉPÉS, KÉT TÁBLA:
 * 1. A kinyert adat az `IncomingDocumentReading` sorba megy, „Ellenőrizendő”
 *    állapotban. A lista ezzel tölti ki a postafiókos sort, de a könyvelőhöz
 *    ebből egy szám sem megy (Balázs: csak ellenőrzött adat).
 * 2. Jóváhagyáskor egy rendes `IncomingBillingDocument` sor jön létre
 *    `MAILBOX` forrással; onnantól a lista, az adatlap és a havi csomag
 *    ugyanabból olvas, mint a Számlázz.hu soroknál, és a mai duplikáció-szűrés
 *    (`sourceDocumentId`) kiveszi a postafiókos sort.
 *
 * Az OLVASÁS nem ír: a `review` a tárolt sort adja, ha van, különben a PDF-ből
 * számol a memóriában. Írni csak a `save`, az `approve` és az `--apply`-jal
 * futó feldolgozás ír.
 */

type Database = Pick<
  PrismaClient,
  | "incomingBillingDocument"
  | "incomingSupplierDocument"
  | "incomingDocumentReading"
  | "purchaseInvoice"
  | "navIncomingInvoice"
  | "$transaction"
  | "$queryRaw"
>;

const PDF_MAGIC = Buffer.from("%PDF-");
/** a nettó + ÁFA és a bruttó közti kerekítési tűrés, mint az olvasóban */
const SUM_TOLERANCE = new Prisma.Decimal("0.02");

/** The review page's warning when the automatic approval left the row to a person; the reason follows it (card cf8b96b0). */
export const AUTO_APPROVAL_SKIPPED_PREFIX =
  "Automatikus jóváhagyás nem történt:";

const asDate = (value: string | null) =>
  value === null ? null : new Date(`${value}T00:00:00.000Z`);
const asDecimal = (value: string | null) =>
  value === null ? null : new Prisma.Decimal(value);

function columns(values: IncomingReadingValues) {
  return {
    supplierName: values.supplierName,
    supplierTaxNumber: values.supplierTaxNumber,
    supplierEuTaxNumber: values.supplierEuTaxNumber,
    documentNumber: values.documentNumber,
    issueDate: asDate(values.issueDate),
    fulfillmentDate: asDate(values.fulfillmentDate),
    dueDate: asDate(values.dueDate),
    currency: values.currency,
    netAmount: asDecimal(values.netAmount),
    vatAmount: asDecimal(values.vatAmount),
    grossAmount: asDecimal(values.grossAmount),
  };
}

/**
 * A kézi bevitel egységes alakra: üres szöveg `null`, a deviza nagybetűs, az
 * összeg két tizedes. A DTO az alakot már ellenőrizte; ez a kerekítés.
 */
export function normalizedInput(
  input: IncomingReviewInput,
): IncomingReadingValues {
  const text = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  };
  const amount = (value: string | null | undefined) => {
    const trimmed = text(value);
    return trimmed === null
      ? null
      : new Prisma.Decimal(trimmed.replace(",", ".")).toFixed(2);
  };
  return {
    supplierName: text(input.supplierName),
    supplierTaxNumber: text(input.supplierTaxNumber),
    supplierEuTaxNumber: text(input.supplierEuTaxNumber),
    documentNumber: text(input.documentNumber),
    issueDate: text(input.issueDate),
    fulfillmentDate: text(input.fulfillmentDate),
    dueDate: text(input.dueDate),
    currency: text(input.currency)?.toUpperCase() ?? null,
    netAmount: amount(input.netAmount),
    vatAmount: amount(input.vatAmount),
    grossAmount: amount(input.grossAmount),
  };
}

/**
 * MI HIÁNYZIK A JÓVÁHAGYÁSHOZ, magyar szövegben. Üres lista: jóváhagyható.
 * A kötelező mezőkön túl a nettó + ÁFA = bruttó egyezést is nézi: egy rossz
 * szám a könyvelőnél rosszabb, mint egy hiányzó.
 */
export function approvalProblems(values: IncomingReadingValues): string[] {
  const missing = INCOMING_READING_REQUIRED.filter(
    (field) => values[field] === null,
  );
  const problems = missing.length
    ? [
        `Hiányzó mező: ${missing
          .map((field) => INCOMING_READING_FIELD_LABELS[field])
          .join(", ")}.`,
      ]
    : [];
  // De Jong Marinelife (acrobot 34628): "Hiányzó mező: ÁFA" did not say what to write. A non-Hungarian EU tax
  // number with net equal to gross is an intra-community acquisition: the hint names it; nothing is filled in
  if (
    values.vatAmount === null &&
    values.netAmount &&
    values.grossAmount &&
    new Prisma.Decimal(values.netAmount)
      .minus(values.grossAmount)
      .abs()
      .lte(SUM_TOLERANCE) &&
    isEuNotHungarian(values.supplierEuTaxNumber)
  )
    problems.push(
      "Közösségi beszerzésnek látszik (EU adószám, a nettó egyenlő a bruttóval): ha a számlán nincs ÁFA, írj be 0-t.",
    );
  if (values.netAmount && values.vatAmount && values.grossAmount) {
    const sum = new Prisma.Decimal(values.netAmount).plus(values.vatAmount);
    if (sum.minus(values.grossAmount).abs().gt(SUM_TOLERANCE))
      problems.push("A nettó és az ÁFA összege nem adja ki a bruttót.");
  }
  return problems;
}

/** A forrás mezőnként: ami a kézi mentésben megváltozott, az `MANUAL` lesz. */
export function mergedSources(
  before: IncomingReadingValues,
  after: IncomingReadingValues,
  sources: Partial<Record<IncomingReadingField, IncomingReadingSource>>,
): Partial<Record<IncomingReadingField, IncomingReadingSource>> {
  const result: Partial<Record<IncomingReadingField, IncomingReadingSource>> =
    {};
  for (const field of INCOMING_READING_FIELDS) {
    if (after[field] === null) continue;
    result[field] =
      before[field] === after[field] && sources[field]
        ? sources[field]
        : "MANUAL";
  }
  return result;
}

export interface PendingReport {
  /** a postafiókos (csak postafiókból ismert, fizetett) sorok száma */
  total: number;
  /** ennyihez van már tárolt olvasat (nem olvassuk újra) */
  alreadyRead: number;
  /** ennyit olvasott ez a futás */
  read: number;
  /** ennyit írt (csak `apply` mellett) */
  written: number;
  /** ennyi sor bukott el (kimaradt, a következő futás újra próbálja) */
  failed: number;
  /** a bukott sorok: dokumentum-azonosító és a hiba fajtája, számla-adat nélkül */
  failures: { documentId: string; error: string }[];
  withText: number;
  withAdapter: number;
  /** ennyiben áll minden kötelező mező (jóváhagyható egy kattintással) */
  complete: number;
  byCurrency: Record<string, number>;
  bySenderDomain: Record<string, number>;
  /** dokumentumonként egy sor, személyes adat nélkül */
  rows: {
    documentId: string;
    date: string;
    currency: string | null;
    senderDomain: string | null;
    hasText: boolean;
    adapter: boolean;
    filled: number;
    missing: IncomingReadingField[];
    warnings: number;
  }[];
}

/** A sornak nincs postafiókos dokumentuma, amin az olvasat állhatna. */
export class NoMailboxDocumentError extends Error {
  override readonly name = "NoMailboxDocumentError";
  constructor() {
    super(
      "Ehhez a sorhoz nincs postafiókos dokumentum, amin az olvasat állhatna.",
    );
  }
}

/**
 * A jóváhagyott számlaszám (a szállítóval együtt) már egy bent lévő számláé, egy másik dokumentumból vagy forrásból: vagy
 * ugyanaz a számla másodszor, vagy egy ELÍRT szám, ami egy másik számláéval ütközik (niceshops: a 97 265 Ft-os R…1578 a
 * 338 018 Ft-os R…0667 számával lett jóváhagyva). Az összeget nem nézzük: mindkét esetben a számot kell ellenőrizni.
 */
export class DuplicateIncomingError extends ConflictException {
  constructor(
    source: string,
    /** az összeg és a pénznem is egyezik: ez ugyanaz a számla, a lap a lezárást ajánlja; eltérő összegnél a szám az elírás */
    sameAmount = false,
  ) {
    super(
      sameAmount
        ? {
            code: SAME_INVOICE_CODE,
            message: `Ez a számla már bent van: a szállító, a számlaszám, az összeg és a pénznem is egyezik. Másodszor nem hagyható jóvá, de lezárhatod másolatként.`,
          }
        : `Ez a számlaszám ennél a szállítónál már egy bent lévő számláé (${source}). Ellenőrizd a számot: ha elírás, javítsd; ugyanaz a számla másodszor nem hagyható jóvá.`,
    );
  }
}

/**
 * Lehet, hogy ez a számla már bent van, csak a szállító azonosítója más a két sorban (`possibleDuplicateOf`). A kolléga dönt: a
 * `confirmedNotDuplicate` jelzéssel a jóváhagyás átmegy. Az automatikus jóváhagyás nem dönt helyette, a sor ellenőrizendő marad.
 */
export class PossibleDuplicateError extends ConflictException {
  constructor(row: { supplierName: string; issueDate: Date }) {
    super({
      code: POSSIBLE_DUPLICATE_CODE,
      message: `Ugyanezzel a számlaszámmal, összeggel és pénznemmel már van bent egy számla: ${row.supplierName}, ${row.issueDate.toISOString().slice(0, 10)}. A szállító azonosítója a kettőben más, ezért nézd meg, nem ugyanaz-e.`,
    });
  }
}

/** Az olvasat a beolvasás óta megváltozott: az automatikus jóváhagyás nem ír rá. */
class ReadingChangedError extends Error {
  constructor() {
    super(
      "az olvasat közben megváltozott (szerkesztették vagy jóváhagyták): kimarad",
    );
  }
}

@Injectable()
export class IncomingReviewService {
  private readonly database: Database = prisma;

  // a teljes osztály típus kell: a Nest a konstruktor-metaadatból injektál
  constructor(private readonly missing: MissingInvoicesService) {}

  /** A tárolt, még nem jóváhagyott olvasatok, a lista kitöltéséhez. */
  async pendingReadings(): Promise<Map<string, IncomingReadingValues>> {
    const rows = await this.database.incomingDocumentReading.findMany({
      where: { state: "TO_REVIEW" },
    });
    return new Map(rows.map((row) => [row.documentId, storedValues(row)]));
  }

  /**
   * Egy postafiókos sor ellenőrző lapja. A jóváhagyott sor is megnyílik
   * (egy nyitva felejtett lap „Ellenőrzött”-et mutat, nem 404-et).
   */
  async review(itemId: string): Promise<IncomingDocumentReview> {
    if (itemId.startsWith(PURCHASE_ITEM_PREFIX))
      return this.purchaseReview(itemId.slice(PURCHASE_ITEM_PREFIX.length));
    const documentId = this.documentIdOf(itemId);
    const pairings = await this.missing.documentPairings();
    const stored = await this.storedReadingOf(documentId, pairings);
    if (stored?.state === "VERIFIED") {
      const { pairing } = await this.pairingOf(documentId, true, pairings);
      return this.view(pairing, stored, null);
    }
    const { pairing } = await this.pairingOf(documentId, false, pairings);
    const computed = stored ? null : await this.computeReading(pairing);
    const page = this.view(pairing, stored, computed);
    /*
      WHY THE AUTOMATIC APPROVAL LEFT THIS ROW TO A PERSON (card cf8b96b0, acrobot 70777): the scheduled run logged only counts, and this
      page said "no warning", so the reviewer had to guess (OpenAI: a USD invoice paid by a EUR card charge) and the fleet had to measure.
      The same decision the run makes, on the same inputs, computed now (so it is never stale), as the page's last warning.
    */
    if (stored?.state === "TO_REVIEW") {
      const decision = this.autoApprovalOf(
        pairing,
        stored,
        await this.navConfirmations(
          stored.documentNumber ? [stored.documentNumber] : [],
        ),
        await this.humanVerifiedSuppliers(),
      );
      if (!decision.approve)
        page.warnings = [
          ...page.warnings,
          `${AUTO_APPROVAL_SKIPPED_PREFIX} ${decision.reason}`,
        ];
    }
    return page;
  }

  /** The automatic approval's decision for one TO_REVIEW reading: the batch run and the review page ask the same function. */
  private autoApprovalOf(
    pairing: DocumentPairing,
    reading: StoredReading,
    confirmations: NavConfirmation[],
    humanVerified: VerifiedSupplierRow[],
  ) {
    const values = storedValues(reading);
    const sources = (reading.sources ?? {}) as ForeignReading["sources"];
    return autoApproval({
      values,
      sources,
      kind: pairing.kind,
      debits: pairing.debits,
      nav: confirmations,
      problems: approvalProblems,
      nameConflict:
        sources.supplierName === "TEXT"
          ? (supplierNameConflict(humanVerified, values)?.name ?? null)
          : null,
    });
  }

  /** The NAV rows that confirm (or contradict) these invoice numbers, the modifications and cancellations included. */
  private async navConfirmations(
    numbers: readonly string[],
  ): Promise<NavConfirmation[]> {
    if (numbers.length === 0) return [];
    const nav = await this.database.navIncomingInvoice.findMany({
      // the modifications and cancellations too: they refer to the number through originalInvoiceNumber
      where: {
        OR: [
          { navInvoiceNumber: { in: [...numbers] } },
          { originalInvoiceNumber: { in: [...numbers] } },
        ],
      },
      select: {
        navInvoiceNumber: true,
        supplierTaxNumber: true,
        supplierName: true,
        invoiceIssueDate: true,
        invoiceDeliveryDate: true,
        invoiceOperation: true,
        originalInvoiceNumber: true,
        currency: true,
        invoiceNetAmount: true,
        invoiceVatAmount: true,
      },
    });
    return nav.map((row) => ({
      navInvoiceNumber: row.navInvoiceNumber,
      supplierTaxNumber: row.supplierTaxNumber,
      supplierName: row.supplierName,
      invoiceIssueDate: row.invoiceIssueDate.toISOString().slice(0, 10),
      invoiceDeliveryDate:
        row.invoiceDeliveryDate?.toISOString().slice(0, 10) ?? null,
      currency: row.currency,
      netAmount: row.invoiceNetAmount?.toFixed(2) ?? null,
      vatAmount: row.invoiceVatAmount?.toFixed(2) ?? null,
      operation: row.invoiceOperation,
      originalInvoiceNumber: row.originalInvoiceNumber,
    }));
  }

  /** A javított mezők mentése, jóváhagyás nélkül. */
  async save(
    itemId: string,
    input: IncomingReviewInput,
    userId: string,
  ): Promise<IncomingDocumentReview> {
    if (itemId.startsWith(PURCHASE_ITEM_PREFIX)) {
      const subject = await this.purchaseSubject(itemId);
      await this.storeManualFor(
        scanOf(subject),
        async () => purchaseBase(subject),
        input,
        userId,
      );
      return this.purchaseReview(subject.purchaseInvoiceId);
    }
    const documentId = this.documentIdOf(itemId);
    const { pairing } = await this.pairingOf(documentId);
    const stored = await this.storeManual(pairing, input, userId);
    return this.view(pairing, stored, null);
  }

  /**
   * JÓVÁHAGYÁS: a (javított) értékekből rendes bejövő számla lesz. Hiányos
   * vagy ellentmondó adattal 400, már jóváhagyott sorra 409.
   */
  async approve(
    itemId: string,
    input: IncomingReviewInput | null,
    userId: string,
    confirmedNotDuplicate = false,
  ): Promise<IncomingDocumentReview> {
    if (itemId.startsWith(PURCHASE_ITEM_PREFIX))
      return this.purchaseApprove(itemId, input, userId, confirmedNotDuplicate);
    const documentId = this.documentIdOf(itemId);
    const pairings = await this.missing.documentPairings();
    const existing = await this.storedReadingOf(documentId, pairings);
    if (existing?.state === "VERIFIED")
      throw new ConflictException("Ez a számla már jóvá van hagyva.");
    const { pairing } = await this.pairingOf(documentId, false, pairings);
    const values = input
      ? normalizedInput(input)
      : existing
        ? storedValues(existing)
        : (await this.computeReading(pairing)).values;
    const problems = approvalProblems(values);
    if (problems.length) throw new BadRequestException(problems.join(" "));
    const stored = await this.storeManual(pairing, values, userId);
    const verified = await this.verify(
      pairing,
      documentId,
      stored,
      values,
      userId,
      {
        action: "billing.incoming-reading.approved",
        confirmedNotDuplicate,
        // mely mezőket írt át ember a kinyerthez képest
        metadata: (reading) => ({
          manualFields: Object.entries(
            (reading.sources ?? {}) as Record<string, string>,
          )
            .filter(([, source]) => source === "MANUAL")
            .map(([field]) => field),
        }),
      },
    );
    return this.view(pairing, verified, null);
  }

  /**
   * LEZÁRÁS MÁSOLATKÉNT (kártya 92b141d0): a jóváhagyás kérdésére („bent van már ez a számla?”) a másik válasz, és az egyetlen, ha a
   * szállítója is ugyanaz (`SAME_INVOICE_CODE`). A bent lévő sort itt újra megkeressük, a jóváhagyáskor elmentett mezőkkel: ha már nincs, vagy a dokumentumról közben más döntött, 409, és semmi nem íródik.
   */
  async closeAsCopy(
    itemId: string,
    userId: string,
    now = new Date(),
  ): Promise<IncomingClosedAsCopy> {
    if (itemId.startsWith(PURCHASE_ITEM_PREFIX))
      throw new BadRequestException(
        "A beszerzésből jött számla itt nem zárható le: a beszerzési számláját kell rendezni.",
      );
    const documentId = this.documentIdOf(itemId);
    const pairings = await this.missing.documentPairings();
    const stored = await this.storedReadingOf(documentId, pairings);
    if (stored?.state === "VERIFIED")
      throw new ConflictException("Ez a számla már jóvá van hagyva.");
    const { pairing } = await this.pairingOf(documentId, false, pairings);
    const changed = () =>
      new ConflictException(
        "Már nincs bent hasonló számla, vagy erről a számláról közben más döntött. Töltsd újra a lapot.",
      );
    if (
      !stored?.documentNumber ||
      stored.grossAmount === null ||
      !stored.currency
    )
      throw changed();
    const { documentNumber: number, grossAmount: gross, currency } = stored;
    return this.database.$transaction(async (tx) => {
      const key = await lockIncomingKey(tx, storedValues(stored));
      const documentIds = readingDocumentIds(pairing.document);
      // an approval of this document may have finished since the page was read; from here it waits for us
      if (
        !(await lockUndecided(tx, documentIds)) ||
        (await tx.incomingDocumentReading.count({
          where: { documentId: { in: documentIds }, state: "VERIFIED" },
        })) > 0
      )
        throw changed();
      const similar = await invoiceAlreadyIn(tx, {
        number,
        key,
        gross,
        currency,
      });
      const of = similar && (await lockInvoice(tx, similar.id));
      if (
        !of ||
        !(await closeAsCopy(tx, {
          documentIds,
          pairedDebits: pairing.debits.length,
          of,
          userId,
          now,
        }))
      )
        throw changed();
      return {
        invoiceId: of.id,
        documentNumber: of.documentNumber,
        supplierName: of.supplierName,
      };
    });
  }

  /**
   * A JÓVÁHAGYÁS MAGJA: a tárolt (kitöltött) olvasatból rendes bejövő számla-sor
   * lesz, az olvasat VERIFIED. A kézi és az automatikus jóváhagyás is ezt hívja
   * (acrobot 34633): ugyanaz a sor, ugyanaz a zárolás, csak a szerző és a napló
   * más. Automatikusnál a szerző `null`, az alapot a napló mondja meg.
   */
  private async verify(
    pairing: DocumentPairing,
    documentId: string,
    stored: StoredReading,
    values: IncomingReadingValues,
    userId: string | null,
    audit: {
      action: string;
      metadata: (reading: StoredReading) => Prisma.InputJsonObject;
      /** ember kimondta, hogy a hasonló, bent lévő számla egy másik; az automatikus jóváhagyásnál soha */
      confirmedNotDuplicate?: boolean;
      /**
       * Az első lépés a tranzakcióban (barracuda #1790): az automatikus jóváhagyás
       * itt írja az olvasatot, feltételesen. Ha dob, semmi nem íródik.
       */
      guard?: (tx: Prisma.TransactionClient) => Promise<void>;
    },
  ): Promise<StoredReading> {
    // az olvasat dokumentuma: összevont számlánál nem a sor azonosítója (P2003)
    const readingDocumentId = stored.documentId;
    const document = await this.database.incomingSupplierDocument.findUnique({
      where: { id: readingDocumentId },
      select: { receivedAt: true },
    });
    /*
      A sor a FÁJLT HORDOZÓ dokumentumra mutasson (barracuda visszamérése): a
      PDF-út és a banki párosítás is ezen a kulcson megy, és összevont
      jelöltnél a fájl az eredetinél áll. A párosítás-térkép az aliasokat is
      ismeri, tehát a fizetettség így is a bankból jön.
    */
    const { pdfDocumentId } = await this.sourceOf(pairing);
    const verified = await this.database.$transaction(async (tx) => {
      if (audit.guard) await audit.guard(tx);
      const taken = await tx.incomingBillingDocument.findUnique({
        where: {
          source_externalId: { source: "MAILBOX", externalId: documentId },
        },
        select: { id: true },
      });
      if (taken)
        throw new ConflictException("Ez a számla már jóvá van hagyva.");
      /*
        A SZÁM ÜTKÖZIK EGY BENT LÉVŐ SZÁMLÁVAL (acrobot 49595, 49609): a fenti zár a DOKUMENTUMRA szól, tehát egy másik
        dokumentum ugyanazzal a számmal és szállítóval második sort kapna. Élesen ez egy ELÍRT szám volt: a 97 265 Ft-os
        niceshops R49010000026241578 a 338 018 Ft-os R49010000026240667 számával lett jóváhagyva, és a két számla egy
        kulcson állt. A számla kulcsára (szám és szállító) ugyanaz a zár, amit a Számlázz.hu-vetítés és a beszerzés
        jóváhagyása vesz, és ha bármely forrásból már sor ezzel a kulccsal, a jóváhagyás áll, az összegtől függetlenül.
      */
      const key = await lockIncomingKey(tx, values);
      const same = key
        ? await incomingRowFor(tx, values.documentNumber!, key)
        : null;
      if (!(await lockUndecided(tx, readingDocumentIds(pairing.document))))
        throw new ConflictException(
          "Erről a számláról közben más döntött (lezárták másolatként, vagy nem számla). Töltsd újra a lapot.",
        );
      if (same)
        throw new DuplicateIncomingError(
          same.source,
          (
            await invoiceAlreadyIn(tx, {
              number: values.documentNumber!,
              key,
              gross: asDecimal(values.grossAmount)!,
              currency: values.currency!,
            })
          )?.same,
        );
      const similar = await this.similarRow(
        tx,
        values,
        key,
        audit.confirmedNotDuplicate === true,
      );
      const now = new Date();
      const row = await tx.incomingBillingDocument.create({
        data: {
          source: "MAILBOX",
          externalId: documentId,
          // nincs feed-üzenet: a forrás maga a postafiókos dokumentum
          feedMessageId: documentId,
          feedReceivedAt: document?.receivedAt ?? now,
          kindCode: MAILBOX_KIND_CODE,
          documentNumber: values.documentNumber!,
          electronic: false,
          issueDate: asDate(values.issueDate)!,
          fulfillmentDate: asDate(values.fulfillmentDate),
          dueDate: asDate(values.dueDate),
          currency: values.currency!,
          supplierName: values.supplierName!,
          supplierTaxNumber: values.supplierTaxNumber,
          supplierEuTaxNumber: values.supplierEuTaxNumber,
          buyerName: ACROPORA_COMPANY.name,
          netAmount: asDecimal(values.netAmount)!,
          vatAmount: asDecimal(values.vatAmount)!,
          grossAmount: asDecimal(values.grossAmount)!,
          lines: [],
          vatSummary: [],
          payments: [],
          // a fizetés a banki párosításból jön, mint a postafiókos sornál
          paymentsKnown: false,
          paidAmount: new Prisma.Decimal(0),
          sourceDocumentId: pdfDocumentId ?? documentId,
          hasPdf: pdfDocumentId !== null,
        },
      });
      const reading = await tx.incomingDocumentReading.update({
        where: { documentId: readingDocumentId },
        data: {
          state: "VERIFIED",
          reviewedAt: now,
          reviewedByUserId: userId,
          incomingBillingDocumentId: row.id,
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: audit.action,
          entityType: "IncomingBillingDocument",
          entityId: row.id,
          metadata: {
            documentId,
            readingId: reading.id,
            ...audit.metadata(reading),
            ...(similar ? { confirmedNotDuplicateOf: similar.id } : {}),
          },
        },
      });
      return reading;
    });
    return verified;
  }

  /**
   * AUTOMATIKUS JÓVÁHAGYÁS (acrobot 34633, Balázs „2 mehet”, 34636): a tárolt
   * „Ellenőrizendő” olvasatok közül az, amelyiket egy független forrás megerősít
   * (`auto-approval.ts`: NAV-egyezés a magyar, banki egyezés a külföldi
   * szállítónál), ember nélkül jóváhagyott lesz. A szerző `null`, a napló
   * (`billing.incoming-reading.auto-approved`) mondja meg az alapot és a NAV-ból
   * töltött mezőket. Alapból NEM ír: `apply` nélkül csak jelent. Az olvasást
   * (`readPending`) nem helyettesíti: ami még nincs olvasva, az kimarad.
   */
  async autoApprovePending(options: {
    apply: boolean;
    /** YYYY-MM-DD: csak az ennél nem régebbi számlák */
    since?: string | null;
  }): Promise<AutoApproveReport> {
    const [feed, pairings, stored] = await Promise.all([
      this.database.incomingBillingDocument.findMany({
        select: { sourceDocumentId: true, documentNumber: true },
      }),
      this.missing.documentPairings(),
      this.database.incomingDocumentReading.findMany({
        where: { state: "TO_REVIEW" },
      }),
    ]);
    const byDocument = new Map(stored.map((row) => [row.documentId, row]));
    const pending = mailboxOnlyPairings(feed, pairings)
      .filter(
        (pairing) => !options.since || pairing.document.date >= options.since,
      )
      .map((pairing) => ({
        pairing,
        reading: readingDocumentIds(pairing.document)
          .map((id) => byDocument.get(id))
          .find((row): row is StoredReading => row !== undefined),
      }))
      .filter(
        (
          entry,
        ): entry is { pairing: DocumentPairing; reading: StoredReading } =>
          entry.reading !== undefined,
      );
    const numbers = [
      ...new Set(
        pending
          .map(({ reading }) => reading.documentNumber)
          .filter((n): n is string => !!n),
      ),
    ];
    const confirmations = await this.navConfirmations(numbers);
    const report: AutoApproveReport = {
      considered: pending.length,
      approvable: 0,
      approved: 0,
      failed: 0,
      rows: [],
    };
    // az ember által jóváhagyott nevek, egyszer a futásra: a név-ütközés (szövegből olvasott név a korábbi, ember által jóváhagyott névtől eltér) emberhez küldi a sort
    const humanVerified = await this.humanVerifiedSuppliers();
    for (const { pairing, reading } of pending) {
      const values = storedValues(reading);
      const decision = this.autoApprovalOf(
        pairing,
        reading,
        confirmations,
        humanVerified,
      );
      const base = {
        documentId: pairing.document.id,
        number: values.documentNumber,
        supplier: values.supplierName,
        gross: values.grossAmount
          ? `${values.grossAmount} ${values.currency ?? "?"}`
          : null,
      };
      if (!decision.approve) {
        report.rows.push({
          ...base,
          basis: null,
          reason: decision.reason,
          written: false,
        });
        continue;
      }
      report.approvable += 1;
      let written = false;
      let reason: string | null = null;
      if (options.apply) {
        try {
          await this.verify(
            pairing,
            pairing.document.id,
            reading,
            decision.values,
            null,
            {
              action: "billing.incoming-reading.auto-approved",
              metadata: () => ({
                basis: decision.basis,
                navFields: navFilledFields(decision.sources),
              }),
              /*
                A BEOLVASÁS ÓTA VÁLTOZATLAN OLVASATRA ÍR, a jóváhagyással egy
                tranzakcióban (barracuda #1790): ha közben ember szerkesztette
                vagy jóváhagyta, a pillanatkép régi, és az ő értékeit írná felül.
              */
              guard: async (tx) => {
                const { count } = await tx.incomingDocumentReading.updateMany({
                  where: {
                    id: reading.id,
                    state: "TO_REVIEW",
                    updatedAt: reading.updatedAt,
                  },
                  data: {
                    ...columns(decision.values),
                    sources: decision.sources,
                  },
                });
                if (count !== 1) throw new ReadingChangedError();
              },
            },
          );
          report.approved += 1;
          written = true;
        } catch (error) {
          if (
            error instanceof ReadingChangedError ||
            error instanceof ConflictException
          ) {
            report.approvable -= 1;
            report.rows.push({
              ...base,
              basis: null,
              reason:
                error instanceof ReadingChangedError ||
                error instanceof DuplicateIncomingError ||
                error instanceof PossibleDuplicateError
                  ? error.message
                  : "közben jóváhagyták",
              written: false,
            });
            continue;
          }
          report.failed += 1;
          reason = prismaErrorSummary(error);
        }
      }
      report.rows.push({ ...base, basis: decision.basis, reason, written });
    }
    return report;
  }

  /**
   * A MÉG NEM OLVASOTT POSTAFIÓKOS SOROK KINYERÉSE. Alapból olvasatot NEM ír:
   * csak számol és jelent (az éles számlálás, acrobot 27599). A párosítás
   * számítása (`documentPairings`) a vevő-ítélet gyorsítótárát (`payeeCheck`)
   * kitöltheti, mint a lista megnyitása (acrobot 27658). `apply` mellett a
   * még nem olvasott sorok „Ellenőrizendő” olvasatot kapnak; a már tárolthoz
   * (és a kézzel javítotthoz) nem nyúl.
   */
  async readPending(options: {
    apply: boolean;
    /** YYYY-MM-DD: csak az ennél nem régebbi számlák */
    since?: string | null;
    limit?: number | null;
  }): Promise<PendingReport> {
    const [feed, pairings, stored] = await Promise.all([
      this.database.incomingBillingDocument.findMany({
        select: { sourceDocumentId: true, documentNumber: true },
      }),
      this.missing.documentPairings(),
      this.database.incomingDocumentReading.findMany({
        select: { documentId: true },
      }),
    ]);
    const known = new Set(stored.map((row) => row.documentId));
    const pending = mailboxOnlyPairings(feed, pairings).filter(
      (pairing) => !options.since || pairing.document.date >= options.since,
    );
    const report: PendingReport = {
      total: pending.length,
      alreadyRead: 0,
      read: 0,
      written: 0,
      failed: 0,
      failures: [],
      withText: 0,
      withAdapter: 0,
      complete: 0,
      byCurrency: {},
      bySenderDomain: {},
      rows: [],
    };
    // soronként egyszer nő: egy íráskor bukott sor olvasott ÉS kimaradt is,
    // a korlátba mégis csak egyszer számít (barracuda #1691)
    let attempted = 0;
    for (const pairing of pending) {
      if (readingDocumentIds(pairing.document).some((id) => known.has(id))) {
        report.alreadyRead += 1;
        continue;
      }
      // a bukott sor is próbálkozás: egy csupa-hibás futás is megáll a korlátnál
      if (options.limit && attempted >= options.limit) break;
      attempted += 1;
      /*
        EGY SOR HIBÁJA NEM ÁLLÍTJA MEG A TÖBBIT (kulfoldi-szamla-olvasas-hiba):
        2026-10-13 óta egy írhatatlan sor minden futást ugyanott állított meg.
        A sor kimarad, a következő futás újra próbálja; a hiba fajtája a
        jelentésbe kerül, a számla adata nem.
      */
      try {
        const source = await this.sourceOf(pairing);
        const reading = await this.readingFrom(pairing, source);
        report.read += 1;
        const missing = INCOMING_READING_REQUIRED.filter(
          (field) => reading.values[field] === null,
        );
        const currency = reading.values.currency;
        const domain = senderDomain(source.sender);
        if (reading.hasText) report.withText += 1;
        if (source.adapter) report.withAdapter += 1;
        if (!approvalProblems(reading.values).length) report.complete += 1;
        report.byCurrency[currency ?? "?"] =
          (report.byCurrency[currency ?? "?"] ?? 0) + 1;
        report.bySenderDomain[domain ?? "?"] =
          (report.bySenderDomain[domain ?? "?"] ?? 0) + 1;
        report.rows.push({
          documentId: pairing.document.id,
          date: pairing.document.date,
          currency,
          senderDomain: domain,
          hasText: reading.hasText,
          adapter: !!source.adapter,
          filled: INCOMING_READING_FIELDS.filter(
            (field) => reading.values[field] !== null,
          ).length,
          missing,
          warnings: reading.warnings.length,
        });
        if (options.apply) {
          // az olvasat egy valódi postafiókos dokumentumon áll; összevont
          // számlánál a sor saját azonosítója a NAV-soré lehet (P2003, 2026-10-14)
          const documentId = await this.readingDocumentId(pairing);
          await this.database.incomingDocumentReading.create({
            data: {
              documentId,
              ...columns(reading.values),
              sources: reading.sources,
              warnings: reading.warnings,
              hasText: reading.hasText,
            },
          });
          report.written += 1;
        }
      } catch (error) {
        report.failed += 1;
        report.failures.push({
          documentId: pairing.document.id,
          error: prismaErrorSummary(error),
        });
      }
    }
    return report;
  }

  /**
   * A KIVÁLTOTT OLVASAT LEZÁRÁSA (task os-arva-olvasat-lezaras, acrobot 70036/70040). Egy „Ellenőrizendő” olvasat csak addig látszik
   * a listán, amíg a dokumentuma csak postafiókból ismert (`mailboxOnlyPairings`). Ha a száma vagy a dokumentuma közben egy rendes
   * sorrá lett (a Számlázz.hu feed hozta, vagy ugyanennek a számlának egy másik példányát hagyták jóvá), a sor eltűnik a listáról, de
   * az olvasat örökre TO_REVIEW marad: senki nem tudja átnézni, és a napi számla-ellenőrzés tovább számolja (mérve 2026-12-10:
   * OHCYTT2R-0013, AHUW263207959). Az ilyen olvasat törlődik, auditnaplóval; visszafordítható, mert ha a dokumentum újra
   * postafiókos lesz, a `readPending` újraolvassa. A kézzel szerkesztett (MANUAL forrású) olvasat nem törlődik, csak a jelentésbe
   * kerül; a listán ma látszó, és a feedben nem álló (például még nem fizetett) olvasat sem. Alapból NEM ír.
   */
  async retireSuperseded(options: {
    apply: boolean;
  }): Promise<SupersededReport> {
    const [feed, pairings, stored] = await Promise.all([
      this.database.incomingBillingDocument.findMany({
        select: { sourceDocumentId: true, documentNumber: true },
      }),
      this.missing.documentPairings(),
      this.database.incomingDocumentReading.findMany({
        where: { state: "TO_REVIEW" },
      }),
    ]);
    const report: SupersededReport = {
      considered: stored.length,
      superseded: 0,
      retired: 0,
      keptManual: 0,
      rows: [],
    };
    for (const reading of supersededReadings(feed, pairings, stored)) {
      report.superseded += 1;
      const manual = Object.values(
        (reading.sources ?? {}) as Record<string, unknown>,
      ).includes("MANUAL");
      if (manual) {
        report.keptManual += 1;
        report.rows.push({ documentId: reading.documentId, retired: false });
        continue;
      }
      let retired = false;
      if (options.apply)
        retired = await this.database.$transaction(async (tx) => {
          // only the reading as it was read: one edited or approved meanwhile is left alone
          const { count } = await tx.incomingDocumentReading.deleteMany({
            where: {
              id: reading.id,
              state: "TO_REVIEW",
              updatedAt: reading.updatedAt,
            },
          });
          if (count !== 1) return false;
          await tx.auditLog.create({
            data: {
              userId: null,
              action: "billing.incoming-reading.superseded",
              entityType: "IncomingDocumentReading",
              entityId: reading.id,
              metadata: { documentId: reading.documentId },
            },
          });
          return true;
        });
      if (retired) report.retired += 1;
      report.rows.push({ documentId: reading.documentId, retired });
    }
    return report;
  }

  /** A PDF-ből számolt olvasat, írás nélkül. */
  async computeReading(pairing: DocumentPairing): Promise<ForeignReading> {
    return this.readingFrom(pairing, await this.sourceOf(pairing));
  }

  private async readingFrom(
    pairing: DocumentPairing,
    source: Awaited<ReturnType<IncomingReviewService["sourceOf"]>>,
  ): Promise<ForeignReading> {
    let lines: string[] | null = null;
    if (source.pdf) {
      try {
        lines = await pdfTextLines(source.pdf);
      } catch {
        lines = null; // olvashatatlan PDF: minden mező kézi, mint szkenneltnél
      }
      if (lines && !lines.some((line) => line.trim())) lines = null;
    }
    const document = pairing.document;
    return this.withKnownSupplierName(
      readForeignInvoice({
        lines,
        adapter: source.adapter,
        pairing: {
          number: document.number,
          supplierName: document.supplierName,
          date: document.date,
          dateIsArrival: document.dateIsArrival,
          gross: document.gross?.toFixed(2) ?? null,
          currency: document.currency,
          debits: pairing.debits,
        },
      }),
    );
  }

  /**
   * A KORÁBBAN, EMBER ÁLTAL JÓVÁHAGYOTT SOROK (a szállító-név forrása: kitöltéshez és az ütközés jelzéséhez; kártya dbab22cd).
   * CSAK EMBER ÁLTAL JÓVÁHAGYOTT SOR: az automatikus jóváhagyás is VERIFIED, de a szerzője null, és a neve a PDF-ből olvasott, amit ember nem nézett meg;
   * ha az is forrás lenne, a név saját magát erősítené ember nélkül (barracuda, #2471).
   */
  private async humanVerifiedSuppliers(): Promise<VerifiedSupplierRow[]> {
    return this.database.incomingDocumentReading.findMany({
      where: {
        state: "VERIFIED",
        reviewedByUserId: { not: null },
        supplierName: { not: null },
      },
      select: {
        supplierName: true,
        supplierTaxNumber: true,
        supplierEuTaxNumber: true,
        updatedAt: true,
      },
      // a legutóbbi jóváhagyottak: a memória kicsi (ma 61 sor), a határ csak a futás védelme
      orderBy: { updatedAt: "desc" },
      take: 5000,
    });
  }

  /**
   * A SZÁLLÍTÓ NEVE A KORÁBBAN, EMBER ÁLTAL JÓVÁHAGYOTT SZÁMLÁKBÓL (kártya dbab22cd, harmadik kör; `known-supplier-name.ts`): CSAK az üres nevet tölti, a
   * kiolvasott, az illesztő és a párosítás neve elsőbbséget élvez. A forrás-érték `KNOWN_SUPPLIER` (az ellenőrző lapon látszik), és egy
   * figyelmeztetés megnevezi az adószámot és a sorok számát. A PDF SZÖVEGÉBŐL olvasott névnél, ha az a korábbi névtől a `nameKey` után eltér, a név MARAD, de egy
   * figyelmeztetés jelzi az ütközést (az automatikus jóváhagyás ezt külön állítja meg, `autoApprovePending`). A keresés kényelem: ha az adatbázis-olvasás hibázik, az olvasat úgy
   * marad, ahogy a lookup nélkül lenne, a hiba az olvasást nem állítja meg.
   */
  private async withKnownSupplierName(
    reading: ForeignReading,
  ): Promise<ForeignReading> {
    const { values } = reading;
    if (
      !taxKey(values.supplierEuTaxNumber) &&
      !taxKey(values.supplierTaxNumber)
    )
      return reading;
    const fromText = reading.sources.supplierName === "TEXT";
    if (values.supplierName !== null && !fromText) return reading;
    try {
      const rows = await this.humanVerifiedSuppliers();
      if (values.supplierName !== null) {
        const conflict = supplierNameConflict(rows, values);
        if (!conflict) return reading;
        return {
          ...reading,
          warnings: [
            ...reading.warnings,
            `A PDF-ből olvasott szállítónév (${values.supplierName}) eltér a korábban, ember által jóváhagyott névtől (${conflict.name}), ugyanazzal az adószámmal (${conflict.taxNumber}): ellenőrizd, melyik a helyes.`,
          ],
        };
      }
      const known = knownSupplierName(rows, {
        euTaxNumber: values.supplierEuTaxNumber,
        taxNumber: values.supplierTaxNumber,
      });
      if (!known) return reading;
      return {
        ...reading,
        values: { ...values, supplierName: known.name },
        sources: { ...reading.sources, supplierName: "KNOWN_SUPPLIER" },
        warnings: [
          ...reading.warnings,
          `A szállító neve (${known.name}) egy korábban jóváhagyott számláról jön, ugyanazzal az adószámmal (${known.taxNumber}, ${known.rows} számla): ellenőrizd.`,
        ],
      };
    } catch {
      return reading;
    }
  }

  /**
   * A dokumentum PDF-je és illesztő-eredménye. Összevont jelöltnél a fájl az
   * eredetinél van, ezért ugyanabban a sorrendben keresünk, mint a PDF
   * végpont (`mailboxPdfCandidates`); a nem PDF tartalom kimarad.
   */
  private async sourceOf(pairing: DocumentPairing): Promise<{
    pdf: Uint8Array | null;
    /** a PDF-et ténylegesen hordozó dokumentum (összevont jelöltnél az eredeti) */
    pdfDocumentId: string | null;
    adapter: SupplierInvoiceImportResult | null;
    sender: string | null;
  }> {
    let pdf: Uint8Array | null = null;
    let pdfDocumentId: string | null = null;
    let adapter: SupplierInvoiceImportResult | null = null;
    let sender: string | null = null;
    for (const id of mailboxPdfCandidates(pairing.document)) {
      const row = await this.database.incomingSupplierDocument.findUnique({
        where: { id },
        select: { content: true, importResult: true, sender: true },
      });
      if (!row) continue;
      sender ??= row.sender;
      adapter ??=
        (row.importResult as unknown as SupplierInvoiceImportResult | null) ??
        null;
      const bytes = Buffer.from(row.content);
      if (!pdf && bytes.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
        pdf = new Uint8Array(bytes);
        pdfDocumentId = id;
      }
    }
    return { pdf, pdfDocumentId, adapter, sender };
  }

  /**
   * A kézi (vagy jóváhagyott) értékek tárolása. Ha még nincs tárolt sor, a
   * kinyert olvasat a kiinduló pont, hogy a forrás mezőnként megmaradjon.
   */
  private async storeManual(
    pairing: DocumentPairing,
    input: IncomingReviewInput,
    userId: string,
  ): Promise<StoredReading> {
    let documentId: string;
    try {
      documentId = await this.readingDocumentId(pairing);
    } catch (error) {
      if (error instanceof NoMailboxDocumentError)
        throw new BadRequestException(error.message);
      throw error;
    }
    return this.storeManualFor(
      documentId,
      () => this.computeReading(pairing),
      input,
      userId,
    );
  }

  /**
   * MELYIK DOKUMENTUMON ÁLL (vagy fog állni) EGY SOR OLVASATA (P2003,
   * 2026-10-14): ha már van olvasat a sor azonosítóinak egyikén
   * (`readingDocumentIds`), azon; különben az első, ami valódi
   * `IncomingSupplierDocument`. Egy összevont számla saját azonosítója a
   * NAV-soré lehet, arra az idegen kulcs nem enged olvasatot.
   */
  private async readingDocumentId(pairing: DocumentPairing): Promise<string> {
    const ids = readingDocumentIds(pairing.document);
    const stored = await this.database.incomingDocumentReading.findMany({
      where: { documentId: { in: ids } },
      select: { documentId: true },
    });
    const storedOn = ids.find((id) =>
      stored.some((row) => row.documentId === id),
    );
    if (storedOn) return storedOn;
    const documents = await this.database.incomingSupplierDocument.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    const document = ids.find((id) => documents.some((row) => row.id === id));
    if (!document) throw new NoMailboxDocumentError();
    return document;
  }

  /** Egy sor tárolt olvasata az azonosítói közül az elsőn, amin van; vagy `null`. */
  private async storedReadingOf(
    documentId: string,
    pairings: Map<string, DocumentPairing>,
  ): Promise<StoredReading | null> {
    const pairing = pairings.get(documentId);
    const ids = pairing ? readingDocumentIds(pairing.document) : [documentId];
    const rows = await this.database.incomingDocumentReading.findMany({
      where: { documentId: { in: ids } },
    });
    for (const id of ids) {
      const row = rows.find((candidate) => candidate.documentId === id);
      if (row) return row;
    }
    return null;
  }

  /**
   * A kézi mentés egy dokumentum olvasatára, a forrástól függetlenül: a
   * postafiókos sornál a PDF-ből kinyert, a beszerzésből jött sornál a
   * rögzítésből kitöltött olvasat a kiinduló pont (`base`).
   */
  private async storeManualFor(
    documentId: string,
    computeBase: () => Promise<
      Pick<ForeignReading, "values" | "sources" | "warnings" | "hasText">
    >,
    input: IncomingReviewInput,
    userId: string,
  ): Promise<StoredReading> {
    const after = normalizedInput(input);
    const stored = await this.database.incomingDocumentReading.findUnique({
      where: { documentId },
    });
    if (stored?.state === "VERIFIED")
      throw new ConflictException("Ez a számla már jóvá van hagyva.");
    const base = stored
      ? {
          values: storedValues(stored),
          sources: (stored.sources ?? {}) as ForeignReading["sources"],
          warnings: (stored.warnings ?? []) as string[],
          hasText: stored.hasText,
        }
      : await computeBase();
    const sources = mergedSources(base.values, after, base.sources);
    const changed = INCOMING_READING_FIELDS.filter(
      (field) => base.values[field] !== after[field],
    );
    return this.database.$transaction(async (tx) => {
      const row = await tx.incomingDocumentReading.upsert({
        where: { documentId },
        create: {
          documentId,
          ...columns(after),
          sources,
          warnings: base.warnings,
          hasText: base.hasText,
        },
        update: { ...columns(after), sources },
      });
      if (changed.length)
        await tx.auditLog.create({
          data: {
            userId,
            action: "billing.incoming-reading.saved",
            entityType: "IncomingDocumentReading",
            entityId: row.id,
            metadata: { documentId, changedFields: changed },
          },
        });
      return row;
    });
  }

  /**
   * A BESZERZÉSBŐL JÖTT SOR (kártya 83f31a95): csak a listán álló számla
   * (`loadPurchaseSubjects`, ugyanaz a feltétel), különben 404.
   */
  private async purchaseSubject(itemId: string): Promise<PurchaseSubject> {
    const [subject] = await loadPurchaseSubjects(
      this.database,
      itemId.slice(PURCHASE_ITEM_PREFIX.length),
    );
    if (!subject)
      throw new NotFoundException("Nincs ilyen ellenőrizendő számla.");
    return subject;
  }

  /**
   * A beszerzésből jött sor ellenőrző lapja. A már jóváhagyott is megnyílik
   * (a jóváhagyott sor és az olvasata alapján), mint a postafiókosnál.
   */
  private async purchaseReview(
    purchaseInvoiceId: string,
  ): Promise<IncomingDocumentReview> {
    const approved = await this.database.incomingBillingDocument.findUnique({
      where: {
        source_externalId: {
          source: PURCHASE_SOURCE,
          externalId: purchaseInvoiceId,
        },
      },
    });
    if (approved) {
      const stored = await this.database.incomingDocumentReading.findUnique({
        where: { incomingBillingDocumentId: approved.id },
      });
      // ugyanaz a kézi „Fizetve” jelölés, mint a listán és az adatlapon (a beszerzési számla mezőjéből)
      const manualPaid = await loadManualPurchasePayments(this.database, [
        approved,
      ]);
      // ugyanaz a PDF-szabály, mint a listán és az adatlapon (`incoming-pdf-state.ts`): a csatolt és a
      // begyűjtött PDF is számít, nem csak a tárolt jel (eddig fixen `false` volt)
      const hasPdf = incomingHasPdf(approved, {
        attached: await attachedPdfIds(this.database, [approved.id]),
        collected: await loadCollectedPdfIndex(this.database),
      });
      return this.purchaseView(
        {
          ...toIncomingListItem(
            approved,
            new Map(),
            hasPdf,
            manualPaid.get(approved.externalId) ?? null,
          ),
          review: "VERIFIED",
        },
        stored,
        null,
      );
    }
    const subject = await this.purchaseSubject(
      `${PURCHASE_ITEM_PREFIX}${purchaseInvoiceId}`,
    );
    const stored = subject.scanIds.length
      ? await this.database.incomingDocumentReading.findUnique({
          where: { documentId: subject.scanIds[0]! },
        })
      : null;
    const base = purchaseBase(subject);
    const values = stored ? storedValues(stored) : base.values;
    return this.purchaseView(
      purchaseListItem(subject, await this.missing.documentPairings(), values),
      stored,
      base,
    );
  }

  /**
   * A HASONLÓ, BENT LÉVŐ SZÁMLA (kártya e0424f64): megerősítés nélkül megállítja a jóváhagyást, megerősítve az azonosítója a naplóba kerül.
   */
  private async similarRow(
    tx: Prisma.TransactionClient,
    values: IncomingReadingValues,
    key: string | null,
    confirmed: boolean,
  ): Promise<{ id: string } | null> {
    const similar = await possibleDuplicateOf(tx, {
      number: values.documentNumber!,
      key,
      gross: asDecimal(values.grossAmount)!,
      currency: values.currency!,
    });
    if (similar && !confirmed) throw new PossibleDuplicateError(similar);
    return similar;
  }

  /**
   * JÓVÁHAGYÁS a beszerzésből jött sorra: ugyanaz a lépéssor, mint a
   * postafiókosnál, de a sor `PURCHASE` forrású, és a beszerzési számlára
   * mutat. Kép nélkül nem hagyható jóvá: a könyvelőnek a PDF kell.
   */
  private async purchaseApprove(
    itemId: string,
    input: IncomingReviewInput | null,
    userId: string,
    confirmedNotDuplicate: boolean,
  ): Promise<IncomingDocumentReview> {
    const subject = await this.purchaseSubject(itemId);
    const documentId = scanOf(subject);
    const existing = await this.database.incomingDocumentReading.findUnique({
      where: { documentId },
    });
    if (existing?.state === "VERIFIED")
      throw new ConflictException("Ez a számla már jóvá van hagyva.");
    const base = purchaseBase(subject);
    const values = input
      ? normalizedInput(input)
      : existing
        ? storedValues(existing)
        : base.values;
    const problems = approvalProblems(values);
    if (problems.length) throw new BadRequestException(problems.join(" "));
    await this.storeManualFor(documentId, async () => base, values, userId);
    await this.database.$transaction(async (tx) => {
      /*
        THE PURCHASE ROW FIRST, THEN THE KEY (barracuda's #1648 review). The
        cancel and the correction hold the purchase invoice's row before they
        take the key's lock, so every path locks in one order (no deadlock),
        and a purchase cancelled while this waited is refused here: the
        subject was read outside the transaction.
      */
      const [purchase] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM "PurchaseInvoice"
        WHERE id = ${subject.purchaseInvoiceId} FOR SHARE`;
      // a DRAFT is a recorded invoice (only its stock waits): it can be approved; a cancelled one cannot
      if (purchase?.status !== "POSTED" && purchase?.status !== "DRAFT")
        throw new ConflictException(
          "Ez a beszerzési számla közben sztornózva lett, bejövő számlaként nem hagyható jóvá.",
        );
      // the feed writes the same invoice under the same lock (acrobot 28369)
      const key = await lockIncomingKey(tx, values);
      const known = key
        ? await otherSourceRowFor(tx, values.documentNumber!, key)
        : null;
      if (known)
        throw new ConflictException(
          "Ez a számla közben megérkezett a Számlázz.hu-ból vagy a postafiókból, a beszerzésből már nem hagyható jóvá.",
        );
      const taken = await tx.incomingBillingDocument.findUnique({
        where: {
          source_externalId: {
            source: PURCHASE_SOURCE,
            externalId: subject.purchaseInvoiceId,
          },
        },
        select: { id: true },
      });
      if (taken)
        throw new ConflictException("Ez a számla már jóvá van hagyva.");
      const similar = await this.similarRow(
        tx,
        values,
        key,
        confirmedNotDuplicate,
      );
      const now = new Date();
      const row = await tx.incomingBillingDocument.create({
        data: {
          source: PURCHASE_SOURCE,
          externalId: subject.purchaseInvoiceId,
          // nincs feed-üzenet: a forrás maga a rögzített beszerzési számla
          feedMessageId: subject.purchaseInvoiceId,
          feedReceivedAt: subject.scanReceivedAt ?? now,
          kindCode: PURCHASE_KIND_CODE,
          documentNumber: values.documentNumber!,
          electronic: false,
          issueDate: asDate(values.issueDate)!,
          fulfillmentDate: asDate(values.fulfillmentDate),
          dueDate: asDate(values.dueDate),
          currency: values.currency!,
          exchangeRate: subject.exchangeRate,
          supplierName: values.supplierName!,
          supplierTaxNumber: values.supplierTaxNumber,
          supplierEuTaxNumber: values.supplierEuTaxNumber,
          buyerName: ACROPORA_COMPANY.name,
          netAmount: asDecimal(values.netAmount)!,
          vatAmount: asDecimal(values.vatAmount)!,
          grossAmount: asDecimal(values.grossAmount)!,
          lines: [],
          vatSummary: [],
          payments: [],
          paymentsKnown: false,
          paidAmount: new Prisma.Decimal(0),
          sourceDocumentId: documentId,
          hasPdf: true,
        },
      });
      const reading = await tx.incomingDocumentReading.update({
        where: { documentId },
        data: {
          state: "VERIFIED",
          reviewedAt: now,
          reviewedByUserId: userId,
          incomingBillingDocumentId: row.id,
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: "billing.incoming-reading.approved",
          entityType: "IncomingBillingDocument",
          entityId: row.id,
          metadata: {
            documentId,
            readingId: reading.id,
            purchaseInvoiceId: subject.purchaseInvoiceId,
            ...(similar ? { confirmedNotDuplicateOf: similar.id } : {}),
            manualFields: Object.entries(
              (reading.sources ?? {}) as Record<string, string>,
            )
              .filter(([, source]) => source === "MANUAL")
              .map(([field]) => field),
          },
        },
      });
    });
    return this.purchaseReview(subject.purchaseInvoiceId);
  }

  private purchaseView(
    item: IncomingDocumentReview["item"],
    stored: StoredReading | null,
    base: ReturnType<typeof purchaseBase> | null,
  ): IncomingDocumentReview {
    const values = stored
      ? storedValues(stored)
      : (base?.values ?? normalizedInput({} as IncomingReviewInput));
    const state = stored?.state ?? "TO_REVIEW";
    return {
      item: { ...item, review: state },
      state,
      values,
      sources: stored
        ? ((stored.sources ?? {}) as ForeignReading["sources"])
        : (base?.sources ?? {}),
      warnings: stored ? ((stored.warnings ?? []) as string[]) : [],
      hasText: stored?.hasText ?? false,
      readAt: stored ? stored.readAt.toISOString() : null,
    };
  }

  private documentIdOf(itemId: string): string {
    if (!itemId.startsWith(MAILBOX_ITEM_PREFIX))
      throw new NotFoundException("Nincs ilyen ellenőrizendő számla.");
    return itemId.slice(MAILBOX_ITEM_PREFIX.length);
  }

  /**
   * CSAK az a sor ellenőrizhető, amit a lista postafiókos sorként mutat
   * (ugyanaz a feltétel, mint a PDF végpontnál); alias és nem fizetett
   * jelölt 404. A jóváhagyott sor már a feedből jön, ezért ott a duplikáció-
   * szűrést kihagyjuk (`verified`).
   */
  private async pairingOf(
    documentId: string,
    verified = false,
    // the pairings, if the caller has them already (one computation per request; barracuda #1693)
    known?: Map<string, DocumentPairing>,
  ): Promise<{ pairing: DocumentPairing }> {
    const [feed, pairings] = await Promise.all([
      this.database.incomingBillingDocument.findMany({
        where: verified ? { source: "SZAMLAZZ" } : undefined,
        select: { sourceDocumentId: true, documentNumber: true },
      }),
      known ?? this.missing.documentPairings(),
    ]);
    const pairing = pairings.get(documentId);
    if (
      !pairing ||
      pairing.document.id !== documentId ||
      mailboxOnlyPairings(feed, new Map([[documentId, pairing]])).length === 0
    )
      throw new NotFoundException("Nincs ilyen ellenőrizendő számla.");
    return { pairing };
  }

  private view(
    pairing: DocumentPairing,
    stored: StoredReading | null,
    computed: ForeignReading | null,
  ): IncomingDocumentReview {
    const values = stored
      ? storedValues(stored)
      : (computed?.values ?? normalizedInput({} as IncomingReviewInput));
    const state = stored?.state ?? "TO_REVIEW";
    const [item] = mailboxOnlyPaidItems(
      [],
      new Map([[pairing.document.id, pairing]]),
      new Map([[pairing.document.id, values]]),
    );
    return {
      item: { ...item!, review: state },
      state,
      values,
      sources: stored
        ? ((stored.sources ?? {}) as ForeignReading["sources"])
        : (computed?.sources ?? {}),
      warnings: stored
        ? ((stored.warnings ?? []) as string[])
        : (computed?.warnings ?? []),
      hasText: stored?.hasText ?? computed?.hasText ?? false,
      readAt: stored ? stored.readAt.toISOString() : null,
    };
  }
}

/** A feladó domainje (`Név <a@b.hu>` vagy `a@b.hu`), a jelentéshez. */
export function senderDomain(sender: string | null): string | null {
  const match = sender?.match(/@([^\s>]+)/);
  return match ? match[1]!.toLowerCase() : null;
}

/** A beszerzésből kitöltött kiinduló olvasat, PDF-szöveg nélkül. */
function purchaseBase(subject: PurchaseSubject) {
  return {
    ...purchaseReading(subject),
    warnings: [] as string[],
    hasText: false,
  };
}

/** Az olvasat a beszerzés első képén ül; kép nélkül nincs mit jóváhagyni. */
function scanOf(subject: PurchaseSubject): string {
  const scan = subject.scanIds[0];
  if (!scan)
    throw new ConflictException(
      "Előbb csatold a számla képét a beszerzési számlához: ellenőrizni és jóváhagyni csak képpel lehet.",
    );
  return scan;
}

/** Az automatikus jóváhagyás jelentése: soronként az alap, vagy a kihagyás oka. */
export interface AutoApproveReport {
  /** a tárolt, még ellenőrizendő olvasatok a jelöltek között */
  considered: number;
  approvable: number;
  approved: number;
  failed: number;
  rows: {
    documentId: string;
    number: string | null;
    supplier: string | null;
    gross: string | null;
    basis: "NAV" | "BANK" | null;
    /** kihagyásnál az ok; íráskor bukott sornál a hiba fajtája */
    reason: string | null;
    written: boolean;
  }[];
}

/** A kiváltott olvasatok lezárásának jelentése (`retireSuperseded`). */
export interface SupersededReport {
  /** a tárolt, még ellenőrizendő olvasatok */
  considered: number;
  /** ennyi áll a listán kívül, mert a dokumentuma vagy a száma egy rendes soré */
  superseded: number;
  /** ennyi törlődött */
  retired: number;
  /** ennyi kiváltott, de kézzel szerkesztett: marad, ember dönt */
  keptManual: number;
  rows: { documentId: string; retired: boolean }[];
}

/**
 * A listán kívül álló, kiváltott olvasatok: a dokumentuma (vagy az aliasa, az eredetije) egy feed-sor forrása, vagy a száma egy
 * feed-soré (a jóváhagyott postafiókos sor is a feedben áll). Ami ma a listán látszik (`mailboxOnlyPairings`), az soha nem kiváltott;
 * a nem fizetett vagy nem cégre szóló dokumentum olvasata sem, amíg a feed nem hozza (egy későbbi terhelés még a listára teheti).
 */
export function supersededReadings<
  T extends { documentId: string; documentNumber: string | null },
>(
  feed: Parameters<typeof inFeedTest>[0],
  pairings: ReadonlyMap<string, DocumentPairing>,
  stored: readonly T[],
): T[] {
  const listed = new Set(
    mailboxOnlyPairings(feed, pairings).flatMap((pairing) =>
      readingDocumentIds(pairing.document),
    ),
  );
  const inFeed = inFeedTest(feed);
  return stored.filter((reading) => {
    if (listed.has(reading.documentId)) return false;
    const document = pairings.get(reading.documentId)?.document;
    return (
      inFeed({
        id: reading.documentId,
        aliasIds: [],
        // an unread number is empty: that is no feed row's number
        number: reading.documentNumber ?? "",
      }) ||
      (document !== undefined && inFeed(document))
    );
  });
}
