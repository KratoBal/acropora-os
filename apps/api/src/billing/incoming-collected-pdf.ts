import {
  reminderFileName,
  reminderSender,
} from "../missing-invoices/collection/invoice-text.js";
import { SAME_INVOICE } from "./incoming-closed-copy.js";
import { hungarianTaxBase } from "../purchasing/nav-incoming-invoices/nav-incoming-invoice.types.js";

/**
 * A BEJÖVŐ SZÁMLA PDF-JE A BEGYŰJTÉSBŐL, HA A FEED NEM HOZOTT (Balázs, OTP
 * szál, 2026-10-04 08:10 UTC: a KS26/11679 „nincs PDF”-et mutatott, holott a
 * levélből már be volt gyűjtve).
 *
 * Élesen mérve (acrobot, 2026-10-04): 85 bejövő számlából 5-nél küldött PDF-et a
 * Számlázz.hu; a maradék 80-ból 79-hez áll begyűjtött dokumentum, amelynek az
 * olvasott számlaszáma a számla száma.
 *
 * A PÁROSÍTÁS KÉT KULCSON ÁLL, nem egyen: a számlaszám ÉS a szállító adószám-
 * törzse (8 jegy). Két szállító számlaszáma egyezhet (mindkettő a saját
 * sorozatát számozza), tehát a szám egyedül egy MÁSIK cég számláját adhatná
 * ki. Adószám nélküli oldalon nincs párosítás.
 *
 * A FEED PDF-JE ELSŐBBSÉGET KAP: ez csak akkor dönt, ha a feed nem hozott.
 * Csak olvas: a sorokat és a dokumentumokat nem írja.
 *
 * A JAVASOLT (`SUGGESTED`) FÁJL NEM JELÖLT (kártya c6e8632f, barracuda 63706): a Jev javaslata még nem ember által elfogadott
 * kapcsolat, és a kulcsa a fájl TÁROLT olvasatának száma. Egy javasolt, de el nem fogadott fájl így egy sor PDF-je lett volna,
 * csak mert a száma illett; az elfogadás (`reviewState` törlése) után már jelölt.
 */

/** Egy begyűjtött dokumentum, amennyi a párosításhoz kell (a tartalma nélkül). */
export interface CollectedDocument {
  id: string;
  fileName: string;
  createdAt: Date;
  /** Az általános olvasó eredménye (`InvoiceTextReading`). */
  textReading: unknown;
  /** Egy szállítói illesztő teljes olvasata (`SupplierInvoiceImportResult`). */
  importResult: unknown;
  /**
   * A beszerzési számla, amihez kézzel csatolták (5ec62e35). Ugyanarra a
   * kulcsra ez áll elöl: a közvetlen kapcsolat nyer a szám szerinti előtt.
   */
  purchaseInvoiceId?: string | null;
  /** `SUGGESTED`: a javaslat még nincs elfogadva; az ilyen fájl nem kerül az indexbe. */
  reviewState?: string | null;
  /** Az átnézéskor másolatként lezárt fájl a számla soráé, amit ember nevezett meg (`mainDocumentId`), nem azé, amit a száma mond. */
  reviewReason?: string | null;
  mainDocumentId?: string | null;
  /** A levél feladója; egy felszólítás-feladó (`dunning@`) fájlja nem kerül az indexbe. */
  sender?: string | null;
  /** `NOT_VERIFIED`: a levél feladóját semmi nem igazolja, és ember sem fogadta el; az ilyen fájl nem kerül az indexbe. */
  senderCheck?: string | null;
}

/** A számla, amihez a PDF-et keressük. */
export interface BillForPdf {
  /** a bejövő számla sora; nélküle a lezárt másolatok kimaradnak */
  id?: string;
  documentNumber: string;
  supplierTaxNumber: string | null;
  /** A feed saját dokumentuma: azt nem adjuk ki begyűjtöttként. */
  sourceDocumentId: string | null;
}

/** A számlaszám összevetési alakja: szóköz nélkül, nagybetűvel. */
function numberKey(value: string): string {
  return value.replace(/\s/g, "").toUpperCase();
}

export function invoiceKey(
  number: string | null | undefined,
  taxNumber: string | null | undefined,
): string | null {
  if (!number) return null;
  const n = numberKey(number);
  const base = hungarianTaxBase(taxNumber);
  return n && base ? `${n}|${base}` : null;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

/**
 * A dokumentum kulcsai: a szövegolvasó és a szállítói illesztő is mondhat
 * számlaszámot és adószámot (az illesztő a közösségi alakot, `HU12805637`).
 */
function documentKeys(doc: CollectedDocument): string[] {
  if (doc.reviewReason === SAME_INVOICE)
    return doc.mainDocumentId ? [closedCopyKey(doc.mainDocumentId)] : [];
  const reading = record(doc.textReading);
  const imported = record(doc.importResult);
  const supplier = record(imported?.supplier);
  const keys = [
    invoiceKey(text(reading?.invoiceNumber), text(reading?.supplierTaxNumber)),
    invoiceKey(text(imported?.invoiceNumber), text(supplier?.vatId)),
  ];
  return [...new Set(keys.filter((key): key is string => key !== null))];
}

/** A sor lezárt másolatainak kulcsa az indexben; számla-kulccsal nem eshet egybe (abban `|` áll). */
const closedCopyKey = (invoiceId: string) => `copy:${invoiceId}`;

/** PDF-nek látszik-e a fájl neve (a tartalmat a letöltés ellenőrzi). */
export function isPdfFileName(fileName: string): boolean {
  return fileName.toLowerCase().endsWith(".pdf");
}

/**
 * Kulcs -> a dokumentumok azonosítói, a legrégebben gyűjtött elöl. Egyszer
 * épül a listához, így a 85 sor nem 85 lekérdezés.
 */
export function collectedPdfIndex(
  docs: readonly CollectedDocument[],
): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const ordered = [...docs]
    .filter((doc) => isPdfFileName(doc.fileName))
    .filter((doc) => doc.reviewState !== "SUGGESTED")
    /*
      A FIZETÉSI FELSZÓLÍTÁS NEM A SZÁMLA PDF-JE (kártya 67fb09ca): idézi a számla számát, ezért a kulcsa a számláé. Ha a számla-PDF előtt
      érkezne, a legrégebbiként ő állna elöl. A fájlneve vagy a feladója szerint kimarad.
    */
    .filter(
      (doc) => !reminderFileName(doc.fileName) && !reminderSender(doc.sender),
    )
    // innen olvas a kifizetéshez használt számlaszám pótlása is: nem igazolt feladó fájlja nem lehet egy számla PDF-je
    .filter((doc) => doc.senderCheck !== "NOT_VERIFIED")
    .sort(
      (a, b) =>
        Number(Boolean(b.purchaseInvoiceId)) -
          Number(Boolean(a.purchaseInvoiceId)) ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  for (const doc of ordered)
    for (const key of documentKeys(doc)) {
      const ids = index.get(key) ?? [];
      ids.push(doc.id);
      index.set(key, ids);
    }
  return index;
}

/**
 * A számla begyűjtött PDF-jei, párosítási sorrendben (a feed saját
 * dokumentuma nélkül), utánuk az átnézéskor a másolataként lezártak. Üres:
 * nincs ilyen, vagy a számlának nincs magyar adószáma és másolata.
 */
export function collectedPdfIds(
  bill: BillForPdf,
  index: ReadonlyMap<string, readonly string[]>,
): string[] {
  const key = invoiceKey(bill.documentNumber, bill.supplierTaxNumber);
  return [
    ...((key && index.get(key)) || []),
    // last: a closed copy stands in only where the invoice has no PDF of its own
    ...((bill.id && index.get(closedCopyKey(bill.id))) || []),
  ].filter((id) => id !== bill.sourceDocumentId);
}

/** Amennyi adatbázis a betöltéshez kell (a tesztek ezt cserélik). */
export interface CollectedPdfSource {
  incomingSupplierDocument: {
    findMany(args: {
      where: { fileName: { endsWith: string; mode: "insensitive" } };
      select: {
        id: true;
        fileName: true;
        createdAt: true;
        textReading: true;
        importResult: true;
        purchaseInvoiceId: true;
        reviewState: true;
        reviewReason: true;
        mainDocumentId: true;
        sender: true;
        senderCheck: true;
      };
    }): Promise<CollectedDocument[]>;
  };
}

/**
 * A begyűjtött PDF-ek indexe az adatbázisból, a tartalmuk nélkül: csak a
 * kulcsok (számlaszám, adószám) kellenek. A bejövő számlák listája és a
 * beszerzési számlák `hasPdf` mezője ugyanezt olvassa.
 */
export async function loadCollectedPdfIndex(
  database: CollectedPdfSource,
): Promise<Map<string, string[]>> {
  return collectedPdfIndex(
    await database.incomingSupplierDocument.findMany({
      where: { fileName: { endsWith: ".pdf", mode: "insensitive" } },
      select: {
        id: true,
        fileName: true,
        createdAt: true,
        textReading: true,
        importResult: true,
        purchaseInvoiceId: true,
        reviewState: true,
        reviewReason: true,
        mainDocumentId: true,
        sender: true,
        senderCheck: true,
      },
    }),
  );
}
