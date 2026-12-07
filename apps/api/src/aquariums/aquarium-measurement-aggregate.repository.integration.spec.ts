import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import {
  AquariumMeasurementAggregateRepository,
  REEFCLUB_MANUAL_SOURCE_VALUE,
} from "./aquarium-measurement-aggregate.repository.js";
import { AquariumsRepository } from "./aquariums.repository.js";

/*
  A VÍZMÉRÉS-ÖSSZESÍTÉS LEKÉRDEZÉSE (task os-vizmeres-osszesites) CSAK ADATBÁZISON MÉRHETŐ: a DISTINCT ON, a forrás-szűrő sorrendje (a szűrő
  a LEGUTÓBBI kiválasztása ELŐTT szűr), az ablak, a tulajdonos- és víztípus-szűrő és a mértékegység a SQL-ben dől el. MI PIROSÍT: a szűrő
  a legutóbbi UTÁN szűrne (a vevő appjából való régebbi érték eltűnne, ha egy újabb bolti van); egy OWN akvárium, egy 12 hónapnál régebbi vagy
  egy rossz mértékegységű érték bekerülne; a víztípus nem szűrne.
  A paraméter a VEZETOKEPESSEG, hogy a többi suite sorai ne keveredjenek bele (a lekérdezés nem ad azonosítót, tehát előtaggal nem szűrhető).
*/
const gate = integrationDatabaseGate(process.env);

describe(
  "AquariumMeasurementAggregateRepository integration",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = Date.now() % 1_000_000;
    const PREFIX = `AGG-INT-${suffix}`;
    const aquariums = new AquariumsRepository();
    const repository = new AquariumMeasurementAggregateRepository();
    const DAY = 24 * 60 * 60 * 1000;
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const PARAMETER = "VEZETOKEPESSEG";
    const UNIT = "µS/cm";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
    });
    after(removeLeftovers);

    async function removeLeftovers() {
      await prisma.aquariumMeasurement.deleteMany({
        where: { aquarium: { name: { startsWith: PREFIX } } },
      });
      await prisma.aquarium.deleteMany({
        where: { name: { startsWith: PREFIX } },
      });
      await prisma.customer.deleteMany({
        where: { customerNumber: { startsWith: PREFIX } },
      });
      nincsMaradek([
        {
          nev: "AquariumMeasurement",
          darab: await prisma.aquariumMeasurement.count({
            where: { aquarium: { name: { startsWith: PREFIX } } },
          }),
        },
        {
          nev: "Aquarium",
          darab: await prisma.aquarium.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "Customer",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
    }

    async function aquarium(
      name: string,
      ownershipType: "OWN" | "CUSTOMER",
      customerId: string | null,
      waterType: "TENGERI" | "EDESVIZI",
    ) {
      const created = await aquariums.create(
        {
          ownershipType,
          customerId,
          name: `${PREFIX}-${name}`,
          waterBodyType: "AKVARIUM",
          systemVolumeIsManual: false,
          equipment: [],
          targets: [],
        },
        "no-actor",
      );
      await prisma.aquarium.update({
        where: { id: created.id },
        data: { waterType },
      });
      return created.id;
    }

    const measure = (
      aquariumId: string,
      value: number,
      measuredAt: Date,
      source: string | null,
      unit = UNIT,
    ) =>
      prisma.aquariumMeasurement.create({
        data: {
          aquariumId,
          parameterCode: PARAMETER,
          value,
          unit,
          measuredAt,
          source,
        },
      });

    const ask = (
      source: "ALL" | "SHOP" | "MANUAL",
      waterType: "TENGERI" | "EDESVIZI" = "EDESVIZI",
    ) =>
      repository
        .latestPerAquarium({
          parameter: PARAMETER,
          unit: UNIT,
          waterType,
          source,
          since: ago(365),
        })
        .then((rows) =>
          rows.map((r) => `${r.value}${r.manual ? "m" : "s"}`).sort(),
        );

    it("the value is the LATEST per aquarium, the source filter chooses among the measurements BEFORE the latest is taken, and nothing else gets in", async () => {
      const customer = await prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}-c`,
          type: "COMPANY",
          displayName: `${PREFIX} vevő`,
        },
      });
      const fresh = await aquarium(
        "fresh",
        "CUSTOMER",
        customer.id,
        "EDESVIZI",
      );
      const app = await aquarium("app", "CUSTOMER", customer.id, "EDESVIZI");
      const mixed = await aquarium(
        "mixed",
        "CUSTOMER",
        customer.id,
        "EDESVIZI",
      );
      const old = await aquarium("old", "CUSTOMER", customer.id, "EDESVIZI");
      const own = await aquarium("own", "OWN", null, "EDESVIZI");
      const sea = await aquarium("sea", "CUSTOMER", customer.id, "TENGERI");
      const wrongUnit = await aquarium(
        "unit",
        "CUSTOMER",
        customer.id,
        "EDESVIZI",
      );
      // fresh: two shop values, the later one counts
      await measure(fresh, 1100, ago(40), null);
      await measure(fresh, 1200, ago(10), "bolt");
      // app: only a customer's own value
      await measure(app, 1300, ago(7), REEFCLUB_MANUAL_SOURCE_VALUE);
      // mixed: an older app value, a newer shop one
      await measure(mixed, 1400, ago(20), REEFCLUB_MANUAL_SOURCE_VALUE);
      await measure(mixed, 1500, ago(5), null);
      // out: older than the window, an own aquarium, another water type, another unit
      await measure(old, 1600, ago(400), null);
      await measure(own, 1700, ago(3), null);
      await measure(sea, 1800, ago(3), null);
      await measure(wrongUnit, 1900, ago(3), null, "mg/l");

      // ALL: the latest of each, whatever its source
      assert.deepEqual(await ask("ALL"), ["1200s", "1300m", "1500s"]);
      // MANUAL: only the app's values, so "mixed" gives its OLDER app value (the filter is before the latest)
      assert.deepEqual(await ask("MANUAL"), ["1300m", "1400m"]);
      // SHOP: everything but the app's, "mixed" gives its newer shop value
      assert.deepEqual(await ask("SHOP"), ["1200s", "1500s"]);
      // the other water type is its own set
      assert.deepEqual(await ask("ALL", "TENGERI"), ["1800s"]);
      // a window that does not reach back 400 days leaves the old one out, and one that does brings it in
      const wide = await repository.latestPerAquarium({
        parameter: PARAMETER,
        unit: UNIT,
        waterType: "EDESVIZI",
        source: "ALL",
        since: ago(500),
      });
      assert.deepEqual(
        wide.map((r) => r.value).sort(),
        [1200, 1300, 1500, 1600],
      );
    });

    it("a row carries nothing but the value and whether it came from the customer's app", async () => {
      const rows = await repository.latestPerAquarium({
        parameter: PARAMETER,
        unit: UNIT,
        waterType: "EDESVIZI",
        source: "ALL",
        since: ago(365),
      });
      assert.ok(rows.length > 0);
      for (const row of rows)
        assert.deepEqual(Object.keys(row).sort(), ["manual", "value"]);
    });
  },
);
