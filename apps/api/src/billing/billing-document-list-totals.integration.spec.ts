import "reflect-metadata";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";
import type { BillingDocumentListItem } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { BillingDocumentListRepository } from "./billing-document-list.repository.js";
import { totalsOfRows } from "./billing-list-totals.js";

/**
 * A SZŰRT KIMENŐ LISTA ÖSSZESÍTÉSE VALÓDI ADATBÁZISON (Luca, 2026-12-04, kártya 3f5291c5). A kérdés, amit csak az adatbázis dönt el: az
 * összesítés (adatbázis-`groupBy` + a vázlatok a tételekből) EGYEZIK-E azzal, amit a lista sorai kiadnak, ha az összes oldalt végigolvassuk.
 * MI PIROSIT: ha az összesítés más szűrővel számolna, mint a lista (egy forrás a szűrésre); ha a sztornó negatívja nem vonódna le; ha a
 * HUF és az EUR összeadódna; ha egy nettó nélküli sor nullának számítana; ha a vázlat összege nem a tételekből jönne; ha a fizetés-szűrt
 * halmaz (a kész soron szűrő ág) más számot adna, mint a lapjai; ha a lap vagy a rendezés megváltoztatná az összesítést.
 * Csak a saját sorai ($PREFIX előtagú szám, hivatkozás és külső azonosító) kerülnek a keresőbe, és csak azokat takarítja: a tesztadatbázis
 * közös, és egy spec nem üríthet táblát (a kapu-fedés őrzője).
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "SZAMLTOT";
const n = String(Date.now() % 1_000_000);
const tag = (key: string) => `${PREFIX}-${n}-${key}`;
const SEARCH = `${PREFIX}-${n}`;
const decimal = (value: string) => new Prisma.Decimal(value);

async function removeLeftovers() {
  await prisma.invoice.deleteMany({
    where: { partnerName: { startsWith: PREFIX } },
  });
  await prisma.externalBillingDocument.deleteMany({
    where: { documentNumber: { startsWith: PREFIX } },
  });
}

const ownInvoice = (
  key: string,
  over: Partial<Prisma.InvoiceUncheckedCreateInput>,
) =>
  prisma.invoice.create({
    data: {
      id: randomUUID(),
      direction: "OUTBOUND",
      documentType: "INVOICE",
      source: "SZAMLAZZ",
      status: "ISSUED",
      invoiceNumber: tag(key),
      sourceType: "MANUAL",
      sourceId: randomUUID(),
      partnerName: `${PREFIX} vevo`,
      currency: "HUF",
      issueDate: new Date("2026-11-10T10:00:00Z"),
      ...over,
    },
  });

const externalDocument = (
  key: string,
  over: Partial<Prisma.ExternalBillingDocumentUncheckedCreateInput>,
) =>
  prisma.externalBillingDocument.create({
    data: {
      externalId: tag(`ext-${key}`),
      feedMessageId: tag(`msg-${key}`),
      feedReceivedAt: new Date("2026-11-11T10:00:00Z"),
      kindCode: "SZ",
      documentNumber: tag(key),
      electronic: true,
      issueDate: new Date("2026-11-12T00:00:00Z"),
      currency: "HUF",
      customerName: `${PREFIX} kulso vevo`,
      netAmount: decimal("0"),
      vatAmount: decimal("0"),
      grossAmount: decimal("0"),
      lines: [],
      ...over,
    },
  });

describe(
  "a szűrt kimenő lista összesítése",
  { skip: gate.mode === "skip" },
  () => {
    const list = new BillingDocumentListRepository();
    const november = { from: "2026-11-01", to: "2026-11-30" };

    /** A lista minden oldalát végigolvassa (kis lapmérettel, hogy a két forrás összefésülése is lapozzon), és a sorokból összegez. */
    async function sumOfAllPages(query: object) {
      const items: BillingDocumentListItem[] = [];
      for (let page = 1; page < 50; page += 1) {
        const response = await list.list({
          page,
          pageSize: 2,
          q: SEARCH,
          ...query,
        });
        items.push(...response.items);
        if (page >= response.pagination.totalPages) break;
      }
      return { items, totals: totalsOfRows(items) };
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      // saját kiállított: egy HUF számla, egy EUR számla, egy nettó nélküli HUF sor (és a sztornó sor, ami nincs a listán)
      await ownInvoice("own-1", {
        netAmount: decimal("1000"),
        vatAmount: decimal("270"),
        grossAmount: decimal("1270"),
      });
      // a saját sztornó sor NEM kerül a listára (nincs forrás-típusa: nem `OWN_ROWS`), ezért az összesítésbe sem: a kontroll, hogy a
      // lista és az összesítés ugyanazt a halmazt látja
      await ownInvoice("own-storno", {
        documentType: "STORNO",
        sourceType: null,
        sourceId: null,
        netAmount: decimal("-1000"),
        vatAmount: decimal("-270"),
        grossAmount: decimal("-1270"),
      });
      await ownInvoice("own-eur", {
        currency: "EUR",
        netAmount: decimal("100"),
        vatAmount: decimal("27"),
        grossAmount: decimal("127"),
      });
      await ownInvoice("own-nonet", {
        grossAmount: decimal("500"),
      });
      // egy vázlat: nincs kiállítási napja, az összege a tételekből áll (2 db x 400 nettó, 27%)
      const draft = await ownInvoice("own-draft", {
        status: "DRAFT",
        invoiceNumber: null,
        issueDate: null,
        reference: tag("draft"),
        grossAmount: decimal("0"),
      });
      await prisma.invoiceLine.create({
        data: {
          invoiceId: draft.id,
          position: 1,
          description: "Vazlat tetel",
          quantity: decimal("2"),
          unit: "db",
          unitNet: decimal("400"),
          vatRatePercent: decimal("27"),
          netAmount: decimal("800"),
          vatAmount: decimal("216"),
          grossAmount: decimal("1016"),
        },
      });
      // külső (Számlázz.hu-ból): egy HUF számla, egy EUR számla, egy sztornózott számla és a negatív sztornója
      // a nem fizetett külsők (a feed ismeri a fizetéseket, és semmi nincs kifizetve): a „Nincs fizetve” szűrő ezeket adja
      await externalDocument("ext-1", {
        netAmount: decimal("1259.84"),
        vatAmount: decimal("340.16"),
        grossAmount: decimal("1600"),
        paymentsKnown: true,
        paidAmount: decimal("0"),
      });
      await externalDocument("ext-3", {
        netAmount: decimal("79"),
        vatAmount: decimal("21"),
        grossAmount: decimal("100"),
        paymentsKnown: true,
        paidAmount: decimal("0"),
      });
      await externalDocument("ext-eur", {
        currency: "EUR",
        netAmount: decimal("50.00"),
        vatAmount: decimal("13.50"),
        grossAmount: decimal("63.50"),
        paymentsKnown: true,
        paidAmount: decimal("0"),
      });
      await externalDocument("ext-cancelled", {
        cancelled: true,
        netAmount: decimal("200"),
        vatAmount: decimal("54"),
        grossAmount: decimal("254"),
      });
      await externalDocument("ext-storno", {
        kindCode: "SS",
        netAmount: decimal("-200"),
        vatAmount: decimal("-54"),
        grossAmount: decimal("-254"),
      });
    });
    after(async () => {
      if (gate.mode === "run") await removeLeftovers();
    });

    it("az időszakra szűrt lista összege az összes oldal sorainak összege, pénznemenként (a vázlat, nincs kiállítási napja, kimarad)", async () => {
      const { items, totals } = await sumOfAllPages(november);
      const response = await list.list({
        page: 1,
        pageSize: 2,
        q: SEARCH,
        ...november,
      });
      assert.equal(
        items.length,
        8,
        "3 saját kiállított + 5 külső, a vázlat és a nem listázott sztornó sor nélkül",
      );
      assert.deepEqual(response.totals, totals);
      // kézzel: HUF bruttó 1270 + 500 + 1600 + 100 + 254 - 254 = 3470 (a sztornózott külső és a negatív sztornója kioltja egymást); nettó 1000 + 1259.84 + 79 + 200 - 200 = 2338.84 -> 2339
      const huf = response.totals.find((t) => t.currency === "HUF")!;
      assert.equal(huf.count, 6);
      assert.equal(huf.grossAmount, "3470");
      assert.equal(huf.netAmount, "2339");
      assert.equal(
        huf.netIncomplete,
        true,
        "a nettó nélküli saját sor hiányosnak jelöli",
      );
      const eur = response.totals.find((t) => t.currency === "EUR")!;
      assert.equal(eur.count, 2);
      assert.equal(eur.grossAmount, "190.50");
      assert.equal(eur.netAmount, "150.00");
      assert.equal(eur.netIncomplete, false);
    });

    it("dátum-szűrő nélkül a vázlat is a listán áll, és az összege a tételekből jön: az összesítés megint az oldalak összege", async () => {
      const { items, totals } = await sumOfAllPages({});
      assert.equal(items.length, 9);
      const response = await list.list({ page: 1, pageSize: 25, q: SEARCH });
      assert.deepEqual(response.totals, totals);
      const huf = response.totals.find((t) => t.currency === "HUF")!;
      // a vázlat: 2 x 400 nettó + 27% = 1016 bruttó (a tárolt 0 nem számít)
      assert.equal(huf.grossAmount, "4486");
      assert.equal(huf.count, 7);
    });

    it("a lap és a rendezés nem változtat az összesítésen", async () => {
      const first = await list.list({
        page: 1,
        pageSize: 3,
        q: SEARCH,
        ...november,
      });
      const later = await list.list({
        page: 2,
        pageSize: 3,
        q: SEARCH,
        ...november,
        sort: "grossAmount",
        direction: "asc",
      });
      assert.deepEqual(later.totals, first.totals);
    });

    it("a további szűrők (forrás) az összesítést is szűkítik, ugyanazzal a szűrővel, mint a lista", async () => {
      const external = await list.list({
        page: 1,
        pageSize: 25,
        q: SEARCH,
        ...november,
        origin: "EXTERNAL",
      });
      assert.deepEqual(external.totals, totalsOfRows(external.items));
      // csak a külsők: HUF 1600 + 100 + 254 - 254 = 1700 (a sztornózott és a negatív sztornója kioltja egymást), EUR 63.50
      const huf = external.totals.find((t) => t.currency === "HUF")!;
      assert.equal(huf.count, 4);
      assert.equal(huf.grossAmount, "1700");
      assert.equal(
        external.totals.find((t) => t.currency === "EUR")!.grossAmount,
        "63.50",
      );
      const own = await list.list({
        page: 1,
        pageSize: 25,
        q: SEARCH,
        ...november,
        origin: "OWN",
      });
      assert.deepEqual(own.totals, totalsOfRows(own.items));
      assert.equal(
        own.totals.find((t) => t.currency === "HUF")!.grossAmount,
        "1770",
      );
    });

    it("a fizetés szerint szűrt lista (a kész soron szűrő ág) összege is a találatok összege, nem a látható lapé", async () => {
      const { items, totals } = await sumOfAllPages({
        ...november,
        paymentState: "UNPAID",
      });
      // a szűrő valóban talál, és több oldalt ad (a lapméret 2), különben a „nem a lapé” állítás vak lenne
      assert.ok(items.length > 2, `a fizetés-szűrt halmaz ${items.length} sor`);
      const firstPage = await list.list({
        page: 1,
        pageSize: 2,
        q: SEARCH,
        ...november,
        paymentState: "UNPAID",
      });
      assert.equal(firstPage.items.length, 2);
      assert.deepEqual(firstPage.totals, totals);
      assert.equal(firstPage.pagination.totalItems, items.length);
    });

    it("a keresésre nem illeszkedő szűrés üres összesítést ad, nem nullás sort", async () => {
      const response = await list.list({
        page: 1,
        pageSize: 25,
        q: `${SEARCH}-nincs-ilyen`,
      });
      assert.deepEqual(response.totals, []);
    });
  },
);
