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

    /**
     * A lista minden oldalát végigolvassa (kis lapmérettel, hogy a két forrás összefésülése is lapozzon), és a sorokból összegez. A „mi számít”
     * szabály ITT a tesztben áll külön, a termék-kódtól függetlenül (kiállított, nem díjbekérő és nem szállítólevél), hogy a két ne tükrözze
     * egymás hibáját; `includeAll`: kifejezetten kért típus vagy állapot mellett minden sor számít.
     */
    async function sumOfAllPages(query: object, includeAll = false) {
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
      const counted = includeAll
        ? items
        : items.filter(
            (item) =>
              item.status === "ISSUED" &&
              item.documentType !== "PROFORMA" &&
              item.documentType !== "DELIVERY_NOTE",
          );
      return { items, totals: totalsOfRows(counted) };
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
      // egy díjbekérő és az előlegszámlája ugyanazzal az összeggel (a feedben „D” és „ES”, acrobot mérése élesen): a díjbekérő az összesítésből
      // kimarad, mert duplán számolna
      await ownInvoice("own-proforma", {
        documentType: "PROFORMA",
        netAmount: decimal("3000"),
        vatAmount: decimal("810"),
        grossAmount: decimal("3810"),
      });
      await externalDocument("ext-proforma", {
        kindCode: "D",
        netAmount: decimal("330"),
        vatAmount: decimal("89"),
        grossAmount: decimal("419"),
        paymentsKnown: true,
        paidAmount: decimal("0"),
      });
      await externalDocument("ext-advance", {
        kindCode: "ES",
        netAmount: decimal("330"),
        vatAmount: decimal("89"),
        grossAmount: decimal("419"),
        paymentsKnown: true,
        paidAmount: decimal("0"),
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

    it("az időszakra szűrt lista összege az összes oldal KIÁLLÍTOTT számláinak összege, pénznemenként (a díjbekérő, a vázlat és a nem listázott sztornó sor kimarad)", async () => {
      const { items, totals } = await sumOfAllPages(november);
      const response = await list.list({
        page: 1,
        pageSize: 2,
        q: SEARCH,
        ...november,
      });
      assert.equal(
        items.length,
        11,
        "4 saját kiállított (a díjbekérővel) + 7 külső (a D díjbekérővel), a vázlat és a nem listázott sztornó sor nélkül",
      );
      assert.deepEqual(response.totals, totals);
      // kézzel: HUF bruttó 1270 + 500 + 1600 + 100 + 254 - 254 + 419 (az ES előlegszámla) = 3889; a díjbekérők (3810 és a D 419) nem számítanak
      // (a sztornózott külső és a negatív sztornója kioltja egymást); nettó 1000 + 1259.84 + 79 + 200 - 200 + 330 = 2668.84 -> 2669
      const huf = response.totals.find((t) => t.currency === "HUF")!;
      assert.equal(huf.count, 7);
      assert.equal(huf.grossAmount, "3889");
      assert.equal(huf.netAmount, "2669");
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

    it("dátum-szűrő nélkül a vázlat is a listán áll, de az összesítésbe nem kerül: a számok ugyanazok, mint a novemberi halmazéi", async () => {
      const { items, totals } = await sumOfAllPages({});
      assert.equal(items.length, 12, "a vázlat a listán áll");
      const response = await list.list({ page: 1, pageSize: 25, q: SEARCH });
      assert.deepEqual(response.totals, totals);
      const huf = response.totals.find((t) => t.currency === "HUF")!;
      assert.equal(huf.grossAmount, "3889");
      assert.equal(huf.count, 7);
    });

    it("a kifejezetten kért állapot mellett az a halmaz számít: a „Vázlat” szűrő összege a tételekből jön", async () => {
      const { items, totals } = await sumOfAllPages({ status: "DRAFT" }, true);
      assert.equal(items.length, 1);
      const response = await list.list({
        page: 1,
        pageSize: 25,
        q: SEARCH,
        status: "DRAFT",
      });
      assert.deepEqual(response.totals, totals);
      // a vázlat: 2 x 400 nettó + 27% = 1016 bruttó (a tárolt 0 nem számít)
      assert.equal(response.totals[0]!.grossAmount, "1016");
      assert.equal(response.totals[0]!.netAmount, "800");
    });

    it("a kifejezetten kért típus mellett az a halmaz számít: a „Díjbekérő” szűrő összege nem üres, és a saját és a külső sort is tartalmazza", async () => {
      const { items, totals } = await sumOfAllPages(
        { ...november, documentType: "PROFORMA" },
        true,
      );
      assert.equal(items.length, 2);
      const response = await list.list({
        page: 1,
        pageSize: 25,
        q: SEARCH,
        ...november,
        documentType: "PROFORMA",
      });
      assert.deepEqual(response.totals, totals);
      assert.equal(response.totals.length, 1);
      assert.equal(response.totals[0]!.count, 2);
      assert.equal(response.totals[0]!.grossAmount, "4229");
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
      const external = await sumOfAllPages({
        ...november,
        origin: "EXTERNAL",
      });
      const externalResponse = await list.list({
        page: 1,
        pageSize: 25,
        q: SEARCH,
        ...november,
        origin: "EXTERNAL",
      });
      assert.deepEqual(externalResponse.totals, external.totals);
      // csak a külsők, díjbekérő nélkül: HUF 1600 + 100 + 254 - 254 + 419 = 2119 (a sztornózott és a negatív sztornója kioltja egymást), EUR 63.50
      const huf = externalResponse.totals.find((t) => t.currency === "HUF")!;
      assert.equal(huf.count, 5);
      assert.equal(huf.grossAmount, "2119");
      assert.equal(
        externalResponse.totals.find((t) => t.currency === "EUR")!.grossAmount,
        "63.50",
      );
      const own = await sumOfAllPages({ ...november, origin: "OWN" });
      const ownResponse = await list.list({
        page: 1,
        pageSize: 25,
        q: SEARCH,
        ...november,
        origin: "OWN",
      });
      assert.deepEqual(ownResponse.totals, own.totals);
      // saját: a számla (1270) és a nettó nélküli sor (500); a saját díjbekérő (3810) nem számít
      assert.equal(
        ownResponse.totals.find((t) => t.currency === "HUF")!.grossAmount,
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
