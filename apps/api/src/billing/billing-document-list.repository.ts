import { BadRequestException, Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";
import type {
  BillingDocumentListQuery,
  BillingDocumentListResponse,
  BillingNumberPrefixFacet,
} from "@acropora/types";

import {
  externalPaymentFields,
  externalListOrderBy,
  ownListOrderBy,
  externalWhere,
  matchesPaymentFilter,
  mergeListRows,
  PAYMENT_FILTER_ROW_LIMIT,
  ownWhere,
  simplePayOrderKey,
  toExternalListItem,
  withoutOwnTwins,
  withTwinPayment,
  type OwnPaymentMark,
  type SimplePaySettlementLine,
  toListItem,
} from "./billing-document-list.js";
import {
  TotalsAccumulator,
  totalsOfRows,
  totalsScope,
} from "./billing-list-totals.js";
import { numberPrefixFacets } from "./billing-number-prefix.js";
import { OWN_ROWS } from "./billing-documents.repository.js";
import { OWN_STORNO_ROWS } from "./billing-own-rows.js";
import { UNAS_SHOP_ORDER_PREFIX } from "../integrations/simplepay/simplepay-settlement.repository.js";

export const LIST_SELECT = {
  id: true,
  documentType: true,
  invoiceFormat: true,
  invoiceNumber: true,
  partnerName: true,
  issueDate: true,
  dueDate: true,
  grossAmount: true,
  // a nettó és az ÁFA a bruttó mellett (Luca, 2026-11-04), és a fizetési mód
  netAmount: true,
  vatAmount: true,
  paymentMethod: true,
  currency: true,
  status: true,
  emailStatus: true,
  // a "Kiküldve" jelzés ideje (kártya ac1ac9b8): a legutóbbi sikeres kiküldés
  // every attempt of the row (a handful): the latest says whether it was answered, the latest SENT when it went
  mailDeliveries: {
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { createdAt: true, outcome: true },
  },
  createdAt: true,
  // a PDF megléte a listán (Balázs, 2026-10-21), ugyanaz a mező, amit a havi csomag olvas
  pdfStorageKey: true,
  paperOriginalAt: true,
  customer: { select: { companyName: true, displayName: true } },
  // a forrás nélküli TIG-piszkozat sorának célja: a szerviz munka vagy a megrendelés (`maintenanceDraftOf`)
  sourceType: true,
  // a saját sztornó sorának célja: az eredeti számla (`stornoOf`)
  referencedInvoiceId: true,
  completionCertificate: {
    select: {
      number: true,
      serviceJobId: true,
      partnerOrderId: true,
      serviceJob: { select: { kind: true } },
    },
  },
  // a kiállított sztornó (számlázási brief, 1. pont)
  correctionInvoices: {
    where: { documentType: "STORNO", status: "ISSUED" },
    select: { id: true },
  },
  lines: {
    select: {
      kind: true,
      quantity: true,
      unitNet: true,
      netAmount: true,
      vatRatePercent: true,
    },
  },
} satisfies Prisma.InvoiceSelect;

export type BillingDocumentListRow = Prisma.InvoiceGetPayload<{
  select: typeof LIST_SELECT;
}>;

export const EXTERNAL_LIST_SELECT = {
  id: true,
  kindCode: true,
  documentNumber: true,
  electronic: true,
  customerName: true,
  issueDate: true,
  dueDate: true,
  grossAmount: true,
  netAmount: true,
  vatAmount: true,
  currency: true,
  createdAt: true,
  paidAmount: true,
  lastPaymentDate: true,
  paymentsKnown: true,
  paymentMethod: true,
  paymentMethodUnified: true,
  orderNumber: true,
  customerTaxNumber: true,
  cancelled: true,
  payments: true,
  source: true,
  pdfStorageKey: true,
  paperOriginalAt: true,
  pdfMissingReason: true,
} satisfies Prisma.ExternalBillingDocumentSelect;

/**
 * A LISTA: a mieink (Invoice) és a Számlázz.hu-ból kapott külsők
 * (ExternalBillingDocument, acrobot 25812), ugyanazzal a sorrenddel.
 *
 * Ha a lekérdezés csak az egyik forrást engedi, az az adatbázisban lapoz, mint
 * eddig. Ha mindkettőt, mindkettőből az első `oldal × lapméret` sor jön, és a
 * lapot az összefésülésük adja (`mergeListRows`); a darabszám a kettő összege.
 * Mind a négy lekérdezés egy tranzakcióban, hogy a lap és a darabszám ugyanazt a
 * pillanatot lássa. A tételek a Prisma kötegelt második lekérdezésével jönnek,
 * nem soronként.
 */
@Injectable()
export class BillingDocumentListRepository {
  private readonly database = prisma;

  /**
   * EGY SAJÁT, KIÁLLÍTOTT BIZONYLAT FIZETETTSÉGE A LAPJÁRA (acrobot 75381, Balázs kérése 2026-12-16: az előleg lapja is mutassa, hogy
   * fizetve van): ugyanaz a kiolvasás, mint a lista saját során (a Számlázz.hu feed-ikre, a saját jelölések és a SimplePay), tehát a
   * lap és a lista nem mondhat mást. `null`: nincs ikre (a feed még nem hozta), vagy az ikre sztornózott.
   */
  async twinPayment(
    invoiceNumber: string,
  ): Promise<ReturnType<typeof externalPaymentFields> | null> {
    const twin = await this.database.externalBillingDocument.findFirst({
      where: { documentNumber: invoiceNumber },
      orderBy: { feedReceivedAt: "desc" },
      select: EXTERNAL_LIST_SELECT,
    });
    if (!twin || twin.cancelled) return null;
    const orderKey = simplePayOrderKey(
      twin.orderNumber,
      UNAS_SHOP_ORDER_PREFIX,
    );
    const simplePay = await simplePayLinesByOrder(this.database, [
      twin.orderNumber,
    ]);
    const marks = await ownPaymentMarksByInvoice(this.database, [
      twin.documentNumber,
    ]);
    const payment = externalPaymentFields(
      twin,
      (orderKey && simplePay.get(orderKey)) || [],
      marks.get(twin.documentNumber) ?? [],
    );
    return payment.paymentState === null ? null : payment;
  }

  async list(
    query: Required<Pick<BillingDocumentListQuery, "page" | "pageSize">> &
      BillingDocumentListQuery,
  ): Promise<BillingDocumentListResponse> {
    // a számlaszám-előtagok választéka: a szűrő a hosszabb, ismert előtagot kizárja (`numberPrefixWhere`), és a válaszba is kerül
    const numberPrefixes = await this.numberPrefixFacets();
    const knownPrefixes = numberPrefixes.map((facet) => facet.prefix);
    const own = ownWhere(query, knownPrefixes);
    // a saját kiállított számlák száma: ezek külső ikre nem kerül külön sorba
    const ownNumbers = (
      await this.database.invoice.findMany({
        // a saját sztornó is (`OWN_STORNO_ROWS`): a feed-ikre nem állhat mellette KÜLSŐ sorként
        where: {
          OR: [OWN_ROWS, OWN_STORNO_ROWS],
          invoiceNumber: { not: null },
        },
        select: { invoiceNumber: true },
      })
    ).flatMap((row) => (row.invoiceNumber ? [row.invoiceNumber] : []));
    const external = withoutOwnTwins(
      externalWhere(
        query,
        await orderNumbersByBuyerName(this.database, query.q),
        knownPrefixes,
      ),
      ownNumbers,
    );
    const offset = (query.page - 1) * query.pageSize;
    const both = own !== null && external !== null;
    // A kifizetettség számolt érték: a szűrőnél minden találat sora betöltődik, és a kész soron szűrünk, majd lapozunk.
    const byPayment = query.paymentState !== undefined;
    const rowTake = byPayment ? PAYMENT_FILTER_ROW_LIMIT + 1 : undefined;
    // AZ ÖSSZESÍTÉS UGYANAZOKKAL A SZŰRŐKKEL (`own`, `external`), ugyanabban a tranzakcióban (Luca, 2026-12-04): a kiállított saját és
    // a külső sorok összege az adatbázisban áll össze, a kiállítatlan saját soroké (vázlat, kiállítás alatt) a tételekből, ahogy a lista
    // sora számolja (`toListItem`). Fizetés-szűrőnél a teljes találati halmaz úgyis betöltődik, ott abból összegzünk.
    const ownWhereAll = own ?? { id: { in: [] } };
    const scope = totalsScope(query);
    const [
      ownRows,
      ownCount,
      externalRows,
      externalCount,
      ownIssuedSums,
      ownOpenRows,
      externalSums,
    ] = await this.database.$transaction([
      this.database.invoice.findMany({
        where: own ?? { id: { in: [] } },
        select: LIST_SELECT,
        orderBy: ownListOrderBy(query.sort, query.direction),
        skip: both || byPayment ? 0 : offset,
        take:
          own === null
            ? 0
            : (rowTake ?? (both ? offset + query.pageSize : query.pageSize)),
      }),
      this.database.invoice.count({ where: own ?? { id: { in: [] } } }),
      this.database.externalBillingDocument.findMany({
        where: external ?? { id: { in: [] } },
        select: EXTERNAL_LIST_SELECT,
        orderBy: externalListOrderBy(query.sort, query.direction),
        skip: both || byPayment ? 0 : offset,
        take:
          external === null
            ? 0
            : (rowTake ?? (both ? offset + query.pageSize : query.pageSize)),
      }),
      this.database.externalBillingDocument.count({
        where: external ?? { id: { in: [] } },
      }),
      this.database.invoice.groupBy({
        by: ["currency"],
        where: { AND: [ownWhereAll, { status: "ISSUED" }, scope.own] },
        _count: { _all: true, netAmount: true },
        _sum: { grossAmount: true, netAmount: true },
      }),
      this.database.invoice.findMany({
        where: {
          AND: [ownWhereAll, { status: { not: "ISSUED" } }, scope.own],
        },
        select: LIST_SELECT,
      }),
      this.database.externalBillingDocument.groupBy({
        by: ["currency"],
        where: { AND: [external ?? { id: { in: [] } }, scope.external] },
        _count: { _all: true, netAmount: true },
        _sum: { grossAmount: true, netAmount: true },
      }),
    ]);
    // a fizetés szerinti szűrés a találatok mindegyikét betölti: a határ fölött szűkítést kér, nem csonkít
    if (
      byPayment &&
      (ownRows.length > PAYMENT_FILTER_ROW_LIMIT ||
        externalRows.length > PAYMENT_FILTER_ROW_LIMIT)
    )
      throw new BadRequestException(
        "Túl sok a találat a fizetés szerinti szűréshez: szűkítsd az időszakot vagy a keresést.",
      );
    // a kártyás külső számlák SimplePay-sorai, egy lekérdezéssel a lapra
    const simplePay = await simplePayLinesByOrder(
      this.database,
      externalRows.map((row) => row.orderNumber),
    );
    // a saját, a Számlázz.hu-ba beírt jelölések (acrobot 26027), a lapra
    const marks = await ownPaymentMarksByInvoice(
      this.database,
      externalRows.map((row) => row.documentNumber),
    );
    // a magánszemélyes számla vevőneve a webshop-rendelésből (acrobot 26096)
    const buyers = await orderBuyerNamesByOrderNumber(
      this.database,
      externalRows.map((row) => row.orderNumber),
    );
    const toExternal = (row: (typeof externalRows)[number]) =>
      toExternalListItem(
        row,
        simplePay.get(
          simplePayOrderKey(row.orderNumber, UNAS_SHOP_ORDER_PREFIX) ?? "",
        ) ?? [],
        marks.get(row.documentNumber) ?? [],
        (row.orderNumber && buyers.get(row.orderNumber)) || null,
      );
    // a lap saját sorainak külső ikrei: a kifizetési adatuk a saját sorra kerül
    const pageNumbers = ownRows.flatMap((row) =>
      row.invoiceNumber ? [row.invoiceNumber] : [],
    );
    const twins = pageNumbers.length
      ? await this.database.externalBillingDocument.findMany({
          where: { documentNumber: { in: pageNumbers } },
          select: EXTERNAL_LIST_SELECT,
        })
      : [];
    const twinOf = new Map(twins.map((twin) => [twin.documentNumber, twin]));
    const twinSimplePay = await simplePayLinesByOrder(
      this.database,
      twins.map((twin) => twin.orderNumber),
    );
    const twinMarks = await ownPaymentMarksByInvoice(
      this.database,
      twins.map((twin) => twin.documentNumber),
    );
    const toOwn = (row: (typeof ownRows)[number]) => {
      const twin = row.invoiceNumber
        ? twinOf.get(row.invoiceNumber)
        : undefined;
      if (!twin) return toListItem(row);
      const orderKey = simplePayOrderKey(
        twin.orderNumber,
        UNAS_SHOP_ORDER_PREFIX,
      );
      const item = withTwinPayment(
        toListItem(row),
        twin,
        (orderKey && twinSimplePay.get(orderKey)) || [],
        twinMarks.get(twin.documentNumber) ?? [],
      );
      // a Számlázz.hu felületén sztornózott saját számla: a jel az ikertől jön
      return twin.cancelled ? { ...item, cancelled: true } : item;
    };
    // Fizetés-szűrőnél a teljes találati halmaz kell (a lapot a szűrt sorokból vágjuk), egyébként az összefésülés lapja.
    const window = byPayment
      ? { offset: 0, size: ownRows.length + externalRows.length }
      : { offset, size: query.pageSize };
    const merged = both
      ? mergeListRows(
          ownRows.map((row) => ({
            issueDate: row.issueDate,
            createdAt: row.createdAt,
            id: row.id,
            item: toOwn(row),
            dueDate: row.dueDate,
            grossAmount: row.grossAmount,
          })),
          externalRows.map((row) => ({
            issueDate: row.issueDate,
            createdAt: row.createdAt,
            id: row.id,
            item: toExternal(row),
            dueDate: row.dueDate,
            grossAmount: row.grossAmount,
          })),
          window.offset,
          window.size,
          { field: query.sort, direction: query.direction },
        )
      : own !== null
        ? ownRows.map(toOwn)
        : externalRows.map((row) => toExternal(row));
    const matching = byPayment
      ? merged.filter((item) => matchesPaymentFilter(item, query.paymentState))
      : merged;
    const totalItems = byPayment ? matching.length : ownCount + externalCount;
    const items = byPayment
      ? matching.slice(offset, offset + query.pageSize)
      : matching;
    // fizetés-szűrőnél a teljes szűrt halmaz a kész soron áll (az ikersor fizetési adata is rajta), egyébként az adatbázis-összesítés
    const totals = byPayment
      ? totalsOfRows(matching.filter(scope.includesItem))
      : databaseTotals(
          ownIssuedSums,
          ownOpenRows.map(toListItem),
          externalSums,
        );
    return {
      items,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
      facets: {
        paymentMethods: await this.paymentMethodFacets(),
        numberPrefixes,
      },
      totals,
    };
  }

  /**
   * A SZÁMLASZÁM-ELŐTAGOK VÁLASZTÉKA (Luca, 2026-12-16): a mieink és a külsők számaiból gyűjtve, szűrőtől függetlenül (a választék ne
   * szűküljön a már választott előtag mellé). Élesen néhány száz saját és 128 külső sor, ezért a számokat egyben olvassa, nem külön oszlopra
   * számolt tábla.
   */
  private async numberPrefixFacets(): Promise<BillingNumberPrefixFacet[]> {
    // UGYANAZ A HALMAZ, AMIT A LISTA MUTATHAT (`ownWhere`, `externalWhere` szűrő nélkül), nem az `OWN_ROWS` egymaga: a stage-en hat
    // `TESZT-SZTORNO-` számú sor látszott a listán, de az `OWN_ROWS` nem fogta, így a `TESZT-SZTORNO` előtag hiányzott a választékból, és a
    // `TESZT` szűrő beengedte őket (97 találat a választék 91-e helyett). A választék a lista saját feltételéből épül, hogy ne csússzanak szét.
    const ownAll = ownWhere({}) as Prisma.InvoiceWhereInput;
    const [own, external] = await Promise.all([
      this.database.invoice.findMany({
        where: { AND: [ownAll, { invoiceNumber: { not: null } }] },
        select: { invoiceNumber: true },
      }),
      this.database.externalBillingDocument.findMany({
        where: externalWhere({}) ?? {},
        select: { documentNumber: true },
      }),
    ]);
    return numberPrefixFacets(
      own.map((row) => row.invoiceNumber),
      external.map((row) => row.documentNumber),
    );
  }

  /**
   * A FIZETÉSI MÓDOK VÁLASZTÉKA A SZŰRŐHÖZ: a mieink és a külsők szövegei együtt, a kis- és nagybetű szerint
   * egyszer, ábécében. Minden szűrőtől független, hogy a választék ne szűküljön a már választott érték mellé.
   */
  private async paymentMethodFacets(): Promise<string[]> {
    const [own, external] = await Promise.all([
      this.database.invoice.findMany({
        where: { ...OWN_ROWS, paymentMethod: { not: null } },
        distinct: ["paymentMethod"],
        select: { paymentMethod: true },
      }),
      this.database.externalBillingDocument.findMany({
        where: { paymentMethod: { not: null } },
        distinct: ["paymentMethod"],
        select: { paymentMethod: true },
      }),
    ]);
    return paymentMethodChoices(
      [...own, ...external].map((row) => row.paymentMethod),
    );
  }
}

/** Az adatbázis-összesítés egy `groupBy` sora: a sorok száma, a nettóval bíró sorok száma és a két összeg. */
interface CurrencyGroup {
  currency: string;
  _count: { _all: number; netAmount: number };
  _sum: {
    grossAmount: Prisma.Decimal | null;
    netAmount: Prisma.Decimal | null;
  };
}

/**
 * A KIÁLLÍTOTT SAJÁT ÉS A KÜLSŐ SOROK ADATBÁZIS-ÖSSZESÍTÉSE, plusz a kiállítatlan saját sorok a lista sorából (a vázlat összege a
 * tételekből számolt, nem tárolt, ezért az adatbázis nem tudja összeadni). Egy forrás a szűrésre: a hívó ugyanazt a `where`-t adta át.
 */
export function databaseTotals(
  ownIssued: readonly CurrencyGroup[],
  ownOpenItems: readonly {
    currency: string;
    grossAmount: string;
    netAmount: string | null;
  }[],
  external: readonly CurrencyGroup[],
) {
  const totals = new TotalsAccumulator();
  for (const group of [...ownIssued, ...external])
    totals.addAggregate({
      currency: group.currency,
      count: group._count._all,
      netKnownCount: group._count.netAmount,
      gross: group._sum.grossAmount,
      net: group._sum.netAmount,
    });
  return totals.addRows(ownOpenItems).result();
}

/** A szövegek egyszer (kis- és nagybetű nélkül), a legelső alakkal, ábécében; az üres kimarad. */
export function paymentMethodChoices(
  values: readonly (string | null)[],
): string[] {
  const seen = new Map<string, string>();
  for (const value of values) {
    const text = value?.trim();
    if (text && !seen.has(text.toLowerCase()))
      seen.set(text.toLowerCase(), text);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, "hu"));
}

/**
 * A rendelésszámokhoz tartozó SimplePay elszámolás-sorok, a 6 számjegyes
 * kulcs szerint csoportosítva (`simplePayOrderKey`). Egy lekérdezés egy lapra.
 */
export async function simplePayLinesByOrder(
  database: typeof prisma,
  orderNumbers: readonly (string | null)[],
): Promise<Map<string, SimplePaySettlementLine[]>> {
  const keys = [
    ...new Set(
      orderNumbers
        .map((n) => simplePayOrderKey(n, UNAS_SHOP_ORDER_PREFIX))
        .filter((k): k is string => k !== null),
    ),
  ];
  const out = new Map<string, SimplePaySettlementLine[]>();
  if (keys.length === 0) return out;
  const lines = await database.simplePayTransactionLine.findMany({
    where: { orderKeySuffix: { in: keys } },
    select: {
      orderKeySuffix: true,
      transactionStatus: true,
      amount: true,
      transactionDate: true,
    },
  });
  for (const line of lines) {
    const key = line.orderKeySuffix!;
    out.set(key, [...(out.get(key) ?? []), line]);
  }
  return out;
}

/**
 * A SAJÁT KIFIZETETT-JELÖLÉSEK, AMIKET A SZÁMLÁZZ.HU ELFOGADOTT (WRITTEN), a
 * számlaszám szerint (acrobot 26027). Egy lekérdezés egy lapra. Csak a WRITTEN
 * számít: a PLANNED, UNKNOWN és FAILED sorról nem tudjuk, hogy beíródott.
 */
export async function ownPaymentMarksByInvoice(
  database: typeof prisma,
  documentNumbers: readonly string[],
): Promise<Map<string, OwnPaymentMark[]>> {
  const out = new Map<string, OwnPaymentMark[]>();
  if (documentNumbers.length === 0) return out;
  const rows = await database.outgoingPaymentMark.findMany({
    where: {
      invoiceNumber: { in: [...new Set(documentNumbers)] },
      state: "WRITTEN",
    },
    orderBy: { markDate: "asc" },
    select: { invoiceNumber: true, source: true, markDate: true, amount: true },
  });
  for (const row of rows)
    out.set(row.invoiceNumber, [
      ...(out.get(row.invoiceNumber) ?? []),
      { source: row.source, markDate: row.markDate, amount: row.amount },
    ]);
  return out;
}

/**
 * A WEBSHOP-RENDELÉSEK VEVŐNEVE A SZÁMLA RENDELÉSSZÁMA SZERINT (acrobot
 * 26096): a feed rendelésszáma „47679-558779”, a rendelés-tükör kulcsa
 * „UNAS-47679-558779”. Egy lekérdezés egy lapra, csak olvasás; új UNAS-hívás
 * nincs, a meglévő rendelés-szinkron tükrét olvassa.
 */
export async function orderBuyerNamesByOrderNumber(
  database: typeof prisma,
  orderNumbers: readonly (string | null)[],
): Promise<Map<string, string>> {
  const numbers = [
    ...new Set(orderNumbers.filter((n): n is string => Boolean(n?.trim()))),
  ];
  const out = new Map<string, string>();
  if (numbers.length === 0) return out;
  const orders = await database.salesOrder.findMany({
    where: { orderNumber: { in: numbers.map((n) => `UNAS-${n}`) } },
    select: { orderNumber: true, buyerName: true },
  });
  for (const order of orders)
    if (order.buyerName?.trim())
      out.set(order.orderNumber.slice("UNAS-".length), order.buyerName.trim());
  return out;
}

/**
 * A keresőszóra illeszkedő vevőnevű webshop-rendelések számai, `UNAS-` előtag nélkül, ahogy a külső számla
 * `orderNumber`-je áll (`orderBuyerNamesByOrderNumber` fordítottja), CSAK azok, amelyekhez van külső számla.
 * Keresőszó nélkül üres.
 *
 * MIÉRT EGY ADATBÁZIS-OLDALI ÖSSZEKAPCSOLÁS, ÉS NEM A RENDELÉSEK LISTÁJA (barracuda a #2019-en, mérve 2026-11-03
 * egy helyi adatbázison 60 000 rendeléssel): a Prisma 6 az `in` lista minden elemét külön paraméterként küldi, és
 * egy rövid keresőszóra a rendelések nagy része illeszkedik. Az első változat így `too many bind variables in
 * prepared statement, expected maximum of 32767` hibát adott. Az összekapcsolás után a lista legfeljebb a
 * rendelésszámos külső számlák száma (élesen ma 128 külső sor van összesen). Csonkítás nincs: az néma hiány lenne.
 */
export async function orderNumbersByBuyerName(
  database: Pick<typeof prisma, "$queryRaw">,
  q: string | undefined,
): Promise<string[]> {
  const text = q?.trim();
  if (!text) return [];
  // a `contains` szöveg, nem minta: a % és a _ is betű szerint illeszkedjen
  const pattern = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await database.$queryRaw<{ orderNumber: string }[]>`
    SELECT DISTINCT e."orderNumber"
      FROM "ExternalBillingDocument" e
      JOIN "SalesOrder" o ON o."orderNumber" = 'UNAS-' || e."orderNumber"
     WHERE e."orderNumber" IS NOT NULL
       AND o."buyerName" ILIKE ${pattern}`;
  return rows.map((row) => row.orderNumber);
}
