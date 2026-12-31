import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { AquariumMeasurementsRepository } from "./aquarium-measurements.repository.js";
import { AquariumsRepository } from "./aquariums.repository.js";

/**
 * AZ ALKALOM-ÜTKÖZÉS KIZÁRÓLAG ADATBÁZISON MÉRHETŐ.
 *
 * A `create()` ELŐZETES keresése (a normál eset) mockkal is tesztelhető
 * lenne, de az `@@unique([aquariumId, measuredAt, parameterCode])`
 * VERSENYHELYZETI védelme -- két olyan beszúrás, ami az előzetes keresés
 * UTÁN, de a saját beszúrása ELŐTT fut le -- csak a valódi egyedi index
 * hibájával mérhető. Ugyanaz az indok, mint az `aquariums.repository.
 * integration.spec.ts` saját fejlécében a `clientOperationId`-nél.
 */
const gate = integrationDatabaseGate(process.env);

describe(
  "AquariumMeasurementsRepository integration",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = Date.now() % 1_000_000;
    const PREFIX = `AQM-INT-${suffix}`;
    const aquariums = new AquariumsRepository();
    const measurements = new AquariumMeasurementsRepository();
    let actorUserId = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      /**
       * A `measurements.create()` VALÓDI FELHASZNÁLÓT ÍR: a `DomainEvent.
       * actorUserId`-nek van idegenkulcsa (`onDelete: SetNull`), tehát egy
       * nem létező "no-actor" string a beszúrásnál idegenkulcs-hibával
       * bukik -- ez maga volt a CI leletje. Az `AquariumsRepository.
       * create()` ezzel szemben az `_actorUserId`-t sosem írja sehova
       * (lásd a saját fejlécét), ott a "no-actor" változatlanul biztonságos.
       */
      const user = await prisma.user.create({
        data: {
          email: `${PREFIX.toLowerCase()}-actor@example.invalid`,
          displayName: `${PREFIX} aktor`,
          role: "SERVICE",
        },
        select: { id: true },
      });
      actorUserId = user.id;
    });

    after(removeLeftovers);

    /**
     * A `DomainEvent` SORÁT KÜLÖN KELL TÖRÖLNI -- ÉS EZ ELŐSZÖR TÉVEDÉS
     * VOLT ITT (mérve, CI verify run 36106350535).
     *
     * Az `actorUserId` idegenkulcsa `onDelete: SetNull`, tehát a felhasználó
     * törlésekor CSAK a hivatkozás áll NULL-ra -- maga a domain-esemény SORA
     * megmarad, örökre, mert `DomainEvent.aggregateId` egy sima szöveg-mező,
     * nincs idegenkulcsa az `Aquarium`-hoz, tehát az `Aquarium` törlése
     * SEMMILYEN cascade-ot nem indít rajta. A `measurements.create()`
     * viszont MINDEN sikeres híváskor ír egy `aquarium-measurement.recorded`
     * eseményt (lásd a repository fejlécét) -- ez a suite tehát három
     * takarítatlan sort hagyott globálisan a `DomainEvent` táblán minden
     * futásnál.
     *
     * ÉS EZ NEM CSAK EZT A SUITE-OT SZENNYEZTE: az `unas-apply.integration.
     * spec.ts` saját asszerciója a `DomainEvent` GLOBÁLIS darabszámára kérdez
     * (`assert.equal(await prisma.domainEvent.count(), 3)`), mert a UNAS
     * import a saját eseményeit `createdAt >= SUITE_KEZDET` ablakkal, nem
     * elő-taggal azonosítja. A két suite ugyanazon a megosztott CI-
     * adatbázison fut, tehát az itt maradt három sor ÉPP ANNYIT tolt el egy
     * MÁSIK, teljesen független modul mérésén (6 lett a várt 3 helyett).
     */
    async function removeLeftovers() {
      const aquariumIds = (
        await prisma.aquarium.findMany({
          where: { name: { startsWith: PREFIX } },
          select: { id: true },
        })
      ).map((row) => row.id);
      if (aquariumIds.length > 0)
        await prisma.domainEvent.deleteMany({
          where: {
            aggregateType: "Aquarium",
            aggregateId: { in: aquariumIds },
          },
        });
      await prisma.aquariumMeasurement.deleteMany({
        where: { aquarium: { name: { startsWith: PREFIX } } },
      });
      await prisma.aquarium.deleteMany({
        where: { name: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({
        where: { email: { startsWith: PREFIX.toLowerCase() } },
      });
      const domainEventsLeft =
        aquariumIds.length > 0
          ? await prisma.domainEvent.count({
              where: {
                aggregateType: "Aquarium",
                aggregateId: { in: aquariumIds },
              },
            })
          : 0;
      const measurementsLeft = await prisma.aquariumMeasurement.count({
        where: { aquarium: { name: { startsWith: PREFIX } } },
      });
      const aquariumsLeft = await prisma.aquarium.count({
        where: { name: { startsWith: PREFIX } },
      });
      const usersLeft = await prisma.user.count({
        where: { email: { startsWith: PREFIX.toLowerCase() } },
      });
      nincsMaradek([
        { nev: "DomainEvent", darab: domainEventsLeft },
        { nev: "AquariumMeasurement", darab: measurementsLeft },
        { nev: "Aquarium", darab: aquariumsLeft },
        { nev: "User", darab: usersLeft },
      ]);
    }

    async function testAquarium(name: string) {
      const created = await aquariums.create(
        {
          ownershipType: "OWN",
          customerId: null,
          name,
          waterBodyType: "AKVARIUM",
          systemVolumeIsManual: false,
          equipment: [],
          targets: [],
        },
        "no-actor",
      );
      return created.id;
    }

    /*
      THE LIST'S OPTIONAL SOURCE, RANGE AND CURSOR PAGE, AND THE LATEST VALUES (task os-meresnaplo-lapozas; plan
      agents/nautilus/atadas/meresnaplo-lapozas-terv.md, barracuda 70742). WHAT TURNS IT RED: the answer without options changing shape
      (an old mobile build and the partner portal read it); "manual" dropping a null or a typed source, or keeping an AquaWiz row; the
      range losing an end; a page counted in rows instead of occasions, a cursor that repeats or skips, or a last page that says more;
      the latest value of a parameter taken from a page instead of the whole log.
    */
    describe("a lista opcionális szűrése és lapozása", () => {
      const at = (h: number, m = 0) =>
        new Date(Date.UTC(2026, 10, 1, h, m, 0, 0));
      /** One occasion: its moment, its source and its values, written straight into the table (a fixed, known data set). */
      async function occasion(
        aquariumId: string,
        moment: Date,
        source: string | null,
        values: Record<string, number>,
        notes: string | null = null,
      ) {
        // an explicit, rising createdAt: the list orders an occasion's values by it, and one createMany would give them one timestamp
        await prisma.aquariumMeasurement.createMany({
          data: Object.entries(values).map(([parameterCode, value], i) => ({
            createdAt: new Date(moment.getTime() + i),
            aquariumId,
            parameterCode,
            value,
            unit: "x",
            measuredAt: moment,
            measuredById: null,
            source,
            notes,
            clientOperationId: null,
          })),
        });
      }

      it("paraméter nélkül a válasz a mai alak: kulcsok, sorrend, csoportosítás, nincs nextBefore", async () => {
        const aquariumId = await testAquarium(`${PREFIX}-alak`);
        await occasion(
          aquariumId,
          at(8),
          null,
          { KH: 7.9, KALCIUM: 420 },
          "kézi",
        );
        await occasion(aquariumId, at(9), "AQUAWIZ", { KH: 7.4, PH: 8.12 });
        const result = await measurements.list(aquariumId);
        assert.deepEqual(Object.keys(result), ["occasions"]);
        assert.deepEqual(JSON.parse(JSON.stringify(result)), {
          occasions: [
            {
              id: at(9).toISOString(),
              measuredAt: at(9).toISOString(),
              source: "AQUAWIZ",
              values: [
                { parameterCode: "KH", value: 7.4 },
                { parameterCode: "PH", value: 8.12 },
              ],
            },
            {
              id: at(8).toISOString(),
              measuredAt: at(8).toISOString(),
              notes: "kézi",
              values: [
                { parameterCode: "KH", value: 7.9 },
                { parameterCode: "KALCIUM", value: 420 },
              ],
            },
          ],
        });
        assert.deepEqual(await measurements.list(aquariumId, {}), result);
      });

      it("a forrás: a Kézi az üres és a beírt forrást is tartja, az AquaWizt nem; az AquaWiz csak azt", async () => {
        const aquariumId = await testAquarium(`${PREFIX}-forras`);
        await occasion(aquariumId, at(8), null, { KH: 7.9 });
        await occasion(aquariumId, at(9), "Salifert teszt", { KH: 8.0 });
        await occasion(aquariumId, at(10), "AQUAWIZ", { KH: 7.4 });
        const ids = async (source: "all" | "manual" | "aquawiz") =>
          (await measurements.list(aquariumId, { source })).occasions.map(
            (o) => o.measuredAt,
          );
        assert.deepEqual(
          await ids("manual"),
          [at(9), at(8)].map((d) => d.toISOString()),
        );
        assert.deepEqual(await ids("aquawiz"), [at(10).toISOString()]);
        assert.deepEqual(
          await ids("all"),
          [at(10), at(9), at(8)].map((d) => d.toISOString()),
        );
      });

      it("a tartomány mindkét vége zárt", async () => {
        const aquariumId = await testAquarium(`${PREFIX}-tartomany`);
        for (const h of [7, 8, 9, 10])
          await occasion(aquariumId, at(h), null, { KH: h });
        const { occasions } = await measurements.list(aquariumId, {
          from: at(8),
          to: at(9),
        });
        assert.deepEqual(
          occasions.map((o) => o.measuredAt),
          [at(9), at(8)].map((d) => d.toISOString()),
        );
      });

      it("a lapozás ALKALMAT számol, a kurzor ezredmásodperces ISO, és az utolsó lapon null", async () => {
        const aquariumId = await testAquarium(`${PREFIX}-lapozas`);
        // five occasions, the newest with two parameters (two rows, one occasion)
        await occasion(aquariumId, at(8, 0), null, { KH: 1 });
        await occasion(aquariumId, at(8, 1), null, { KH: 2 });
        await occasion(aquariumId, at(8, 2), null, { KH: 3 });
        await occasion(aquariumId, at(8, 3), null, { KH: 4 });
        await occasion(aquariumId, at(8, 4), null, { KH: 5, PH: 8 });
        const p1 = await measurements.list(aquariumId, { limit: 2 });
        assert.deepEqual(
          p1.occasions.map((o) => o.values.length),
          [2, 1],
        );
        assert.deepEqual(
          p1.occasions.map((o) => o.measuredAt),
          [at(8, 4), at(8, 3)].map((d) => d.toISOString()),
        );
        assert.equal(p1.nextBefore, at(8, 3).toISOString());
        assert.match(
          p1.nextBefore ?? "",
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
        );
        const p2 = await measurements.list(aquariumId, {
          limit: 2,
          before: new Date(p1.nextBefore!),
        });
        assert.deepEqual(
          p2.occasions.map((o) => o.measuredAt),
          [at(8, 2), at(8, 1)].map((d) => d.toISOString()),
        );
        const p3 = await measurements.list(aquariumId, {
          limit: 2,
          before: new Date(p2.nextBefore!),
        });
        assert.deepEqual(
          p3.occasions.map((o) => o.measuredAt),
          [at(8, 0).toISOString()],
        );
        assert.equal(p3.nextBefore, null);
        const empty = await measurements.list(aquariumId, {
          limit: 2,
          before: at(7),
        });
        assert.deepEqual(empty, { occasions: [], nextBefore: null });
      });

      it("a lapozás a forrás-szűrővel együtt: a kézi lapra nem kerül AquaWiz-sor, és a lap határán sem", async () => {
        const aquariumId = await testAquarium(`${PREFIX}-lap-forras`);
        await occasion(aquariumId, at(9, 0), null, { KALCIUM: 410 });
        await occasion(aquariumId, at(9, 30), "AQUAWIZ", { KH: 7.1 });
        await occasion(aquariumId, at(10, 0), null, { KALCIUM: 420 });
        await occasion(aquariumId, at(10, 30), "AQUAWIZ", { KH: 7.2 });
        const page = await measurements.list(aquariumId, {
          source: "manual",
          limit: 2,
        });
        assert.deepEqual(
          page.occasions.map((o) => o.measuredAt),
          [at(10, 0), at(9, 0)].map((d) => d.toISOString()),
        );
        assert.equal(page.nextBefore, null);
      });

      it("a latest paraméterenként a legfrissebb értéket adja, a forrástól függetlenül", async () => {
        const aquariumId = await testAquarium(`${PREFIX}-latest`);
        await occasion(aquariumId, at(6), null, {
          KH: 7.9,
          KALCIUM: 420,
          MAGNEZIUM: 1300,
        });
        await occasion(aquariumId, at(7), null, { KALCIUM: 425 });
        for (const h of [8, 9, 10])
          await occasion(aquariumId, at(h), "AQUAWIZ", {
            KH: 7 + h / 100,
            PH: 8.1,
          });
        const { values } = await measurements.latest(aquariumId);
        assert.deepEqual(
          values.map((v) => [
            v.parameterCode,
            v.value,
            v.measuredAt,
            v.source ?? null,
          ]),
          [
            ["KALCIUM", 425, at(7).toISOString(), null],
            ["KH", 7.1, at(10).toISOString(), "AQUAWIZ"],
            ["MAGNEZIUM", 1300, at(6).toISOString(), null],
            ["PH", 8.1, at(10).toISOString(), "AQUAWIZ"],
          ],
        );
        assert.deepEqual(
          await measurements.latest(
            await testAquarium(`${PREFIX}-latest-ures`),
          ),
          { values: [] },
        );
      });
    });

    describe("két alkalom ugyanarra az időpontra", () => {
      it("POZITÍV KONTROLL: két KÜLÖNBÖZŐ időpont két külön alkalmat ad", async () => {
        const aquariumId = await testAquarium(`${PREFIX}-kontroll`);
        const elso = await measurements.create(
          aquariumId,
          {
            measuredAt: new Date(Date.UTC(2026, 8, 24, 8, 0, 0)).toISOString(),
            values: [{ parameterCode: "PH", value: 7.2 }],
          },
          actorUserId,
        );
        const masodik = await measurements.create(
          aquariumId,
          {
            measuredAt: new Date(Date.UTC(2026, 8, 24, 8, 1, 0)).toISOString(),
            values: [{ parameterCode: "PH", value: 7.3 }],
          },
          actorUserId,
        );
        assert.notEqual(masodik.occasion.id, elso.occasion.id);
      });

      it("ugyanaz a measuredAt 409-et ad, a második beszúrás előtt", async () => {
        /*
          MI PIROSÍT: az előzetes keresés elhagyása a beszúrás elől. Enélkül
          a második hívás sikeresen létrehozná a sorokat, és a két alkalom
          a listázásnál ÉSZREVÉTLENÜL eggyé olvadna -- pont az a hiba, amit
          Balázs jelzett (dátum-only választó, két aznapi mérés egy
          alkalommá olvadt).
        */
        const aquariumId = await testAquarium(`${PREFIX}-utkozes`);
        const measuredAt = new Date(
          Date.UTC(2026, 8, 24, 9, 0, 0),
        ).toISOString();
        await measurements.create(
          aquariumId,
          { measuredAt, values: [{ parameterCode: "PH", value: 7.2 }] },
          actorUserId,
        );

        await assert.rejects(
          () =>
            measurements.create(
              aquariumId,
              {
                measuredAt,
                values: [{ parameterCode: "HOMERSEKLET", value: 25 }],
              },
              actorUserId,
            ),
          (error: unknown) =>
            error instanceof Error &&
            error.constructor.name === "ConflictException",
        );

        // ÉS A TÁBLÁBAN IS CSAK AZ ELSŐ ALKALOM SORAI ÁLLNAK: a hibának nem
        // szabad félbehagyott sort maradnia.
        const rows = await prisma.aquariumMeasurement.count({
          where: { aquariumId },
        });
        assert.equal(rows, 1);
      });

      it("VERSENYHELYZET: az egyedi index a beszúrásnál is elkapja, nem csak az előzetes keresés", async () => {
        /*
          Ez azt a rést méri, amit az előzetes keresés NEM tud lezárni: két
          beszúrás, ami MÁR TÚL van a keresésen. Itt a repository create()-jét
          megkerülve, közvetlenül a séma egyedi indexét mérjük -- ha ez a
          teszt zöld a megszorítás NÉLKÜL is, az egyedi index nem véd semmit.
        */
        const aquariumId = await testAquarium(`${PREFIX}-verseny`);
        const measuredAt = new Date(Date.UTC(2026, 8, 24, 10, 0, 0));

        await prisma.aquariumMeasurement.create({
          data: {
            aquariumId,
            parameterCode: "PH",
            value: 7.2,
            unit: "pH",
            measuredAt,
            measuredById: null,
            source: null,
            notes: null,
            clientOperationId: null,
          },
        });

        await assert.rejects(() =>
          prisma.aquariumMeasurement.create({
            data: {
              aquariumId,
              parameterCode: "PH",
              value: 7.4,
              unit: "pH",
              measuredAt,
              measuredById: null,
              source: null,
              notes: null,
              clientOperationId: null,
            },
          }),
        );
      });
    });
  },
);
