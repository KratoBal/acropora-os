import { ConflictException } from "@nestjs/common";
import {
  Prisma,
  type IncomingBillingDocument,
  type PrismaClient,
} from "@acropora/database";
import type {
  IncomingDocumentListItem,
  IncomingReadingField,
  IncomingReadingSource,
  IncomingReadingValues,
} from "@acropora/types";

import type { DocumentPairing } from "../missing-invoices/missing-invoices.service.js";
import { incomingKey } from "./billing-duplicates.js";
import {
  moveClosedCopies,
  reopenClosedCopies,
} from "./incoming-closed-copy.js";
import { setOffKeyOf, type SetOffPayment } from "./incoming-set-off.js";
import { invoiceNumberKey } from "./external-billing-one-row.js";
import {
  mailboxOnlyPaidItems,
  toIncomingListItem,
  type ManualPurchasePayment,
} from "./incoming-billing-documents.js";

/**
 * A RÖGZÍTETT BESZERZÉSI SZÁMLA MINT BEJÖVŐ SZÁMLA (kártya 83f31a95, Balázs
 * 2026-10-08 10:58). Ha egy POSTED beszerzési számlát semmilyen más forrás
 * nem ismer (NAV, Számlázz.hu szamlabe, postafiók, Hiányzó számlák), a
 * Bejövő számlák listán saját sort kap „Beszerzésből” eredettel, a hozzá
 * csatolt kép a PDF-je, és „Ellenőrizendő”, amíg ember jóvá nem hagyja,
 * pontosan úgy, mint a postafiókos (külföldi) számla (#1588). Jóváhagyás után
 * `PURCHASE` forrású IncomingBillingDocument lesz belőle.
 *
 * „UGYANAZ A SZÁMLA” egy kulcson: a számlaszám és a szállító adószám-törzse
 * (ennek hiányában a neve), ahogy a duplikáció-ellenőrző (`incomingKey`) is
 * nézi. Más forrás ismeri, ha:
 *   - NAV-sor van hozzá kötve, vagy azonos kulcsú NAV-sor létezik;
 *   - azonos kulcsú IncomingBillingDocument van (Számlázz.hu vagy jóváhagyott
 *     postafiókos);
 *   - azonos kulcsú, NEM a saját képe beérkezett dokumentum van.
 */

export const PURCHASE_SOURCE = "PURCHASE";
export const PURCHASE_ITEM_PREFIX = "purchase:";
/**
 * A beszerzésből jött sor típuskódja. Nem a Számlázz.hu kódjai közül való
 * (SZ, ES, VS...), mert a begyűjtés azokat ismert számnak veszi.
 */
export const PURCHASE_KIND_CODE = "BE";

type Database = Pick<
  PrismaClient,
  | "$queryRaw"
  | "purchaseInvoice"
  | "navIncomingInvoice"
  | "incomingBillingDocument"
  | "incomingSupplierDocument"
>;

/**
 * A JÓVÁHAGYOTT PURCHASE SOROK KÉZI „FIZETVE” JELÖLÉSE (a beszerzési számla azonosítója szerint).
 * Egy lekérés a sorok beszerzési azonosítóira, csak a ténylegesen fizetettre jelöltek jönnek
 * vissza. A mező a forrás: a beszerzési számla a jóváhagyás után is szerkeszthető
 * (`purchase-invoice-edit.service.ts`), ezért a sor nem tárol róla másolatot.
 */
export async function loadManualPurchasePayments(
  database: Pick<PrismaClient, "purchaseInvoice">,
  rows: readonly Pick<IncomingBillingDocument, "source" | "externalId">[],
): Promise<Map<string, ManualPurchasePayment>> {
  const ids = rows
    .filter((row) => row.source === PURCHASE_SOURCE)
    .map((row) => row.externalId);
  if (ids.length === 0) return new Map();
  const paid = await database.purchaseInvoice.findMany({
    where: { id: { in: ids }, isPaid: true },
    select: { id: true, paidAt: true },
  });
  return new Map(
    paid.map((invoice) => [invoice.id, { paidAt: invoice.paidAt }]),
  );
}

/** Egy listára kerülő (még nem jóváhagyott) beszerzési számla. */
export interface PurchaseSubject {
  purchaseInvoiceId: string;
  supplierInvoiceNumber: string;
  invoiceDate: Date;
  dueDate: Date | null;
  currency: string;
  exchangeRate: Prisma.Decimal | null;
  vatRate: Prisma.Decimal | null;
  isPaid: boolean;
  paidAt: Date | null;
  supplierName: string;
  supplierTaxNumber: string | null;
  /** EU-s beszállítónál a `taxNumber` a közösségi adószám */
  supplierIsForeign: boolean;
  net: Prisma.Decimal;
  /** a csatolt képek (a szkennelés PDF-et tárol), a legkorábbi elöl */
  scanIds: string[];
  scanReceivedAt: Date | null;
}

const lineNet = (line: {
  actualQuantity: Prisma.Decimal;
  unitNet: Prisma.Decimal;
  discountPercent: Prisma.Decimal | null;
}) => {
  const gross = line.actualQuantity.times(line.unitNet);
  return line.discountPercent
    ? gross.times(
        new Prisma.Decimal(1).minus(line.discountPercent.dividedBy(100)),
      )
    : gross;
};

/**
 * A BEÉRKEZETT DOKUMENTUM KULCSAI, MINDHÁROM OLVASATBÓL (hétfői lista N3,
 * Hertlein 261685 és 260835, Aquarioom FA00009139). A számlaszám a
 * dokumentumon három helyen állhat: az illesztő eredményében (`importResult`,
 * ahogy a `postedPurchaseForArrival` is elsőként nézi), a szövegolvasóéban
 * (`textReading`), vagy a külföldi számla olvasatában (`IncomingDocumentReading`,
 * #1588; a listán a postafiókos sor ebből veszi a számát). Eddig csak a
 * szövegolvasó számított, és a fenti háromnál az üres volt: a postafiókos és a
 * beszerzési sor egyszerre állt a listán. Bármelyik kulcs egyezése elég.
 */
export function arrivalKeys(document: {
  importResult?: unknown;
  textReading?: unknown;
  reading?: {
    documentNumber: string | null;
    supplierTaxNumber: string | null;
    supplierEuTaxNumber: string | null;
    supplierName: string | null;
  } | null;
}): string[] {
  // az üres számot az `incomingKey` maga utasítja el
  const text = (field: unknown) => (typeof field === "string" ? field : null);
  const adapter = document.importResult as {
    invoiceNumber?: unknown;
    supplier?: { name?: unknown; vatId?: unknown } | null;
  } | null;
  const reader = document.textReading as {
    invoiceNumber?: unknown;
    supplierTaxNumber?: unknown;
    supplierName?: unknown;
  } | null;
  const reading = document.reading;
  const candidates: [string | null, string | null, string][] = [
    [
      text(adapter?.invoiceNumber),
      text(adapter?.supplier?.vatId),
      text(adapter?.supplier?.name) ?? "",
    ],
    [
      text(reader?.invoiceNumber),
      text(reader?.supplierTaxNumber),
      text(reader?.supplierName) ?? "",
    ],
    [
      text(reading?.documentNumber),
      text(reading?.supplierTaxNumber) ?? text(reading?.supplierEuTaxNumber),
      text(reading?.supplierName) ?? "",
    ],
  ];
  return candidates.flatMap(([number, tax, name]) => {
    const key = number ? incomingKey(number, tax, name) : null;
    return key ? [key] : [];
  });
}

/**
 * A listára kerülő beszerzési számlák: POSTED vagy DRAFT (a piszkozat valós, beérkezett számla, csak a készlete vár), még nincs jóváhagyott sora,
 * és más forrás nem ismeri. `only` megadásával egyetlen számlát néz (az
 * ellenőrző lap ugyanezen a feltételen megy, mint a lista).
 */
export async function loadPurchaseSubjects(
  database: Database,
  only?: string,
): Promise<PurchaseSubject[]> {
  const invoices = await database.purchaseInvoice.findMany({
    where: {
      status: { in: ["POSTED", "DRAFT"] },
      navIncomingInvoice: { is: null },
      ...(only ? { id: only } : {}),
    },
    select: {
      id: true,
      supplierInvoiceNumber: true,
      invoiceDate: true,
      dueDate: true,
      currency: true,
      exchangeRate: true,
      vatRate: true,
      isPaid: true,
      paidAt: true,
      source: true,
      supplier: { select: { name: true, taxNumber: true } },
      lines: {
        select: { actualQuantity: true, unitNet: true, discountPercent: true },
      },
      scanDocuments: {
        select: { id: true, receivedAt: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!invoices.length) return [];

  /*
    CSAK A JELÖLTEK SZÁMAIRA (kártya 2408d6ad, barracuda #1643): a NAV-sorok,
    a bejövő sorok és a beérkezett dokumentumok közül csak azokat töltjük be,
    amiknek a száma a kulcs alakjára hozva (szóköz nélkül, nagybetűvel) egy
    jelölt számával egyezik. Egy lapnál (`only`) ez egyetlen szám, nem a
    teljes NAV-tábla. A kulcs ezután ugyanúgy a szállítót is egyezteti.
  */
  const numbers = [
    ...new Set(
      invoices.map((invoice) =>
        invoiceNumberKey(invoice.supplierInvoiceNumber),
      ),
    ),
  ];
  const ids = async (query: Promise<{ id: string }[]>) =>
    (await query).map((row) => row.id);
  const [navIds, rowIds, documentIds] = await Promise.all([
    ids(database.$queryRaw<{ id: string }[]>`
      SELECT id FROM "NavIncomingInvoice"
      WHERE "invoiceOperation" = 'CREATE'
        AND ${NUMBER_KEY_SQL("navInvoiceNumber")} = ANY(${numbers})`),
    ids(database.$queryRaw<{ id: string }[]>`
      SELECT id FROM "IncomingBillingDocument"
      WHERE ${NUMBER_KEY_SQL("documentNumber")} = ANY(${numbers})`),
    ids(database.$queryRaw<{ id: string }[]>`
      SELECT d.id FROM "IncomingSupplierDocument" d
      LEFT JOIN "IncomingDocumentReading" r ON r."documentId" = d.id
      WHERE d."purchaseInvoiceId" IS NULL
        -- an unverified sender's file is no proof that the invoice came
        AND d."senderCheck" IS DISTINCT FROM 'NOT_VERIFIED'
        AND (
          upper(regexp_replace(d."importResult"->>'invoiceNumber', '\\s', '', 'g')) = ANY(${numbers})
          OR upper(regexp_replace(d."textReading"->>'invoiceNumber', '\\s', '', 'g')) = ANY(${numbers})
          OR upper(regexp_replace(r."documentNumber", '\\s', '', 'g')) = ANY(${numbers})
        )`),
  ]);
  const [nav, rows, documents] = await Promise.all([
    database.navIncomingInvoice.findMany({
      where: { id: { in: navIds } },
      select: {
        navInvoiceNumber: true,
        supplierTaxNumber: true,
        supplierName: true,
      },
    }),
    database.incomingBillingDocument.findMany({
      where: { id: { in: rowIds } },
      select: {
        source: true,
        externalId: true,
        documentNumber: true,
        supplierTaxNumber: true,
        supplierEuTaxNumber: true,
        supplierName: true,
      },
    }),
    // a beérkezett, NEM beszerzéshez kötött dokumentumok olvasott kulcsa
    database.incomingSupplierDocument.findMany({
      where: { id: { in: documentIds } },
      select: {
        importResult: true,
        textReading: true,
        reading: {
          select: {
            documentNumber: true,
            supplierTaxNumber: true,
            supplierEuTaxNumber: true,
            supplierName: true,
          },
        },
      },
    }),
  ]);

  /*
    THE APPROVED ONES BY THEIR PURCHASE, NOT BY NUMBER (barracuda's #1649
    review): a PURCHASE row carries the number the reviewer approved, which
    may differ from the recording's (KIT-0123 approved as KIT0123/A). Found by
    number, such a row would be missed, and the purchase would be listed for
    review again.
  */
  const approved = new Set(
    (
      await database.incomingBillingDocument.findMany({
        where: {
          source: PURCHASE_SOURCE,
          externalId: { in: invoices.map((invoice) => invoice.id) },
        },
        select: { externalId: true },
      })
    ).map((row) => row.externalId),
  );
  const known = new Set<string>();
  const add = (key: string | null) => key && known.add(key);
  for (const row of nav)
    add(
      incomingKey(
        row.navInvoiceNumber,
        row.supplierTaxNumber,
        row.supplierName,
      ),
    );
  for (const row of rows)
    if (row.source !== PURCHASE_SOURCE)
      add(
        incomingKey(
          row.documentNumber,
          row.supplierTaxNumber ?? row.supplierEuTaxNumber,
          row.supplierName,
        ),
      );
  for (const document of documents)
    for (const key of arrivalKeys(document)) add(key);

  return invoices
    .filter((invoice) => !approved.has(invoice.id))
    .filter((invoice) => {
      const key = incomingKey(
        invoice.supplierInvoiceNumber,
        invoice.supplier.taxNumber,
        invoice.supplier.name,
      );
      return !key || !known.has(key);
    })
    .map((invoice) => ({
      purchaseInvoiceId: invoice.id,
      supplierInvoiceNumber: invoice.supplierInvoiceNumber,
      invoiceDate: invoice.invoiceDate,
      dueDate: invoice.dueDate,
      currency: invoice.currency,
      exchangeRate: invoice.exchangeRate,
      vatRate: invoice.vatRate,
      isPaid: invoice.isPaid,
      paidAt: invoice.paidAt,
      supplierName: invoice.supplier.name,
      supplierTaxNumber: invoice.supplier.taxNumber,
      supplierIsForeign: invoice.source === "EU",
      net: invoice.lines.reduce(
        (sum, line) => sum.plus(lineNet(line)),
        new Prisma.Decimal(0),
      ),
      scanIds: invoice.scanDocuments.map((scan) => scan.id),
      scanReceivedAt:
        invoice.scanDocuments[0]?.receivedAt ??
        invoice.scanDocuments[0]?.createdAt ??
        null,
    }));
}

const iso = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

/**
 * A BESZERZÉSBŐL KITÖLTÖTT OLVASAT: amit a rögzítés tud. A nettó a sorokból
 * (ahogy a beszerzés összesítője), az ÁFA a számla kulcsából, a bruttó a
 * kettő összege; kulcs nélkül (például fordított adózás) az ÁFA és a bruttó
 * üres, azt az ellenőrző tölti. A teljesítés napja nem rögzített adat.
 */
export function purchaseReading(subject: PurchaseSubject): {
  values: IncomingReadingValues;
  sources: Partial<Record<IncomingReadingField, IncomingReadingSource>>;
} {
  const net = subject.net.toDecimalPlaces(2);
  const vat = subject.vatRate
    ? net.times(subject.vatRate).dividedBy(100).toDecimalPlaces(2)
    : null;
  const values: IncomingReadingValues = {
    supplierName: subject.supplierName,
    supplierTaxNumber: subject.supplierIsForeign
      ? null
      : subject.supplierTaxNumber,
    supplierEuTaxNumber: subject.supplierIsForeign
      ? subject.supplierTaxNumber
      : null,
    documentNumber: subject.supplierInvoiceNumber,
    issueDate: iso(subject.invoiceDate),
    fulfillmentDate: null,
    dueDate: iso(subject.dueDate),
    currency: subject.currency,
    netAmount: net.toFixed(2),
    vatAmount: vat?.toFixed(2) ?? null,
    grossAmount: vat ? net.plus(vat).toFixed(2) : null,
  };
  const sources: Partial<Record<IncomingReadingField, IncomingReadingSource>> =
    {};
  for (const [field, value] of Object.entries(values))
    if (value !== null) sources[field as IncomingReadingField] = "PURCHASE";
  return { values, sources };
}

const decimals = (currency: string) =>
  currency.toUpperCase() === "HUF" ? 0 : 2;
const money = (value: Prisma.Decimal, currency: string) =>
  value.toFixed(decimals(currency));

/**
 * A beszerzésből jött, még ellenőrizendő sor a listán. A fizetés a banki
 * párosításból jön, ha a kép párosodott; különben a rögzítés saját
 * „fizetve” jelölése.
 */
export function purchaseListItem(
  subject: PurchaseSubject,
  pairings: ReadonlyMap<string, DocumentPairing>,
  reading?: IncomingReadingValues,
): IncomingDocumentListItem {
  const values = reading ?? purchaseReading(subject).values;
  const currency = values.currency ?? subject.currency;
  const amount = (value: string | null) =>
    value === null ? null : money(new Prisma.Decimal(value), currency);
  const pairing = subject.scanIds
    .map((id) => pairings.get(id))
    .find((found) => found !== undefined);
  const debits = pairing?.debits ?? [];
  const bankPaid = debits.length > 0 && pairing!.paidInFull;
  const gross = amount(values.grossAmount);
  return {
    id: `${PURCHASE_ITEM_PREFIX}${subject.purchaseInvoiceId}`,
    origin: "PURCHASE",
    review: "TO_REVIEW",
    documentNumber: values.documentNumber ?? subject.supplierInvoiceNumber,
    kindCode: PURCHASE_KIND_CODE,
    kindLabel: "Beszerzésből",
    invoiceFormat: null,
    cancelled: false,
    supplierName: values.supplierName ?? subject.supplierName,
    supplierTaxNumber:
      values.supplierTaxNumber ?? values.supplierEuTaxNumber ?? null,
    issueDate: values.issueDate ?? iso(subject.invoiceDate)!,
    fulfillmentDate: values.fulfillmentDate,
    dueDate: values.dueDate,
    paymentMethod: null,
    currency,
    exchangeRate: subject.exchangeRate?.toString() ?? null,
    netAmount: amount(values.netAmount),
    vatAmount: amount(values.vatAmount),
    grossAmount: gross,
    paymentState: bankPaid || subject.isPaid ? "PAID" : "UNPAID",
    paidAmount: bankPaid || subject.isPaid ? (gross ?? "0") : "0",
    lastPaymentDate: bankPaid
      ? debits.map((d) => d.bookingDate).reduce((a, b) => (a > b ? a : b))
      : iso(subject.paidAt),
    paymentSource: bankPaid ? "BANK_PAIRING" : null,
    paymentConflict: false,
    bankMatch: debits.length
      ? { state: "PAIRED", reason: null, debits }
      : { state: "UNPAIRED", reason: null, debits: [] },
    notBookable: false,
    paperOriginal: false,
    paperOriginalMarkedHere: false,
    hasPdf: subject.scanIds.length > 0,
  };
}

/**
 * A SZÁMLÁZZ.HU FEED LEVÁLTJA A BESZERZÉSBŐL JÖTT SORT (acrobot 28322). Ha egy
 * már jóváhagyott PURCHASE sor után ugyanaz a számla a feedből is megjön, két
 * IncomingBillingDocument állna egy számlára, és a könyvelői csomagba
 * kettőzve mehetne. A feed sora a teljes adattal érkezik (tételek, ÁFA-
 * összesítő, kifizetés), ezért az marad, a PURCHASE sor törlődik, ugyanabban a
 * tranzakcióban, mint a feed írása. Az olvasat ellenőrzött marad, csak a
 * sorra mutató azonosítója nullázódik. A NAV-szinkron bejövő számla-sort nem
 * ír (mérve: IncomingBillingDocument-et csak a feed és a jóváhagyás ír).
 */
export async function supersedePurchaseRows(
  transaction: Pick<
    Prisma.TransactionClient,
    | "incomingBillingDocument"
    | "incomingSupplierDocument"
    | "incomingDocumentReading"
    | "auditLog"
  >,
  feed: {
    externalId: string;
    documentNumber: string;
    supplierTaxNumber: string | null;
    supplierEuTaxNumber: string | null;
    supplierName: string;
  },
): Promise<string[]> {
  const key = incomingKey(
    feed.documentNumber,
    feed.supplierTaxNumber ?? feed.supplierEuTaxNumber,
    feed.supplierName,
  );
  if (!key) return [];
  const rows = await transaction.incomingBillingDocument.findMany({
    where: { source: PURCHASE_SOURCE },
    select: {
      id: true,
      externalId: true,
      documentNumber: true,
      supplierTaxNumber: true,
      supplierEuTaxNumber: true,
      supplierName: true,
      notBookable: true,
      notBookableAt: true,
      paperOriginalAt: true,
    },
  });
  const superseded = rows.filter(
    (row) =>
      incomingKey(
        row.documentNumber,
        row.supplierTaxNumber ?? row.supplierEuTaxNumber,
        row.supplierName,
      ) === key,
  );
  /*
    A „NEM KÖNYVELENDŐ” JELÖLÉS ÁTMEGY A FEED SORÁRA (Balázs, 2026-10-26): a
    jelölés a számláról szól, nem arról a sorról, amelyik épp hordozza. Ha a
    leváltott beszerzési sor jelölt volt, a feed sora is az lesz, különben a
    számla csendben visszakerülne a könyvelői anyagba.
  */
  const marked = superseded.filter((row) => row.notBookable);
  if (marked.length > 0) {
    const first = marked
      .map((row) => row.notBookableAt)
      .filter((at): at is Date => at !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    await transaction.incomingBillingDocument.updateMany({
      where: { source: "SZAMLAZZ", externalId: feed.externalId },
      data: { notBookable: true, notBookableAt: first ?? new Date() },
    });
  }
  /*
    A „PAPÍRON MEGVAN” JELÖLÉS IS ÁTMEGY (barracuda, #2004): ugyanaz a helyzet,
    mint a „nem könyvelendő”-nél. A jelölés a számláról szól; ha a leváltott
    beszerzési sor jelölt volt, és a jelölés a törléssel elveszne, a számla PDF-je
    csendben bekerülne a következő könyvelői csomagba. A legkorábbi időt visszük
    át; a feed sorának saját, már meglévő jelölését nem írjuk felül.
  */
  const firstPaper = superseded
    .map((row) => row.paperOriginalAt)
    .filter((at): at is Date => at !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (firstPaper) {
    await transaction.incomingBillingDocument.updateMany({
      where: {
        source: "SZAMLAZZ",
        externalId: feed.externalId,
        paperOriginalAt: null,
      },
      data: { paperOriginalAt: firstPaper },
    });
  }
  // the feed's row stands in the replaced one's place for its closed copies too
  const feedRow = superseded.length
    ? await transaction.incomingBillingDocument.findUnique({
        where: {
          source_externalId: {
            source: "SZAMLAZZ",
            externalId: feed.externalId,
          },
        },
        select: { id: true },
      })
    : null;
  for (const row of superseded) {
    await transaction.incomingDocumentReading.updateMany({
      where: { incomingBillingDocumentId: row.id },
      data: { incomingBillingDocumentId: null },
    });
    await transaction.incomingBillingDocument.delete({ where: { id: row.id } });
    if (feedRow) await moveClosedCopies(transaction, row.id, feedRow.id);
    await transaction.auditLog.create({
      data: {
        action: "billing.incoming-purchase.superseded",
        entityType: "IncomingBillingDocument",
        entityId: row.id,
        metadata: {
          purchaseInvoiceId: row.externalId,
          feedExternalId: feed.externalId,
          ...(row.notBookable ? { notBookableCarriedOver: true } : {}),
          ...(row.paperOriginalAt ? { paperOriginalCarriedOver: true } : {}),
        },
      },
    });
  }
  return superseded.map((row) => row.id);
}

/**
 * EGY TÁROLT SZÁMLASZÁM A KULCS ALAKJÁRA HOZVA, az adatbázisban: szóközök
 * nélkül, nagybetűvel, ahogy az `invoiceNumberKey` a kódban (93cda6fb,
 * barracuda). A jelöltgyűjtés eddig csak az ÉRKEZŐ számot hozta erre az
 * alakra, így a „SZ 2026/123” alakban tárolt sor kimaradt az „SZ2026/123”
 * mellől, holott a kulcsuk egyezik. Csak a saját oszlopnevekkel hívódik.
 */
const NUMBER_KEY_SQL = (
  column: "documentNumber" | "supplierInvoiceNumber" | "navInvoiceNumber",
) => Prisma.raw(`upper(regexp_replace("${column}", '\\s', '', 'g'))`);

/**
 * A KÉSŐBB ÉRKEZŐ PÉLDÁNY A BESZERZÉSHEZ KÖTŐDIK (kártya 83f31a95, PR 2). Ha
 * egy postafiókból, Drive-ról, a Hiányzó számlák feltöltésén vagy a Várható
 * beérkezéseken át érkező számla kulcsa (szám és adószám-törzs, ahogy az
 * `incomingKey`) egy POSTED vagy DRAFT beszerzési számláé, a dokumentum annak a
 * beszerzésnek a dokumentuma lesz (`purchaseInvoiceId`): a listán a
 * beszerzés sora marad egyetlen sorként, a PDF-jei között ez is, és a
 * jelöltek összevonása is erre a kötésre épít. Csak a számla (`INVOICE`)
 * kötődik: a díjbekérő és az ismeretlen fajtájú dokumentum nem.
 *
 * A kulcs az illesztő eredményéből jön (`importResult`), ha az számot adott,
 * különben a szövegolvasóéból (`textReading`). A jelöltek azok a beszerzések,
 * amiknek a TÁROLT száma is a kulcs alakjára hozva egyezik (`NUMBER_KEY_SQL`,
 * 93cda6fb: „SZ 2026/123” és „SZ2026/123” egy szám); a kulcs a szállítót is
 * egyezteti.
 */
export async function postedPurchaseForArrival(
  database: Pick<Prisma.TransactionClient, "purchaseInvoice" | "$queryRaw">,
  arrival: {
    importResult: unknown;
    textReading: unknown;
    kind: string | null;
  },
): Promise<string | null> {
  // csak a számla kötődik: díjbekérő és ismeretlen fajta nem (acrobot 28369)
  if (arrival.kind !== "INVOICE") return null;
  const adapter = arrival.importResult as {
    invoiceNumber?: string | null;
    supplier?: { name?: string | null; vatId?: string | null };
  } | null;
  const text = arrival.textReading as {
    invoiceNumber?: string | null;
    supplierTaxNumber?: string | null;
    supplierName?: string | null;
  } | null;
  const number = adapter?.invoiceNumber ?? text?.invoiceNumber ?? null;
  if (!number?.trim()) return null;
  const tax = adapter?.invoiceNumber
    ? (adapter.supplier?.vatId ?? null)
    : (text?.supplierTaxNumber ?? null);
  const name = adapter?.invoiceNumber
    ? (adapter.supplier?.name ?? "")
    : (text?.supplierName ?? "");
  const key = incomingKey(number, tax, name);
  if (!key) return null;
  const numberKey = invoiceNumberKey(number);
  const ids = await database.$queryRaw<{ id: string }[]>`
    SELECT id FROM "PurchaseInvoice"
    WHERE status IN ('POSTED', 'DRAFT')
      AND ${NUMBER_KEY_SQL("supplierInvoiceNumber")} = ${numberKey}`;
  const candidates = await database.purchaseInvoice.findMany({
    where: { id: { in: ids.map((row) => row.id) } },
    select: {
      id: true,
      supplierInvoiceNumber: true,
      supplier: { select: { taxNumber: true, name: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  return (
    candidates.find(
      (invoice) =>
        incomingKey(
          invoice.supplierInvoiceNumber,
          invoice.supplier.taxNumber,
          invoice.supplier.name,
        ) === key,
    )?.id ?? null
  );
}

/**
 * EGY SZÁMLA, EGYSZERRE EGY ÍRÓ (acrobot 28369). A beszerzés jóváhagyása és a
 * Számlázz.hu feed írása ugyanarra a számlára versenyezhet: zár nélkül a
 * jóváhagyás nem látja a még nem véglegesített feed-sort, a feed leváltása
 * pedig a még nem véglegesített PURCHASE sort, és két sor marad. A két út
 * ugyanazt a tranzakció-szintű zárat veszi a számla kulcsára (`incomingKey`),
 * tehát a sorrend mindkét irányban determinisztikus: ha a feed az első, a
 * jóváhagyás 409-et kap; ha a jóváhagyás, a feed leváltja a sorát.
 */
type KeyedInvoice = {
  documentNumber: string | null;
  supplierTaxNumber: string | null;
  supplierEuTaxNumber: string | null;
  supplierName: string | null;
};

/** The invoice's key, as the lock and the duplicate check name it. */
const keyOf = (invoice: KeyedInvoice) =>
  incomingKey(
    invoice.documentNumber ?? "",
    invoice.supplierTaxNumber ?? invoice.supplierEuTaxNumber,
    invoice.supplierName ?? "",
  );

export async function lockIncomingKey(
  transaction: Pick<Prisma.TransactionClient, "$executeRaw">,
  invoice: KeyedInvoice,
): Promise<string | null> {
  return (await lockIncomingKeys(transaction, [invoice]))[0] ?? null;
}

/**
 * More than one key, in one sorted order (barracuda's #1648 review): a
 * renumbering holds the old number's key and the new one's, and two writers
 * taking two keys in different orders could deadlock. Returns the keys in the
 * order of the invoices given (null where an invoice has no key).
 */
export async function lockIncomingKeys(
  transaction: Pick<Prisma.TransactionClient, "$executeRaw">,
  invoices: readonly KeyedInvoice[],
): Promise<(string | null)[]> {
  const keys = invoices.map(keyOf);
  const sorted = [
    ...new Set(keys.filter((key): key is string => !!key)),
  ].sort();
  for (const key of sorted)
    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`incoming-key:${key}`}, 0))`;
  return keys;
}

/**
 * Egy NEM beszerzésből jött bejövő sor ugyanazzal a kulccsal (Számlázz.hu vagy
 * jóváhagyott postafiókos sor). Jelöltek azok a sorok, amiknek a TÁROLT száma
 * is a kulcs alakjára hozva egyezik (`NUMBER_KEY_SQL`, 93cda6fb); a kulcs a
 * szállítót is egyezteti.
 */
export async function otherSourceRowFor(
  transaction: Pick<
    Prisma.TransactionClient,
    "incomingBillingDocument" | "$queryRaw"
  >,
  number: string,
  key: string,
): Promise<{ id: string; source: string } | null> {
  return incomingRowFor(transaction, number, key, PURCHASE_SOURCE);
}

/** A bejövő sorok, amiknek a száma a kulcs alakjára hozva ez, a szállítótól függetlenül. */
async function rowsWithNumber(
  transaction: Pick<
    Prisma.TransactionClient,
    "incomingBillingDocument" | "$queryRaw"
  >,
  number: string,
  excludeSource: string | null = null,
) {
  const ids = excludeSource
    ? await transaction.$queryRaw<{ id: string }[]>`
    SELECT id FROM "IncomingBillingDocument"
    WHERE source <> ${excludeSource}
      AND ${NUMBER_KEY_SQL("documentNumber")} = ${invoiceNumberKey(number)}`
    : await transaction.$queryRaw<{ id: string }[]>`
    SELECT id FROM "IncomingBillingDocument"
    WHERE ${NUMBER_KEY_SQL("documentNumber")} = ${invoiceNumberKey(number)}`;
  return transaction.incomingBillingDocument.findMany({
    where: { id: { in: ids.map((row) => row.id) } },
    select: {
      id: true,
      source: true,
      documentNumber: true,
      supplierTaxNumber: true,
      supplierEuTaxNumber: true,
      supplierName: true,
      issueDate: true,
      currency: true,
      grossAmount: true,
    },
  });
}

/**
 * BÁRMELY bejövő sor ugyanazzal a kulccsal (szám és szállító), egy forrás kizárásával vagy anélkül. A postafiókos
 * jóváhagyás ezzel nézi, hogy a számla nincs-e már bent (a niceshops R49010000026240667 kétszer: a 11-05-i levél és a
 * 11-11-i újrafeltöltés két dokumentum, és mindkettő saját sort kapott).
 */
export async function incomingRowFor(
  transaction: Pick<
    Prisma.TransactionClient,
    "incomingBillingDocument" | "$queryRaw"
  >,
  number: string,
  key: string,
  excludeSource: string | null = null,
  /** a saját sor a számjavításnál: a régi kulcson önmagával nem ütközik */
  excludeId: string | null = null,
): Promise<{ id: string; source: string } | null> {
  const rows = await rowsWithNumber(transaction, number, excludeSource);
  const row = rows.find(
    (candidate) =>
      candidate.id !== excludeId &&
      incomingKey(
        candidate.documentNumber,
        candidate.supplierTaxNumber ?? candidate.supplierEuTaxNumber,
        candidate.supplierName,
      ) === key,
  );
  return row ? { id: row.id, source: row.source } : null;
}

/**
 * EGY SOR, AMI UGYANEZ A SZÁMLA LEHET, CSAK A SZÁLLÍTÓJA MÁS KULCSON ÁLL (kártya e0424f64): a szám, a bruttó és a pénznem egyezik, a
 * szállító kulcsa viszont nem (az egyik sor az adószámból, a másik a névből kapja; `incomingKey`). Az `incomingRowFor` ezt nem látja, így
 * a számla második sort kapna. NEM bizonyosság: két szállító adhat ugyanolyan számot ugyanakkora összegről, ezért erre ember felel. A
 * kulcs zárja csak a saját kulcsot fogja, tehát két egyszerre jóváhagyott sort ez nem lát.
 */
export async function possibleDuplicateOf(
  transaction: Parameters<typeof rowsLike>[0],
  invoice: Parameters<typeof rowsLike>[1],
): Promise<{ id: string; supplierName: string; issueDate: Date } | null> {
  return (
    (await rowsLike(transaction, invoice)).find((row) => !row.same) ?? null
  );
}

/** A bent lévő számla, aminek ez a másolata lehet: a szám, a bruttó és a pénznem egyezik; ha a szállító kulcsa is, az áll elöl. */
export async function invoiceAlreadyIn(
  transaction: Parameters<typeof rowsLike>[0],
  invoice: Parameters<typeof rowsLike>[1],
): Promise<{ id: string; same: boolean } | null> {
  const rows = await rowsLike(transaction, invoice);
  return rows.find((row) => row.same) ?? rows[0] ?? null;
}

/** A bent lévő sorok ugyanezzel a számmal, bruttóval és pénznemmel; `same`: a szállító kulcsa is ugyanaz. */
async function rowsLike(
  transaction: Pick<
    Prisma.TransactionClient,
    "incomingBillingDocument" | "$queryRaw"
  >,
  invoice: {
    number: string;
    key: string | null;
    gross: Prisma.Decimal;
    currency: string;
  },
) {
  return (await rowsWithNumber(transaction, invoice.number))
    .filter(
      (row) =>
        row.currency === invoice.currency &&
        row.grossAmount.equals(invoice.gross),
    )
    .map((row) => ({
      ...row,
      same:
        incomingKey(
          row.documentNumber,
          row.supplierTaxNumber ?? row.supplierEuTaxNumber,
          row.supplierName,
        ) === invoice.key,
    }));
}

/**
 * A BEJÖVŐ SZÁMLÁK LISTÁJÁNAK SORAI, egy helyen (a vezérlő ezt hívja). A
 * beszerzés képe nem lesz külön postafiókos sor (kártya 83f31a95): a kép
 * UPLOAD forrású, és fizetve „Postafiókos számla” sorként is megjelenne.
 * - Jóváhagyás előtt: amit csak a listázott beszerzési számlák képei
 *   alkotnak, az a beszerzés sora; ha más dokumentum is a jelöltben van, más
 *   forrás ismeri, és akkor a beszerzés nem kap sort (`loadPurchaseSubjects`).
 * - Jóváhagyás után: a PURCHASE sor a képre mutat (`sourceDocumentId`), és a
 *   postafiókos szűrő (`notInFeedTest`) ezen és a számán ismeri fel.
 */
export function incomingListItems(input: {
  rows: readonly IncomingBillingDocument[];
  pairings: ReadonlyMap<string, DocumentPairing>;
  hasCollectedPdf: (row: IncomingBillingDocument) => boolean;
  readings: ReadonlyMap<string, IncomingReadingValues>;
  purchases: readonly PurchaseSubject[];
  /**
   * A jóváhagyott PURCHASE sorok kézi „Fizetve” jelölése, a beszerzési számla azonosítója
   * szerint (`loadManualPurchasePayments`). Hiányzó = nincs ilyen jelölés.
   */
  manualPaid?: ReadonlyMap<string, ManualPurchasePayment>;
  /** A futár által az utánvét-utalásból levont díjszámlák, a számlaszám szerint (`loadSetOffPayments`). */
  setOff?: ReadonlyMap<string, SetOffPayment>;
}): IncomingDocumentListItem[] {
  const { rows, pairings, readings, purchases } = input;
  const manualPaid = input.manualPaid ?? new Map();
  const purchaseScans = new Set(purchases.flatMap((p) => p.scanIds));
  const mailboxPairings = new Map(
    [...pairings].filter(
      ([, pairing]) =>
        ![pairing.document.id, ...(pairing.document.aliasIds ?? [])].every(
          (id) => purchaseScans.has(id),
        ),
    ),
  );
  return [
    ...rows.map((row) =>
      toIncomingListItem(
        row,
        pairings,
        input.hasCollectedPdf(row),
        row.source === PURCHASE_SOURCE
          ? (manualPaid.get(row.externalId) ?? null)
          : null,
        input.setOff?.get(setOffKeyOf(row)) ?? null,
      ),
    ),
    // a feedben nem szereplő, csak postafiókból ismert, fizetett számlák
    ...mailboxOnlyPaidItems(rows, mailboxPairings, readings),
    // a más forrásból nem ismert, rögzített beszerzési számlák
    ...purchases.map((subject) =>
      purchaseListItem(
        subject,
        pairings,
        subject.scanIds
          .map((id) => readings.get(id))
          .find((reading) => reading !== undefined),
      ),
    ),
  ];
}

/**
 * A SZTORNÓZOTT BESZERZÉS BEJÖVŐ SORA VISSZAVONÓDIK (kártya 2408d6ad, acrobot
 * 28406). A sztornó célja az újrarögzítés, és az újrarögzített számla újra
 * jóváhagyásra kerül: ha a PURCHASE sor megmaradna, egy számlára két sor
 * állna. Ezért a sztornó tranzakciójában a sor törlődik, az olvasat
 * „Ellenőrizendő” lesz (a kapcsolata nullázva, a jóváhagyó nélkül), és
 * auditsor nevezi meg. A könyvelőnek már elküldött csomagot nem tároljuk,
 * tehát ezt nem tudjuk jelezni; egy újragenerált csomagban a számla az
 * újrarögzített jóváhagyásáig nincs benne.
 */
export async function withdrawPurchaseRow(
  transaction: Pick<
    Prisma.TransactionClient,
    | "$executeRaw"
    | "incomingBillingDocument"
    | "incomingSupplierDocument"
    | "incomingDocumentReading"
    | "auditLog"
  >,
  purchaseInvoiceId: string,
  userId: string,
): Promise<string | null> {
  const row = await transaction.incomingBillingDocument.findUnique({
    where: {
      source_externalId: {
        source: PURCHASE_SOURCE,
        externalId: purchaseInvoiceId,
      },
    },
    select: {
      id: true,
      documentNumber: true,
      supplierTaxNumber: true,
      supplierEuTaxNumber: true,
      supplierName: true,
    },
  });
  if (!row) return null;
  await lockIncomingKey(transaction, row);
  // read again under the lock: a feed of this key may have superseded it
  const locked = await transaction.incomingBillingDocument.findUnique({
    where: { id: row.id },
    select: { id: true },
  });
  if (!locked) return null;
  await transaction.incomingDocumentReading.updateMany({
    where: { incomingBillingDocumentId: row.id },
    data: {
      incomingBillingDocumentId: null,
      state: "TO_REVIEW",
      reviewedAt: null,
      reviewedByUserId: null,
    },
  });
  await transaction.incomingBillingDocument.delete({ where: { id: row.id } });
  await reopenClosedCopies(transaction, row, userId);
  await transaction.auditLog.create({
    data: {
      userId,
      action: "billing.incoming-purchase.withdrawn",
      entityType: "IncomingBillingDocument",
      entityId: row.id,
      metadata: { purchaseInvoiceId, documentNumber: row.documentNumber },
    },
  });
  return row.id;
}

/**
 * A JAVÍTOTT BESZERZÉST KÖVETI A BEJÖVŐ SORA (kártya 2408d6ad). Ha egy már
 * jóváhagyott beszerzés számát, keltét vagy határidejét az „Adatok javítása”
 * (#1615) átírja, a PURCHASE sor és az olvasata ugyanazt mondja, ugyanabban a
 * tranzakcióban. Ha az új szám kulcsa egy másik forrás sorával egyezik
 * (Számlázz.hu vagy postafiók), az a sor marad, és a PURCHASE sor törlődik,
 * ahogy a feed érkezésekor (`supersedePurchaseRows`): az olvasat ellenőrzött
 * marad, csak a kapcsolata nullázódik.
 */
export async function followPurchaseEdit(
  transaction: Pick<
    Prisma.TransactionClient,
    | "$executeRaw"
    | "$queryRaw"
    | "incomingBillingDocument"
    | "incomingSupplierDocument"
    | "incomingDocumentReading"
    | "auditLog"
  >,
  purchaseInvoiceId: string,
  changes: { documentNumber?: string; issueDate?: Date; dueDate?: Date | null },
): Promise<{ id: string; superseded: boolean } | null> {
  if (
    changes.documentNumber === undefined &&
    changes.issueDate === undefined &&
    changes.dueDate === undefined
  )
    return null;
  const row = await transaction.incomingBillingDocument.findUnique({
    where: {
      source_externalId: {
        source: PURCHASE_SOURCE,
        externalId: purchaseInvoiceId,
      },
    },
    select: {
      id: true,
      documentNumber: true,
      supplierTaxNumber: true,
      supplierEuTaxNumber: true,
      supplierName: true,
    },
  });
  if (!row) return null;
  const after = {
    ...row,
    documentNumber: changes.documentNumber ?? row.documentNumber,
  };
  // the OLD number's key too (barracuda's #1648 review): a feed of the old
  // number supersedes this row under that key, and the update below would
  // then find nothing; both keys, in one sorted order
  const [, key] = await lockIncomingKeys(transaction, [row, after]);
  // read again under the locks: the row may have been superseded meanwhile
  const locked = await transaction.incomingBillingDocument.findUnique({
    where: { id: row.id },
    select: { id: true },
  });
  if (!locked) return null;
  const known =
    changes.documentNumber !== undefined && key
      ? await otherSourceRowFor(transaction, after.documentNumber, key)
      : null;
  if (known) {
    // the other source's row is the full data; the reading stays verified
    await transaction.incomingDocumentReading.updateMany({
      where: { incomingBillingDocumentId: row.id },
      data: { incomingBillingDocumentId: null },
    });
    await transaction.incomingBillingDocument.delete({ where: { id: row.id } });
    await moveClosedCopies(transaction, row.id, known.id);
    await transaction.auditLog.create({
      data: {
        action: "billing.incoming-purchase.superseded",
        entityType: "IncomingBillingDocument",
        entityId: row.id,
        metadata: {
          purchaseInvoiceId,
          supersededBy: known.id,
          documentNumber: after.documentNumber,
        },
      },
    });
    return { id: row.id, superseded: true };
  }
  const data = {
    ...(changes.documentNumber !== undefined && {
      documentNumber: changes.documentNumber,
    }),
    ...(changes.issueDate !== undefined && { issueDate: changes.issueDate }),
    ...(changes.dueDate !== undefined && { dueDate: changes.dueDate }),
  };
  await transaction.incomingBillingDocument.update({
    where: { id: row.id },
    data,
  });
  await transaction.incomingDocumentReading.updateMany({
    where: { incomingBillingDocumentId: row.id },
    data,
  });
  return { id: row.id, superseded: false };
}

/** What the review page says when a typed amount stayed while the invoice's lines changed. */
export const LINES_CHANGED_WARNING =
  "A beszerzési számla tételei módosultak: a kézzel beírt vagy a dokumentumból olvasott összeget vesd össze a számlával.";

const AMOUNT_FIELDS = ["netAmount", "vatAmount", "grossAmount"] as const;

/**
 * A DRAFT'S LINES CHANGED, ITS REVIEW STARTS AGAIN (card 174331a5, barracuda #3916). An approved row of the purchase goes back to
 * review, and the stored reading's amounts that came from the lines (source PURCHASE) follow the lines as they are now: the review
 * page offers the stored values, so without this the old sum would be approved again. An amount a person typed, or one read from
 * the document, stays, and the reading says the lines changed.
 *
 * A row marked „Nem könyvelendő” or „Papíron megvan” is refused: a withdrawn row would lose the mark without a word, and the invoice
 * or its PDF could go to the accountant again.
 */
export async function reopenPurchaseReview(
  transaction: Pick<
    Prisma.TransactionClient,
    | "$executeRaw"
    | "$queryRaw"
    | "incomingBillingDocument"
    | "incomingSupplierDocument"
    | "incomingDocumentReading"
    | "purchaseInvoice"
    | "auditLog"
  >,
  purchaseInvoiceId: string,
  userId: string,
): Promise<{ withdrawnRowId: string | null }> {
  const row = await transaction.incomingBillingDocument.findUnique({
    where: {
      source_externalId: {
        source: PURCHASE_SOURCE,
        externalId: purchaseInvoiceId,
      },
    },
    select: {
      id: true,
      documentNumber: true,
      supplierTaxNumber: true,
      supplierEuTaxNumber: true,
      supplierName: true,
    },
  });
  if (row) {
    // the key first, then the row: the order every other writer of these rows takes
    await lockIncomingKey(transaction, row);
    const [marks] = await transaction.$queryRaw<
      { notBookable: boolean; paperOriginalAt: Date | null }[]
    >`SELECT "notBookable", "paperOriginalAt" FROM "IncomingBillingDocument" WHERE "id" = ${row.id} FOR UPDATE`;
    if (marks?.notBookable || marks?.paperOriginalAt)
      throw new ConflictException(
        "A számla a bejövő számlák között „Nem könyvelendő” vagy „Papíron megvan” jelölést visel, és ez a tételek módosításával elveszne. Vedd le ott a jelölést, módosítsd a tételeket, majd az újbóli jóváhagyás után jelöld meg ismét.",
      );
  }
  const withdrawnRowId = await withdrawPurchaseRow(
    transaction,
    purchaseInvoiceId,
    userId,
  );

  const invoice = await transaction.purchaseInvoice.findUniqueOrThrow({
    where: { id: purchaseInvoiceId },
    select: {
      vatRate: true,
      lines: {
        select: { actualQuantity: true, unitNet: true, discountPercent: true },
      },
      scanDocuments: { select: { id: true } },
    },
  });
  const readings = await transaction.incomingDocumentReading.findMany({
    where: {
      documentId: { in: invoice.scanDocuments.map((scan) => scan.id) },
      state: "TO_REVIEW",
    },
  });
  if (!readings.length) return { withdrawnRowId };
  const net = invoice.lines
    .reduce((sum, line) => sum.plus(lineNet(line)), new Prisma.Decimal(0))
    .toDecimalPlaces(2);
  const vat = invoice.vatRate
    ? net.times(invoice.vatRate).dividedBy(100).toDecimalPlaces(2)
    : null;
  const amounts = {
    netAmount: net,
    vatAmount: vat,
    grossAmount: vat ? net.plus(vat) : null,
  };
  for (const reading of readings) {
    const sources = (reading.sources ?? {}) as Partial<
      Record<IncomingReadingField, IncomingReadingSource>
    >;
    const fromLines = AMOUNT_FIELDS.filter(
      (field) => sources[field] === "PURCHASE",
    );
    const kept = AMOUNT_FIELDS.some(
      (field) => reading[field] !== null && sources[field] !== "PURCHASE",
    );
    const warnings = (reading.warnings ?? []) as string[];
    await transaction.incomingDocumentReading.update({
      where: { id: reading.id },
      data: {
        ...Object.fromEntries(
          fromLines.map((field) => [field, amounts[field]]),
        ),
        ...(kept && !warnings.includes(LINES_CHANGED_WARNING)
          ? { warnings: [...warnings, LINES_CHANGED_WARNING] }
          : {}),
      },
    });
  }
  return { withdrawnRowId };
}
