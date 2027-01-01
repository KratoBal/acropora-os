import { createHash } from "node:crypto";

import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import type { SyncRunTrigger } from "@acropora/database";
import type { InvoiceCollectionReason } from "@acropora/types";

import {
  GoogleReadonlyClient,
  GoogleReadonlyError,
  type GoogleReadonlySettings,
} from "../../integrations/google/google-readonly.client.js";
import { pdfTextLines } from "../../purchasing/supplier-invoice-import/pdf-text-lines.js";
import { SupplierInvoiceImportService } from "../../purchasing/supplier-invoice-import/supplier-invoice-import.service.js";
import { normalizeName } from "../missing-invoice-matching.js";
import {
  CANDIDATE_ORIGINS,
  CANDIDATE_READ_STATUSES,
} from "../missing-invoices.repository.js";
import { corroboratedBy } from "./invoice-corroboration.js";
import { supplierSenderVerified } from "../../purchasing/expected-arrivals/supplier-mail-sender.js";
import { authenticationVerdict } from "../../service-drafts/ticket-mail/ticket-mail-message.js";
import {
  amountlessAccepted,
  decideSupplierRule,
  strictSenderDomain,
  supplierRulesLive,
  trustedForwarderDomains,
} from "./supplier-rule.js";
import { SupplierRulesRepository } from "./supplier-rules.repository.js";
import { payeeFromText } from "../payee-check.js";
import {
  invoiceCollectionDays,
  invoiceCollectionMailQuery,
  invoiceCollectionSources,
  invoiceCollectionSwitch,
  suggestionThreshold,
  type InvoiceCollectionSource,
  type InvoiceCollectionSourceConfig,
} from "./invoice-collection.config.js";
import { suggestionOf } from "./invoice-collection-letter-classifier.js";
import {
  classifySuggestion,
  isReceiptName,
  readingOf,
} from "./suggestion-classify.js";
import { LetterClassJevService } from "./letter-class-jev.service.js";
import {
  InvoiceCollectionRepository,
  UNASSIGNED,
  type ContentCopy,
  type CollectedDocumentInput,
  type InvoiceCollectionCounts,
  type InvoiceCollectionVerdict,
  type RuleRefusalRecord,
} from "./invoice-collection.repository.js";
import {
  hasInvoiceWord,
  hasNoTextLayer,
  looksLikeInvoice,
  looksLikeProforma,
  looksLikeOtherDocument,
  looksLikeReminder,
  otherDocumentFileName,
  reminderFileName,
  bankReference,
  cardPaymentMatch,
  isOwnInvoiceText,
  readInvoiceText,
  withBankReference,
  withKnownNumber,
  withLabelledTotal,
  withSellerName,
  type KnownInvoiceNumber,
  type InvoiceTextReading,
} from "./invoice-text.js";

/** A teszt ezen át ad hamis Google-klienst a hálózat helyett. */
export const INVOICE_COLLECTION_GOOGLE = Symbol("INVOICE_COLLECTION_GOOGLE");
export type GoogleClientFactory = (
  settings: GoogleReadonlySettings,
) => Pick<
  GoogleReadonlyClient,
  "gmailMessageIds" | "gmailPdfMessage" | "driveFolderPdfs" | "driveFile"
>;

/**
 * KÉT GOOGLE-KÉRÉS KÖZÖTT LEGALÁBB ENNYI (acrobot 25605, éles 2026-10-01: a
 * sorban, szünet nélkül menő melléklet-letöltés a Gmail felhasználónkénti
 * kvótájába futott, 188 fájl után mindkét postafiók GOOGLE_RATE_LIMITED).
 * Másodpercenként legfeljebb négy kérés; egy 190 fájlos futás így is két perc
 * alatt van. A Gmail pontos kvótáját élesben nem mértük.
 */
export const INVOICE_COLLECTION_REQUEST_GAP_MS = 250;

/** A környezet; a teszt ezen át adja. */
export const INVOICE_COLLECTION_ENV = Symbol("INVOICE_COLLECTION_ENV");

/** A száraz újraértékelés egy sora: mi volt és mi lenne egy fájl ítélete. */
export interface InvoiceCollectionDryChange {
  source: InvoiceCollectionSource;
  externalId: string;
  fileName: string;
  before: string | null;
  after: InvoiceCollectionVerdict;
  detail?: string;
  /**
   * MÁR TÁROLT, UGYANILYEN SZÁMÚ DOKUMENTUM, más tartalommal (acrobot 25800,
   * murena review-ja): ilyenkor az éles újraolvasás egy második dokumentumot
   * tárolna ugyanarra a számlára (például a kézzel feltöltött másik fájl
   * mellé). `fájlnév (eredet)` alakban, hogy a sor egyedül is eldönthető legyen.
   */
  sameNumber?: string[];
}

const emptyCounts = (): InvoiceCollectionCounts => ({
  filesSeen: 0,
  storedCount: 0,
  notInvoiceCount: 0,
  unmatchedCount: 0,
  ownInvoiceCount: 0,
  suggestedCount: 0,
  duplicateCount: 0,
  failedCount: 0,
});

/** Egy partnernév jellemző szava: a normalizált név első, legalább négybetűs szava. */
const distinctiveWord = (name: string): string | null =>
  normalizeName(name)
    .split(" ")
    .find((word) => word.length >= 4) ?? null;

interface Found {
  fileName: string;
  content: Buffer;
  sender: string | null;
  subject: string | null;
  receivedAt: Date | null;
  /** a levél `Authentication-Results` fejlécei (Gmail): a szállítói szabály csak hitelesített feladót fogad el; Drive-fájlnál nincs */
  authenticationResults?: readonly string[];
  /** the mailbox sent the mail itself (Gmail's SENT label): one of us attached the file */
  sentByMailbox?: boolean;
}

/**
 * A SZÁMLA-BEGYŰJTÉS (kártya 3e75c2f4, Balázs „Mehet” 2026-09-30 20:09 UTC):
 * az info@ és a balazs@ PDF-mellékletei, és a Drive „Hiányzó számlák” mappa
 * PDF-jei, egy futásban.
 *
 * Egy fájl útja:
 *   1. ugyanilyen tartalmú dokumentum már van (bármilyen úton)  -> DUPLICATE
 *   2. nem PDF, vagy a szövege nem olvasható                    -> UNREADABLE
 *   3. nem látszik számlának                                     -> NOT_INVOICE,
 *      és a tartalma NEM tárolódik (a balazs@ fiókban bármi lehet)
 *   4. a szállítói illesztő olvassa, VAGY a szállító egy NAV-ban ismert
 *      számlaszáma áll a szövegében, VAGY a számla száma egy banki
 *      terhelés közleményében áll (külföldi szállító)           -> STORED
 *   5. a saját bankszámlánk áll benne: a SAJÁT kimenő számlánk  -> OWN_INVOICE,
 *      tartalom nélkül (a kiállító a saját számláját nyomtatja rá). Ezt a 4.
 *      banki ága ELŐTT nézzük: egy vevői visszautalás terhelése a saját
 *      számlánk számát idézi, és a saját számla nem szállítói számla.
 *   6. minden más számlának látszó                              -> UNMATCHED,
 *      tartalom nélkül
 *
 * MIÉRT CSAK AZ ISMERTET TÁROLJA (mérve 2026-10-01, az info@ augusztusi 90
 * PDF-jén): a számlának látszó 65-ből 30 a SAJÁT kimenő számlánk másolata, a
 * többi között rendelés-visszaigazolás és szállítólevél is van. A NAV-kulcs és
 * az illesztő 27-et adott, mind a 27 helyes. A saját bankszámlánk 24 PDF-ben
 * áll, mind a 24 a saját kimenő számlánk, és a 27 tárolt egyikében sincs; ezért
 * ez a próba a tárolás UTÁN jön, és soha nem vesz el tárolandót. A maradék 14
 * szétválogatása a Jev dolga lesz (Balázs döntése 2026-09-30 22:40 UTC).
 *
 * A tárolt dokumentumot a Hiányzó számlák párosítója a többi jelölttel együtt
 * látja; várható beérkezést nem kap, tehát a bevételezési láncba nem jut.
 */
/** A futás szívverésének üteme (lásd `STALE_RUN_AFTER_MS`). */
export const INVOICE_COLLECTION_HEARTBEAT_MS = 60_000;

/**
 * IS A COLLECTED FILE ALREADY THERE (task os-hianyzo-szamla-tartalom-duplikatum, acrobot 69866-69874)? The same bytes may be stored
 * more than once, and not every copy is one the pairing can use. The info@ box is read by the Expected arrivals watcher too, into the
 * same table: when it got there first and kept the PDF as a MAILBOX document it could not read (FAILED) or read without a kind, that
 * copy is no candidate (MAILBOX is not a candidate origin, and the read branch needs READ and a kind: `queryExclusion`). The check used
 * to look only at the oldest copy and call ANY copy that was not UNASSIGNED "the same content": the collector dropped its own copy, the
 * invoice was no candidate anywhere, and no screen showed it (Aquarioom proformas CM9437 and CM9480, December 2026: the 863 250 HUF
 * debit of 2026-12-09 named CM9480 and stayed unpaired).
 *
 * So a copy keeps the file out only when it counts for something: a candidate, a copy a human decides on (any review state but
 * UNASSIGNED), or one the mailbox marked as a duplicate or superseded. A silent MAILBOX copy (FAILED, or READ without a kind) does not;
 * the collector then stores its own copy, which the pairing merges with the other by its bytes (`sha:` identity). An UNASSIGNED copy
 * is still read again and promoted instead of a second one being made.
 */
export function sameContentVerdict(copies: readonly ContentCopy[]): {
  duplicate: boolean;
  unassigned: ContentCopy | null;
} {
  const silent = (copy: ContentCopy) =>
    copy.reviewState === null &&
    !(CANDIDATE_ORIGINS as readonly string[]).includes(copy.origin) &&
    (copy.status === "FAILED" ||
      ((CANDIDATE_READ_STATUSES as readonly string[]).includes(copy.status) &&
        copy.kind === null));
  const duplicate = copies.some(
    (copy) => copy.reviewState !== UNASSIGNED && !silent(copy),
  );
  return {
    duplicate,
    unassigned: duplicate
      ? null
      : (copies.find((copy) => copy.reviewState === UNASSIGNED) ?? null),
  };
}

@Injectable()
export class InvoiceCollectionService {
  private readonly logger = new Logger(InvoiceCollectionService.name);

  constructor(
    private readonly repository: InvoiceCollectionRepository,
    private readonly reader: SupplierInvoiceImportService,
    @Optional()
    @Inject(INVOICE_COLLECTION_GOOGLE)
    private readonly google: GoogleClientFactory = (settings) =>
      new GoogleReadonlyClient(settings),
    @Optional()
    @Inject(INVOICE_COLLECTION_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    /**
     * A LEVÉL-BESOROLÓ (levél-válogatás terv, 3. szelet, nautilus #1356). A
     * kapcsolója a sajátja (`JEV_LETTER_CLASS`, alapból KI): kikapcsolva a
     * `classify` `null`-t ad, és a fájl UNMATCHED marad.
     *
     * Both tokens are named explicitly (task os-gyujto-di-szabalyok): under `strict` the `X | null` type emits an `Object` token, Nest
     * has no provider for it, and @Optional() made both dependencies a silent null in live until 2026-12-10.
     */
    @Optional()
    @Inject(LetterClassJevService)
    private readonly classifier: LetterClassJevService | null = null,
    /**
     * AZ ISMERT SZÁLLÍTÓ SZABÁLYAI (`supplier-rule.ts`). A kapcsolója a sajátja (`INVOICE_SUPPLIER_RULES=live`, alapból KI):
     * kikapcsolva a kötetlen PDF emberre vár, mint eddig.
     */
    @Optional()
    @Inject(SupplierRulesRepository)
    private readonly supplierRules: SupplierRulesRepository | null = null,
  ) {}

  /**
   * SZÁRAZ ÚJRAÉRTÉKELÉSNÉL (acrobot 25750) ide kerül minden ítélet, és semmi
   * nem íródik: sem futás, sem ítélet, sem dokumentum.
   */
  private dry: InvoiceCollectionDryChange[] | null = null;

  /**
   * A MÁR LÁTOTT UNMATCHED LEVELEK ÚJRAÉRTÉKELÉSE a mai szabályokkal (a Hetzner-
   * és a Kia-szabály csak az új levelekre hatott). Szárazon semmit nem ír, és
   * kilistázza, mi változna; `apply`-jal egy rendes futás, kényszerített
   * újraolvasással.
   */
  async reevaluate(apply: boolean): Promise<{
    counts: InvoiceCollectionCounts;
    changes: InvoiceCollectionDryChange[];
  }> {
    if (apply)
      return {
        counts: await this.run("MANUAL", { forceRetry: true }),
        changes: [],
      };
    const sources = this.enabledSources();
    this.dry = [];
    try {
      const counts = emptyCounts();
      const { failed, paused } = await this.collectAll(
        sources,
        counts,
        true,
        true,
      );
      const changes = this.dry;
      if (failed.length || paused.length)
        changes.push(
          ...[...failed, ...paused].map((note) => ({
            source: note.split(":")[0] as InvoiceCollectionSource,
            externalId: "",
            fileName: "(forrás)",
            before: null,
            after: "UNREADABLE" as const,
            detail: note,
          })),
        );
      return { counts, changes };
    } finally {
      this.dry = null;
    }
  }

  private enabledSources() {
    if (!invoiceCollectionSwitch(this.environment).on)
      throw new BadRequestException(
        "A számla-begyűjtés ki van kapcsolva (INVOICE_COLLECTION_ENABLED).",
      );
    const sources = invoiceCollectionSources(this.environment);
    if (!sources.length)
      throw new BadRequestException(
        "A számla-begyűjtésnek egyetlen forrásához sincs kulcs beállítva.",
      );
    return sources;
  }

  /** Egy futás, az összes beállított forráson. */
  async run(
    trigger: SyncRunTrigger,
    options: { forceRetry?: boolean } = {},
  ): Promise<InvoiceCollectionCounts> {
    const sources = this.enabledSources();
    const counts = emptyCounts();
    const runId = await this.repository.startRun(trigger);
    /*
      A SZÍVVERÉS: amíg a futás él, percenként frissíti a sorát, így egy
      megölt folyamat sora tíz perc csend után felszabadul (lásd
      `STALE_RUN_AFTER_MS`), egy hosszú, élő futásé viszont nem.
    */
    const heartbeat = setInterval(() => {
      this.repository.touchRun(runId).catch((error: unknown) => {
        this.logger.warn(
          `Invoice collection heartbeat failed: ${error instanceof Error ? error.name : "unknown"}`,
        );
      });
    }, INVOICE_COLLECTION_HEARTBEAT_MS);
    heartbeat.unref();
    try {
      const retryUnmatched =
        options.forceRetry ||
        (await this.repository.unmatchedRetryDue(new Date()));
      // the same-content drops with no document: only when the rules changed (or a forced re-read), not the daily retry (Gmail quota)
      const retrySameContent =
        options.forceRetry || (await this.repository.rulesChanged());
      const { failed: failedSources, paused: pausedSources } =
        await this.collectAll(
          sources,
          counts,
          retryUnmatched,
          retrySameContent,
        );
      const notes = [...failedSources, ...pausedSources];
      await this.repository.finishRun(
        runId,
        counts,
        notes.length ? notes.join(",").slice(0, 200) : null,
        failedSources.length > 0,
      );
      return counts;
    } catch (error) {
      // A forrásokon kívüli hiba se hagyja a sort RUNNING állapotban: a
      // következő futás ne a csend lejártára várjon.
      await this.repository
        .finishRun(runId, counts, "INVOICE_COLLECTION_RUN_FAILED", true)
        .catch(() => undefined);
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async collectAll(
    sources: InvoiceCollectionSourceConfig[],
    counts: InvoiceCollectionCounts,
    retryUnmatched: boolean,
    retrySameContent = false,
  ): Promise<{ failed: string[]; paused: string[] }> {
    // a saját bankszámláink: futásonként egyszer, frissen
    this.ownAccountDigits = null;
    this.knownNumberList = null;
    const failedSources: string[] = [];
    const pausedSources: string[] = [];
    for (const source of sources) {
      try {
        await this.collect(source, counts, retryUnmatched, retrySameContent);
      } catch (error) {
        // egy forrás hibája (lejárt kulcs) a többit nem állítja meg
        const code =
          error instanceof GoogleReadonlyError
            ? error.code
            : "INVOICE_COLLECTION_SOURCE_FAILED";
        // A Google mért oka (státusz, ok, tartomány) a futáson is látszik.
        const detail =
          error instanceof GoogleReadonlyError && error.detail
            ? ` ${error.detail}`
            : "";
        // A rate limit nem hiba: a forrás itt megáll, a már feldolgozott
        // levelek látottak, a következő futás onnan folytatja.
        if (code === "GOOGLE_RATE_LIMITED") {
          pausedSources.push(`${source.source}:${code}${detail}`);
          this.logger.warn(
            `Invoice collection: ${source.source} paused (${code}${detail})`,
          );
          continue;
        }
        failedSources.push(`${source.source}:${code}${detail}`);
        this.logger.error(
          `Invoice collection: ${source.source} failed (${code}${detail})`,
        );
      }
    }
    return { failed: failedSources, paused: pausedSources };
  }

  /** Egy ítélet rögzítése; szárazon csak feljegyzés, a korábbi ítélettel együtt. */
  private async record(
    source: InvoiceCollectionSource,
    externalId: string,
    fileName: string,
    verdict: Exclude<InvoiceCollectionVerdict, "STORED" | "SUGGESTED">,
    sha256: string | null,
    reason: InvoiceCollectionReason | null = null,
  ): Promise<void> {
    if (this.dry) {
      const before = await this.repository.verdictOf(
        source,
        externalId,
        fileName,
      );
      this.dry.push({
        source,
        externalId,
        fileName,
        before,
        /*
          UGYANAZ, AMIT AZ ÉLES ÍRÁS TENNE (acrobot 26752): a tárolt és a
          javasolt sor egy dokumentumra mutat, a `record` nem írja felül. A
          száraz kimenet eddig „STORED -> DUPLICATE”-et írt a már tárolt
          társ-mellékletre, holott az --apply hozzá sem nyúl.
        */
        after: before === "STORED" || before === "SUGGESTED" ? before : verdict,
        ...(reason ? { detail: `ok: ${reason}` } : {}),
      });
      return;
    }
    await this.repository.record(
      source,
      externalId,
      fileName,
      verdict,
      sha256,
      reason,
    );
  }

  private trustedDomainList: string[] | null = null;
  /** A saját továbbítóink: a begyűjtött postafiókok tartománya és a beállított további megbízottak. */
  private trustedDomains(): string[] {
    this.trustedDomainList ??= trustedForwarderDomains(
      invoiceCollectionSources(this.environment).flatMap((source) =>
        "user" in source ? [source.user] : [],
      ),
      this.environment,
    );
    return this.trustedDomainList;
  }

  private ownAccountDigits: Promise<string[]> | null = null;
  /** Az ismert bejövő számok, futásonként egyszer (`withKnownNumber`). */
  private knownNumberList: Promise<KnownInvoiceNumber[]> | null = null;
  private knownNumbers(): Promise<KnownInvoiceNumber[]> {
    this.knownNumberList ??= this.repository.knownNumbers();
    return this.knownNumberList;
  }

  /** Egy futásban egyszer kérdezzük le. */
  private ownAccounts(): Promise<string[]> {
    this.ownAccountDigits ??= this.repository.ownAccounts();
    return this.ownAccountDigits;
  }

  private async collect(
    config: InvoiceCollectionSourceConfig,
    counts: InvoiceCollectionCounts,
    retryUnmatched: boolean,
    retrySameContent = false,
  ): Promise<void> {
    const google = this.google({
      credentials: config.credentials,
      requestGapMs: INVOICE_COLLECTION_REQUEST_GAP_MS,
    });
    if (config.source === "DRIVE") {
      const files = await google.driveFolderPdfs(config.folderId);
      const seen = await this.repository.seen(
        config.source,
        files.map((file) => file.id),
        retryUnmatched,
        retrySameContent,
      );
      for (const file of files.filter((f) => !seen.has(f.id))) {
        let content: Buffer;
        try {
          content = await google.driveFile(file.id);
        } catch (error) {
          if (
            error instanceof GoogleReadonlyError &&
            error.code === "GOOGLE_FILE_TOO_LARGE"
          ) {
            counts.filesSeen++;
            counts.failedCount++;
            await this.record(
              config.source,
              file.id,
              file.name,
              "TOO_LARGE",
              null,
            );
            continue;
          }
          throw error;
        }
        await this.handle(config.source, file.id, counts, {
          fileName: file.name,
          content,
          sender: null,
          subject: null,
          receivedAt: file.modifiedAt,
        });
      }
      return;
    }
    const ids = await google.gmailMessageIds(
      config.user,
      invoiceCollectionMailQuery(invoiceCollectionDays(this.environment)),
    );
    const seen = await this.repository.seen(
      config.source,
      ids,
      retryUnmatched,
      retrySameContent,
    );
    for (const id of ids.filter((messageId) => !seen.has(messageId))) {
      const message = await google.gmailPdfMessage(config.user, id);
      for (let i = 0; i < message.skippedTooLarge; i++) {
        counts.filesSeen++;
        counts.failedCount++;
      }
      if (message.skippedTooLarge)
        await this.record(
          config.source,
          id,
          "(túl nagy melléklet)",
          "TOO_LARGE",
          null,
        );
      for (const pdf of message.pdfs)
        await this.handle(config.source, id, counts, {
          fileName: pdf.fileName,
          content: pdf.buffer,
          sender: message.sender,
          subject: message.subject,
          receivedAt: message.receivedAt,
          authenticationResults: message.authenticationResults,
          sentByMailbox: message.sentByMailbox,
        });
      // egy PDF nélküli levél is látott: a következő futás ne kérje le újra
      if (!message.pdfs.length && !message.skippedTooLarge)
        await this.record(
          config.source,
          id,
          "(nincs PDF)",
          "NOT_INVOICE",
          null,
        );
    }
  }

  /**
   * A Jev besorolása és a küszöb: javaslat, vagy semmi. A besoroló hibája nem
   * állítja meg a begyűjtést (a fájl UNMATCHED marad).
   */
  private async suggestionFor(
    source: InvoiceCollectionSource,
    externalId: string,
    lines: readonly string[],
    found: Found,
  ): Promise<{ confidence: number; decisionRunId: string } | null> {
    if (!this.classifier) return null;
    const classification = await this.classifier
      .classify({
        source,
        externalId,
        subject: found.subject ?? "",
        fileName: found.fileName,
        lines,
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Invoice collection: the letter classifier failed for ${found.fileName} (${String(error)})`,
        );
        return null;
      });
    return suggestionOf(classification, suggestionThreshold(this.environment));
  }

  /** Egy fájl; a visszatérés az ítélete. */
  async handle(
    source: InvoiceCollectionSource,
    externalId: string,
    counts: InvoiceCollectionCounts,
    found: Found,
  ): Promise<InvoiceCollectionVerdict> {
    counts.filesSeen++;
    const sha256 = createHash("sha256").update(found.content).digest("hex");
    const skip = async (
      verdict: Exclude<InvoiceCollectionVerdict, "STORED" | "SUGGESTED">,
      reason: InvoiceCollectionReason | null = null,
    ) => {
      if (verdict === "DUPLICATE") counts.duplicateCount++;
      else if (verdict === "NOT_INVOICE") counts.notInvoiceCount++;
      else if (verdict === "UNMATCHED") counts.unmatchedCount++;
      else if (verdict === "OWN_INVOICE") counts.ownInvoiceCount++;
      else counts.failedCount++;
      await this.record(
        source,
        externalId,
        found.fileName,
        verdict,
        sha256,
        reason,
      );
      return verdict;
    };
    const content = sameContentVerdict(
      await this.repository.documentsByContent(sha256),
    );
    if (content.duplicate) return skip("DUPLICATE", "SAME_CONTENT");
    const earlier = content.unassigned;
    // a copy that is stored but not yet tied: the file is read again to see
    // whether it ties NOW (a new feed row, a corrected rule); if it does, the
    // stored document is promoted instead of a second one being created
    const reassess = earlier?.id ?? null;
    /*
      WHO SENT IT (card 33bbcf40, acrobot 88789): a mail ties nothing by itself unless its sender is verified, by the rule of the supplier
      mails (`supplierSenderVerified`), or the mailbox sent it itself. The `From` alone proves nothing: anybody can write it. A file in the
      Drive folder was put there by one of us.
    */
    const senderCheck =
      source === "DRIVE"
        ? null
        : found.sentByMailbox ||
            supplierSenderVerified(
              found.authenticationResults ?? [],
              found.sender,
            )
          ? "VERIFIED"
          : "NOT_VERIFIED";
    const persist = async (
      input: CollectedDocumentInput,
    ): Promise<string | null> =>
      reassess
        ? this.repository.promote(reassess, input)
        : this.repository.store(input);
    /*
      NEM PÁROSODOTT, DE TÁROLJUK (acrobot 35522/35529; Balázs 12:53 UTC: a PDF a
      könyvelői csomagba kell). A számlának ítélt PDF, amit semmi nem kötött,
      `UNASSIGNED` dokumentumként megmarad, nem jelölt, emberi döntésre vár (a
      Javasolt számlák lapon). A begyűjtés sora UNMATCHED marad, tehát az
      újraolvasás még összekötheti.
        - a balazs@ postafiók IS ide tartozik (Balázs döntése, 2026-11-12, Eldöntendő szál: az (a) út): a
          számlának ítélt, nem kötött PDF ott is UNASSIGNED-ként tárolódik, mint a többi postafiókon. Eddig
          kimaradt (Balázs saját levelezése, barracuda #1827), és egy nem kötött számla (Hetzner 084001270673,
          2026-11-05) nyom nélkül elveszett: csak az ítélet-sora maradt, a fájl nem. A határ ugyanaz maradt:
          csak a SZÁMLÁNAK ÍTÉLT fájl tárolódik; a szövegű PDF számla-szó nélkül NOT_INVOICE és végleges, a
          saját számlánk, az emlékeztető, a szerződés és az ajánlat sem;
        - a száraz futás nem ír semmit;
        - egy már tárolt, még nem párosodott példány UNASSIGNED marad, de az olvasata a mai olvasóé lesz.
    */
    /*
      AZ ISMERT SZÁLLÍTÓ SZABÁLYA (PDF-javaslatok 2. útja; acrobot 57881, 57884): ha egy ember már elfogadott ilyen szállítót
      (adószám vagy név, a feladó tartományával), a PDF rendes begyűjtött dokumentum lesz, naplózva és visszavonhatóan. Csak a
      többi kötés UTÁN fut, a díjbekérőn soha, és a kiugró, új pénznemű vagy összeg nélküli PDF emberre marad
      (`decideSupplierRule`). A száraz újraértékelés csak feljegyzi.
    */
    /*
      MIÉRT MARADT EMBERRE (kártya e09190c8, acrobot 58517): ha egy szabály kulcsa illeszkedett, de nem fogadott el, az ok és a
      szabály a dokumentumra kerül, és a Javasolt számlák sora mutatja. Enélkül egy élő szabály mellett emberre maradt PDF-ről a lap
      nem mondja meg, hogy a szabály látta-e. Ha egy kulcs sem illeszkedett, nincs mit mondani: null.
    */
    let ruleRefusal: RuleRefusalRecord | null = null;
    const bySupplierRule = async (
      reading: InvoiceTextReading,
      kind: "INVOICE" | "PROFORMA",
      payee: string,
    ): Promise<InvoiceCollectionVerdict | null> => {
      if (
        !this.supplierRules ||
        !supplierRulesLive(this.environment) ||
        kind === "PROFORMA"
      )
        return null;
      const rules = await this.supplierRules.activeRules();
      if (rules.length === 0) return null;
      const senderDomainStrict = strictSenderDomain(found.sender);
      const decision = decideSupplierRule({
        rules,
        document: {
          taxNumber: reading.supplierTaxNumber,
          senderDomain: senderDomainStrict,
          text,
          gross: reading.gross ?? null,
          currency: reading.currency ?? null,
          payee,
        },
        trustedDomains: this.trustedDomains(),
        normalizeName,
        amountless: amountlessAccepted(this.environment),
      });
      /*
        A FELADÓ HITELES-E (barracuda, #2769): a `From` fejlécet a feladó írja, ezért önmagában nem bizonyít semmit (bárki írhat
        `From: valami@acropora.hu`-t). A szabály csak akkor dönt, ha a Gmail saját `Authentication-Results` fejléce `dmarc=pass`-t mond
        a `From` tartományára (`authenticationVerdict`, ugyanaz az ellenőrzés, mint a hibajegy-levelezésé: minden Gmail-fejléc, egy
        dmarc-bejegyzés, a `header.from` egyezik). Hiányzó vagy nem-Gmail fejléc, Drive-fájl: nem hitelesített, ember dönt.
        A döntés ELŐTT áll: egy illeszkedő szabály mellett is ez az ok (`NOT_AUTHENTICATED`), akármit mondana a döntés.
      */
      if (
        !senderDomainStrict ||
        !authenticationVerdict(found.authenticationResults ?? [], found.sender)
          .verified
      ) {
        if (decision.rule)
          ruleRefusal = {
            reason: "NOT_AUTHENTICATED",
            ruleId: decision.rule.id,
          };
        return null;
      }
      if (!decision.accept) {
        if (decision.rule)
          ruleRefusal = { reason: decision.reason, ruleId: decision.rule.id };
        return null;
      }
      // ugyanazzal a számmal már tárolt másik dokumentum: ember dönt (a saját, újraolvasott példány nem számít)
      if (reading.invoiceNumber) {
        const same = await this.repository.sameNumberDocuments(
          reading.invoiceNumber,
        );
        if (same.length > (reassess ? 1 : 0)) {
          ruleRefusal = { reason: "SAME_NUMBER", ruleId: decision.rule.id };
          return null;
        }
      }
      const detail = `szállítói szabály (${decision.rule.kind}): ${decision.rule.taxKey ?? decision.rule.nameKey ?? ""}`;
      if (this.dry) {
        this.dry.push({
          source,
          externalId,
          fileName: found.fileName,
          before: await this.repository.verdictOf(
            source,
            externalId,
            found.fileName,
          ),
          after: "STORED",
          detail,
        });
        counts.storedCount++;
        return "STORED";
      }
      const documentId = await persist({
        source,
        externalId,
        fileName: found.fileName,
        sender: found.sender,
        subject: found.subject,
        receivedAt: found.receivedAt,
        content: found.content,
        sha256,
        read: false,
        kind,
        importResult: null,
        textReading: reading,
        payee,
        senderCheck,
      });
      if (!documentId) return skip("DUPLICATE", "SAME_CONTENT");
      await this.supplierRules.recordAccepted({
        ruleId: decision.rule.id,
        documentId,
        grossCents: decision.grossCents,
        currency: decision.currency,
        userId: null,
        signals: {
          ruleKind: decision.rule.kind,
          senderDomain: senderDomainStrict,
          fileName: found.fileName,
        },
      });
      counts.storedCount++;
      return "STORED";
    };
    const keepUnassigned = async (
      reading: InvoiceTextReading | null,
      kind: "INVOICE" | "PROFORMA",
      payee: string,
      reason: InvoiceCollectionReason,
    ): Promise<InvoiceCollectionVerdict> => {
      /*
        A balazs@ ÁGON A NEM A CÉGRE SZÓLÓ SZÁMLA IS TÁROLÓDIK (acrobot 49566, 2026-11-13, a #2450 szűkítésének
        visszavonása): Balázs 2026-11-12 08:41 UTC-i 1-es válasza a balazs@ minden számlának látszó, nem kötött PDF-jét
        kérte, a saját számla-mellékleteit is, az adatvédelmi szempontot tudatosan felülírva; ember dönt a Javasolt
        számlák lapon. A szűkítés éles kárt okozott: a TypeSafe AI számlája (Stripe, a vevő név és e-mail, nem a cégnév)
        NOT_COMPANY lett és nyom nélkül kimaradt.
      */
      /*
        A MÁR TÁROLT, MOST SEM KÖTÖTT PÉLDÁNY a mai olvasó olvasatát kapja (kártya f7ece26b): egy javított olvasó
        (a bruttó, a szám) így a következő újraolvasásnál magától eljut a tárolt dokumentumig, kézi újraolvasás nélkül.
      */
      // egy üres olvasat (nincs mit olvasni) nem írja felül a tárolt, meglévőt
      if (reassess && !this.dry && reading)
        await this.repository.refreshUnassignedReading(
          reassess,
          reading,
          payee,
          ruleRefusal,
        );
      if (reassess || this.dry) return skip("UNMATCHED", reason);
      /*
        A BESOROLÁS TÁROLÁSKOR (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures): a Javasolt számlák lista csak olvasható számlát kap (számlaszám ÉS szállító vagy
        összeg); a rendelés-visszaigazolás, díjbekérő, jogi tájékoztató, ajánlat és az olvashatatlan a „Nem számla” kupacba kerül, tartalommal, okkal, visszaállíthatóan; a
        nyugta, aminek a számlája már tárolt, annak a melléklete.
      */
      const classification = classifySuggestion({
        fileName: found.fileName,
        subject: found.subject,
        sender: found.sender,
        kind,
        textReading: reading,
      });
      let sorted:
        | {
            reviewState: string;
            reviewReason?: string;
            mainDocumentId?: string;
          }
        | undefined;
      if (classification.kind === "NOT_INVOICE")
        sorted = {
          reviewState: "NOT_INVOICE",
          reviewReason: classification.reason,
        };
      else if (isReceiptName(found.fileName)) {
        const number = readingOf(reading).invoiceNumber;
        const owner = number
          ? await this.repository.receiptOwner(number)
          : null;
        if (owner) sorted = { reviewState: "RECEIPT", mainDocumentId: owner };
      }
      await this.repository.store({
        source,
        externalId,
        fileName: found.fileName,
        sender: found.sender,
        subject: found.subject,
        receivedAt: found.receivedAt,
        content: found.content,
        sha256,
        read: false,
        kind,
        importResult: null,
        textReading: reading,
        payee,
        unassigned: true,
        ...(sorted ? { sorted } : {}),
        reason,
        ruleRefusal,
        senderCheck,
      });
      counts.unmatchedCount++;
      return "UNMATCHED";
    };
    if (!found.content.subarray(0, 5).equals(Buffer.from("%PDF-")))
      return skip("UNREADABLE", "NOT_PDF_FILE");
    let lines: string[];
    try {
      lines = await pdfTextLines(new Uint8Array(found.content));
    } catch {
      return skip("UNREADABLE", "PDF_TEXT_FAILED");
    }
    const text = lines.join("\n");
    if (!looksLikeInvoice(text)) {
      /*
        EGY BESZKENNELT SZÁMLÁNAK NINCS SZÖVEGRÉTEGE, ezért a tartalma nem mondja
        meg, hogy számla. Ha a FÁJLNÉV vagy a TÁRGY mondja (számla-szó), és nem
        emlékeztető, szerződés vagy ajánlat, akkor sem dobjuk el: a könyvelői
        csomagból hiányozna. Szöveges PDF, amiben nincs számla-szó, marad
        NOT_INVOICE (végleges).
      */
      const named = `${found.fileName} ${found.subject ?? ""}`;
      if (
        hasNoTextLayer(lines) &&
        hasInvoiceWord(named) &&
        !reminderFileName(named) &&
        !otherDocumentFileName(named)
      )
        return keepUnassigned(
          null,
          "INVOICE",
          payeeFromText(text),
          "NO_TEXT_LAYER",
        );
      return skip("NOT_INVOICE", "NO_INVOICE_WORDS");
    }
    // a fizetési emlékeztető idézi a számlát, de nem az; a mellette álló
    // számla-melléklet külön fájlként megy tovább
    if (looksLikeReminder(lines, found.fileName))
      return skip("NOT_INVOICE", "REMINDER");
    // szerződés, ajánlat, vámnyilatkozat: nem számla, és nem lehet jelölt
    if (looksLikeOtherDocument(lines, found.fileName))
      return skip("NOT_INVOICE", "OTHER_DOCUMENT");

    const importResult = await this.reader
      .read(new Uint8Array(found.content), { allowProforma: true })
      .catch(() => null);
    let textReading: InvoiceTextReading | null = null;
    // az ismert szám állt a szövegben, de a második jel hiányzott, ezért elesett (az UNMATCHED oka)
    let numberNotCorroborated = false;
    if (!importResult) {
      const hints = { fileName: found.fileName, subject: found.subject };
      const supplier = readInvoiceText(lines, hints).supplierTaxNumber;
      const navNumbers = supplier
        ? await this.repository.navNumbers(
            supplier.replace(/^HU/, "").replace(/\D/g, "").slice(0, 8),
          )
        : [];
      textReading = readInvoiceText(lines, {
        ...hints,
        navNumbers: () => navNumbers,
      });
      if (textReading.numberFrom !== "NAV") {
        if (isOwnInvoiceText(text, await this.ownAccounts()))
          return skip("OWN_INVOICE", "OWN_ACCOUNT_IN_TEXT");
        // a szállító adószáma nélkül is ismert szám (acrobot 26885, Tisza 97):
        // a saját-számla próba UTÁN, hogy egy kimenő számlánk ne legyen bejövő
        textReading = withKnownNumber(
          textReading,
          lines,
          await this.knownNumbers(),
          hints,
        );
      }
      /*
        A SZÁM EGYEDÜL NEM KÖT (kártya 285d8ffc, barracuda 35534): az ismert szám
        nyilvános, ezért a NAV-számmal kötött olvasathoz egy második jel is kell a
        számlasorból (az összeg, a szállító neve a szövegben, vagy a feladó
        tartománya). Ha nincs, a szám elesik: a fájl nem köt, de a többi út (banki
        hivatkozás, kártyás fizetés) még próbálkozhat, végül emberre vár.
      */
      if (
        textReading.numberFrom === "NAV" &&
        textReading.invoiceNumber &&
        textReading.supplierTaxNumber
      ) {
        const facts = await this.repository.knownInvoiceFacts(
          textReading.invoiceNumber,
          textReading.supplierTaxNumber
            .replace(/^HU/, "")
            .replace(/\D/g, "")
            .slice(0, 8),
        );
        if (!corroboratedBy(lines, facts, found.sender, { normalizeName })) {
          numberNotCorroborated = true;
          textReading = {
            ...textReading,
            invoiceNumber: null,
            numberFrom: null,
          };
        }
      }
      if (textReading.numberFrom !== "NAV") {
        const reference = bankReference(
          lines,
          textReading,
          hints,
          await this.repository.debitNarratives(),
        );
        if (!reference) {
          // a NAV nélküli előfizetés: a kártyás fizetés összege és partnere
          const payment = cardPaymentMatch(
            lines,
            await this.repository.cardDebits(),
            distinctiveWord,
            // a számla keltét az általános olvasó nem nyeri ki: a levél érkezése
            (found.receivedAt ?? new Date()).toISOString().slice(0, 10),
          );
          if (!payment) {
            /*
              A JEV JAVASLATA (levél-válogatás terv, 4. szelet; acrobot 25803):
              ami számlának látszik, de sem illesztő, sem NAV-szám, sem banki
              hivatkozás, sem kártyás fizetés nem köti, azt a Jev besorolja. A
              „bejövő számla” a küszöb felett SUGGESTED-ként tárolódik: NEM
              jelölt, ember hagyja jóvá. Minden más UNMATCHED marad, mint eddig.

              A SZÁRAZ ÚJRAÉRTÉKELÉS NEM HÍV (nautilus kikötése): a hívás
              DecisionRun-t ír, a száraz út pedig semmit nem írhat. Ott a fájl
              UNMATCHED-ként látszik.
            */
            // az ismert szállító szabálya a Jev előtt: ha egy ember már elfogadta ezt a szállítót, a besorolás sem kell
            const ruled = await bySupplierRule(
              withSellerName(withLabelledTotal(textReading, lines), lines),
              looksLikeProforma(text) ? "PROFORMA" : "INVOICE",
              payeeFromText(text),
            );
            if (ruled) return ruled;
            const suggestion = this.dry
              ? null
              : await this.suggestionFor(source, externalId, lines, found);
            if (!suggestion)
              return keepUnassigned(
                withSellerName(withLabelledTotal(textReading, lines), lines),
                looksLikeProforma(text) ? "PROFORMA" : "INVOICE",
                payeeFromText(text),
                numberNotCorroborated
                  ? "NUMBER_NOT_CORROBORATED"
                  : textReading.invoiceNumber
                    ? "NUMBER_NOT_KNOWN"
                    : "NO_NUMBER_READ",
              );
            // egy közben meghozott emberi döntés nem íródik felül (promote: null)
            if (
              !(await persist({
                source,
                externalId,
                fileName: found.fileName,
                sender: found.sender,
                subject: found.subject,
                receivedAt: found.receivedAt,
                content: found.content,
                sha256,
                read: false,
                kind: looksLikeProforma(text) ? "PROFORMA" : "INVOICE",
                importResult: null,
                textReading: withSellerName(
                  withLabelledTotal(textReading, lines),
                  lines,
                ),
                payee: payeeFromText(text),
                suggestion,
                ruleRefusal,
                senderCheck,
              }))
            )
              return skip("DUPLICATE", "SAME_CONTENT");
            counts.suggestedCount++;
            return "SUGGESTED";
          }
          textReading = {
            ...textReading,
            ...(textReading.invoiceNumber
              ? {}
              : {
                  invoiceNumber: found.fileName.replace(/\.[^.]+$/, ""),
                  numberFrom: "FILE_NAME" as const,
                }),
            cardPayment: payment,
          };
        } else textReading = withBankReference(textReading, lines, reference);
      }
      // a bruttó és a pénznem a címkés végösszegből, ha más nem adja (37b8643d)
      textReading = withSellerName(
        withLabelledTotal(textReading, lines),
        lines,
      );
    }
    const proforma = importResult
      ? importResult.documentKind === "PROFORMA"
      : looksLikeProforma(text);
    const document: CollectedDocumentInput = {
      source,
      externalId,
      fileName: found.fileName,
      sender: found.sender,
      subject: found.subject,
      receivedAt: found.receivedAt,
      content: found.content,
      sha256,
      read: importResult !== null,
      kind: proforma ? "PROFORMA" : "INVOICE",
      importResult,
      textReading,
      payee: payeeFromText(text),
      senderCheck,
    };
    if (senderCheck === "NOT_VERIFIED") {
      // it would tie, so it is an invoice: always on the list of the suggested ones, never sorted away by its name
      if (reassess || this.dry) {
        if (reassess && !this.dry)
          await this.repository.holdForSender(reassess, document);
        return skip("UNMATCHED", "SENDER_NOT_VERIFIED");
      }
      await this.repository.store({
        ...document,
        unassigned: true,
        reason: "SENDER_NOT_VERIFIED",
      });
      counts.unmatchedCount++;
      return "UNMATCHED";
    }
    if (this.dry) {
      const number = importResult?.invoiceNumber ?? textReading?.invoiceNumber;
      const sameNumber = number
        ? (await this.repository.sameNumberDocuments(number)).map(
            (d) => `${d.fileName} (${d.origin})`,
          )
        : [];
      this.dry.push({
        source,
        externalId,
        fileName: found.fileName,
        before: await this.repository.verdictOf(
          source,
          externalId,
          found.fileName,
        ),
        after: "STORED",
        ...(sameNumber.length ? { sameNumber } : {}),
        detail: textReading?.cardPayment
          ? `kártyás fizetés: ${textReading.cardPayment.amount} ${textReading.cardPayment.currency}, ${textReading.cardPayment.partner}`
          : (textReading?.bankReference ??
            importResult?.invoiceNumber ??
            textReading?.invoiceNumber ??
            undefined),
      });
      counts.storedCount++;
      return "STORED";
    }
    if (!(await persist(document))) return skip("DUPLICATE", "SAME_CONTENT");
    counts.storedCount++;
    return "STORED";
  }
}
