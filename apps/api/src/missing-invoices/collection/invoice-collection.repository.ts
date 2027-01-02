import { ConflictException, Injectable } from "@nestjs/common";
import { Prisma, prisma, type SyncRunTrigger } from "@acropora/database";

import { postedPurchaseForArrival } from "../../billing/purchase-incoming.js";
import { originalAmountOf } from "../otp-statement.parser.js";
import {
  INVOICE_COLLECTION_RULES_VERSION,
  type InvoiceCollectionSource,
  unmatchedRetryDue,
} from "./invoice-collection.config.js";
import type { SupplierRuleRefusalCode } from "@acropora/types";

import type { KnownInvoiceFacts } from "./invoice-corroboration.js";
import type { CardDebit, KnownInvoiceNumber } from "./invoice-text.js";

const ACTIVE_KEY = "ACTIVE";
/**
 * Egy futás, ami ennyi ideje nem frissült, elakadt: a következő átveszi.
 *
 * A FUTÁS PERCENKÉNT FRISSÍTI MAGÁT (`touchRun`, a szolgáltatás szívverése),
 * ezért ez nem a futás HOSSZÁNAK, hanem a CSENDJÉNEK a korlátja. Mérve
 * 2026-10-06: a 09:35:25 UTC-s futást két API-újraindítás ölte meg, és mert a
 * sort futás közben semmi nem frissítette, a régi 2 órás korlát az INDULÁSTÓL
 * számolt; addig minden óránkénti futás kimaradt (acrobot 26830). Tíz perc
 * csend tíz kimaradt szívverés: egy élő futás ennyit nem hallgat.
 */
export const STALE_RUN_AFTER_MS = 10 * 60 * 1000;

export type InvoiceCollectionVerdict =
  | "STORED"
  | "NOT_INVOICE"
  | "UNMATCHED"
  | "OWN_INVOICE"
  | "DUPLICATE"
  | "TOO_LARGE"
  | "UNREADABLE"
  /**
   * A Jev bejövő számlának látta (levél-válogatás, 4. szelet): a dokumentum
   * tárolva, de jóváhagyásra vár, és addig nem jelölt. Végleges ítélet: a
   * következő futás nem olvassa újra (a döntés emberé).
   */
  | "SUGGESTED";

export interface InvoiceCollectionCounts {
  filesSeen: number;
  storedCount: number;
  notInvoiceCount: number;
  /** Számlának látszik, de sem illesztő, sem NAV-sor nem ismeri: nem tárolódik. */
  unmatchedCount: number;
  /** A saját kimenő számlánk másolata (a bankszámlánk áll benne): nem tárolódik. */
  ownInvoiceCount: number;
  /** A Jev bejövő számlának látta: jóváhagyásra vár (nem jelölt). */
  suggestedCount: number;
  duplicateCount: number;
  failedCount: number;
}

export interface CollectedDocumentInput {
  source: InvoiceCollectionSource;
  externalId: string;
  fileName: string;
  sender: string | null;
  subject: string | null;
  receivedAt: Date | null;
  content: Buffer;
  sha256: string;
  read: boolean;
  kind: "INVOICE" | "PROFORMA" | null;
  importResult: unknown;
  textReading: unknown;
  payee: string;
  /**
   * A JEV JAVASLATA (4. szelet): ha áll, a dokumentum SUGGESTED állapotban
   * tárolódik (nem jelölt), és a begyűjtés sora is SUGGESTED.
   */
  suggestion?: { confidence: number; decisionRunId: string };
  /**
   * NEM PÁROSODOTT, DE TÁROLJUK (acrobot 35522, 35522/35529, Balázs 12:53 UTC: a
   * PDF a könyvelői csomagba kell): a számlának ítélt levél-PDF, amit semmi nem
   * kötött. `reviewState = UNASSIGNED`: nem jelölt, a tartalma megmarad, emberi
   * döntésre vár. A begyűjtés sora UNMATCHED marad (a dokumentumra mutat), tehát
   * az újraolvasás később még összekötheti.
   */
  unassigned?: boolean;
  /**
   * A BESOROLÁS TÁROLÁSKOR (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures; `suggestion-classify.ts`): ami nem olvasható számla, a „Nem számla” kupacba kerül
   * (`reviewState = NOT_INVOICE`, oka a `reviewReason`), a számlájához kötött nyugta a főlap melléklete (`RECEIPT`, `mainDocumentId`). A tartalom mindkét esetben megmarad.
   * Hiányában a `unassigned` a megszokott `UNASSIGNED` állapotot adja.
   */
  sorted?: {
    reviewState: string;
    reviewReason?: string;
    mainDocumentId?: string;
  };
  /** Az UNMATCHED sor oka (`INVOICE_COLLECTION_REASONS`), a `unassigned` tároláskor a sorra kerül. */
  reason?: string;
  /** A szállítói szabály, ami illeszkedett, de emberre hagyta (kártya e09190c8); a dokumentumra kerül. */
  ruleRefusal?: RuleRefusalRecord | null;
  /**
   * Is the mail's sender vouched for? A file of a sender nobody vouches for is not put with a purchase here: that is a person's decision
   * too (`accept`). Null: no mail (Drive).
   */
  senderCheck: "VERIFIED" | "NOT_VERIFIED" | null;
}

/** Miért nem fogadta el egy illeszkedő szállítói szabály, és melyik szabály volt az. */
export interface RuleRefusalRecord {
  reason: SupplierRuleRefusalCode;
  ruleId: string;
}

const ruleRefusalData = (refusal: RuleRefusalRecord | null | undefined) => ({
  ruleRefusal: refusal?.reason ?? null,
  ruleRefusalRuleId: refusal?.ruleId ?? null,
});

/** A dokumentum állapota, amíg a gyűjtő egy ember döntésére hagyja (`IncomingSupplierDocument.reviewState`). */
export const UNASSIGNED = "UNASSIGNED";

/** A stored copy of a collected file's bytes, as the duplicate check weighs it. */
export interface ContentCopy {
  id: string;
  reviewState: string | null;
  status: string;
  kind: string | null;
  origin: string;
}

/**
 * A SZÁMLA-BEGYŰJTÉS ADATBÁZIS-OLDALA.
 *
 * A dokumentum a postafiókkal közös táblába kerül, de SAJÁT kulcs-névtérben:
 * a `gmailMessageId` itt `collect:<forrás>:<azonosító>`. A tábla egyedi kulcsa
 * `(gmailMessageId, fileName)`, és az info@ fiókot a Várható beérkezések
 * figyelője is olvassa: ha a begyűjtő a levél saját azonosítójával érne oda
 * előbb, a figyelő beszúrása elhasalna, és a bevételezésből kimaradna a
 * számla. Várható beérkezést a begyűjtött dokumentum SOHA nem kap.
 */
/** A feed alapszámla-fajtái: normál, előleg- és végszámla (nem sztornó, jóváíró, helyesbítő, díjbekérő). */
const FEED_BASE_KINDS = ["SZ", "ES", "VS"] as const;

@Injectable()
export class InvoiceCollectionRepository {
  private readonly database = prisma;

  /**
   * A forrás már látott levelei vagy Drive-fájljai. Levélnél a fájlnevek csak a
   * letöltés után ismertek, ezért a levél egészben számít látottnak: amit
   * egyszer végigolvastunk, azt a következő futás nem tölti le újra.
   *
   * KIVÉVE, HA VAN UNMATCHED TÉTELE (Balázs éles próbája, 2026-10-01). Az
   * UNMATCHED nem végleges: a számla gyakran a fizetés ELŐTT érkezik, a
   * kivonat havonta töltődik be, tehát a begyűjtéskor a közlemény még nincs
   * meg; egy javított párosító szabály is csak így ér el egy korábbi levelet.
   * Az ilyen levél újra jön, de csak ha `retryUnmatched` (lásd
   * `unmatchedRetryDue`); a többi ítélet (STORED, NOT_INVOICE, DUPLICATE,
   * TOO_LARGE, UNREADABLE) végleges marad. A begyűjtés ablaka (a napok száma)
   * határolja, mennyi jön újra.
   */
  async seen(
    source: InvoiceCollectionSource,
    externalIds: readonly string[],
    retryUnmatched: boolean,
    /**
     * Also read again a file dropped as the SAME CONTENT with no document of its own (task os-begyujtes-ujrafeldolgozas): the duplicate
     * rule changed in #3386, and a silent mailbox copy no longer drops it. Only when the rules version changed (`rulesChanged`).
     */
    retrySameContent = false,
  ): Promise<Set<string>> {
    if (externalIds.length === 0) return new Set();
    const rows = await this.database.invoiceCollectionItem.findMany({
      where: { source, externalId: { in: [...externalIds] } },
      select: {
        externalId: true,
        verdict: true,
        reason: true,
        documentId: true,
      },
    });
    const retry = new Set(
      rows
        .filter(
          (row) =>
            (retryUnmatched && row.verdict === "UNMATCHED") ||
            (retrySameContent &&
              row.verdict === "DUPLICATE" &&
              row.reason === "SAME_CONTENT" &&
              row.documentId === null),
        )
        .map((row) => row.externalId),
    );
    return new Set(
      rows.map((row) => row.externalId).filter((id) => !retry.has(id)),
    );
  }

  /**
   * Kell-e most újraolvasni az UNMATCHED leveleket (acrobot 25605: óránként
   * mind a ~90-et letöltötte újra, és ez is a Gmail kvótáját ette). Egy
   * UNMATCHED ítélet csak két dologtól változhat: új banki terheléstől (a
   * közlemény köti a külföldi számlát), új ISMERT SZÁMTÓL (NAV-sor vagy a
   * Számlázz.hu feed sora: a szállító száma így válik ismertté; acrobot
   * 26752, U26/03861-SZ) vagy javított szabálytól. Ezért: naponta egyszer, és
   * ha az utolsó TELJES futás óta új terhelés, NAV-sor vagy feed-sor jött.
   */
  /**
   * Did the rules version change since the last complete run (task os-begyujtes-ujrafeldolgozas)? Then the files a rule may now judge
   * otherwise are read again once: the unmatched ones (as `unmatchedRetryDue` does) and the same-content drops with no document. No run
   * yet: false (everything is new then anyway).
   */
  async rulesChanged(): Promise<boolean> {
    const last = await this.database.invoiceCollectionRun.findFirst({
      where: { status: "APPLIED", errorCode: null },
      orderBy: { startedAt: "desc" },
      select: { rulesVersion: true },
    });
    return (
      last !== null && last.rulesVersion !== INVOICE_COLLECTION_RULES_VERSION
    );
  }

  async unmatchedRetryDue(now: Date): Promise<boolean> {
    const last = await this.database.invoiceCollectionRun.findFirst({
      where: { status: "APPLIED", errorCode: null },
      orderBy: { startedAt: "desc" },
      select: { startedAt: true, rulesVersion: true },
    });
    const since = last ? { gt: last.startedAt } : null;
    const newEvidence = since
      ? (
          await Promise.all([
            this.database.bankTransaction.count({
              where: {
                direction: "DEBIT",
                createdAt: since,
                duplicateMarkedAt: null,
              },
            }),
            this.database.navIncomingInvoice.count({
              where: { createdAt: since },
            }),
            this.database.incomingBillingDocument.count({
              where: { createdAt: since },
            }),
          ])
        ).reduce((sum, count) => sum + count, 0)
      : 0;
    return unmatchedRetryDue(
      last?.startedAt ?? null,
      newEvidence,
      now,
      last?.rulesVersion ?? null,
    );
  }

  /**
   * A szállító NAV-ban ismert számlaszámai, az adószám-törzs szerint. Az
   * általános olvasó ezek közül keresi, melyik áll a PDF szövegében.
   */
  async navNumbers(supplierTaxBase: string): Promise<string[]> {
    if (!/^\d{8}$/.test(supplierTaxBase)) return [];
    const [nav, feed, purchases] = await Promise.all([
      this.database.navIncomingInvoice.findMany({
        // csak az alapszámla, mint a párosítóban: a jóváíró PDF-je külön döntés
        where: {
          supplierTaxNumber: { startsWith: supplierTaxBase },
          invoiceOperation: "CREATE",
        },
        select: { navInvoiceNumber: true },
      }),
      /*
        A SZÁMLÁZZ.HU FEED SZÁMAI IS ISMERTEK (acrobot 26752: a Tisza 97
        U26/03861-SZ számlája a feedben bent volt, a NAV-sorok között még
        nem, és a PDF-je ezért UNMATCHED maradt). A feed is a NAV-ba jelentett
        számla; itt is csak az alapszámla (normál, előleg, vég), nem a sztornó,
        a jóváíró, a helyesbítő és a díjbekérő.
      */
      this.database.incomingBillingDocument.findMany({
        where: {
          supplierTaxNumber: { startsWith: supplierTaxBase },
          kindCode: { in: [...FEED_BASE_KINDS] },
        },
        select: { documentNumber: true },
      }),
      /*
        A RÖGZÍTETT BESZERZÉSI SZÁMLA SZÁMA IS ISMERT (kártya 83f31a95): egy csak
        beszerzésből ismert számla levélben érkező példánya különben el sem
        tárolódna, és nem tudna a beszerzéshez kötődni.
      */
      this.database.purchaseInvoice.findMany({
        where: {
          status: { in: ["POSTED", "DRAFT"] },
          supplier: { taxNumber: { startsWith: supplierTaxBase } },
        },
        select: { supplierInvoiceNumber: true },
      }),
    ]);
    return [
      ...new Set([
        ...nav.map((row) => row.navInvoiceNumber),
        ...feed.map((row) => row.documentNumber),
        ...purchases.map((row) => row.supplierInvoiceNumber),
      ]),
    ];
  }

  /**
   * AZ ÖSSZES ISMERT BEJÖVŐ SZÁM, a szállító adószámával (acrobot 26885): ha a
   * PDF szövegéből nem jön szállítói adószám, a `knownNumberInText` ezek közül
   * keresi, melyik áll benne. Ugyanaz a két forrás és ugyanaz a fajta-szűrés,
   * mint a `navNumbers`-nél, csak szállító nélkül.
   */
  async knownNumbers(): Promise<KnownInvoiceNumber[]> {
    const [nav, feed, purchases] = await Promise.all([
      this.database.navIncomingInvoice.findMany({
        where: { invoiceOperation: "CREATE" },
        select: { navInvoiceNumber: true, supplierTaxNumber: true },
      }),
      this.database.incomingBillingDocument.findMany({
        where: {
          kindCode: { in: [...FEED_BASE_KINDS] },
          supplierTaxNumber: { not: null },
        },
        select: { documentNumber: true, supplierTaxNumber: true },
      }),
      // a rögzített beszerzések is (kártya 83f31a95), a beszállító adószámával
      this.database.purchaseInvoice.findMany({
        where: {
          status: { in: ["POSTED", "DRAFT"] },
          supplier: { taxNumber: { not: null } },
        },
        select: {
          supplierInvoiceNumber: true,
          supplier: { select: { taxNumber: true } },
        },
      }),
    ]);
    return [
      ...nav.map((row) => ({
        number: row.navInvoiceNumber,
        supplierTaxNumber: row.supplierTaxNumber,
      })),
      ...feed.map((row) => ({
        number: row.documentNumber,
        supplierTaxNumber: row.supplierTaxNumber!,
      })),
      ...purchases.map((row) => ({
        number: row.supplierInvoiceNumber,
        supplierTaxNumber: row.supplier.taxNumber!,
      })),
    ];
  }

  /**
   * AZ ISMERT SZÁMLA JELEI A KÖTÉS MÁSODIK JELÉHEZ (kártya 285d8ffc): a bruttó
   * összege (centben) és a szállító neve, abból a három forrásból, amelyből az
   * ismert szám jött. A számot ugyanúgy, szóról szóra keressük, ahogy az ismert
   * számok listájában áll.
   */
  async knownInvoiceFacts(
    number: string,
    supplierTaxBase: string,
  ): Promise<KnownInvoiceFacts> {
    if (!/^\d{8}$/.test(supplierTaxBase))
      return { grossCents: [], supplierNames: [] };
    const [nav, feed, purchases] = await Promise.all([
      this.database.navIncomingInvoice.findMany({
        where: {
          navInvoiceNumber: number,
          supplierTaxNumber: { startsWith: supplierTaxBase },
          invoiceOperation: "CREATE",
        },
        select: {
          supplierName: true,
          invoiceNetAmount: true,
          invoiceVatAmount: true,
        },
      }),
      this.database.incomingBillingDocument.findMany({
        where: {
          documentNumber: number,
          supplierTaxNumber: { startsWith: supplierTaxBase },
          kindCode: { in: [...FEED_BASE_KINDS] },
        },
        select: { supplierName: true, grossAmount: true },
      }),
      this.database.purchaseInvoice.findMany({
        where: {
          status: { in: ["POSTED", "DRAFT"] },
          supplierInvoiceNumber: number,
          supplier: { taxNumber: { startsWith: supplierTaxBase } },
        },
        select: { supplier: { select: { name: true } } },
      }),
    ]);
    const cents = (value: Prisma.Decimal | null) =>
      value === null ? [] : [Math.round(Number(value) * 100)];
    return {
      grossCents: [
        ...nav.flatMap((row) =>
          row.invoiceNetAmount !== null && row.invoiceVatAmount !== null
            ? cents(row.invoiceNetAmount.plus(row.invoiceVatAmount))
            : [],
        ),
        ...feed.flatMap((row) => cents(row.grossAmount)),
      ],
      supplierNames: [
        ...nav.map((row) => row.supplierName),
        ...feed.map((row) => row.supplierName),
        ...purchases.map((row) => row.supplier.name),
      ].filter(Boolean),
    };
  }

  /** A saját bankszámláink számjegyei; egy PDF-ben ezek a kiállító jelei. */
  async ownAccounts(): Promise<string[]> {
    const rows = await this.database.bankAccount.findMany({
      select: { accountNumber: true },
    });
    return rows
      .map((row) => row.accountNumber.replace(/\D/g, ""))
      .filter((digits) => digits.length >= 16);
  }

  /**
   * A terhelések közleményei: a NAV-ban nem szereplő (külföldi) számlát ez
   * köti a fizetéshez. Csak terhelés: a jóváírások közleményében a SAJÁT kimenő
   * számláink száma áll, és azok másolatát nem tároljuk.
   */
  async debitNarratives(): Promise<string[]> {
    const rows = await this.database.bankTransaction.findMany({
      // a duplikátumnak jelölt sor nem köt számlát (task bank-dupla-import)
      where: { direction: "DEBIT", duplicateMarkedAt: null },
      select: { narrative: true },
    });
    return rows.map((row) => row.narrative);
  }

  /**
   * A kártyás terhelések: a NAV nélküli (külföldi) előfizetés számláját ez köti
   * a fizetéshez, ha a közlemény nem nevezi meg (`cardPaymentMatch`).
   */
  async cardDebits(): Promise<CardDebit[]> {
    const rows = await this.database.bankTransaction.findMany({
      where: {
        direction: "DEBIT",
        duplicateMarkedAt: null,
        transactionType: { contains: "KÁRTY", mode: "insensitive" },
        counterpartyName: { not: null },
      },
      select: {
        id: true,
        bookingDate: true,
        amount: true,
        currency: true,
        counterpartyName: true,
        narrative: true,
      },
    });
    return rows.map((row) => {
      const original = originalAmountOf(row.narrative);
      return {
        id: row.id,
        bookingDate: row.bookingDate.toISOString().slice(0, 10),
        counterpartyName: row.counterpartyName!,
        amount: row.amount.toString(),
        currency: row.currency,
        original: original
          ? {
              amount: original.amount.toString(),
              currency: original.currency,
            }
          : null,
      };
    });
  }

  /** Egy fájl eddigi ítélete (a száraz újraértékelés ehhez méri a változást). */
  async verdictOf(
    source: InvoiceCollectionSource,
    externalId: string,
    fileName: string,
  ): Promise<string | null> {
    const row = await this.database.invoiceCollectionItem.findUnique({
      where: { source_externalId_fileName: { source, externalId, fileName } },
      select: { verdict: true },
    });
    return row?.verdict ?? null;
  }

  /**
   * A már tárolt dokumentumok ugyanezzel a számlaszámmal, bármilyen úton
   * érkeztek (az illesztő vagy a szövegolvasó száma). A száraz újraértékelés
   * jelzi őket; azonos tartalmú itt nem lehet, mert az már DUPLICATE.
   */
  async sameNumberDocuments(
    invoiceNumber: string,
  ): Promise<{ fileName: string; origin: string }[]> {
    const numbers = [
      ...new Set([invoiceNumber, invoiceNumber.replace(/\s/g, "")]),
    ];
    return this.database.incomingSupplierDocument.findMany({
      where: {
        OR: numbers.flatMap((n) => [
          { importResult: { path: ["invoiceNumber"], equals: n } },
          { textReading: { path: ["invoiceNumber"], equals: n } },
        ]),
      },
      select: { fileName: true, origin: true },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * Egy fájl ítélete. Egy újraolvasott levélben (lásd `seen`) a már TÁROLT
   * társ-melléklet DUPLICATE-nek olvasódik (a tartalma megvan); a STORED sort
   * ez nem írja felül, mert az a tárolt dokumentumra mutat.
   */
  async record(
    source: InvoiceCollectionSource,
    externalId: string,
    fileName: string,
    verdict: Exclude<InvoiceCollectionVerdict, "STORED" | "SUGGESTED">,
    sha256: string | null,
    reason: string | null = null,
  ): Promise<void> {
    const key = { source, externalId, fileName };
    const existing = await this.database.invoiceCollectionItem.findUnique({
      where: { source_externalId_fileName: key },
      select: { verdict: true },
    });
    // a tárolt és a javasolt sor egy dokumentumra mutat: egy újraolvasott
    // levél DUPLICATE-ítélete ezt nem írhatja felül
    if (existing?.verdict === "STORED" || existing?.verdict === "SUGGESTED")
      return;
    await this.database.invoiceCollectionItem.upsert({
      where: {
        source_externalId_fileName: { source, externalId, fileName },
      },
      create: { source, externalId, fileName, verdict, sha256, reason },
      update: { verdict, sha256, reason },
    });
  }

  /**
   * A NYUGTA FŐSZÁMLÁJA (tároláskor): a már tárolt, nem nyugta nevű dokumentum, aminek ugyanez a számlaszáma (pontos egyezés; az egyszeri átsorolás a betű- és
   * elválasztó-független egyezést is méri). Csak lista-sor vagy rendes tárolt dokumentum (nem a kupac, nem nyugta, nem másolat).
   */
  async receiptOwner(invoiceNumber: string): Promise<string | null> {
    const row = await this.database.incomingSupplierDocument.findFirst({
      where: {
        textReading: { path: ["invoiceNumber"], equals: invoiceNumber },
        OR: [
          { reviewState: null },
          { reviewState: { in: [UNASSIGNED, "SUGGESTED"] } },
        ],
        NOT: { fileName: { contains: "receipt", mode: "insensitive" } },
      },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /** A dokumentum és a látott-sor EGY tranzakcióban: félig tárolt fájl nincs. */
  async store(input: CollectedDocumentInput): Promise<string> {
    return this.database.$transaction(async (transaction) => {
      // the same invoice recorded as a purchase: this copy is its document
      const purchaseInvoiceId =
        input.senderCheck === "NOT_VERIFIED"
          ? null
          : await postedPurchaseForArrival(transaction, {
              importResult: input.importResult,
              textReading: input.textReading,
              kind: input.kind,
            });
      const document = await transaction.incomingSupplierDocument.create({
        data: {
          purchaseInvoiceId,
          gmailMessageId: `collect:${input.source}:${input.externalId}`,
          fileName: input.fileName,
          sender: input.sender,
          subject: input.subject,
          receivedAt: input.receivedAt,
          sizeBytes: input.content.length,
          sha256: input.sha256,
          content: new Uint8Array(input.content),
          status: input.read ? "READ" : "FAILED",
          kind: input.kind,
          importResult:
            input.importResult === null
              ? Prisma.DbNull
              : (input.importResult as Prisma.InputJsonValue),
          textReading:
            input.textReading === null
              ? Prisma.DbNull
              : (input.textReading as Prisma.InputJsonValue),
          payeeCheck: input.payee,
          senderCheck: input.senderCheck,
          origin:
            input.source === "DRIVE" ? "COLLECTED_DRIVE" : "COLLECTED_MAIL",
          ...ruleRefusalData(input.ruleRefusal),
          ...(input.suggestion
            ? {
                reviewState: "SUGGESTED",
                suggestionConfidence: input.suggestion.confidence,
                suggestionDecisionRunId: input.suggestion.decisionRunId,
              }
            : input.unassigned
              ? input.sorted
                ? {
                    reviewState: input.sorted.reviewState,
                    reviewReason: input.sorted.reviewReason ?? null,
                    mainDocumentId: input.sorted.mainDocumentId ?? null,
                  }
                : { reviewState: UNASSIGNED }
              : {}),
        },
        select: { id: true },
      });
      // a nem párosodott, de tárolt fájl sora UNMATCHED marad: az újraolvasás még köthet
      const verdict = input.suggestion
        ? "SUGGESTED"
        : input.unassigned
          ? "UNMATCHED"
          : "STORED";
      // a javaslatként megmutatott futás SHOWN: a mérleg ebből tudja, mit látott
      // ember (a besoroló HIDDEN-ként írta, nautilus #1356)
      if (input.suggestion)
        await transaction.decisionRun.updateMany({
          where: { id: input.suggestion.decisionRunId },
          data: { exposure: "SHOWN" },
        });
      // UPSERT: egy korábban UNMATCHED fájl újraolvasva ugyanazt a kulcsot kapja
      // (forrás, azonosító, fájlnév); a sora most STORED (vagy a Jev javaslatánál
      // SUGGESTED) lesz, a dokumentumra mutat.
      await transaction.invoiceCollectionItem.upsert({
        where: {
          source_externalId_fileName: {
            source: input.source,
            externalId: input.externalId,
            fileName: input.fileName,
          },
        },
        create: {
          source: input.source,
          externalId: input.externalId,
          fileName: input.fileName,
          verdict,
          sha256: input.sha256,
          documentId: document.id,
          reason: verdict === "UNMATCHED" ? (input.reason ?? null) : null,
        },
        update: {
          verdict,
          sha256: input.sha256,
          documentId: document.id,
          reason: verdict === "UNMATCHED" ? (input.reason ?? null) : null,
        },
      });
      return document.id;
    });
  }

  /**
   * A tárolt dokumentum ezzel a tartalommal, ha van: a gyűjtő ebből tudja, hogy
   * egy DUPLICATE (tárolt, döntött) vagy egy még nem párosodott (`UNASSIGNED`)
   * fájlt lát újra.
   */
  /**
   * EVERY stored copy of the same bytes, the oldest first, with what decides whether it is a candidate (`queryExclusion` in
   * missing-invoices.repository.ts): the collector's duplicate check weighs each (`sameContentVerdict`), not only the first.
   */
  async documentsByContent(sha256: string): Promise<ContentCopy[]> {
    return this.database.incomingSupplierDocument.findMany({
      where: { sha256 },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        reviewState: true,
        status: true,
        kind: true,
        origin: true,
      },
    });
  }

  /**
   * A MÉG NEM PÁROSODOTT DOKUMENTUM OLVASATA, FRISSEN (újraolvasás, kártya f7ece26b): amit az újraolvasás most sem
   * köt, az `UNASSIGNED` marad, de a tárolt olvasata a MAI olvasóé lesz. Enélkül egy javított olvasó (a Hetzner
   * „Total” sora, #2486) a már tárolt példányon soha nem hatna: a bruttó üres maradna, és a párosító nem vethetné
   * össze a terheléssel. FELTÉTELES ÍRÁS, mint az előléptetés: csak `UNASSIGNED` dokumentumon hat, egy közben
   * meghozott emberi döntést nem ír felül.
   */
  async refreshUnassignedReading(
    id: string,
    textReading: object,
    payee: string,
    ruleRefusal: RuleRefusalRecord | null = null,
  ): Promise<void> {
    await this.database.$transaction([
      // a szabály-ok is a mai: egy azóta felvett szabály, vagy egy azóta emelt plafon a mai okot adja
      this.database.incomingSupplierDocument.updateMany({
        where: { id, reviewState: UNASSIGNED },
        data: {
          textReading: textReading as Prisma.InputJsonValue,
          ...ruleRefusalData(ruleRefusal),
        },
      }),
      // A KÉZI VEVŐ-JELÖLÉST NEM ÍRJA FELÜL (barracuda, #2489): a `payeeCheck`-be a Hiányzó számlák lapja is ír
      // (`markPayee`, jelölővel és idővel); a mai olvasás csak ott állítja, ahol ember nem jelölt
      this.database.incomingSupplierDocument.updateMany({
        where: { id, reviewState: UNASSIGNED, payeeMarkedAt: null },
        data: { payeeCheck: payee },
      }),
    ]);
  }

  /**
   * A MÉG NEM PÁROSODOTT DOKUMENTUM ELŐLÉPTETÉSE (újraolvasás): amit az első
   * olvasás nem tudott kötni, az most köthető (új feed-sor, NAV-sor, terhelés,
   * javított szabály). A dokumentum rendes begyűjtött dokumentum lesz (vagy a Jev
   * javaslata), a begyűjtés sora a dokumentumra mutató STORED (SUGGESTED).
   * FELTÉTELES ÍRÁS: csak `UNASSIGNED` dokumentumon hat, tehát egy közben meghozott
   * emberi döntést nem ír felül. `null`: közben döntöttek róla.
   */
  async promote(
    id: string,
    input: CollectedDocumentInput,
  ): Promise<string | null> {
    return this.database.$transaction(async (transaction) => {
      // undefined leaves the column as it is: an unverified mail neither ties the document to a purchase nor takes it off one
      const purchaseInvoiceId =
        input.senderCheck === "NOT_VERIFIED"
          ? undefined
          : await postedPurchaseForArrival(transaction, {
              importResult: input.importResult,
              textReading: input.textReading,
              kind: input.kind,
            });
      const { count } = await transaction.incomingSupplierDocument.updateMany({
        where: { id, reviewState: UNASSIGNED },
        data: {
          purchaseInvoiceId,
          status: input.read ? "READ" : "FAILED",
          kind: input.kind,
          importResult:
            input.importResult === null
              ? Prisma.DbNull
              : (input.importResult as Prisma.InputJsonValue),
          textReading:
            input.textReading === null
              ? Prisma.DbNull
              : (input.textReading as Prisma.InputJsonValue),
          payeeCheck: input.payee,
          ...ruleRefusalData(input.ruleRefusal),
          reviewState: input.suggestion ? "SUGGESTED" : null,
          suggestionConfidence: input.suggestion?.confidence ?? null,
          suggestionDecisionRunId: input.suggestion?.decisionRunId ?? null,
        },
      });
      if (count === 0) return null;
      await this.markSender(transaction, id, input.senderCheck);
      if (input.suggestion)
        await transaction.decisionRun.updateMany({
          where: { id: input.suggestion.decisionRunId },
          data: { exposure: "SHOWN" },
        });
      await transaction.invoiceCollectionItem.updateMany({
        where: { documentId: id },
        data: {
          verdict: input.suggestion ? "SUGGESTED" : "STORED",
          reason: null,
        },
      });
      return id;
    });
  }

  /**
   * A STORED, UNDECIDED COPY THAT WOULD TIE NOW, BUT ITS MAIL'S SENDER IS NOT VOUCHED FOR: today's reading goes on the document, and it
   * stays undecided (`UNASSIGNED`). What a person marked on it, and the purchase it already belongs to, stay.
   */
  async holdForSender(
    id: string,
    input: CollectedDocumentInput,
  ): Promise<void> {
    await this.database.$transaction(async (transaction) => {
      const { count } = await transaction.incomingSupplierDocument.updateMany({
        where: { id, reviewState: UNASSIGNED },
        data: {
          status: input.read ? "READ" : "FAILED",
          kind: input.kind,
          importResult:
            input.importResult === null
              ? Prisma.DbNull
              : (input.importResult as Prisma.InputJsonValue),
          textReading:
            input.textReading === null
              ? Prisma.DbNull
              : (input.textReading as Prisma.InputJsonValue),
        },
      });
      if (count > 0) await this.markSender(transaction, id, input.senderCheck);
    });
  }

  /**
   * The sender's mark on a document stored earlier. The same bytes from a verified sender verify it; from an unverified one they take
   * nothing away: not an earlier mark, and not the purchase it belongs to (a marked file is nobody's PDF, `collectedPdfIndex`).
   */
  private async markSender(
    transaction: Prisma.TransactionClient,
    id: string,
    senderCheck: CollectedDocumentInput["senderCheck"],
  ): Promise<void> {
    if (senderCheck === null) return;
    await transaction.incomingSupplierDocument.updateMany({
      where:
        senderCheck === "VERIFIED"
          ? { id }
          : { id, senderCheck: null, purchaseInvoiceId: null },
      data: { senderCheck },
    });
  }

  async startRun(trigger: SyncRunTrigger): Promise<string> {
    try {
      return await this.database.$transaction(async (transaction) => {
        await transaction.invoiceCollectionRun.updateMany({
          where: {
            activeKey: ACTIVE_KEY,
            status: "RUNNING",
            updatedAt: { lt: new Date(Date.now() - STALE_RUN_AFTER_MS) },
          },
          data: {
            activeKey: null,
            status: "FAILED",
            completedAt: new Date(),
            errorCode: "INVOICE_COLLECTION_STALE",
          },
        });
        const run = await transaction.invoiceCollectionRun.create({
          data: {
            activeKey: ACTIVE_KEY,
            status: "RUNNING",
            trigger,
            rulesVersion: INVOICE_COLLECTION_RULES_VERSION,
          },
          select: { id: true },
        });
        return run.id;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException("INVOICE_COLLECTION_ALREADY_RUNNING");
      throw error;
    }
  }

  /** A futó futás szívverése: az `updatedAt` most. Lezárt futáson nem ír. */
  async touchRun(id: string): Promise<void> {
    await this.database.invoiceCollectionRun.updateMany({
      where: { id, status: "RUNNING" },
      data: { updatedAt: new Date() },
    });
  }

  /**
   * `failed`: egy forrás valódi hibával állt meg. Egy rate limit miatt megállt
   * forrás nem az: a futás APPLIED, a kódja a `errorCode`-ban látszik, és mivel
   * nem teljes, a következő futás az UNMATCHED újraolvasásnál nem számol vele.
   */
  async finishRun(
    id: string,
    counts: InvoiceCollectionCounts,
    errorCode: string | null,
    failed: boolean,
  ): Promise<void> {
    await this.database.invoiceCollectionRun.update({
      where: { id },
      data: {
        ...counts,
        status: failed ? "FAILED" : "APPLIED",
        activeKey: null,
        completedAt: new Date(),
        errorCode,
      },
    });
  }
}
