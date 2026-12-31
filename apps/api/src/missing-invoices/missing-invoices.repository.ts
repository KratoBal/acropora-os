import { decidedDocuments } from "../billing/incoming-closed-copy.js";
import { loadCollectedPdfIndex } from "../billing/incoming-collected-pdf.js";
import { attachedPdfIds } from "../billing/incoming-pdf-attach.js";
import { pdfIdsToRead } from "../billing/supplier-bank-account-extract.js";
import { postedPurchaseForArrival } from "../billing/purchase-incoming.js";
import { InvoiceCollectionRepository } from "./collection/invoice-collection.repository.js";
import type {
  InvoiceTextReading,
  KnownInvoiceNumber,
} from "./collection/invoice-text.js";
import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";
import type { SupplierInvoiceImportResult } from "@acropora/types";

import {
  looksLikeBankAccount,
  otherDocumentFileName,
  reminderFileName,
} from "./collection/invoice-text.js";
import { supplierTaxBase } from "../billing/billing-duplicates.js";
import {
  identityTaxNumber,
  invoiceIdentityKey as invoiceKey,
} from "../billing/invoice-identity.js";
import type { CandidateDocument, Payee } from "./missing-invoice-matching.js";
import type { StoredReading } from "../billing/foreign-invoice/reading-values.js";

/**
 * Egy bankszámlaszám összevethető alakja: kötőjel és szóköz nélkül; a hazai
 * IBAN (HU + 2 ellenőrző + 24 számjegy) és a 24 jegyű, 8 nullára végződő alak
 * a 16 jegyűvel azonos. A kivonat és a szállító-törzs mást-mást ír.
 */
export function normalizeAccount(value: string | null | undefined): string {
  let text = (value ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (/^HU\d{26}$/.test(text)) text = text.slice(4);
  if (/^\d{24}$/.test(text) && text.endsWith("00000000"))
    text = text.slice(0, 16);
  return text;
}

const taxBase = (value: string | null | undefined) =>
  (value ?? "").replace(/\D/g, "").slice(0, 8);

const day = (value: Date | null | undefined) =>
  value ? value.toISOString().slice(0, 10) : null;

/** A NAV-kivonat nettó + ÁFA összege; a saját bruttó a számla-adatban van. */
const navGross = (net: Prisma.Decimal | null, vat: Prisma.Decimal | null) =>
  net === null ? null : net.plus(vat ?? 0);

/**
 * AZ ELSZÁMOLÓ PARTNEREK ADÓSZÁMA, hogy az elszámolás-sor a NAV-sorral egy
 * számlává vonódjon össze. Mérve 2026-09-30 a NAV bejövő exportján (Foxpost
 * 40 sor, GLS 18 sor) és egy augusztusi GLS e-számla XML-jén.
 */
export const FOXPOST_TAX_BASE = "32435119";
export const GLS_TAX_BASE = "12369410";

/**
 * A BETÖLTŐ KIZÁRÁSAI, EGY HELYEN (task os-hianyzo-szamlak-unpaid, niceshops: egy tárolt számla nem jelent meg jelöltként,
 * és a `DOCUMENT_NOT_LOADED` nem mondta meg, miért). A `candidates()` ciklusa és a jelölt-vizsgálat ugyanezt a függvényt
 * hívja: ami kiesik, annak a KÓDJA is megmarad, nem csak a ténye.
 *
 * A SORREND az eredeti `continue`-ké: számlához csatolt, nem könyvelt beszerzés feltöltése; a begyűjtött másolat, ha ugyanez
 * a fájl más úton is megvan; nincs dátum; nincs olvasat vagy az ablakon kívüli dátum; emlékeztető vagy más dokumentum
 * fájlneve. A `COLLECTED_COPY_OF_OTHER_PATH` figyelmeztetése: a másik út dokumentuma is kieshet más okból (pl. egy nem
 * könyvelt beszerzés feltöltése), és akkor a számla SEMMILYEN alakban nem marad jelölt.
 */
export type LoaderExclusionCode =
  | "UPLOAD_OF_UNPOSTED_PURCHASE"
  | "COLLECTED_COPY_OF_OTHER_PATH"
  | "NO_DATE"
  | "NO_READING"
  | "OUT_OF_WINDOW"
  | "REMINDER_FILE_NAME"
  | "OTHER_DOCUMENT_FILE_NAME"
  | "NOT_BOOKABLE_MARK";

export interface LoaderExclusion {
  code: LoaderExclusionCode;
  detail: string | null;
}

export function loaderExclusion(input: {
  origin: string;
  sha256: string;
  fileName: string;
  /** a dokumentum egy beszerzési számlához van kötve, és az nincs könyvelve (POSTED) */
  linkedToUnpostedPurchase: boolean;
  /** egy KÖNYVELT beszerzési számlához kötött dokumentum */
  linked: boolean;
  /** a terheléshez feltöltött fájl (nem a számlához csatolt kép) */
  upload: boolean;
  /** az azonos tartalmú, NEM begyűjtött dokumentumok lenyomatai */
  /** az azonos tartalmú, NEM begyűjtött, és maguk is jelölt-képes dokumentumok azonosítói, lenyomatonként */
  otherContent: ReadonlyMap<string, readonly string[]>;
  date: string | null;
  hasResult: boolean;
  hasReading: boolean;
  from: string;
  to: string;
}): LoaderExclusion | null {
  if (input.linkedToUnpostedPurchase && input.origin === "UPLOAD")
    return { code: "UPLOAD_OF_UNPOSTED_PURCHASE", detail: null };
  const otherPath = input.origin.startsWith("COLLECTED_")
    ? input.otherContent.get(input.sha256)
    : undefined;
  if (otherPath && otherPath.length > 0)
    return {
      code: "COLLECTED_COPY_OF_OTHER_PATH",
      detail: `another, non-collected document carries the same file and stays a candidate: ${otherPath.join(", ")}`,
    };
  if (!input.date) return { code: "NO_DATE", detail: null };
  if (!input.upload) {
    if (!input.linked && !input.hasResult && !input.hasReading)
      return { code: "NO_READING", detail: null };
    if (input.date < input.from || input.date > input.to)
      return {
        code: "OUT_OF_WINDOW",
        detail: `${input.date} is outside ${input.from} .. ${input.to}`,
      };
    if (!input.linked) {
      if (reminderFileName(input.fileName))
        return { code: "REMINDER_FILE_NAME", detail: null };
      if (otherDocumentFileName(input.fileName))
        return { code: "OTHER_DOCUMENT_FILE_NAME", detail: null };
    }
  }
  return null;
}

/**
 * A MÁSIK ÚT DOKUMENTUMAI, AMELYEK JELÖLT-KÉPESEK, lenyomatonként: a begyűjtött másolat csak akkor esik ki, ha van ilyen.
 * Egy nem begyűjtött dokumentum, ami maga esett ki (pl. egy nem könyvelt beszerzés feltöltése), nem tartja meg a számlát.
 */
export function survivingOtherPaths(
  entries: readonly {
    id: string;
    sha256: string;
    collected: boolean;
    candidateCapable: boolean;
  }[],
): Map<string, string[]> {
  const survivors = new Map<string, string[]>();
  for (const entry of entries)
    if (!entry.collected && entry.candidateCapable)
      survivors.set(entry.sha256, [
        ...(survivors.get(entry.sha256) ?? []),
        entry.id,
      ]);
  return survivors;
}

/** A betöltő lekérdezésének feltételei: egy helyen, hogy a `where` és a magyarázata ne csússzon szét. */
export const CANDIDATE_READ_STATUSES = ["READ", "LATE_CORRECTION"] as const;
export const CANDIDATE_ORIGINS = [
  "UPLOAD",
  "COLLECTED_MAIL",
  "COLLECTED_DRIVE",
  "SZAMLAZZ_FEED",
] as const;

/**
 * MIÉRT NEM JÖN BE A LEKÉRDEZÉSBEN egy dokumentum (a `where` magyarázata, négy mezőből): emberi döntésre vár (`reviewState`
 * nem null: a Jev javaslata vagy a nem kötött fájl a Javasolt számlák lapon), vagy sem az olvasott-ág (státusz + fajta),
 * sem az eredet nem teszi jelöltté. `null`: a lekérdezés beengedi (a kizárás később, a betöltőben történik).
 */
export function queryExclusion(row: {
  reviewState: string | null;
  status: string;
  kind: string | null;
  origin: string;
}): {
  code: "AWAITING_REVIEW" | "NOT_A_CANDIDATE_KIND";
  detail: string;
} | null {
  if (row.reviewState !== null)
    return {
      code: "AWAITING_REVIEW",
      detail: `reviewState=${row.reviewState}`,
    };
  const readBranch =
    (CANDIDATE_READ_STATUSES as readonly string[]).includes(row.status) &&
    row.kind !== null;
  const originBranch = (CANDIDATE_ORIGINS as readonly string[]).includes(
    row.origin,
  );
  if (!readBranch && !originBranch)
    return {
      code: "NOT_A_CANDIDATE_KIND",
      detail: `status=${row.status}, kind=${row.kind ?? "null"}, origin=${row.origin}`,
    };
  return null;
}

/** Az ÁFA-csoport azonosítója 17-tel kezdődik; a NAV a csoportot adja szállítóként. */
const VAT_GROUP_TAX_BASE = /^17\d{6}$/;

/**
 * AZ ÁFA-CSOPORT TAGJA KÉT ADÓSZÁMMAL ÉRKEZIK (barracuda mérése, 2026-10-05:
 * osszevonas-kulcs-meres-2026-10-05.md). A NAV-sor a csoport azonosítóját adja
 * szállítóként (17-tel kezdődik), a Számlázz.hu-továbbítás a tag saját
 * adószámát; a számlaszám, a bruttó és a kelte azonos. Élesben 80 NAV- és
 * Számlázz-párból 3 maradt így külön (Euroleasing 2, OTP EBIZ 1), és minden új
 * számlájuk így maradna.
 *
 * A NAV-sor ilyenkor a társa kulcsát veszi át, de CSAK ha ugyanazzal a
 * számmal, bruttóval és keltével pontosan EGY másik kulcs létezik. Két
 * különböző szállító véletlenül azonos számlaszáma nem vonódik így össze: a
 * NAV-oldalon csoport-azonosító kell, és az összeg és a nap is egyezik.
 */
export function alignVatGroupKeys(
  documents: readonly CandidateDocument[],
  keys: ReadonlyMap<string, string>,
): Map<string, string> {
  const aligned = new Map(keys);
  /** the NAV row's own key -> its partner's, for the rest of that key below */
  const moved = new Map<string, string>();
  const parts = (key: string | undefined) => {
    const at = key?.lastIndexOf("|") ?? -1;
    return key && at > 0
      ? { number: key.slice(0, at), who: key.slice(at + 1) }
      : null;
  };
  for (const nav of documents) {
    if (nav.source !== "NAV" || !nav.gross) continue;
    const own = parts(keys.get(nav.id));
    if (!own || !VAT_GROUP_TAX_BASE.test(own.who)) continue;
    const partners = new Set<string>();
    for (const other of documents) {
      if (other === nav || !other.gross) continue;
      const key = keys.get(other.id);
      const theirs = parts(key);
      if (
        theirs &&
        theirs.number === own.number &&
        theirs.who !== own.who &&
        other.date === nav.date &&
        other.gross.equals(nav.gross)
      )
        partners.add(key!);
    }
    if (partners.size === 1) {
      aligned.set(nav.id, [...partners][0]!);
      moved.set(keys.get(nav.id)!, [...partners][0]!);
    }
  }
  /*
    WHAT SHARED THE NAV ROW'S KEY MOVES WITH IT (barracuda's #1617 review,
    acrobot 28131). A scan attached to the purchase invoice takes the NAV
    row's key, has no gross, and so is never a partner itself; left on the
    group id it would stand alone, a second candidate for the same invoice.
  */
  for (const [id, key] of keys)
    if (moved.has(key) && aligned.get(id) === key)
      aligned.set(id, moved.get(key)!);
  return aligned;
}

export interface NotBookableMarks {
  sourceDocumentIds: ReadonlySet<string>;
  keys: ReadonlySet<string>;
  /**
   * AN INVOICE RECORDED TWICE, ONE COPY MARKED (card 448a20e7, Figma GQKL3PZT-0002): the row left standing is the invoice. Its document stays a
   * candidate, and its key takes nothing away; only the marked row's own document goes. Without this the mark on the copy also hid the good one,
   * and its bank debit came back as missing an invoice.
   */
  standing?: {
    sourceDocumentIds: ReadonlySet<string>;
    keys: ReadonlySet<string>;
  };
}

/**
 * A „NEM KÖNYVELENDŐ” SZÁMLA KIESIK A JELÖLTEK KÖZÜL (Balázs, 2026-10-26). A számla a
 * számítás szempontjából megszűnik: nem párosul terheléshez, nem kerül a
 * könyvelői csomagba, a kimutatások nem számolják. A számla MINDEN forrásból
 * kiesik, amelyik ugyanazt a számlát hozza (a NAV-sor, a postafiók PDF-je, a
 * feed), mert egy megmaradt társ újra jelölt lenne, és a terhelés vele
 * párosodna. A kulcs az összevonás kulcsa (az ÁFA-csoport igazítása után), az
 * azonosító a feed sorának forrás-dokumentuma. A szám nélküli dokumentum csak
 * azonosítóval esik ki, kulccsal nem (nincs mi alapján).
 */
export function withoutNotBookable(
  documents: readonly CandidateDocument[],
  given: ReadonlyMap<string, string>,
  marked: NotBookableMarks,
): CandidateDocument[] {
  return splitNotBookable(documents, given, marked).kept;
}

/**
 * UGYANAZ A SZŰRÉS, DE A KIESETTEKET IS ADJA, MEGNEVEZVE, MIÉRT (a jelölt-vizsgálat ebből tudja az okot: nincs második,
 * szétcsúszó kizárási logika). `via`: `sourceDocumentId` (a „Nem könyvelendő” sor forrás-dokumentuma maga a dokumentum),
 * `key` (a dokumentum számla-kulcsa jelölt), `sameKeyAsMarked` (egy másik, jelölt dokumentum kulcsát hordozza: pl. két
 * azonos számú számla közül az egyik jelölt, és a másik is vele esik ki).
 */
/**
 * A „NEM KÖNYVELENDŐ” SOR KULCSA, a dokumentum oldali számla-kulccsal egyezően (acrobot 49536, barracuda #2491): a külföldi
 * szállító adószáma a bejövő rekordban a `supplierEuTaxNumber` mezőben áll, a `supplierTaxNumber` üres, ezért a kulcs a névre
 * esett, a dokumentumé viszont az adószám-számjegyekre, és a jelölés nem ért el a dokumentumig.
 */
export function notBookableKeyOf(row: {
  documentNumber: string;
  supplierName: string;
  supplierTaxNumber: string | null;
  supplierEuTaxNumber: string | null;
}): string {
  return invoiceKey(
    row.documentNumber,
    identityTaxNumber(row.supplierTaxNumber, row.supplierEuTaxNumber),
    row.supplierName,
  );
}

export function splitNotBookable(
  documents: readonly CandidateDocument[],
  given: ReadonlyMap<string, string>,
  marked: NotBookableMarks,
): {
  kept: CandidateDocument[];
  removed: {
    document: CandidateDocument;
    via: "sourceDocumentId" | "key" | "sameKeyAsMarked";
  }[];
} {
  if (marked.sourceDocumentIds.size === 0 && marked.keys.size === 0)
    return { kept: [...documents], removed: [] };
  const keys = alignVatGroupKeys(documents, given);
  const usable = (key: string | undefined): key is string =>
    !!key && !key.startsWith("|") && !marked.standing?.keys.has(key);
  const stands = (document: CandidateDocument) =>
    !!marked.standing?.sourceDocumentIds.has(document.id);
  const hit = (document: CandidateDocument) =>
    marked.sourceDocumentIds.has(document.id) ||
    [given.get(document.id), keys.get(document.id)].some(
      (key) => usable(key) && marked.keys.has(key),
    );
  const excludedKeys = new Set(
    documents
      .filter(hit)
      .map((document) => keys.get(document.id))
      .filter(usable),
  );
  const kept: CandidateDocument[] = [];
  const removed: {
    document: CandidateDocument;
    via: "sourceDocumentId" | "key" | "sameKeyAsMarked";
  }[] = [];
  for (const document of documents) {
    if (marked.sourceDocumentIds.has(document.id))
      removed.push({ document, via: "sourceDocumentId" });
    else if (stands(document)) kept.push(document);
    else if (hit(document)) removed.push({ document, via: "key" });
    else if (
      usable(keys.get(document.id)) &&
      excludedKeys.has(keys.get(document.id)!)
    )
      removed.push({ document, via: "sameKeyAsMarked" });
    else kept.push(document);
  }
  return { kept, removed };
}

/**
 * AZ ÖSSZEVONT CSOPORT SZÁLLÍTÓJÁNAK ADÓSZÁMA (barracuda, #2093 review). A NAV-sor adószáma
 * az elsődleges, mert az nem kiolvasás; ha nincs ilyen, akkor a kiolvasottak egyetlen közös
 * törzse; ha a tagok két különböző törzset hoznak, vagy egyik sem használható (a saját
 * adószámunk, nem magyar azonosító), NINCS adószám, és csak a név-kulcs dolgozik: egy
 * „első ismert” véletlenül az egyik adóalany kulcsát adná a másiknak.
 */
export function mergedSupplierTaxNumber(
  group: readonly CandidateDocument[],
): string | null {
  const nav = group.find(
    (d) => d.source === "NAV" && supplierTaxBase(d.supplierTaxNumber),
  );
  if (nav) return nav.supplierTaxNumber ?? null;
  const usable = group.filter((d) => supplierTaxBase(d.supplierTaxNumber));
  const bases = new Set(
    usable.map((d) => supplierTaxBase(d.supplierTaxNumber)),
  );
  return bases.size === 1 ? (usable[0]!.supplierTaxNumber ?? null) : null;
}

/**
 * UGYANAZ A SZÁMLA TÖBB FORRÁSBÓL EGY JELÖLT (acrobot 25322). A NAV-sor az
 * azonosság és az összeg, a postafiók PDF-je az eredeti. Összevonás nélkül egy
 * számla két terhelést is vihetne: egyszer NAV-sorként, egyszer PDF-ként.
 *
 * A NAV adja a bruttót és a vevőt (definíció szerint a Kft), az eredeti a
 * forrást, amit a felület mutat. Szám nélküli dokumentum nem vonható össze.
 */
export function mergeSameInvoice(
  documents: readonly CandidateDocument[],
  given: ReadonlyMap<string, string>,
): CandidateDocument[] {
  const keys = alignVatGroupKeys(documents, given);
  const groups = new Map<string, CandidateDocument[]>();
  const alone: CandidateDocument[] = [];
  for (const document of documents) {
    const key = keys.get(document.id);
    if (!key || key.startsWith("|")) {
      alone.push(document);
      continue;
    }
    groups.set(key, [...(groups.get(key) ?? []), document]);
  }
  // az azonosság: a fájl lenyomata (a dokumentumon) és a számlaszám-kulcs
  const identified = (document: CandidateDocument): CandidateDocument => {
    const key = keys.get(document.id);
    const extra = key && !key.startsWith("|") ? [`inv:${key}`] : [];
    return {
      ...document,
      identities: [...new Set([...(document.identities ?? []), ...extra])],
    };
  };
  const merged = [...groups.values()].map((group) => {
    if (group.length === 1) return identified(group[0]!);
    const nav = group.find((d) => d.source === "NAV");
    /*
      MELYIK DOKUMENTUM AZ ÖSSZEVONT SZÁMLA EREDETIJE (originalId: ezt a fájlt
      kapja a könyvelői csomag). Eddig az első eredetivel bíró dokumentum volt,
      a forrásától és a fajtájától függetlenül. Két mért eset 2026-10-06-án:
        - Amblard F2602896: egy „Facture provisoire” (díjbekérő) és a végleges
          „Facture cpta” ugyanazzal a számmal, mindkettő a postafiókból;
        - UNAS UO-418953/2026 és UO-422651/2026: az aláírt PDF a postafiókból
          és a Számlázz.hu feed XML-je. A feed XML-t tárol, ha a feed üzenete
          nem hoz PDF-et (`szamlazz-feeds.service.ts`), a könyvelő viszont PDF-et
          vár.
      Ezért előbb a FORRÁS dönt (postafiók, Drive, feltöltés a feed előtt),
      utána a FAJTA (számla a díjbekérő előtt), azonos helyen az eredeti
      sorrend.

      A FÁJLFORMÁTUM MINDEN ELŐTT DÖNT (acrobot 35571, Coral Sands RE67900,
      2026-10-23): a postafiók az XRechnung XML-jét és a PDF-et két dokumentumként
      hozza, azonos forrással és fajtával, tehát döntetlen volt, és a sorrend
      rendezetlen. A csomag-építő csak %PDF- fejlécű fájlt fűz be, tehát egy XML
      eredeti a tételt fájl nélkül hagyta. A nem %PDF- tartalmú fájl ezért
      mindig rosszabb rangú a PDF-nél, de ha nincs PDF, az XML marad az eredeti. A FÁJL TARTALMA dönt, nem a neve
      (task pdf-tartalom-felismeres): a `.xml` nevű, de PDF tartalmú fájl PDF, a `.pdf` nevű XML nem. A forrás áll elöl, mert a postafiókos PDF fajta-olvasata
      tévedhet (az UNAS PDF-et díjbekérőnek olvastuk), a feed XML-je viszont
      soha nem az a fájl, amit a könyvelő kér.
    */
    const rank = (d: CandidateDocument) =>
      (d.originalIsPdf === false ? 4 : 0) +
      (d.source === "SZAMLAZZ" ? 2 : 0) +
      (d.kind === "INVOICE" ? 0 : 1);
    const original = group
      .filter((d) => d.hasOriginal)
      .reduce<CandidateDocument | undefined>(
        (best, d) => (!best || rank(d) < rank(best) ? d : best),
        undefined,
      );
    const primary = nav ?? group[0]!;
    return {
      ...primary,
      aliasIds: group.filter((d) => d !== primary).map((d) => d.id),
      ...(original ? { originalId: original.id } : {}),
      source: original?.source ?? primary.source,
      gross:
        primary.gross ?? group.find((d) => d.gross !== null)?.gross ?? null,
      kind: group.some((d) => d.kind === "INVOICE")
        ? ("INVOICE" as const)
        : primary.kind,
      payee: nav ? ("COMPANY" as const) : primary.payee,
      hasOriginal: group.some((d) => d.hasOriginal),
      ...(group.some((d) => d.paperMarked) ? { paperMarked: true } : {}),
      ...(group.some((d) => d.cardPaid) ? { cardPaid: true } : {}),
      supplierAccounts: [...new Set(group.flatMap((d) => d.supplierAccounts))],
      supplierTaxNumber: mergedSupplierTaxNumber(group),
      identities: [
        ...new Set(group.flatMap((d) => identified(d).identities ?? [])),
      ],
    };
  });
  return [...merged, ...alone.map(identified)];
}

/** A Számlázz.hu fizetési módja kártya: „Bankkártya”, „Kártya”, „Card”. */
export const CARD_METHOD = /k[aá]rty|card/i;

/** Egy bejövő számla a könyvelői csomaghoz, a PDF-jelöltjeivel. */
export interface PackageBillingRow {
  id: string;
  documentNumber: string;
  supplierName: string;
  supplierTaxNumber: string | null;
  /** külföldi szállítónál itt áll az adószám: az azonosság ebből épül, ha a `supplierTaxNumber` üres */
  supplierEuTaxNumber: string | null;
  sourceDocumentId: string | null;
  /** a feed hozott-e valódi PDF-et; hamis mellett a `sourceDocumentId` az XML-adatlap (`pdfIdsToRead`) */
  hasPdf: boolean;
  grossAmount: Prisma.Decimal;
  currency: string;
  issueDate: Date;
  /** A soron álló „Papíron megvan” jelölés (a párosított terhelésen álló külön). */
  paperOriginalAt: Date | null;
  /** a sor forrása, a számlán álló fizetési mód és hogy a Számlázz.hu ismer-e fizetést: a „Fizetve” módú számla rendezett (`isIssuerPaid`, acrobot 58530) */
  source: string;
  paymentMethod: string | null;
  paymentsKnown: boolean | null;
  /** A PDF-et hordozhatő dokumentumok azonosítói, a használat sorrendjében. */
  pdfIds: string[];
}

/**
 * A HIÁNYZÓ SZÁMLÁK OLVASÓ OLDALA: a terhelések és a jelölt dokumentumok a
 * négy forrásból (NAV, postafiók, Foxpost, GLS).
 */
@Injectable()
export class MissingInvoicesRepository {
  private readonly database = prisma;

  accounts() {
    return this.database.bankAccount.findMany({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, accountNumber: true, currency: true, name: true },
    });
  }

  /**
   * A SAJÁT KIMENŐ SZÁMLÁK (a Számlázz.hu feedjéből): a vevőnek visszautalt összeg felismeréséhez (`ownInvoiceRefund`,
   * kártya a116ec70): a közleményben megnevezett saját számlaszám, és a hozzá tartozó sztornó vagy jóváíró. Csak olvasás;
   * a feed néhány száz sort ad, tehát nem kell ablakot húzni.
   */
  ownOutgoingDocuments() {
    return this.database.externalBillingDocument.findMany({
      where: { source: "SZAMLAZZ" },
      orderBy: [{ issueDate: "asc" }, { documentNumber: "asc" }],
      select: {
        documentNumber: true,
        kindCode: true,
        customerName: true,
        grossAmount: true,
        currency: true,
        issueDate: true,
      },
    });
  }

  /**
   * A jóváírások: a sztornózott vásárlás visszatérítése ezekből látszik
   * (acrobot 25933), és a kivonatok utolsó napja is ezekkel együtt mérhető.
   */
  credits() {
    return this.database.bankTransaction.findMany({
      // a duplikátumnak jelölt sor nem jóváírás (task bank-dupla-import)
      where: { direction: "CREDIT", duplicateMarkedAt: null },
      orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
      select: {
        id: true,
        amount: true,
        currency: true,
        bookingDate: true,
        counterpartyName: true,
        narrative: true,
      },
    });
  }

  debits(where: Prisma.BankTransactionWhereInput = {}) {
    return this.database.bankTransaction.findMany({
      // a duplikátumnak jelölt sor nem terhelés: a hiányzók és az összegzések kihagyják (task bank-dupla-import);
      // a hívó `where`-je ezt nem írhatja felül
      where: { ...where, direction: "DEBIT", duplicateMarkedAt: null },
      orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
      select: {
        id: true,
        bankAccountId: true,
        amount: true,
        currency: true,
        bookingDate: true,
        counterpartyAccount: true,
        counterpartyName: true,
        narrative: true,
        transactionType: true,
        comment: true,
        categoryOverride: true,
        paperOriginalAt: true,
      },
    });
  }

  /** A kézi párosítások: terhelés -> dokumentum-azonosítók. */
  async manualMatches(): Promise<Map<string, string[]>> {
    const rows = await this.database.bankTransactionMatch.findMany({
      select: { bankTransactionId: true, documentId: true },
    });
    const matches = new Map<string, string[]>();
    for (const row of rows)
      matches.set(row.bankTransactionId, [
        ...(matches.get(row.bankTransactionId) ?? []),
        row.documentId,
      ]);
    return matches;
  }

  /** A kért dokumentumok közül a már eldöntöttek, és ami helyettük áll (`livePairs`). */
  decidedDocuments(
    ids: readonly string[],
  ): Promise<Map<string, string | null>> {
    return decidedDocuments(this.database, ids);
  }

  /**
   * A KEZELŐ DÖNTÉSE, AUDITTAL (brief 12. pont): egy tranzakcióban a döntés és
   * az auditnapló eseménye, benne a régi és az új érték.
   */
  private async decide(
    bankTransactionId: string,
    userId: string,
    action: string,
    metadata: Record<string, unknown>,
    write: (transaction: Prisma.TransactionClient) => Promise<unknown>,
  ) {
    await this.database.$transaction(async (transaction) => {
      await write(transaction);
      await transaction.auditLog.create({
        data: {
          userId,
          action,
          entityType: "BankTransaction",
          entityId: bankTransactionId,
          metadata: metadata as Prisma.InputJsonValue,
        },
      });
    });
  }

  pair(input: {
    bankTransactionId: string;
    documentId: string;
    documentSource: string;
    userId: string;
  }) {
    return this.decide(
      input.bankTransactionId,
      input.userId,
      "missing-invoices.paired",
      { documentId: input.documentId, documentSource: input.documentSource },
      (transaction) =>
        transaction.bankTransactionMatch.create({
          data: {
            bankTransactionId: input.bankTransactionId,
            documentId: input.documentId,
            documentSource: input.documentSource,
            pairedByUserId: input.userId,
          },
        }),
    );
  }

  /** Egy terhelés kézi párosításai, a dokumentum fájlnevével (ha az egy tárolt beszállítói dokumentum). */
  async manualMatchRows(bankTransactionId: string): Promise<
    {
      documentId: string;
      documentSource: string;
      createdAt: Date;
      fileName: string | null;
    }[]
  > {
    const rows = await this.database.bankTransactionMatch.findMany({
      where: { bankTransactionId },
      orderBy: { createdAt: "asc" },
      select: { documentId: true, documentSource: true, createdAt: true },
    });
    const files = await this.database.incomingSupplierDocument.findMany({
      where: { id: { in: rows.map((row) => row.documentId) } },
      select: { id: true, fileName: true },
    });
    const nameOf = new Map(files.map((file) => [file.id, file.fileName]));
    return rows.map((row) => ({
      ...row,
      fileName: nameOf.get(row.documentId) ?? null,
    }));
  }

  /** EGY dokumentum kézi párosításának levétele, auditnaplóval; a többi párosítás marad. Hány sor ment (0 vagy 1). */
  async unpairOne(
    bankTransactionId: string,
    userId: string,
    documentId: string,
  ): Promise<number> {
    let removed = 0;
    await this.decide(
      bankTransactionId,
      userId,
      "missing-invoices.unpaired",
      { documentIds: [documentId], one: true },
      async (transaction) => {
        removed = (
          await transaction.bankTransactionMatch.deleteMany({
            where: { bankTransactionId, documentId },
          })
        ).count;
        // nincs mit levenni: ne maradjon audit-sor egy meg nem történt lépésről
        if (removed === 0) throw new NothingToUnpair();
      },
    ).catch((error: unknown) => {
      if (!(error instanceof NothingToUnpair)) throw error;
    });
    return removed;
  }

  unpair(bankTransactionId: string, userId: string, removed: string[]) {
    return this.decide(
      bankTransactionId,
      userId,
      "missing-invoices.unpaired",
      { documentIds: removed },
      (transaction) =>
        transaction.bankTransactionMatch.deleteMany({
          where: { bankTransactionId },
        }),
    );
  }

  annotate(
    bankTransactionId: string,
    userId: string,
    action: string,
    data: Prisma.BankTransactionUpdateInput,
    metadata: Record<string, unknown>,
  ) {
    return this.decide(
      bankTransactionId,
      userId,
      action,
      metadata,
      (transaction) =>
        transaction.bankTransaction.update({
          where: { id: bankTransactionId },
          data,
        }),
    );
  }

  /** Egy sor a jelöléshez: a jelölés állapota és hány dokumentumhoz van párosítva. */
  bankTransactionForDuplicate(id: string) {
    return this.database.bankTransaction.findUnique({
      where: { id },
      select: {
        id: true,
        duplicateMarkedAt: true,
        _count: { select: { matches: true } },
      },
    });
  }

  /** A duplikátumnak jelölt sorok (egy hónapban, ha megadott): a visszavonáshoz. */
  duplicates(month: string | null) {
    const from = month ? new Date(`${month}-01T00:00:00Z`) : null;
    const to = from
      ? new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1))
      : null;
    return this.database.bankTransaction.findMany({
      where: {
        duplicateMarkedAt: { not: null },
        ...(from && to ? { bookingDate: { gte: from, lt: to } } : {}),
      },
      orderBy: [{ bookingDate: "desc" }, { id: "asc" }],
      select: {
        id: true,
        amount: true,
        currency: true,
        bookingDate: true,
        counterpartyName: true,
        narrative: true,
        duplicateMarkedAt: true,
        duplicateOfId: true,
      },
    });
  }

  /** Mely (bankszámla, hónap) párhoz van importált sor: a „Kivonat hiányzik” alapja. */
  async statementCoverage(): Promise<Set<string>> {
    const rows = await this.database.bankTransaction.groupBy({
      by: ["bankAccountId", "bookingDate"],
    });
    return new Set(
      rows.map(
        (row) =>
          `${row.bankAccountId}:${row.bookingDate.toISOString().slice(0, 7)}`,
      ),
    );
  }

  /*
    A SZÁLLÍTÓ NEVE AZ ADÓSZÁM-TÖRZSBŐL (kártya 37b8643d, mérve 2026-10-06
    élesen): az általános olvasó csak a szállító adószámát nyeri ki, a nevét
    nem, ezért a NAV-val össze nem vont jelölt név nélkül állt a listán. A
    NAV-sorok, a Számlázz.hu feed és a Szállítók törzse ugyanahhoz az
    adószámhoz nevet ad: a NAV-val összevont 249 dokumentumon mérve 247 egyezik
    a NAV nevével, 1 eltér, 1-nél nincs név. Csak a jelölt NEVE jön innen, a
    párosítás kulcsa (`invoiceKey`) az adószámon marad.
  */
  private async nameFromTaxRegistry(
    nameless: readonly { document: CandidateDocument; base: string }[],
    suppliers: readonly { taxNumber: string | null; name: string }[],
  ): Promise<void> {
    if (nameless.length === 0) return;
    const [nav, feed] = await Promise.all([
      this.database.navIncomingInvoice.findMany({
        distinct: ["supplierTaxNumber"],
        orderBy: { invoiceIssueDate: "desc" },
        select: { supplierTaxNumber: true, supplierName: true },
      }),
      this.database.incomingBillingDocument.findMany({
        where: { supplierTaxNumber: { not: null } },
        distinct: ["supplierTaxNumber"],
        select: { supplierTaxNumber: true, supplierName: true },
      }),
    ]);
    const nameByBase = new Map<string, string>();
    const add = (tax: string | null, name: string) => {
      const base = taxBase(tax);
      if (base && name.trim() && !nameByBase.has(base))
        nameByBase.set(base, name.trim());
    };
    for (const row of [...nav, ...feed])
      add(row.supplierTaxNumber, row.supplierName);
    for (const supplier of suppliers) add(supplier.taxNumber, supplier.name);
    for (const { document, base } of nameless) {
      const name = nameByBase.get(base);
      if (name) document.supplierName = name;
    }
  }

  /**
   * AZOK A POSTAFIÓK-DOKUMENTUMOK, AMELYEK TARTALMA TÉNYLEG PDF (task
   * pdf-tartalom-felismeres): az első öt bájt `%PDF-`, ugyanaz a fejléc, amit a
   * könyvelői csomag építője követel. A fájlnév nem bizonyíték: a postafiók a PDF-et
   * néha kiterjesztés nélkül vagy `application/octet-stream` néven hozza, az XML
   * pedig `.pdf` nevet is kaphat. A bájtokat az adatbázis nézi meg (`substring`),
   * mert egy jelölt-lekérdezésbe több száz PDF teljes tartalmát behúzni nem fér bele.
   */
  async pdfContentIds(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.database.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "IncomingSupplierDocument"
      WHERE "id" = ANY(${[...ids]})
        AND substring("content" from 1 for 5) = decode('255044462d', 'hex')`;
    return new Set(rows.map((row) => row.id));
  }

  /**
   * MILYEN AZONOSÍTÓ EZ (a jelölt-vizsgálathoz): tárolt dokumentum, bejövő számla SORA (és annak forrás-dokumentuma),
   * vagy egyik sem. A csomagellenőrzés `unpaid` listájának `id`-ja a sor azonosítója, nem a dokumentumé; a kettő külön
   * azonosító-tér, és a vizsgálat a tárolt dokumentumot kérdezi. Csak olvas, két egyedi kulcsra.
   */
  async idKind(
    id: string,
  ): Promise<
    | { kind: "document" }
    | { kind: "billingRow"; sourceDocumentId: string | null }
    | { kind: "unknown" }
  > {
    const [document, row] = await Promise.all([
      this.database.incomingSupplierDocument.findUnique({
        where: { id },
        select: { id: true },
      }),
      this.database.incomingBillingDocument.findUnique({
        where: { id },
        select: { sourceDocumentId: true },
      }),
    ]);
    if (document) return { kind: "document" };
    if (row)
      return { kind: "billingRow", sourceDocumentId: row.sourceDocumentId };
    return { kind: "unknown" };
  }

  /**
   * A JAVASOLT SZÁMLÁK KÖZÖTT VÁRÓ DOKUMENTUMOK (kártya 3e166786, J1): ugyanaz a halmaz, mint a Javasolt számlák lapé (`UNASSIGNED` és
   * `SUGGESTED`), csak a jelzéshez kellő mezőkkel. Tartalmat nem olvas.
   */
  pendingSuggestionDocuments() {
    return this.database.incomingSupplierDocument.findMany({
      where: { reviewState: { in: ["UNASSIGNED", "SUGGESTED"] } },
      select: {
        id: true,
        reviewState: true,
        fileName: true,
        sender: true,
        receivedAt: true,
        createdAt: true,
        textReading: true,
      },
    });
  }

  /** A jelöltek egy dátumablakban, mind a négy forrásból. */
  async candidates(from: string, to: string): Promise<CandidateDocument[]> {
    return (await this.candidatesWithExclusions(from, to)).documents;
  }

  /**
   * A JELÖLTEK ÉS AZ, AMI KIESETT, OKKAL (a jelölt-vizsgálathoz): a `documents` ugyanaz, mint a `candidates()` eredménye;
   * az `excluded` azonosítónként megmondja, melyik betöltő-feltétel zárta ki a dokumentumot (`loaderExclusion`, és a
   * „Nem könyvelendő” szűrő). A lekérdezés `where`-je által eleve nem betöltött dokumentumok nincsenek benne: azokat a
   * `queryExclusion` magyarázza.
   */
  async candidatesWithExclusions(
    from: string,
    to: string,
  ): Promise<{
    documents: CandidateDocument[];
    excluded: Map<string, LoaderExclusion>;
  }> {
    const excluded = new Map<string, LoaderExclusion>();
    const range = {
      gte: new Date(`${from}T00:00:00Z`),
      lte: new Date(`${to}T00:00:00Z`),
    };
    const [nav, mailbox, foxpost, gls, suppliers] = await Promise.all([
      this.database.navIncomingInvoice.findMany({
        // csak az alapszámla: a módosító és a sztornó okirat (jóváíró)
        // párosítása külön, mért döntés lesz (acrobot 25649)
        where: { invoiceIssueDate: range, invoiceOperation: "CREATE" },
        select: {
          id: true,
          navInvoiceNumber: true,
          supplierTaxNumber: true,
          supplierName: true,
          invoiceIssueDate: true,
          currency: true,
          invoiceNetAmount: true,
          invoiceVatAmount: true,
          parsedData: true,
          purchaseInvoiceId: true,
        },
      }),
      this.database.incomingSupplierDocument.findMany({
        // a postafiók olvasott számlái, és MINDEN feltöltés: azt kifejezetten
        // egy terheléshez csatolták, tehát akkor is jelölt, ha nem olvasható
        where: {
          // a Jev JAVASLATA nem jelölt, amíg ember jóvá nem hagyta (acrobot
          // 25803, Balázs keretdöntése: a Jev csak javasol). Az olvasott-ág
          // (READ + kind) nélküle is beengedné, ezért itt, minden ág előtt.
          reviewState: null,
          OR: [
            {
              status: { in: [...CANDIDATE_READ_STATUSES] },
              kind: { not: null },
            },
            // feltöltés; a begyűjtés (csak azt tárolja, amit illesztő vagy NAV-szám ismer); a Számlázz.hu bejövő
            // számla-továbbítása (acrobot 25686): `CANDIDATE_ORIGINS`, a `queryExclusion` magyarázatával közösen
            { origin: { in: [...CANDIDATE_ORIGINS] } },
          ],
        },
        select: {
          id: true,
          kind: true,
          importResult: true,
          payeeCheck: true,
          payeeMarkedAt: true,
          origin: true,
          uploadKind: true,
          fileName: true,
          createdAt: true,
          receivedAt: true,
          textReading: true,
          sha256: true,
          purchaseInvoiceId: true,
          purchaseInvoice: {
            select: {
              status: true,
              supplierInvoiceNumber: true,
              invoiceDate: true,
              currency: true,
              supplier: { select: { name: true, taxNumber: true } },
            },
          },
        },
      }),
      this.database.foxpostSettlement.findMany({
        where: { invoiceIssueDate: range },
        select: {
          id: true,
          invoiceNumber: true,
          invoiceIssueDate: true,
          invoiceGrossAmount: true,
          currency: true,
        },
      }),
      this.database.glsInvoice.findMany({
        where: { invoiceDate: range },
        select: {
          id: true,
          invoiceNumber: true,
          invoiceDate: true,
          feeTotal: true,
          currency: true,
        },
      }),
      this.database.supplier.findMany({
        where: { taxNumber: { not: null } },
        select: {
          taxNumber: true,
          name: true,
          bankAccountNumber: true,
          iban: true,
        },
      }),
    ]);

    // A KÁRTYÁVAL FIZETETT SZÁMLÁZZ.HU-SZÁMLÁK (acrobot 26084): a fizetési mód a
    // Számlázás vetítésén áll, a forrás-dokumentumára mutatva
    const feedIds = mailbox
      .filter((d) => d.origin === "SZAMLAZZ_FEED")
      .map((d) => d.id);
    const cardPaidIds = new Set(
      feedIds.length === 0
        ? []
        : (
            await this.database.incomingBillingDocument.findMany({
              where: { sourceDocumentId: { in: feedIds } },
              select: { sourceDocumentId: true, paymentMethod: true },
            })
          )
            .filter((row) => CARD_METHOD.test(row.paymentMethod ?? ""))
            .flatMap((row) => row.sourceDocumentId ?? []),
    );

    // A „PAPÍRON MEGVAN” JELÖLÉS A BEJÖVŐ SZÁMLA SORÁN: a sor forrás-dokumentuma
    // a feed dokumentuma, így a jelölés a jelöltre kerül (és az összevonáson át a
    // társaira is), a párosított terhelés tétele pedig örökli
    const paperMarkedIds = new Set(
      (
        await this.database.incomingBillingDocument.findMany({
          where: {
            paperOriginalAt: { not: null },
            sourceDocumentId: { not: null },
          },
          select: { sourceDocumentId: true },
        })
      ).flatMap((row) => (row.sourceDocumentId ? [row.sourceDocumentId] : [])),
    );

    const accountsByTaxBase = new Map<string, string[]>();
    for (const supplier of suppliers) {
      const base = taxBase(supplier.taxNumber);
      if (!base) continue;
      const accounts = [supplier.bankAccountNumber, supplier.iban]
        .map(normalizeAccount)
        .filter(Boolean);
      accountsByTaxBase.set(base, [
        ...(accountsByTaxBase.get(base) ?? []),
        ...accounts,
      ]);
    }

    const documents: CandidateDocument[] = [];
    const keys = new Map<string, string>();
    /** az általános olvasó dokumentumai, amiknek csak az adószáma van meg */
    const nameless: { document: CandidateDocument; base: string }[] = [];
    for (const invoice of nav) {
      const parsed = invoice.parsedData as {
        supplierBankAccountNumber?: string;
      } | null;
      documents.push({
        id: invoice.id,
        source: "NAV",
        number: invoice.navInvoiceNumber,
        date: day(invoice.invoiceIssueDate)!,
        gross: navGross(invoice.invoiceNetAmount, invoice.invoiceVatAmount),
        currency: invoice.currency,
        supplierName: invoice.supplierName,
        supplierTaxNumber: invoice.supplierTaxNumber,
        supplierAccounts: [
          ...(accountsByTaxBase.get(taxBase(invoice.supplierTaxNumber)) ?? []),
          normalizeAccount(parsed?.supplierBankAccountNumber),
        ].filter(Boolean),
        kind: "INVOICE",
        // a NAV bejövő lekérdezés a vevő adószámára szűr: definíció szerint a Kft-é
        payee: "COMPANY",
        // a NAV-adatsor nem eredeti számla (acrobot 25322)
        hasOriginal: false,
      });
      keys.set(
        invoice.id,
        invoiceKey(
          invoice.navInvoiceNumber,
          invoice.supplierTaxNumber,
          invoice.supplierName,
        ),
      );
    }
    /*
      A BEGYŰJTÖTT MÁSOLAT KIESIK, HA UGYANEZ A FÁJL MÁS ÚTON IS MEGVAN: az
      info@ fiókot a Várható beérkezések figyelője is olvassa, és a kettő saját
      kulcs-névtérben ír (lásd `invoice-collection.repository.ts`).
    */
    const collected = (origin: string) => origin.startsWith("COLLECTED_");
    /*
      A BESZERZÉSI SZÁMLÁHOZ CSATOLT KÉP (acrobot 28111, kártya 5ec62e35): a
      fájl egy rögzített beszerzési számla eredetije, nem egy terheléshez
      feltöltött, párosításra váró dokumentum. Ezért a SZÁMLA adataival jelölt
      (a mai száma, kelte, pénzneme és szállítója), a kelte szerint esik a
      hónapba, és ha a számla NAV-sorból jött, annak a kulcsát kapja: a kettő
      egy jelölt lesz, a NAV-sor eredetije a kép.
    */
    const navKeyByPurchase = new Map<string, string>();
    for (const invoice of nav)
      if (invoice.purchaseInvoiceId && keys.has(invoice.id))
        navKeyByPurchase.set(invoice.purchaseInvoiceId, keys.get(invoice.id)!);
    const pdfIds = await this.pdfContentIds(mailbox.map((d) => d.id));
    // egy dokumentum betöltési adatai: az eredmény, a könyvelt számla, az olvasat, a dátum (tiszta számolás, mellékhatás nélkül)
    const prepare = (document: (typeof mailbox)[number]) => {
      const result =
        document.importResult as unknown as SupplierInvoiceImportResult | null;
      // A CANCELLED OR DRAFT INVOICE'S SCAN IS NOT A CANDIDATE AT ALL
      // (barracuda's #1621 review, acrobot 28147). An undone recording must
      // never pair with a debit, and as a loose upload it would stand in every
      // month under its file name; on a cancellation the invoice is recorded
      // again and the scan attached to the new one. ONLY THE ATTACHED SCAN
      // (origin UPLOAD): any other document linked to a not-posted invoice
      // falls back to standing on its own reading, so a mailbox PDF's debit
      // keeps its candidate (acrobot 28151).
      // a DRAFT is a recorded invoice too (only its stock waits): its scan pairs like a posted one
      const posted =
        document.purchaseInvoice?.status === "POSTED" ||
        document.purchaseInvoice?.status === "DRAFT";
      const linked = posted ? document.purchaseInvoice : null;
      // a terheléshez feltöltött fájl; a számlához csatolt kép nem ilyen
      const upload = document.origin === "UPLOAD" && !linked;
      // az általános olvasó eredménye: csak a szám és a szállító adószáma
      const reading = result
        ? null
        : (document.textReading as {
            invoiceNumber: string | null;
            supplierTaxNumber: string | null;
            bankReference?: string | null;
            /** a Számlázz.hu továbbítás ennyit tud még (`szamlazz-feeds.service.ts`) */
            supplierName?: string;
            gross?: string;
            currency?: string;
            cardPayment?: {
              amount: string;
              currency: string;
              partner: string;
              debitIds?: string[];
            } | null;
          } | null);
      // a kártyás fizetéshez illesztett NAV nélküli számla: a fizetés összege,
      // devizája és partnere a bruttó, a pénznem és a szállító (acrobot 25666)
      const card = reading?.cardPayment ?? null;
      const date = linked
        ? day(linked.invoiceDate)
        : (result?.invoiceDate ??
          (upload
            ? day(document.createdAt)
            : reading
              ? day(document.receivedAt ?? document.createdAt)
              : null));
      return { result, posted, linked, upload, reading, card, date };
    };
    const exclusionOf = (
      document: (typeof mailbox)[number],
      p: ReturnType<typeof prepare>,
      otherContent: ReadonlyMap<string, readonly string[]>,
    ) =>
      loaderExclusion({
        origin: document.origin,
        sha256: document.sha256,
        fileName: document.fileName,
        linkedToUnpostedPurchase: !!document.purchaseInvoice && !p.posted,
        linked: !!p.linked,
        upload: p.upload,
        otherContent,
        date: p.date,
        hasResult: !!p.result,
        hasReading: !!p.reading,
        from,
        to,
      });
    /*
      A BEGYŰJTÖTT MÁSOLAT CSAK AKKOR KIESIK, HA A MÁSIK ÚT DOKUMENTUMA MARAD JELÖLT. Eddig akkor is kiesett, ha a másik
      út dokumentuma maga esett ki más okból (pl. egy nem könyvelt beszerzés feltöltése): akkor a számla SEMMILYEN alakban
      nem maradt jelölt (niceshops, 2026-11-12). A másik utak a begyűjtöttekre sosem hivatkoznak, ezért az ő kizárásuk
      független a másolatoktól, és előre kiszámolható.
    */
    const survivors = survivingOtherPaths(
      mailbox.map((document) => {
        const p = prepare(document);
        return {
          id: document.id,
          sha256: document.sha256,
          collected: collected(document.origin),
          candidateCapable:
            !collected(document.origin) &&
            !exclusionOf(document, p, new Map()) &&
            !!p.date,
        };
      }),
    );
    for (const document of mailbox) {
      const { result, linked, upload, reading, card, date } = prepare(document);
      // minden kizárás egy helyen, okkal (`loaderExclusion`); a sorrendjük az eredeti `continue`-ké
      const exclusion = exclusionOf(document, prepare(document), survivors);
      if (exclusion) excluded.set(document.id, exclusion);
      // a `NO_DATE` kizárás a típusnak is: innen a dátum biztosan van
      if (exclusion || !date) continue;
      const foreign =
        (result?.supplier.country && result.supplier.country !== "HU") ||
        (result?.supplier.vatId && !result.supplier.vatId.startsWith("HU"));
      documents.push({
        id: document.id,
        source:
          document.origin === "COLLECTED_DRIVE"
            ? "DRIVE"
            : document.origin === "SZAMLAZZ_FEED"
              ? "SZAMLAZZ"
              : document.origin !== "UPLOAD"
                ? "MAILBOX"
                : document.uploadKind === "PREMIUM_NOTICE"
                  ? "PREMIUM_NOTICE"
                  : "UPLOAD",
        // a fájlnév nem szám: külön mezőben áll (kártya 847bca33)
        number:
          linked?.supplierInvoiceNumber ??
          result?.invoiceNumber ??
          reading?.invoiceNumber ??
          "",
        ...(upload ? { fileName: document.fileName } : {}),
        // egy bankszámlaszám (IBAN) nem hivatkozás: minden fizetésben ott áll
        references:
          reading?.bankReference && !looksLikeBankAccount(reading.bankReference)
            ? [reading.bankReference]
            : [],
        date,
        ...(linked || result?.invoiceDate ? {} : { dateIsArrival: true }),
        // a Számlázz.hu továbbítás a bruttót is hozza; a postafiók csak nettót
        // olvas ki, ami EU-s (fordítottan adózó) szállítónál a bruttó is; a
        // kártyás vásárlás visszaigazolása a saját összegét hozza
        gross:
          reading?.gross != null
            ? new Prisma.Decimal(reading.gross)
            : foreign && result?.netTotal != null
              ? new Prisma.Decimal(result.netTotal)
              : card
                ? new Prisma.Decimal(card.amount)
                : null,
        currency:
          linked?.currency ??
          result?.currency ??
          reading?.currency ??
          card?.currency ??
          "HUF",
        supplierName:
          linked?.supplier.name ??
          result?.supplier.name ??
          reading?.supplierName ??
          card?.partner ??
          "",
        supplierTaxNumber:
          linked?.supplier.taxNumber ??
          result?.supplier.vatId ??
          reading?.supplierTaxNumber ??
          null,
        supplierAccounts:
          accountsByTaxBase.get(
            taxBase(
              linked?.supplier.taxNumber ??
                result?.supplier.vatId ??
                reading?.supplierTaxNumber,
            ),
          ) ?? [],
        kind:
          document.uploadKind === "PREMIUM_NOTICE"
            ? "PREMIUM_NOTICE"
            : document.kind === "PROFORMA"
              ? "PROFORMA"
              : "INVOICE",
        payee: (document.payeeCheck as Payee | null) ?? "UNKNOWN",
        payeeMarked: document.payeeMarkedAt !== null,
        hasOriginal: true,
        originalIsPdf: pdfIds.has(document.id),
        identities: document.sha256 ? [`sha:${document.sha256}`] : [],
        ...(card?.debitIds?.length ? { cardPaymentIds: card.debitIds } : {}),
        ...(cardPaidIds.has(document.id) ? { cardPaid: true } : {}),
        ...(paperMarkedIds.has(document.id) ? { paperMarked: true } : {}),
      });
      keys.set(
        document.id,
        linked
          ? (navKeyByPurchase.get(document.purchaseInvoiceId!) ??
              invoiceKey(
                linked.supplierInvoiceNumber,
                linked.supplier.taxNumber,
                linked.supplier.name,
              ))
          : invoiceKey(
              result?.invoiceNumber ?? reading?.invoiceNumber ?? "",
              result?.supplier.vatId ?? reading?.supplierTaxNumber,
              result?.supplier.name ?? reading?.supplierName ?? "",
            ),
      );
      const last = documents[documents.length - 1]!;
      const base = taxBase(
        result?.supplier.vatId ?? reading?.supplierTaxNumber,
      );
      if (!last.supplierName && base) nameless.push({ document: last, base });
    }
    await this.nameFromTaxRegistry(nameless, suppliers);
    for (const settlement of foxpost)
      documents.push({
        id: settlement.id,
        source: "SETTLEMENT",
        number: settlement.invoiceNumber ?? "",
        date: day(settlement.invoiceIssueDate)!,
        gross: settlement.invoiceGrossAmount,
        currency: settlement.currency,
        supplierName: "Foxpost",
        supplierAccounts: [],
        kind: "INVOICE",
        payee: "COMPANY",
        // az elszámolás PDF-je maga a számla, és tárolva van
        hasOriginal: true,
      });
    for (const settlement of foxpost)
      keys.set(
        settlement.id,
        invoiceKey(settlement.invoiceNumber ?? "", FOXPOST_TAX_BASE, "Foxpost"),
      );
    for (const invoice of gls)
      documents.push({
        id: invoice.id,
        source: "SETTLEMENT",
        number: invoice.invoiceNumber,
        date: day(invoice.invoiceDate)!,
        gross: invoice.feeTotal,
        currency: invoice.currency,
        supplierName: "GLS",
        supplierAccounts: [],
        kind: "INVOICE",
        payee: "COMPANY",
        // NEM EREDETI, mérve egy augusztusi „GLS - Számla és Számlamelléklet”
        // levélen: a számla maga az InvoiceDocument_*.xml (APEH e-számla, a mi
        // adószámunkkal), a tárolt xlsx a részletezése. Az XML-t ma nem
        // tároljuk, tehát a GLS-sor a NAV-on át párosodik, eredeti nélkül.
        hasOriginal: false,
      });
    for (const invoice of gls)
      keys.set(
        invoice.id,
        invoiceKey(invoice.invoiceNumber, GLS_TAX_BASE, "GLS"),
      );
    // a kézzel „Nem könyvelendő”-nek jelölt számlák (Balázs, 2026-10-26)
    const notBookable = await this.database.incomingBillingDocument.findMany({
      where: { notBookable: true },
      select: {
        sourceDocumentId: true,
        documentNumber: true,
        supplierTaxNumber: true,
        supplierEuTaxNumber: true,
        supplierName: true,
      },
    });
    // the other rows of the marked invoices, when one was recorded twice
    const standing = await this.database.incomingBillingDocument.findMany({
      where: {
        notBookable: false,
        cancelled: false,
        documentNumber: { in: notBookable.map((row) => row.documentNumber) },
      },
      select: {
        sourceDocumentId: true,
        documentNumber: true,
        supplierTaxNumber: true,
        supplierEuTaxNumber: true,
        supplierName: true,
      },
    });
    const { kept, removed } = splitNotBookable(documents, keys, {
      sourceDocumentIds: new Set(
        notBookable.flatMap((row) => row.sourceDocumentId ?? []),
      ),
      keys: new Set(notBookable.map(notBookableKeyOf)),
      standing: {
        sourceDocumentIds: new Set(
          standing.flatMap((row) => row.sourceDocumentId ?? []),
        ),
        keys: new Set(standing.map(notBookableKeyOf)),
      },
    });
    for (const { document, via } of removed)
      excluded.set(document.id, { code: "NOT_BOOKABLE_MARK", detail: via });
    return { documents: mergeSameInvoice(kept, keys), excluded };
  }

  /**
   * A DOKUMENTUMOK TARTALOM-LENYOMATA ÉS EREDETE (a jelölt-vizsgálathoz): az összevont jelölt tagjainak azonosítója, eredete
   * és `sha256`-ja, tartalom és fájlnév NÉLKÜL. A közös fájl-lenyomat így tagonként látszik (melyik alias hozta).
   */
  async documentHashes(
    ids: readonly string[],
  ): Promise<{ id: string; origin: string; sha256: string }[]> {
    if (ids.length === 0) return [];
    return this.database.incomingSupplierDocument.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, origin: true, sha256: true },
    });
  }

  /** Egy tárolt dokumentum, amennyi a betöltő lekérdezésének magyarázatához kell. Nincs ilyen azonosító: null. */
  async queryFields(id: string): Promise<{
    reviewState: string | null;
    status: string;
    kind: string | null;
    origin: string;
  } | null> {
    return this.database.incomingSupplierDocument.findUnique({
      where: { id },
      select: { reviewState: true, status: true, kind: true, origin: true },
    });
  }

  /**
   * AZ EREDETI FÁJLOK A KÖNYVELŐI CSOMAGHOZ: a postafiókos és a feltöltött
   * dokumentum, valamint a Foxpost-elszámolás PDF-je. A NAV-sornak és a
   * GLS-számlának nincs tárolt eredetije, azok itt nem is szerepelnek.
   */
  /**
   * A HAVI CSOMAG ADAT-JELÖLÉSÉHEZ (kártya e4c3b0fb): a Számlázz.hu feed sorai
   * (melyik számla NEM csak postafiókos) és a dokumentumok tárolt olvasata.
   */
  async packageReadings(ids: readonly string[]): Promise<{
    feed: { sourceDocumentId: string | null; documentNumber: string }[];
    readings: Map<string, StoredReading>;
  }> {
    const [feed, readings] = await Promise.all([
      this.database.incomingBillingDocument.findMany({
        where: { source: "SZAMLAZZ" },
        select: { sourceDocumentId: true, documentNumber: true },
      }),
      ids.length
        ? this.database.incomingDocumentReading.findMany({
            where: { documentId: { in: [...ids] } },
          })
        : Promise.resolve([]),
    ]);
    return {
      feed,
      readings: new Map(readings.map((row) => [row.documentId, row])),
    };
  }

  /**
   * A KÖNYVELŐI CSOMAG BEJÖVŐ SZÁMLÁI: a hónap minden nem sztornózott és
   * könyvelendő bejövő számlája a SZÁMLA KELTE (`issueDate`) szerint, fizetve
   * vagy sem (Balázs, 2026-11-04 07:11 UTC: nem a teljesítés napja dönt; a
   * #2002 óta az döntött, és egy szeptemberben teljesített, októberben kelt
   * számla a szeptemberi csomagba esett). A kelte minden bejövő sorban ott
   * van, ezért nincs tartalék ág. A PDF-jelöltek sorrendje ugyanaz, mint a sor letöltésénél: a
   * feed saját dokumentuma, a kézzel csatolt, a begyűjtött.
   *
   * `refs` MINDEN sor (a sztornózott és a nem könyvelendő is, bármely
   * forrásból): ezzel zárja ki a csomag a banki oldalról azt a dokumentumot,
   * amit egy sor már hordoz, vagy tudatosan kimarad.
   */
  async packageBillingRows(month: string): Promise<{
    rows: PackageBillingRow[];
    refs: { sourceDocumentId: string | null; documentNumber: string }[];
  }> {
    const [year, monthNumber] = month.split("-").map(Number) as [
      number,
      number,
    ];
    const range = {
      gte: new Date(Date.UTC(year, monthNumber - 1, 1)),
      lt: new Date(Date.UTC(year, monthNumber, 1)),
    };
    const [rows, refs] = await Promise.all([
      this.database.incomingBillingDocument.findMany({
        where: {
          cancelled: false,
          notBookable: false,
          issueDate: range,
        },
        select: {
          id: true,
          documentNumber: true,
          supplierName: true,
          supplierTaxNumber: true,
          supplierEuTaxNumber: true,
          sourceDocumentId: true,
          hasPdf: true,
          grossAmount: true,
          currency: true,
          issueDate: true,
          paperOriginalAt: true,
          source: true,
          paymentMethod: true,
          paymentsKnown: true,
        },
        orderBy: [{ issueDate: "asc" }, { documentNumber: "asc" }],
      }),
      this.database.incomingBillingDocument.findMany({
        select: { sourceDocumentId: true, documentNumber: true },
      }),
    ]);
    if (rows.length === 0) return { rows: [], refs };
    const [attached, collected] = await Promise.all([
      attachedPdfIds(
        this.database,
        rows.map((row) => row.id),
      ),
      loadCollectedPdfIndex(this.database),
    ]);
    return {
      refs,
      rows: rows.map((row) => ({
        ...row,
        /*
          A FEED SAJÁT DOKUMENTUMA CSAK AKKOR, HA PDF (t-20261202-novemberi-csomag): a Számlázz.hu feed `sourceDocumentId`-ja
          `hasPdf` hamis mellett az XML-adatlapra mutat. A csomag eddig azt vette első fájlnak, és a borító „nem PDF, nincs benne”-t
          írt egy olyan számlára, aminek a PDF-je egyszerűen nem érkezett meg (2026-11: a hiányzó 8 mind ilyen). Ugyanaz a szabály,
          mint a #2800 és a #2805 olvasóinál (`pdfIdsToRead`): így a jelzés „a PDF hiányzik”.
        */
        pdfIds: pdfIdsToRead(row, { attached, collected }),
      })),
    };
  }

  /**
   * A LEVONÁSSAL RENDEZETT SZÁMLÁK (task os-hianyzo-szamlak-unpaid, 2026-11-11: a Foxpost FX és a GLS HU számlák a csomag-ellenőrzés
   * "kifizetetlen" listáján álltak, holott az utánvét-elszámolásból vonódnak le, nem bankból; Balázs "összevisszaság" kérdése).
   *
   *  - FOXPOST: az elszámolás sora maga hordozza a levont számlát (`invoiceNumber`, `invoiceGrossAmount`), a beszedett utánvétet és az
   *    utalt összeget. Levonásnak CSAK AKKOR számít, ha kijön a számtan: beszedett - számla = utalt (1 Ft tűréssel). Egy sor, aminek az
   *    összege nem jön ki, vagy hiányzik valamelyik érték, nem bizonyít semmit.
   *  - GLS: a Kompenzációs értesítő (`GlsCompensationLetter`) a beszámított GLS-számlákat sorolja (`references`). Egy számla VÉGLEGESEN
   *    levont, ha egy olyan levél sorolja, ahol a maradvány 0 (a levélnek a parser is ellenőrzi a két összegét). A maradványos levél
   *    számlái NEM kerülnek ide: egy későbbi levél számítja be a hátralékot, és a konzervatív hiba az, hogy fizetetlennek marad.
   *
   * A számok normalizáltak (szóköz nélkül, nagybetűvel); a hívó az adószám-törzset is ellenőrzi.
   * A Foxpost-sor státusza COMPLETED vagy NEEDS_REVIEW (utóbbi: a sorok közül vár ember, a levonás számtana attól még kijön).
   */
  async settledByDeduction(): Promise<{
    foxpost: ReadonlySet<string>;
    gls: ReadonlySet<string>;
  }> {
    const [foxpost, gls] = await Promise.all([
      this.database.foxpostSettlement.findMany({
        where: {
          invoiceNumber: { not: null },
          // NEEDS_REVIEW IS INCLUDED ON PURPOSE (acrobot 2026-11-11, FX01082949): it means COD LINES wait for a person (an order that is not
          // matched yet), not that the deduction is doubtful: the invoice, the collected sum and the transferred sum come from the settlement's
          // own document, and the sum below is checked. PROCESSING (not read yet) and ERROR are not evidence.
          status: { in: ["COMPLETED", "NEEDS_REVIEW"] },
        },
        select: {
          invoiceNumber: true,
          collectedAmount: true,
          invoiceGrossAmount: true,
          transferredAmount: true,
        },
      }),
      this.database.glsCompensationLetter.findMany({
        where: { remaining: 0 },
        select: { references: true },
      }),
    ]);
    const normal = (value: string) => value.replace(/\s+/g, "").toUpperCase();
    return {
      foxpost: new Set(
        foxpost
          .filter(
            (row) =>
              row.collectedAmount !== null &&
              row.invoiceGrossAmount !== null &&
              row.transferredAmount !== null &&
              row.collectedAmount
                .minus(row.invoiceGrossAmount)
                .minus(row.transferredAmount)
                .abs()
                .lte(1),
          )
          .map((row) => normal(row.invoiceNumber!)),
      ),
      gls: new Set(gls.flatMap((letter) => letter.references.map(normal))),
    };
  }

  async originals(
    ids: readonly string[],
  ): Promise<Map<string, { fileName: string; content: Uint8Array }>> {
    if (ids.length === 0) return new Map();
    const [documents, settlements] = await Promise.all([
      this.database.incomingSupplierDocument.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true, fileName: true, content: true },
      }),
      this.database.foxpostSettlement.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true, pdfFileName: true, pdfContent: true },
      }),
    ]);
    return new Map([
      ...documents.map(
        (row) =>
          [row.id, { fileName: row.fileName, content: row.content }] as const,
      ),
      ...settlements.map(
        (row) =>
          [
            row.id,
            { fileName: row.pdfFileName, content: row.pdfContent },
          ] as const,
      ),
    ]);
  }

  /**
   * UGYANAZOK A FÁJLOK, mint az `originals`, de csak az ELSŐ ÖT BÁJT: a hónap
   * lapja a PDF-fejlécet nézi (`%PDF-`), és a teljes tartalmat (több száz
   * fájl) nem érdemes behúzni egy lap-kéréshez. A kulcsok és a fájlnév
   * ugyanazok, a `content` rövid.
   */
  async originalHeads(
    ids: readonly string[],
  ): Promise<Map<string, { fileName: string; content: Uint8Array }>> {
    if (ids.length === 0) return new Map();
    const [documents, settlements] = await Promise.all([
      this.database.$queryRaw<
        { id: string; fileName: string; head: Uint8Array }[]
      >`
        SELECT "id", "fileName", substring("content" from 1 for 5) AS "head"
        FROM "IncomingSupplierDocument" WHERE "id" = ANY(${[...ids]})`,
      this.database.$queryRaw<
        { id: string; fileName: string; head: Uint8Array }[]
      >`
        SELECT "id", "pdfFileName" AS "fileName",
               substring("pdfContent" from 1 for 5) AS "head"
        FROM "FoxpostSettlement" WHERE "id" = ANY(${[...ids]})`,
    ]);
    return new Map(
      [...documents, ...settlements].map((row) => [
        row.id,
        { fileName: row.fileName, content: row.head },
      ]),
    );
  }

  /**
   * A DRAWERBŐL FELTÖLTÖTT SZÁMLA (acrobot 25274): a postafiókkal közös táblába
   * kerül, UPLOAD származással és várható beérkezés NÉLKÜL, tehát a bevételezési
   * láncba nem jut. Ugyanabban a tranzakcióban a terheléshez párosul (kézzel),
   * és az auditnapló is megkapja.
   */
  /**
   * A szállító NAV-számlaszámai (adószám-törzs szerint): az általános olvasó
   * ebből tudja, melyik szám a számláé (ugyanaz, mint a begyűjtésnél).
   */
  async navNumbers(supplierTaxBase: string): Promise<string[]> {
    if (!/^\d{8}$/.test(supplierTaxBase)) return [];
    const rows = await this.database.navIncomingInvoice.findMany({
      where: {
        supplierTaxNumber: { startsWith: supplierTaxBase },
        invoiceOperation: "CREATE",
      },
      select: { navInvoiceNumber: true },
    });
    return rows.map((row) => row.navInvoiceNumber);
  }

  /**
   * Az ismert bejövő számlaszámok (NAV, Számlázz.hu, rögzített beszerzés): a
   * feltöltés ugyanazzal a listával olvas, mint a begyűjtés.
   */
  knownNumbers(): Promise<KnownInvoiceNumber[]> {
    return new InvoiceCollectionRepository().knownNumbers();
  }

  async uploadAndPair(input: {
    bankTransactionId: string;
    fileName: string;
    content: Buffer;
    sha256: string;
    kind: "INVOICE" | "PREMIUM_NOTICE";
    importResult: SupplierInvoiceImportResult | null;
    /** Az általános olvasó eredménye, ha a szállítói minta nem ismerte fel. */
    textReading: InvoiceTextReading | null;
    payee: Payee;
    userId: string;
  }): Promise<string> {
    return this.database.$transaction(async (transaction) => {
      // the same invoice recorded as a purchase: this copy is its document
      const purchaseInvoiceId =
        input.kind === "INVOICE"
          ? await postedPurchaseForArrival(transaction, {
              importResult: input.importResult,
              textReading: input.textReading,
              kind:
                input.importResult?.documentKind === "PROFORMA"
                  ? "PROFORMA"
                  : "INVOICE",
            })
          : null;
      const document = await transaction.incomingSupplierDocument.create({
        data: {
          purchaseInvoiceId,
          gmailMessageId: `upload:${input.sha256}:${Date.now()}`,
          fileName: input.fileName,
          sizeBytes: input.content.length,
          sha256: input.sha256,
          content: new Uint8Array(input.content),
          status: input.importResult ? "READ" : "FAILED",
          kind:
            input.importResult?.documentKind === "PROFORMA"
              ? "PROFORMA"
              : "INVOICE",
          importResult: (input.importResult ??
            undefined) as unknown as Prisma.InputJsonValue,
          textReading: (input.textReading ??
            undefined) as unknown as Prisma.InputJsonValue,
          payeeCheck: input.payee,
          origin: "UPLOAD",
          uploadKind: input.kind,
          uploadedByUserId: input.userId,
        },
        select: { id: true },
      });
      const source =
        input.kind === "PREMIUM_NOTICE" ? "PREMIUM_NOTICE" : "UPLOAD";
      await transaction.bankTransactionMatch.create({
        data: {
          bankTransactionId: input.bankTransactionId,
          documentId: document.id,
          documentSource: source,
          pairedByUserId: input.userId,
        },
      });
      await transaction.auditLog.create({
        data: {
          userId: input.userId,
          action: "missing-invoices.uploaded",
          entityType: "BankTransaction",
          entityId: input.bankTransactionId,
          metadata: {
            documentId: document.id,
            fileName: input.fileName,
            kind: input.kind,
            read: input.importResult !== null,
          } as Prisma.InputJsonValue,
        },
      });
      return document.id;
    });
  }

  /** A még nem ellenőrzött postafiók-dokumentumok bájtjai, a vevő-ellenőrzéshez. */
  uncheckedMailboxContent(ids: readonly string[]) {
    return this.database.incomingSupplierDocument.findMany({
      where: { id: { in: [...ids] }, payeeCheck: null },
      select: { id: true, content: true, fileName: true },
    });
  }

  /**
   * A VEVŐ KÉZI JELÖLÉSE, AUDITTAL (acrobot 25633). Csak az írható, aminek a
   * vevője nem ellenőrizhető (UNKNOWN vagy még nem számolt), vagy amit már
   * kézzel jelöltek; a szövegből olvasott COMPANY vagy NOT_COMPANY nem. A
   * feltétel a frissítés WHERE-jében áll, tehát egy közben beolvasott érték sem
   * íródik felül. Visszaadja, hány sort írt (0: nem jelölhető).
   */
  async markPayee(input: {
    documentIds: readonly string[];
    payee: "COMPANY" | "NOT_COMPANY";
    userId: string;
    bankTransactionId: string;
  }): Promise<number> {
    return this.database.$transaction(async (transaction) => {
      const before = await transaction.incomingSupplierDocument.findMany({
        where: { id: { in: [...input.documentIds] } },
        select: { id: true, payeeCheck: true },
      });
      const { count } = await transaction.incomingSupplierDocument.updateMany({
        where: {
          id: { in: [...input.documentIds] },
          OR: [
            { payeeCheck: null },
            { payeeCheck: "UNKNOWN" },
            { payeeMarkedAt: { not: null } },
          ],
        },
        data: {
          payeeCheck: input.payee,
          payeeMarkedAt: new Date(),
          payeeMarkedByUserId: input.userId,
        },
      });
      if (count > 0)
        await transaction.auditLog.create({
          data: {
            userId: input.userId,
            action: "missing-invoices.payee-marked",
            entityType: "IncomingSupplierDocument",
            entityId: before[0]?.id ?? null,
            metadata: {
              bankTransactionId: input.bankTransactionId,
              documentIds: before.map((row) => row.id),
              from: before.map((row) => row.payeeCheck),
              to: input.payee,
            } as Prisma.InputJsonValue,
          },
        });
      return count;
    });
  }

  setPayee(id: string, payee: Payee) {
    return this.database.incomingSupplierDocument.updateMany({
      where: { id, payeeCheck: null },
      data: { payeeCheck: payee },
    });
  }
}

/** Belső jel: az egyenkénti levételnek nem volt mit levennie, a tranzakció (és az audit-sor) visszagördül. */
class NothingToUnpair extends Error {}
