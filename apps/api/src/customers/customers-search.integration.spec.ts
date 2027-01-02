import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { CustomersRepository } from "./customers.repository.js";

/**
 * A VEVŐ-KERESÉS ÉKEZET NÉLKÜL IS TALÁL, ADATBÁZISON.
 *
 * Balázs a stage-en (2026-09-30): "a partnerekbol nem talal senkit". Mérve
 * ott: a "Főv" megtalálta a partnert, a "Fov" nem; az "Állat" hármat, az
 * "allat" egyet sem. A javítás az `unaccent` kiterjesztésre épül, és azt
 * mock nem méri: a kérdés az, hogy a PostgreSQL mit ad vissza.
 *
 * MI PIROSÍT: ha az ékezet nélkül beírt szó nem találja az ékezeteset (és
 * fordítva); ha a kis-nagybetű újra számítana; ha a `%` vagy a `_` joker
 * lenne; ha a keresés a forrás-szűrőt felülírná ahelyett, hogy szűkítene.
 */
const gate = integrationDatabaseGate(process.env);
const CUSTOMER_PREFIX = "CUST-SEARCH-INT-";

describe(
  "CustomersRepository accent-insensitive search integration",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = String(Date.now() % 1_000_000);
    const repository = new CustomersRepository();
    const ids: Record<
      "zoo" | "percent" | "plain" | "taxed" | "mirror",
      string
    > = {
      zoo: "",
      percent: "",
      plain: "",
      taxed: "",
      mirror: "",
    };
    // a tax number of this run only: 8 digits, the suffix padded
    const taxBase = `9${suffix.padStart(7, "0")}`;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      const create = async (
        key: keyof typeof ids,
        displayName: string,
        taxNumber?: string,
      ) => {
        const row = await prisma.customer.create({
          data: {
            customerNumber: `${CUSTOMER_PREFIX}${key}-${suffix}`,
            type: "COMPANY",
            displayName,
            ...(taxNumber ? { taxNumber } : {}),
          },
        });
        ids[key] = row.id;
      };
      await create("zoo", `Fővárosi Állat- és Növénykert ${suffix}`);
      await create("percent", `Árvíztűrő 100% Kft ${suffix}`);
      await create("plain", `Arvizturo 1000 Kft ${suffix}`);
      await create("taxed", `Adapt Kft ${suffix}`, `${taxBase}-2-42`);
      // the zoo's partner mirror: same name, the partner's tax number (card aaf4f09d)
      await create(
        "mirror",
        `Fővárosi Állat- és Növénykert ${suffix}`,
        `15490658-2-42`,
      );
      await prisma.supplier.create({
        data: {
          code: `${CUSTOMER_PREFIX}sup-${suffix}`,
          name: `Fővárosi Állat- és Növénykert ${suffix}`,
          customerId: ids.mirror,
        },
      });
    });

    after(removeLeftovers);

    async function removeLeftovers() {
      await prisma.supplier.deleteMany({
        where: { code: { startsWith: CUSTOMER_PREFIX } },
      });
      await prisma.customer.deleteMany({
        where: { customerNumber: { startsWith: CUSTOMER_PREFIX } },
      });
      nincsMaradek([
        {
          nev: "Customer (customerNumber prefix)",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: CUSTOMER_PREFIX } },
          }),
        },
      ]);
    }

    const found = async (
      search: string,
      source?: "UNAS" | "MANUAL",
      includePartnerMirrors?: "true",
    ): Promise<string[]> => {
      const result = await repository.list({
        page: 1,
        pageSize: 100,
        search,
        status: "ALL",
        ...(source ? { source } : {}),
        ...(includePartnerMirrors ? { includePartnerMirrors } : {}),
      });
      const ours = new Set(Object.values(ids));
      return result.items.map((item) => item.id).filter((id) => ours.has(id));
    };

    // A KONTROLL: a pontos, ékezetes alak a régi úton is talált. Ha ez piros,
    // a többi állítás nem a kereséstől bukik.
    it("the exact accented text finds the row", async () => {
      assert.deepEqual(await found(`Fővárosi Állat- és Növénykert ${suffix}`), [
        ids.zoo,
      ]);
    });

    it("text typed without accents finds the accented row, in any case", async () => {
      assert.deepEqual(await found(`fovarosi allat- es novenykert ${suffix}`), [
        ids.zoo,
      ]);
      assert.deepEqual(await found(`FOVAROSI ALLAT- ES NOVENYKERT ${suffix}`), [
        ids.zoo,
      ]);
    });

    it("accented text finds a row written without accents", async () => {
      assert.deepEqual(await found(`ÁRVÍZTŰRŐ 1000 KFT ${suffix}`), [
        ids.plain,
      ]);
    });

    // Luca, 2026-10-08 („nem talál adószám alapján sem”), acrobot 28132.
    // MI PIROSÍT: ha a kereső az adószámot nem nézi, vagy csak a pontos,
    // kötőjeles alakra talál.
    it("the tax number finds the customer, with or without its separators", async () => {
      const hits = [];
      for (const typed of [
        `${taxBase}-2-42`,
        `${taxBase}242`,
        `${taxBase.slice(0, 4)} ${taxBase.slice(4)} 2 42`,
        taxBase,
        `HU${taxBase}`,
      ])
        hits.push(await found(typed));
      assert.deepEqual(
        hits,
        [[ids.taxed], [ids.taxed], [ids.taxed], [ids.taxed], [ids.taxed]],
        "TAX-SEARCH",
      );
    });

    // a customer number read on a computer set to another layout: `ö` for 0, `ü` for the dash (card 2f75a0ff)
    it("a customer number read with the wrong layout finds the row", async () => {
      const typed = `${CUSTOMER_PREFIX}zoo-${suffix}`
        .replaceAll("0", "ö")
        .replaceAll("-", "ü");
      assert.deepEqual(await found(typed), [ids.zoo]);
    });

    it("% and _ are literal, not wildcards", async () => {
      assert.deepEqual(await found(`100% Kft ${suffix}`), [ids.percent]);
      assert.deepEqual(await found(`1_00 Kft ${suffix}`), []);
    });

    it("the search narrows the origin filter instead of replacing it", async () => {
      assert.deepEqual(
        await found(`allat- es novenykert ${suffix}`, "MANUAL"),
        [ids.zoo],
      );
      assert.deepEqual(
        await found(`allat- es novenykert ${suffix}`, "UNAS"),
        [],
      );
    });

    // A SZÁMLA VEVŐVÁLASZTÓJA A TÜKRÖT IS LÁTJA (kártya aaf4f09d; Balázs, 2026-11-04
    // 14:23 UTC): a Vevők listája nélküle, a számla kérésére vele, jelölve
    it("the partner mirror stays off the customer list, and comes on the billing picker's request, marked", async () => {
      const name = `Fővárosi Állat- és Növénykert ${suffix}`;
      assert.deepEqual(await found(name), [ids.zoo]);
      assert.deepEqual(
        (await found(name, undefined, "true")).sort(),
        [ids.mirror, ids.zoo].sort(),
      );
      const listed = await repository.list({
        page: 1,
        pageSize: 100,
        search: name,
        status: "ALL",
        includePartnerMirrors: "true",
      });
      const mirror = listed.items.find((item) => item.id === ids.mirror)!;
      assert.equal(mirror.partnerMirror, true);
      assert.equal(mirror.taxNumber, "15490658-2-42");
      assert.equal(
        listed.items.find((item) => item.id === ids.zoo)!.partnerMirror,
        false,
      );
    });

    // A PARTNER ADÓSZÁMA IS KERESHETŐ A TÜKÖR SORÁN (40332480, barracuda #2228): a tükör vevő-sorából hiányozhat az
    // adószám (aaf4f09d), a partnernél megvan. MI PIROSIT: ha a partner adószámára a tükör nem jön elő; ha a törölt
    // partner adószáma is találna; ha a kötés nélküli partner adószáma egy másik vevőt találna meg.
    it("the tax number is searched on the linked, live partner too", async () => {
      const partnerTax = `7${suffix.padStart(7, "0")}`;
      const deletedTax = `6${suffix.padStart(7, "0")}`;
      const bare = await prisma.customer.create({
        data: {
          customerNumber: `${CUSTOMER_PREFIX}bare-${suffix}`,
          type: "COMPANY",
          // a name that is NOT the partner's: only the link can tie the two
          displayName: `Bare Customer ${suffix}`,
        },
      });
      await prisma.supplier.create({
        data: {
          code: `${CUSTOMER_PREFIX}bare-sup-${suffix}`,
          name: `Bare Mirror ${suffix}`,
          taxNumber: `${partnerTax}-2-42`,
          customerId: bare.id,
        },
      });
      const gone = await prisma.customer.create({
        data: {
          customerNumber: `${CUSTOMER_PREFIX}gone-${suffix}`,
          type: "COMPANY",
          displayName: `Gone Customer ${suffix}`,
        },
      });
      await prisma.supplier.create({
        data: {
          code: `${CUSTOMER_PREFIX}gone-sup-${suffix}`,
          name: `Gone Mirror ${suffix}`,
          taxNumber: `${deletedTax}-2-42`,
          customerId: gone.id,
          deletedAt: new Date(),
        },
      });
      const ask = async (search: string) =>
        (
          await repository.list({
            page: 1,
            pageSize: 100,
            search,
            status: "ALL",
            includePartnerMirrors: "true",
          })
        ).items.map((item) => item.id);

      // the customer row has no tax number of its own; the live partner's number finds it, however it is written
      for (const text of [`${partnerTax}-2-42`, `${partnerTax}242`, partnerTax])
        assert.deepEqual(await ask(text), [bare.id], text);
      // a deleted partner is no source (the same rule as the tax number hint)
      assert.deepEqual(await ask(`${deletedTax}-2-42`), []);
      // the detail hands the same number over as the hint, from the LINK (the names differ), so the new customer form
      // can compare it; a deleted partner gives none
      assert.deepEqual((await repository.detail(bare.id))?.partnerTaxHint, {
        partnerName: `Bare Mirror ${suffix}`,
        taxNumber: `${partnerTax}-2-42`,
      });
      assert.equal((await repository.detail(gone.id))?.partnerTaxHint, null);
    });

    // A TÖRÖLT PARTNER NEM FORRÁS (barracuda, #2161): sem az adószám-tipphez, sem a napokhoz
    it("a deleted partner gives no tax number hint, a live one does", async () => {
      const partner = await prisma.supplier.create({
        data: {
          code: `${CUSTOMER_PREFIX}del-${suffix}`,
          name: `Arvizturo 1000 Kft ${suffix}`,
          taxNumber: "44444444-4-44",
          deletedAt: new Date(),
        },
      });
      assert.equal((await repository.detail(ids.plain))?.partnerTaxHint, null);
      await prisma.supplier.update({
        where: { id: partner.id },
        data: { deletedAt: null },
      });
      assert.deepEqual((await repository.detail(ids.plain))?.partnerTaxHint, {
        partnerName: `Arvizturo 1000 Kft ${suffix}`,
        taxNumber: "44444444-4-44",
      });
    });

    // A SZÁMLA HATÁRIDEJE EBBŐL JÖN (Balázs, 2026-10-06 08:27 UTC): a
    // részletlap adja a vevő fizetési napjait, nap nélkül null (az alapérték)
    it("the detail carries the customer's payment days, null when it has none", async () => {
      await prisma.customer.update({
        where: { id: ids.zoo },
        data: { paymentDueDays: 30 },
      });
      assert.equal((await repository.detail(ids.zoo))?.paymentDueDays, 30);
      assert.equal((await repository.detail(ids.plain))?.paymentDueDays, null);
    });
  },
);
