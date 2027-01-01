import { Prisma } from "@acropora/database";
import {
  billingEmailUnanswered,
  szamlazzDocumentTotals,
  outgoingMissingPayments,
  paymentStateOf,
  type BillingDocumentListItem,
  type BillingDocumentListQuery,
  type BillingDocumentStatus,
  type BillingDocumentType,
  type BillingEmailStatus,
  type BillingListSortField,
  type BillingMaintenanceDraftLink,
  type InvoiceFormat,
} from "@acropora/types";

import {
  listOrderBy,
  type ListSortSpec,
  type SortDirection,
} from "../common/list-sort.js";
import { startOfBudapestDay } from "../dashboard/budapest-day.js";
import { szamlazzAmountsOfLine } from "./billing-document-issue.js";
import type { BillingDocumentListRow } from "./billing-document-list.repository.js";
import {
  EXTERNAL_KIND_LABELS,
  type ExternalInvoicePayment,
} from "./external-szamlazz-invoice.js";
import { OWN_STORNO_ROWS, TIG_DRAFT_ROWS } from "./billing-own-rows.js";
import { OWN_ROWS } from "./billing-documents.repository.js";
import { externalSourceOf } from "./external-billing-one-row.js";
import {
  numberPrefixWhere,
  parseNumberPrefixes,
} from "./billing-number-prefix.js";

/**
 * A BIZONYLATLISTA (Számlázás v0.1; szerződés:
 * agents/nautilus/megosztas/szamlazas-kiallitas-lista-reszletek-vegpontok.md).
 *
 * A HATÓKÖR A RÉSZLETEKÉ (`OWN_ROWS`, murena repository-ja) ÉS EGY KIVÉTEL: ami a
 * listán áll, azt a részletek meg is nyitják. A bejövő vagy tükör-sor nem kerül
 * ide, mert a részletek 404-et adnának rá. A KIVÉTEL a TIG-számla PISZKOZATA
 * (`TIG_DRAFT_ROWS`, Luca kérése 2026-11-25): a részletek 404-et adnának rá, ezért a
 * sora nem a részletekre mutat, hanem a szerviz munka vagy a megrendelés lapjára
 * (`maintenanceDraft`, `billingDocumentPath`), ahol törölhető és újra elkészíthető.
 *
 * TISZTA FÜGGVÉNYEK: a szűrő, a rendezés és a sor-leképezés; a repository csak
 * lefuttatja őket. A `select` a repository-ban áll, a hívás mellett: a
 * select-mezők őrzője (`unas-prisma-select-mezok.spec.ts`) csak ott látja.
 */

export function listWhere(
  query: BillingDocumentListQuery,
  /** a számlaszám-előtagok választéka (`numberPrefixFacets`): a hosszabb, ismert előtagok kizárásához */
  knownPrefixes: readonly string[] = [],
): Prisma.InvoiceWhereInput {
  // a saját sorok ÉS a TIG-számla piszkozatai (`TIG_DRAFT_ROWS`); a keresés saját `OR`-ja külön áll, ezért `AND` alatt
  const where: Prisma.InvoiceWhereInput = {
    AND: [{ OR: [OWN_ROWS, TIG_DRAFT_ROWS, OWN_STORNO_ROWS] }],
  };
  if (query.documentType) where.documentType = query.documentType;
  if (query.invoiceFormat) where.invoiceFormat = query.invoiceFormat;
  if (query.status) where.status = query.status;
  if (query.emailStatus) where.emailStatus = query.emailStatus;
  // a kelt szerint, budapesti naptári napokkal; a vázlatnak nincs kiállítási napja, dátum-szűrővel nem jön
  const issued = ownIssueRange(query);
  if (issued) where.issueDate = issued;
  const method = query.paymentMethod?.trim();
  if (method) where.paymentMethod = { equals: method, mode: "insensitive" };
  // a számlaszám előtagja (Luca, 2026-12-16): a saját számokon; a keresés saját `OR`-ja külön áll, ezért `AND` alatt
  const prefixes = numberPrefixWhere<Prisma.InvoiceWhereInput>(
    "invoiceNumber",
    parseNumberPrefixes(query.numberPrefix),
    knownPrefixes,
  );
  if (prefixes) (where.AND as Prisma.InvoiceWhereInput[]).push(prefixes);
  const q = query.q?.trim();
  if (q) {
    const contains = { contains: q, mode: "insensitive" as const };
    // A vevő nevét úgy keressük, ahogy a lista mutatja: kiállított sornál a
    // pillanatkép nevét (partnerName), minden sornál a partner mai nevét. A
    // vázlat partnerName-je a legutóbbi mentéskori név, amit a lista már nem
    // mutat, ezért arra NEM keresünk (a CI integrációs futása fogta meg).
    where.OR = [
      { invoiceNumber: contains },
      { status: "ISSUED", partnerName: contains },
      { customer: { is: { companyName: contains } } },
      { customer: { is: { displayName: contains } } },
      { reference: contains },
      { id: contains },
      // a vevő adószáma is (Balázs, 2026-11-03, acrobot 40783)
      { partnerTaxNumber: contains },
    ];
  }
  return where;
}

/**
 * A KELT SZŰRŐJE A SAJÁT SOROKRA: a kiállítás pillanata időbélyeg, a nap a budapesti naptári nap, ezért a határ a
 * `from` napjának budapesti kezdete és a `to` UTÁNI nap budapesti kezdete (kizáró). Dátum nélkül `null`.
 */
export function ownIssueRange(
  query: Pick<BillingDocumentListQuery, "from" | "to">,
): Prisma.DateTimeNullableFilter | null {
  if (!query.from && !query.to) return null;
  const range: Prisma.DateTimeNullableFilter = {};
  if (query.from)
    range.gte = startOfBudapestDay(new Date(`${query.from}T12:00:00Z`));
  if (query.to)
    range.lt = startOfBudapestDay(new Date(`${query.to}T12:00:00Z`), 1);
  return range;
}

/**
 * A KIFIZETETTSÉG SZŰRŐJE EGY SORRA (Balázs, 2026-11-04). A fizetési állapot SZÁMOLT érték (a feed, a saját jelölések, a
 * SimplePay-sorok és a fizetési mód együtt dönt), nem tárolt oszlop, ezért a szűrés a kész soron fut, nem az adatbázisban.
 * `PAID`: fizetve. `UNPAID`: nincs fizetve, ide esik a részben fizetett is. Az `UNKNOWN` és a `null` (a saját számla
 * forrás nélkül) egyikbe sem.
 */
export function matchesPaymentFilter(
  item: Pick<BillingDocumentListItem, "paymentState">,
  filter: BillingDocumentListQuery["paymentState"],
): boolean {
  if (!filter) return true;
  if (filter === "PAID") return item.paymentState === "PAID";
  return item.paymentState === "UNPAID" || item.paymentState === "PARTIAL";
}

/** A fizetés-szűrővel egyszerre betölthető sorok felső határa forrásonként: e fölött a szűrő szűkítést kér, nem csonkít. */
export const PAYMENT_FILTER_ROW_LIMIT = 5000;

/**
 * A LEGÚJABB ELÖL. A szerződés a kiállítás napját, vázlatnál a létrehozást
 * kéri; a Prisma egy oszlopra rendez, nem kettő közül az elsőre, ezért a
 * vázlatok (kiállítás napja nélkül) állnak felül, alattuk a kiállítottak a
 * kiállítás szerint csökkenően. Az `id` a döntetlent bontja, hogy a lapozás
 * ne ugráljon.
 */
export const LIST_ORDER_BY = [
  { issueDate: { sort: "desc", nulls: "first" } },
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.InvoiceOrderByWithRelationInput[];

const BUDAPEST_DAY = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Budapest",
});

/** A kiállítás pillanata időbélyeg; a nap a budapesti naptári nap. */
export const budapestDay = (value: Date | null) =>
  value ? BUDAPEST_DAY.format(value) : null;
/** A határidő naptári nap, UTC éjfélként tárolva. */
const calendarDay = (value: Date | null) =>
  value?.toISOString().slice(0, 10) ?? null;

/**
 * A BRUTTÓ, AHOGY A SZÁMLÁN ÁLL. Kiállított sornál a Számlázz.hu válaszából
 * tárolt végösszeg; minden más állapotban a tételekből, a #1275 szabályával
 * számolva, tehát a lista már vázlatnál is azt mutatja, amit a számla ki fog
 * írni. Ha egy vázlat-tétel nem számolható (hiányos még), a tárolt összeg áll.
 */
function listGross(row: BillingDocumentListRow): string {
  const decimals = row.currency.toUpperCase() === "HUF" ? 0 : 2;
  const stored = (row.grossAmount ?? new Prisma.Decimal(0)).toFixed(decimals);
  if (row.status === "ISSUED") return stored;
  const lines = [];
  for (const line of row.lines) {
    const amounts = szamlazzAmountsOfLine(line, row.currency);
    if (!amounts.ok) return stored;
    lines.push(amounts);
  }
  return szamlazzDocumentTotals(lines, row.currency).grossAmount;
}

/**
 * A NETTÓ ÉS AZ ÁFA, A BRUTTÓVAL EGY SZABÁLLYAL (`listGross`): kiállított sornál a tárolt érték; vázlatnál a
 * tételekből a #1275 szabályával, hogy a három szám együtt adja ki a bruttót. Ha egy tétel nem számolható, vagy
 * nincs tárolt érték, `null` (a cellában „—”), nem találgatunk.
 */
function listNetVat(
  row: BillingDocumentListRow,
): Pick<BillingDocumentListItem, "netAmount" | "vatAmount"> {
  const decimals = row.currency.toUpperCase() === "HUF" ? 0 : 2;
  if (row.status === "ISSUED")
    return {
      netAmount: row.netAmount?.toFixed(decimals) ?? null,
      vatAmount: row.vatAmount?.toFixed(decimals) ?? null,
    };
  const lines = [];
  for (const line of row.lines) {
    const amounts = szamlazzAmountsOfLine(line, row.currency);
    if (!amounts.ok) return { netAmount: null, vatAmount: null };
    lines.push(amounts);
  }
  if (lines.length === 0) return { netAmount: null, vatAmount: null };
  const totals = szamlazzDocumentTotals(lines, row.currency);
  return { netAmount: totals.netAmount, vatAmount: totals.vatAmount };
}

function customerName(row: BillingDocumentListRow): string {
  // Kiállított sornál a kiállítás a pillanatkép nevét írta a partnerName-be;
  // minden más állapotban a partner mai neve áll, ahogy a részletek is.
  if (row.status === "ISSUED" || !row.customer) return row.partnerName;
  return (
    row.customer.companyName?.trim() ||
    row.customer.displayName ||
    row.partnerName
  );
}

/**
 * A TIG-SZÁMLA PISZKOZATA-E, ÉS HOVA VIGYEN A SORA: csak a `TIG_DRAFT_ROWS` alakú sor (vázlat, `sourceType` nélkül, igazoláshoz
 * kötött), egyébként `null`. Egy kiállított TIG-számla saját sor, a részletei megnyílnak: annak nincs ilyen jelölése.
 */
export function maintenanceDraftOf(row: {
  status: string;
  sourceType: string | null;
  completionCertificate?: {
    number: string;
    serviceJobId: string | null;
    partnerOrderId: string | null;
    serviceJob: { kind: string } | null;
  } | null;
}): BillingMaintenanceDraftLink | null {
  const certificate = row.completionCertificate;
  if (row.status !== "DRAFT" || row.sourceType !== null || !certificate)
    return null;
  return {
    serviceJobId: certificate.serviceJobId,
    jobKind:
      certificate.serviceJob?.kind === "MAINTENANCE" ||
      certificate.serviceJob?.kind === "REPAIR"
        ? certificate.serviceJob.kind
        : null,
    partnerOrderId: certificate.partnerOrderId,
    certificateNumber: certificate.number,
  };
}

export function toListItem(
  row: BillingDocumentListRow,
): BillingDocumentListItem {
  const status = row.status as BillingDocumentStatus;
  const maintenanceDraft = maintenanceDraftOf(row);
  return {
    id: row.id,
    documentType: row.documentType as BillingDocumentType,
    invoiceFormat: (row.invoiceFormat as InvoiceFormat | null) ?? null,
    documentNumber: row.invoiceNumber,
    customerName: customerName(row),
    issueDate: budapestDay(row.issueDate),
    dueDate: calendarDay(row.dueDate),
    grossAmount: listGross(row),
    ...listNetVat(row),
    paymentMethod: row.paymentMethod?.trim() || null,
    currency: row.currency,
    status,
    emailStatus: (row.emailStatus as BillingEmailStatus | null) ?? null,
    // a saját sztornó sora az eredeti számla lapjára nyit (`OWN_STORNO_ROWS`)
    ...(row.documentType === "STORNO" && row.referencedInvoiceId
      ? { stornoOf: row.referencedInvoiceId }
      : {}),
    emailSentAt:
      row.mailDeliveries
        ?.find((delivery) => delivery.outcome === "SENT")
        ?.createdAt.toISOString() ?? null,
    ...(billingEmailUnanswered(
      row.emailStatus,
      row.mailDeliveries?.[0]?.outcome,
    )
      ? { emailUnanswered: true as const }
      : {}),
    opens: maintenanceDraft
      ? "DETAIL"
      : status === "DRAFT"
        ? "EDITOR"
        : "DETAIL",
    ...(maintenanceDraft ? { maintenanceDraft } : {}),
    origin: "OWN",
    /*
      A SAJÁT SZTORNÓ FELIRATA (#3550 regressziója a teszt OS-en, 2026-12-16): a web a sor típusát a `getDocumentCapabilities`-ből
      írja ki, és a STORNO-nak ott nincs bejegyzése, ezért egy saját sztornó sor az egész listát összeomlasztotta. A felirat ezért a
      szerverről jön (a web ezt olvassa elsőként), így a már kint lévő web sem omlik össze.
    */
    externalKindLabel: row.documentType === "STORNO" ? "Sztornó" : null,
    // a saját bizonylat kifizetéséről ma nincs forrásunk
    paymentState: null,
    paidAmount: null,
    lastPaymentDate: null,
    paymentSource: null,
    cancelled: (row.correctionInvoices?.length ?? 0) > 0,
    pdf: ownPdfState(row),
    ...(row.paperOriginalAt ? { paperOriginal: true } : {}),
  };
}

/** A saját számla tárolt PDF-je nem jöhet létre utólag letöltéssel: ha nincs, az ok mindig ez. */
export const OWN_PDF_NOT_STORED = "OWN_PDF_NOT_STORED";

/**
 * A SAJÁT SOR PDF-JE, ahogy a havi csomag látja (`outgoing-package.service.ts`): csak a kiállított
 * bizonylatnak van, és a csomag a saját sorét veszi akkor is, ha a feed-ikernek van PDF-je. A lista
 * ezért nem kölcsönzi az ikerét: ami itt „megvan”, az a csomagban is megvan.
 */
function ownPdfState(
  row: Pick<BillingDocumentListRow, "status" | "pdfStorageKey">,
): BillingDocumentListItem["pdf"] {
  if (row.status !== "ISSUED") return null;
  return row.pdfStorageKey
    ? { available: true, missingReason: null }
    : { available: false, missingReason: OWN_PDF_NOT_STORED };
}

/*
  ===========================================================================
  A KÜLSŐ BIZONYLATOK (acrobot 25812): a Számlázz.hu-ból kapott kimenő számlák
  (ExternalBillingDocument), a mieink mellett, „Külső” jelöléssel.
  ===========================================================================
*/

/**
 * A SZÁMLÁZZ.HU BIZONYLATTÍPUSA A MI TÍPUSUNKRA, A SZŰRŐHÖZ ÉS A „Dokumentum”
 * OSZLOPHOZ. A felirat ettől függetlenül a Számlázz.hu sajátja
 * (`externalKindLabel`). A sztornó, a jóváíró és a helyesbítő számla-fajta,
 * tehát INVOICE; az ismeretlen kód is az, a felirat pedig a nyers kódot
 * mutatja. A végszámla 2026-10-12 óta saját típus (számlázási brief, 3. pont),
 * tehát a szűrőn a saját végszámláinkkal együtt áll.
 */
export const EXTERNAL_KIND_TYPES: Readonly<
  Record<string, BillingDocumentType>
> = {
  SZ: "INVOICE",
  SS: "INVOICE",
  JS: "INVOICE",
  HS: "INVOICE",
  VS: "FINAL_INVOICE",
  ES: "ADVANCE_INVOICE",
  D: "PROFORMA",
  SL: "DELIVERY_NOTE",
};

export const externalDocumentType = (kindCode: string): BillingDocumentType =>
  EXTERNAL_KIND_TYPES[kindCode.toUpperCase()] ?? "INVOICE";

export const externalKindLabel = (kindCode: string): string =>
  EXTERNAL_KIND_LABELS[kindCode.toUpperCase()] ?? kindCode;

/**
 * A KÜLSŐ SOROK SZŰRŐJE, vagy `null`, ha a lekérdezésre egyik sem illhet: a
 * külső bizonylat mindig kiállított, e-mail állapota nincs, tehát egy vázlatra
 * vagy egy e-mail állapotra szűrt lista nem mutat külsőt.
 */
export function externalWhere(
  query: BillingDocumentListQuery,
  /**
   * A keresőszóra illeszkedő vevőnevű webshop-rendelések számai, `UNAS-` előtag nélkül
   * (`orderNumbersByBuyerName`). A magánszemélyes számla nevét a lista a rendelésből mutatja
   * (`externalCustomerName`), tehát a keresésnek is ott kell néznie.
   */
  buyerOrderNumbers: readonly string[] = [],
  /** a számlaszám-előtagok választéka (`numberPrefixFacets`): a hosszabb, ismert előtagok kizárásához */
  knownPrefixes: readonly string[] = [],
): Prisma.ExternalBillingDocumentWhereInput | null {
  if (query.origin === "OWN") return null;
  if (query.status && query.status !== "ISSUED") return null;
  if (query.emailStatus) return null;
  const where: Prisma.ExternalBillingDocumentWhereInput = {};
  if (query.documentType) {
    const codes = Object.entries(EXTERNAL_KIND_TYPES)
      .filter(([, type]) => type === query.documentType)
      .map(([code]) => code);
    where.kindCode =
      query.documentType === "INVOICE"
        ? // az ismeretlen kód is számla-fajta (lásd EXTERNAL_KIND_TYPES)
          {
            notIn: Object.keys(EXTERNAL_KIND_TYPES).filter(
              (code) => !codes.includes(code),
            ),
          }
        : { in: codes };
  }
  if (query.invoiceFormat)
    where.electronic = query.invoiceFormat === "ELECTRONIC";
  // a kelt egy naptári nap (DATE oszlop): a határ UTC éjfélként tárolt nap, mindkét vég benne
  if (query.from || query.to)
    where.issueDate = {
      ...(query.from ? { gte: new Date(`${query.from}T00:00:00Z`) } : {}),
      ...(query.to ? { lte: new Date(`${query.to}T00:00:00Z`) } : {}),
    };
  const method = query.paymentMethod?.trim();
  if (method) where.paymentMethod = { equals: method, mode: "insensitive" };
  // a számlaszám előtagja (Luca, 2026-12-16): a külső számokon is, ugyanazzal a szabállyal
  const prefixes = numberPrefixWhere<Prisma.ExternalBillingDocumentWhereInput>(
    "documentNumber",
    parseNumberPrefixes(query.numberPrefix),
    knownPrefixes,
  );
  if (prefixes) where.AND = [prefixes];
  const q = query.q?.trim();
  if (q) {
    const contains = { contains: q, mode: "insensitive" as const };
    where.OR = [
      { documentNumber: contains },
      { customerName: contains },
      { externalId: contains },
      // a webshop rendelésszáma (`alap.rendelesszam`) is megtalálja
      { orderNumber: contains },
      // a vevő adószáma is (Balázs, 2026-11-03, acrobot 40783)
      { customerTaxNumber: contains },
      /*
        A VEVŐ NEVE, AHOGY A LISTA MUTATJA (Balázs, 2026-11-03 08:56 UTC: a „zaubek” keresés nem adta ki az
        ACRW-2026/00515-öt, a számra keresve megvolt). A magánszemély nevét a NAV elrejti, a feed egy
        általános nevet ad, a lista a rendelés vevőnevét mutatja: a `customerName` arra nem illeszkedik.
      */
      ...(buyerOrderNumbers.length
        ? [{ orderNumber: { in: [...buyerOrderNumbers] } }]
        : []),
    ];
  }
  return where;
}

/**
 * A SAJÁT SZÁMLA KÜLSŐ IKRE NEM KÜLÖN SOR (hétfői lista N2, 2026-10-09 10:31-es
 * eset). Amit az OS állít ki, az a Számlázz.hu feedjében is visszajön, és
 * eddig két sorként állt a listán: egyszer a mienk, egyszer „Külső”. A szám
 * egy számlát jelöl, ezért a külső sor kimarad, és a saját sor viszi a
 * kifizetési adatát (`withTwinPayment`). A #1457 a feed és az eBIZ közti
 * duplát zárta le; ez a saját és a feed közöttit.
 */
export function withoutOwnTwins(
  where: Prisma.ExternalBillingDocumentWhereInput | null,
  ownNumbers: readonly string[],
): Prisma.ExternalBillingDocumentWhereInput | null {
  if (where === null || ownNumbers.length === 0) return where;
  return { AND: [where, { documentNumber: { notIn: [...ownNumbers] } }] };
}

/**
 * A saját sor a külső ikre kifizetési adatával: a Számlázz.hu a kifizetést a
 * saját számlánkra is visszaküldi, és a saját sor eddig „nincs forrás”-t
 * mutatott. Iker nélkül a saját sor változatlan.
 */
export function withTwinPayment(
  item: BillingDocumentListItem,
  twin:
    | (Parameters<typeof externalPaymentFields>[0] & {
        orderNumber?: string | null;
      })
    | undefined,
  simplePay: readonly SimplePaySettlementLine[] = [],
  marks: readonly OwnPaymentMark[] = [],
): BillingDocumentListItem {
  if (!twin) return item;
  return { ...item, ...externalPaymentFields(twin, simplePay, marks) };
}

/** A mieink ugyanígy: `null`, ha a lekérdezés csak a külsőket kéri. */
export function ownWhere(
  query: BillingDocumentListQuery,
  knownPrefixes: readonly string[] = [],
): Prisma.InvoiceWhereInput | null {
  return query.origin === "EXTERNAL" ? null : listWhere(query, knownPrefixes);
}

/** A külső lista sorrendje, a mieinkével azonos szabállyal (LIST_ORDER_BY). */
export const EXTERNAL_LIST_ORDER_BY = [
  { issueDate: "desc" },
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.ExternalBillingDocumentOrderByWithRelationInput[];

/**
 * A KIMENŐ LISTA RENDEZÉSE (Balázs kérése, kártya 2f6369a4): a két forrás (saját és külső) mindegyike az adatbázisban rendez, ugyanarra a
 * mezőre, és az összefésülés (`mergeListRows`) ugyanezt a szabályt követi. Üres érték (nincs kelt: a vázlat; nincs határidő) a Postgres
 * szabálya szerint a legnagyobb: növekvőben a végén, csökkenőben az elején (ez az eddigi alapsorrend is: a vázlat elöl). A döntetlen:
 * létrehozás, majd azonosító, ugyanabban az irányban. Rendezés nélkül az eddigi sorrend (`LIST_ORDER_BY`).
 */
const nullsFor = (direction: SortDirection): "first" | "last" =>
  direction === "asc" ? "last" : "first";

const OWN_SORT: ListSortSpec<
  BillingListSortField,
  Prisma.InvoiceOrderByWithRelationInput
> = {
  fields: {
    issueDate: (d) => ({ issueDate: { sort: d, nulls: nullsFor(d) } }),
    dueDate: (d) => ({ dueDate: { sort: d, nulls: nullsFor(d) } }),
    grossAmount: (d) => ({ grossAmount: { sort: d, nulls: nullsFor(d) } }),
  },
  fallback: LIST_ORDER_BY,
  tieBreaker: (d) => [{ createdAt: d }, { id: d }],
};

const EXTERNAL_SORT: ListSortSpec<
  BillingListSortField,
  Prisma.ExternalBillingDocumentOrderByWithRelationInput
> = {
  fields: {
    issueDate: (d) => ({ issueDate: d }),
    dueDate: (d) => ({ dueDate: { sort: d, nulls: nullsFor(d) } }),
    grossAmount: (d) => ({ grossAmount: d }),
  },
  fallback: EXTERNAL_LIST_ORDER_BY,
  tieBreaker: (d) => [{ createdAt: d }, { id: d }],
};

export const ownListOrderBy = (
  sort: BillingListSortField | undefined,
  direction: SortDirection | undefined,
) => listOrderBy(OWN_SORT, sort, direction);

export const externalListOrderBy = (
  sort: BillingListSortField | undefined,
  direction: SortDirection | undefined,
) => listOrderBy(EXTERNAL_SORT, sort, direction);

export interface ExternalListRow {
  id: string;
  kindCode: string;
  documentNumber: string;
  electronic: boolean;
  customerName: string;
  issueDate: Date;
  dueDate: Date | null;
  grossAmount: Prisma.Decimal;
  netAmount: Prisma.Decimal;
  vatAmount: Prisma.Decimal;
  currency: string;
  createdAt: Date;
  paidAmount: Prisma.Decimal;
  lastPaymentDate: Date | null;
  paymentsKnown: boolean | null;
  paymentMethod: string | null;
  paymentMethodUnified: string | null;
  orderNumber: string | null;
  customerTaxNumber: string | null;
  cancelled: boolean;
  /** A Számlázz.hu kifizetései (`kifizetesek`), a saját jelölés kiszűréséhez. */
  payments: Prisma.JsonValue;
  /** `SZAMLAZZ` vagy `EBIZ` (2026-10-02). */
  source: string;
  pdfStorageKey: string | null;
  pdfMissingReason: string | null;
  /** „Papíron megvan” (2026-11-03); a régi tesztsorokon hiányozhat. */
  paperOriginalAt?: Date | null;
}

/**
 * EGY SAJÁT KIFIZETETT-JELÖLÉS, AMIT A SZÁMLÁZZ.HU ELFOGADOTT (`OutgoingPaymentMark`,
 * WRITTEN; acrobot 26027). A forrás a jelölés oka: GLS utánvét, SimplePay,
 * Foxpost, Stripe.
 */
export interface OwnPaymentMark {
  source:
    "GLS_COD" | "SIMPLEPAY" | "FOXPOST" | "MANUAL" | "BANK_TRANSFER" | "STRIPE";
  markDate: Date;
  amount: Prisma.Decimal;
}

/**
 * A SAJÁT JELÖLÉSBŐL A KIFIZETÉS, ha a feed még nem hozta (acrobot 26027:
 * Balázs 2026-10-02-én a három beírt GLS-fizetést nem látta az OS-ben, mert a
 * Számlázz.hu a számlát a jóváírás után nem küldte újra).
 *
 * A jelölés, amit a feed MÁR hordoz (ugyanaz a nap és összeg a `kifizetesek`
 * között), nem számít még egyszer: akkor a feed a forrás. Ha minden jelölés
 * ilyen, `null`, és a hívó a feed szerint számol. A forrás a legkésőbbi
 * jelölésé, a dátum a legkésőbbi kifizetés napja (feed vagy jelölés).
 */
export function ownMarkPayment(
  row: {
    grossAmount: Prisma.Decimal;
    paidAmount: Prisma.Decimal;
    lastPaymentDate: Date | null;
    paymentsKnown: boolean | null;
    payments: Prisma.JsonValue;
    currency: string;
  },
  marks: readonly OwnPaymentMark[],
): Pick<
  BillingDocumentListItem,
  "paymentState" | "paidAmount" | "lastPaymentDate" | "paymentSource"
> | null {
  const feed = row.paymentsKnown
    ? ((row.payments ?? []) as unknown as ExternalInvoicePayment[])
    : [];
  const fresh = marks.filter(
    (mark) =>
      !feed.some(
        (payment) =>
          payment.date === calendarDay(mark.markDate) &&
          new Prisma.Decimal(payment.amount).equals(mark.amount),
      ),
  );
  if (fresh.length === 0) return null;
  const latest = fresh.reduce((a, b) => (a.markDate >= b.markDate ? a : b));
  const paid = fresh.reduce(
    (total, mark) => total.add(mark.amount),
    row.paymentsKnown ? row.paidAmount : new Prisma.Decimal(0),
  );
  const lastPaid =
    row.paymentsKnown &&
    row.lastPaymentDate &&
    row.lastPaymentDate > latest.markDate
      ? row.lastPaymentDate
      : latest.markDate;
  return {
    paymentState: paymentStateOf({
      paymentsKnown: true,
      paidAmount: paid.toFixed(),
      grossAmount: row.grossAmount.toFixed(),
      currency: row.currency,
    }),
    paidAmount: paid.toFixed(row.currency.toUpperCase() === "HUF" ? 0 : 2),
    lastPaymentDate: calendarDay(lastPaid),
    paymentSource: `MARK_${latest.source}`,
  };
}

/**
 * A KIFIZETETTSÉG EGY KÜLSŐ BIZONYLATRA: a bejövő listával közös számítás
 * (`paymentStateOf`, murena 25902). A sztornózott számla nem fizetendő: ott
 * `null`, nem „nem fizetett”.
 *
 *   `paymentsKnown` null     a sort a migráció óta nem vetítettük újra: UNKNOWN
 *                            (különben a kifizetettek is „Nincs fizetve”-nek
 *                            látszanának; murena review-ja)
 *   `paymentsKnown` true     a Számlázz.hu rögzítette: számolt, forrás SZAMLAZZ
 *   `paymentsKnown` false    nincs `kifizetesek` elem; a jelentése a fizetési
 *                            módtól függ (`outgoingMissingPayments`, acrobot
 *                            25936 és 25938). ELŐBB a zárt `fizmodunified`
 *                            dönt (acrobot 25964); az „egyéb” és az
 *                            ismeretlen érték a szabad szöveges fizmodra megy
 *                            tovább (25967: élesen a 27 üres fizmodú
 *                            webshop-számla mind „egyéb”):
 *       átutalás, utánvét, üres   UNPAID (a fizetés később jön; a 927341621-es
 *                                 számla előbb elem nélkül, a fizetés után
 *                                 elemmel jött: MEGFIGYELT ESET, NEM GARANCIA)
 *       kártya, online, készpénz  PAID a rendeléskor: összeg a bruttó, a forrás
 *                                 jelölve, DÁTUM NÉLKÜL (a kelt nem a fizetés
 *                                 napja; acrobot 25950)
 *       bármi más                 UNKNOWN
 */
/** Egy SimplePay elszámolás-sor, ahogy a kifizetéshez kell. */
export interface SimplePaySettlementLine {
  transactionStatus: string;
  amount: Prisma.Decimal;
  transactionDate: Date;
}

/**
 * A WEBSHOP RENDELÉSSZÁMÁBÓL A SIMPLEPAY-SOR KULCSA. A feed rendelésszáma
 * „47679-665706” (bolt-azonosító + 6 számjegy); a SimplePay-sor `orderKeySuffix`
 * mezője a 6 számjegy, a bolt a `UNAS-47679-` előtagból (a SimplePay-oldal
 * `UNAS_SHOP_ORDER_PREFIX`-e). Más bolt vagy más alak: nincs kulcs, nem találgat.
 */
export function simplePayOrderKey(
  orderNumber: string | null,
  shopPrefix: string,
): string | null {
  const shop = shopPrefix.replace(/^UNAS-/, "");
  if (!orderNumber?.startsWith(shop)) return null;
  const suffix = orderNumber.slice(shop.length);
  return /^\d{6}$/.test(suffix) ? suffix : null;
}

/**
 * A KÁRTYÁS SZÁMLA KIFIZETÉSE A SIMPLEPAY ELSZÁMOLÁS-SORAIBÓL (acrobot 25964,
 * 25979). Élesen mérve: COMPLETED 53, REFUND 3 sor; más státuszt nem láttunk,
 * ezért más nem számít (nem találgatjuk, mit jelentene).
 *
 *   COMPLETED   fizetés; az összegek összeadódnak (minden sor külön SimplePay-
 *               tranzakció, külön pénz)
 *   REFUND      visszatérítés ugyanarra a rendelésre: a kifizetett összeget
 *               csökkenti. Teljes visszatérítésnél nem „Fizetve”, és a forrás
 *               jelöli, hogy visszatérítés volt.
 *
 * ABSZOLÚT ÉRTÉKKEL számol: visszatérítéses mintánk nincs, tehát a REFUND sor
 * előjelét nem ismerjük, és így egyik előjellel sem számol rosszul. A nettó
 * nulla alá nem megy. `null`: nincs COMPLETED sor, a hívó a kártyás
 * feltevésnél marad.
 */
export function simplePayPayment(
  lines: readonly SimplePaySettlementLine[],
  grossAmount: Prisma.Decimal,
  currency: string,
): Pick<
  BillingDocumentListItem,
  "paymentState" | "paidAmount" | "lastPaymentDate" | "paymentSource"
> | null {
  const completed = lines.filter((l) => l.transactionStatus === "COMPLETED");
  if (completed.length === 0) return null;
  const refunds = lines.filter((l) => l.transactionStatus === "REFUND");
  const sum = (rows: readonly SimplePaySettlementLine[]) =>
    rows.reduce((total, l) => total.add(l.amount.abs()), new Prisma.Decimal(0));
  const net = Prisma.Decimal.max(sum(completed).sub(sum(refunds)), 0);
  const decimals = currency.toUpperCase() === "HUF" ? 0 : 2;
  const lastPaid = completed
    .map((l) => l.transactionDate)
    .reduce((a, b) => (a > b ? a : b));
  return {
    paymentState: paymentStateOf({
      paymentsKnown: true,
      paidAmount: net.toFixed(),
      grossAmount: grossAmount.toFixed(),
      currency,
    }),
    paidAmount: net.toFixed(decimals),
    lastPaymentDate: calendarDay(lastPaid),
    paymentSource: refunds.length > 0 ? "SIMPLEPAY_REFUNDED" : "SIMPLEPAY",
  };
}

const isGiftCardMethod = (paymentMethod: string | null) =>
  paymentMethod
    ?.normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim()
    .toLowerCase() === "ajandekkartya";

export function externalPaymentFields(
  row: {
    /** The feed's kind: a cancellation (`SS`) has no payment of its own. */
    kindCode: string;
    grossAmount: Prisma.Decimal;
    paidAmount: Prisma.Decimal;
    lastPaymentDate: Date | null;
    paymentsKnown: boolean | null;
    paymentMethod: string | null;
    paymentMethodUnified: string | null;
    currency: string;
    cancelled: boolean;
    payments?: Prisma.JsonValue;
    /** `SZAMLAZZ` (default) or `EBIZ`. */
    source?: string;
  },
  simplePay: readonly SimplePaySettlementLine[] = [],
  marks: readonly OwnPaymentMark[] = [],
): Pick<
  BillingDocumentListItem,
  "paymentState" | "paidAmount" | "lastPaymentDate" | "paymentSource"
> {
  const none = {
    paymentState: null,
    paidAmount: null,
    lastPaymentDate: null,
    paymentSource: null,
  } as const;
  // the cancellation is not a debt either: it read „Kifizetve” or „Nincs fizetve” by the payment method it copies (card 84353e79)
  if (row.cancelled || row.kindCode.toUpperCase() === "SS") return none;
  const decimals = row.currency.toUpperCase() === "HUF" ? 0 : 2;
  const recorded = (paymentsKnown: boolean) => ({
    paymentState: paymentStateOf({
      paymentsKnown,
      paidAmount: row.paidAmount.toFixed(),
      grossAmount: row.grossAmount.toFixed(),
      currency: row.currency,
    }),
    paidAmount: row.paidAmount.toFixed(decimals),
    lastPaymentDate: calendarDay(row.lastPaymentDate),
    paymentSource: paymentsKnown
      ? row.source === "EBIZ"
        ? ("EBIZ" as const)
        : ("SZAMLAZZ" as const)
      : null,
  });
  /**
   * AN eBIZ INVOICE IS PAID WHEN eBIZ SAYS SO (`externalPaymentStatus`,
   * projected into `paymentsKnown` / `paidAmount` by the sync), and nothing
   * else applies: the Számlázz.hu marks, the SimplePay lines and the
   * payment-method guess are all about Számlázz.hu invoices.
   */
  if (row.source === "EBIZ") return recorded(row.paymentsKnown === true);
  /**
   * A FEED SZERINTI „FIZETVE” NYER: az összeg és a dátum a feedé. A FORRÁST
   * viszont a saját, beírt jelölésünk adja, ha van (Balázs, 2026-10-02 11:14
   * UTC: „az jo volt hogy kiirta a listaban, hogy GLS vagy Foxpost, ahogy a
   * simplepaynel”; acrobot 26095). A feed a jóváírás után visszaküldi a
   * számlát, és onnan a GLS- és Foxpost-számla fizetési módja „egyéb”: a
   * forrás eddig ilyenkor eltűnt a listából.
   */
  if (row.paymentsKnown) {
    const fromFeed = recorded(true);
    if (fromFeed.paymentState === "PAID") {
      const latest = marks.reduce<OwnPaymentMark | null>(
        (a, b) => (a && a.markDate >= b.markDate ? a : b),
        null,
      );
      return latest
        ? { ...fromFeed, paymentSource: `MARK_${latest.source}` }
        : fromFeed;
    }
  }
  const marked = ownMarkPayment(
    { ...row, payments: row.payments ?? [] },
    marks,
  );
  if (marked) return marked;
  if (row.paymentsKnown === null) return recorded(false);
  if (row.paymentsKnown) return recorded(true);
  // a zárt `fizmodunified` előbb, a szabad szöveg csak tartalék (acrobot 25964)
  const missing = outgoingMissingPayments(
    row.paymentMethod,
    row.paymentMethodUnified,
  );
  if (missing === "UNPAID") return recorded(true);
  if (missing === "UNKNOWN") return recorded(false);
  // az „Ajándékkártya” szövege a „kártya” szó miatt a kártyás ágra esik; a forrás mégis a sajátja, mert bankkártyának olvasható
  if (missing === "CARD_AT_ORDER" && isGiftCardMethod(row.paymentMethod))
    return {
      paymentState: "PAID",
      paidAmount: row.grossAmount.toFixed(decimals),
      lastPaymentDate: null,
      paymentSource: "GIFT_CARD_AT_ORDER",
    };
  // a kártyás számla tényleges kifizetése, ha a SimplePay elszámolta
  if (missing === "CARD_AT_ORDER") {
    const settled = simplePayPayment(simplePay, row.grossAmount, row.currency);
    if (settled) return settled;
  }
  return {
    paymentState: "PAID",
    paidAmount: row.grossAmount.toFixed(decimals),
    lastPaymentDate: null,
    paymentSource: missing,
  };
}

/**
 * A VEVŐ NEVE A WEBSHOP-RENDELÉSBŐL, HA A SZÁMLA ELREJTI (Balázs, 2026-10-02
 * 11:16 UTC: „ne az szerepeljen, hogy maganszemely hanem a vasarlo neve”;
 * acrobot 26096). A magánszemély nevét a NAV elrejti, a Számlázz.hu feedje
 * így egy általános nevet ad; a rendelés-tükör (`SalesOrder.buyerName`, a UNAS
 * számlázási neve) ismeri a valódit. Élesen szeptemberben 46 adószám nélküli
 * számlából 40-nél megvan (acrobot 26098); a többinek nincs rendelésszáma.
 *
 * A FELTÉTEL AZ ADÓSZÁM HIÁNYA, NEM A NÉV SZÖVEGE: a takart név pontos alakja
 * a feedtől függ, az adószám hiánya viszont a magánszemély jele. Cégnél a
 * számla saját neve marad. Csak megjelenítés: a számlát nem írja át.
 */
export function externalCustomerName(
  row: { customerName: string; customerTaxNumber: string | null },
  orderBuyerName: string | null | undefined,
): { customerName: string; customerNameFromOrder?: true } {
  const fromOrder = orderBuyerName?.trim();
  return !row.customerTaxNumber?.trim() && fromOrder
    ? { customerName: fromOrder, customerNameFromOrder: true }
    : { customerName: row.customerName };
}

export function toExternalListItem(
  row: ExternalListRow,
  simplePay: readonly SimplePaySettlementLine[] = [],
  marks: readonly OwnPaymentMark[] = [],
  orderBuyerName: string | null = null,
): BillingDocumentListItem {
  return {
    id: row.id,
    documentType: externalDocumentType(row.kindCode),
    invoiceFormat: row.electronic ? "ELECTRONIC" : "PAPER",
    documentNumber: row.documentNumber,
    ...externalCustomerName(row, orderBuyerName),
    issueDate: calendarDay(row.issueDate),
    dueDate: calendarDay(row.dueDate),
    grossAmount: row.grossAmount.toFixed(
      row.currency.toUpperCase() === "HUF" ? 0 : 2,
    ),
    netAmount: row.netAmount.toFixed(
      row.currency.toUpperCase() === "HUF" ? 0 : 2,
    ),
    vatAmount: row.vatAmount.toFixed(
      row.currency.toUpperCase() === "HUF" ? 0 : 2,
    ),
    paymentMethod: row.paymentMethod?.trim() || null,
    currency: row.currency,
    status: "ISSUED",
    emailStatus: null,
    opens: "EXTERNAL_DETAIL",
    origin: "EXTERNAL",
    externalKindLabel: externalKindLabel(row.kindCode),
    externalSource: externalSourceOf(row.source),
    ...externalPaymentFields(row, simplePay, marks),
    pdf: row.pdfStorageKey
      ? { available: true, missingReason: null }
      : { available: false, missingReason: row.pdfMissingReason },
    ...(row.paperOriginalAt ? { paperOriginal: true } : {}),
  };
}

/** A két forrás sora a rendezéshez: a kulcsok és a kész listaelem. */
export interface MergeRow {
  issueDate: Date | null;
  createdAt: Date;
  id: string;
  item: BillingDocumentListItem;
  /** A határidő és a bruttó a rendezett összefésüléshez (hiányuk: nincs érték, a legnagyobb). */
  dueDate?: Date | null;
  grossAmount?: Prisma.Decimal | null;
}

/**
 * A KÉT FORRÁS EGY LISTÁVÁ, a LIST_ORDER_BY szabályával: kiállítás napja nélkül
 * (vázlat) felül, utána a kiállítás szerint csökkenően, majd a létrehozás és az
 * azonosító. Mindkét bemenet már így rendezett, és mindkettőből az első
 * `offset + limit` sor jön; ebből a lap pontosan kivágható.
 */
export function mergeListRows(
  own: readonly MergeRow[],
  external: readonly MergeRow[],
  offset: number,
  limit: number,
  sort?: {
    field: BillingListSortField | undefined;
    direction: SortDirection | undefined;
  },
): BillingDocumentListItem[] {
  const field = sort?.field;
  const direction: SortDirection = sort?.direction ?? "asc";
  /*
    A KELT A KÉT FORRÁSBAN MÁS PONTOSSÁGÚ (Balázs hibajelzése 2026-12-16, acrobot 75325): a saját sor kelte időpont (10:35:40), a
    Számlázz.hu feed sora csak nap (éjfél UTC). A nyers időbélyeg szerint egy nap minden külső sora a saját sorok alá csúszott. A kelt
    ezért előbb a budapesti NAP szerint dönt, napon belül az ismert időpont szerint: a sajátnál a kelt, a külsőnél a beérkezése
    (`createdAt`, a feed vetítésének ideje, a Számlázz.hu a kiállításkor küldi). Mindkét forrás az adatbázisban is így rendez (saját:
    kelt; külső: kelt-nap, majd létrehozás), tehát az összefésülés sorrendtartó. Egy később behúzott külső sor (feed-pull, NAV-pótlás)
    órája ismeretlen: a napja tetején áll.
  */
  const dayOf = (row: MergeRow): string | null => budapestDay(row.issueDate);
  // the external row's arrival (`createdAt`), as the database orders it within a day: a row pulled in later (feed-pull, NAV backfill)
  // has no known hour and stands at the top of its day; keeping the database's order is what keeps the merge correct
  const instantOf = (row: MergeRow): number =>
    row.item.origin === "EXTERNAL"
      ? row.createdAt.getTime()
      : (row.issueDate ?? row.createdAt).getTime();
  // a RENDEZETT összefésülés: ugyanaz a kulcs, mint az adatbázisban (üres = legnagyobb), a döntetlen a létrehozás és az azonosító
  const keyOf = (row: MergeRow): number | null => {
    const value =
      field === "issueDate"
        ? row.issueDate
        : field === "dueDate"
          ? row.dueDate
          : row.grossAmount;
    if (value === null || value === undefined) return null;
    return value instanceof Date ? value.getTime() : value.toNumber();
  };
  const sortedBefore = (a: MergeRow, b: MergeRow): boolean => {
    const sign = direction === "asc" ? 1 : -1;
    if (field === "issueDate") {
      const [p, q] = [dayOf(a), dayOf(b)];
      if (p !== q) {
        if (p === null) return sign < 0;
        if (q === null) return sign > 0;
        return (p < q ? -1 : 1) * sign < 0;
      }
      if (p !== null && instantOf(a) !== instantOf(b))
        return (instantOf(a) - instantOf(b)) * sign < 0;
    }
    const x = field === "issueDate" ? null : keyOf(a);
    const y = field === "issueDate" ? null : keyOf(b);
    if (x !== y) {
      // üres = legnagyobb: növekvőben hátul, csökkenőben elöl
      if (x === null) return sign < 0;
      if (y === null) return sign > 0;
      return (x - y) * sign < 0;
    }
    if (a.createdAt.getTime() !== b.createdAt.getTime())
      return (a.createdAt.getTime() - b.createdAt.getTime()) * sign < 0;
    return (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) * sign < 0;
  };
  const before = (a: MergeRow, b: MergeRow): boolean => {
    if (field) return sortedBefore(a, b);
    if ((a.issueDate === null) !== (b.issueDate === null))
      return a.issueDate === null;
    const [p, q] = [dayOf(a), dayOf(b)];
    if (p !== null && q !== null && p !== q) return p > q;
    if (p !== null && instantOf(a) !== instantOf(b))
      return instantOf(a) > instantOf(b);
    if (a.createdAt.getTime() !== b.createdAt.getTime())
      return a.createdAt.getTime() > b.createdAt.getTime();
    return a.id > b.id;
  };
  const merged: MergeRow[] = [];
  let i = 0;
  let j = 0;
  while (
    merged.length < offset + limit &&
    (i < own.length || j < external.length)
  ) {
    if (
      j >= external.length ||
      (i < own.length && before(own[i]!, external[j]!))
    )
      merged.push(own[i++]!);
    else merged.push(external[j++]!);
  }
  return merged.slice(offset).map((row) => row.item);
}
