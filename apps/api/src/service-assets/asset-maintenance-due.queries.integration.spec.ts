import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { nincsMaradek } from "../common/takaritas-leltar.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import {
  queryMaintenanceDue,
  queryMaintenanceStart,
} from "./asset-maintenance-due.queries.js";

/**
 * AZ ESEDÉKES KARBANTARTÁSOK LEKÉRDEZÉSE ÉS AZ INDÍTÁS ELŐTÖLTÉSE VALÓDI ADATBÁZISON (kártya c8f4ec0c; acrobot 64004). A tiszta szabályt (esedékesség, rendezés, javasolt fajta) az `asset-maintenance-due.spec.ts` méri;
 * ez azt, ami csak adatbázison dől el: a szállítói tulajdonos tükör-vevőjén át feloldott partner (szűrő és előtöltés), a helyszín-részfa szűrő, a retired eszköz kizárása, a nyitott ugyanilyen fajtájú lap jelölője.
 * MI PIROSÍT: ha a szállítói eszköz nem találódik meg a tükör-vevő azonosítójára; ha a helyszín-szűrő az alegységeket kihagyja vagy egy ismeretlen helyszín a teljes listát adja; ha a kivezetett eszköz a listán
 * marad; ha egy lezárt lap is "nyitott" jelölőt ad, vagy a másik fajta lapja átcsúszik; ha az előtöltés partnere nem a munkalap-választó azonosítóit adja, vagy a nem választható tulajdonosnál is partnert talál ki.
 */
const gate = integrationDatabaseGate(process.env);

const suffix = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
const PREFIX = `ITMDUE${suffix}`;
const NOW = new Date();
const MONTH_AGO = new Date(NOW.getTime() - 40 * 86_400_000);
const FIVE_YEARS_AGO = new Date(NOW.getTime() - 5 * 365 * 86_400_000);

let mirrorCustomerId = "";
let otherCustomerId = "";
let rootId = "";
let childId = "";
const ids: Record<string, string> = {};

async function removeLeftovers() {
  await prisma.serviceJob.deleteMany({
    where: { jobNumber: { startsWith: PREFIX } },
  });
  await prisma.asset.deleteMany({
    where: { assetNumber: { startsWith: PREFIX } },
  });
  for (;;) {
    const removed = await prisma.worksheetDepartment.deleteMany({
      where: {
        customer: { customerNumber: { startsWith: PREFIX } },
        children: { none: {} },
      },
    });
    if (removed.count === 0) break;
  }
  await prisma.supplier.deleteMany({ where: { code: { startsWith: PREFIX } } });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

async function asset(
  key: string,
  data: {
    departmentId: string;
    supplierId: string;
    status?: "ACTIVE" | "RETIRED";
    preventiveIntervalMonths?: number;
    generalIntervalMonths?: number;
    preventiveLastDoneAt?: Date;
  },
) {
  const row = await prisma.asset.create({
    data: {
      assetNumber: `${PREFIX}-${key}`,
      name: `Eszköz ${key}`,
      ...data,
    },
  });
  ids[key] = row.id;
  return row;
}

async function job(
  key: string,
  assetId: string,
  maintenanceKind: "PREVENTIVE" | "GENERAL",
  status: "NEW" | "COMPLETED",
) {
  await prisma.serviceJob.create({
    data: {
      jobNumber: `${PREFIX}-${key}`,
      title: "Karbantartás",
      kind: "MAINTENANCE",
      maintenanceKind,
      status,
      customerId: mirrorCustomerId,
      departmentId: childId,
      assets: { create: { assetId } },
    },
  });
}

describe(
  "esedékes karbantartások és az indítás előtöltése: a valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    let supplierId = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      mirrorCustomerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}-A`,
            type: "COMPANY",
            displayName: `${PREFIX} Partner`,
          },
        })
      ).id;
      otherCustomerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}-B`,
            type: "COMPANY",
            displayName: `${PREFIX} Másik`,
          },
        })
      ).id;
      // a munkalap-partner: szolgáltató szállító, a tükör-vevőjével, négy karakteres kóddal (a választó csak ilyet kínál)
      supplierId = (
        await prisma.supplier.create({
          data: {
            code: `${PREFIX}-S`,
            name: `${PREFIX} Szerviz Partner`,
            isService: true,
            isActive: true,
            worksheetPartnerCode: suffix.slice(0, 4),
            customerId: mirrorCustomerId,
          },
        })
      ).id;
      rootId = (
        await prisma.worksheetDepartment.create({
          data: { customerId: mirrorCustomerId, code: "R", name: "Gyökér" },
        })
      ).id;
      childId = (
        await prisma.worksheetDepartment.create({
          data: {
            customerId: mirrorCustomerId,
            code: "C",
            name: "Gyerek",
            parentId: rootId,
          },
        })
      ).id;
      // a1: lejárt megelőző (5 éve volt utoljára), nyitott megelőző lappal
      await asset("a1", {
        departmentId: childId,
        supplierId,
        preventiveIntervalMonths: 1,
        preventiveLastDoneAt: FIVE_YEARS_AGO,
      });
      // a2: mindkét fajta bekapcsolva, még soha nem volt elvégezve (azonnal esedékes), lezárt megelőző lappal
      await asset("a2", {
        departmentId: childId,
        supplierId,
        preventiveIntervalMonths: 1,
        generalIntervalMonths: 12,
      });
      // a3: a megelőzőt 40 napja végezték, háromhavonta: nem esedékes, kb. 50 nap múlva az lesz (a 90 napos horizonton belül, a 10 naposon kívül)
      await asset("a3", {
        departmentId: childId,
        supplierId,
        preventiveIntervalMonths: 3,
        preventiveLastDoneAt: MONTH_AGO,
      });
      // a4: kivezetett: nem szerepelhet
      await asset("a4", {
        departmentId: childId,
        supplierId,
        status: "RETIRED",
        preventiveIntervalMonths: 1,
      });
      // a5: egyik fajta sincs bekapcsolva
      await asset("a5", { departmentId: childId, supplierId });
      // a6: a gyökér helyszínen, még soha nem volt elvégezve
      await asset("a6", {
        departmentId: rootId,
        supplierId,
        preventiveIntervalMonths: 1,
      });
      await job("J1", ids.a1!, "PREVENTIVE", "NEW");
      await job("J2", ids.a2!, "PREVENTIVE", "COMPLETED");
      // a1-nek egy NYITOTT, de ÁLTALÁNOS lapja is van: a megelőző sorára nem csúszhat át
      await job("J3", ids.a1!, "GENERAL", "NEW");
    });

    after(async () => {
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "a suite eszközei bent maradtak a takarítás után",
          darab: await prisma.asset.count({
            where: { assetNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite lapjai bent maradtak a takarítás után",
          darab: await prisma.serviceJob.count({
            where: { jobNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite ügyfelei bent maradtak a takarítás után",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    const keys = (items: { assetId: string; kind: string }[]) =>
      items
        .map(
          (item) =>
            `${Object.entries(ids).find(([, id]) => id === item.assetId)?.[0]}:${item.kind}`,
        )
        .sort();

    it("a szállítói eszköz a tükör-vevő azonosítójára megtalálható, csak az esedékes fajták szerepelnek", async () => {
      const result = await queryMaintenanceDue(
        { customerId: mirrorCustomerId },
        NOW,
      );
      // a4 kivezetett, a5 fajta nélküli, a3 még nem esedékes
      assert.deepEqual(keys(result.items), [
        "a1:PREVENTIVE",
        "a2:GENERAL",
        "a2:PREVENTIVE",
        "a6:PREVENTIVE",
      ]);
      assert.equal(result.truncated, false);
      assert.equal(result.items[0]?.customerName, `${PREFIX} Szerviz Partner`);
    });

    it("egy másik partner azonosítójára semmi nem jön", async () => {
      const result = await queryMaintenanceDue(
        { customerId: otherCustomerId },
        NOW,
      );
      assert.deepEqual(result.items, []);
    });

    it("a közelgők is: a withinDays napon belül esedékes a3 is", async () => {
      // a3: 40 napja végezték, 3 havonta: ~50 nap múlva esedékes
      const soon = await queryMaintenanceDue(
        { customerId: mirrorCustomerId, withinDays: 90 },
        NOW,
      );
      assert.ok(keys(soon.items).includes("a3:PREVENTIVE"));
      const notYet = await queryMaintenanceDue(
        { customerId: mirrorCustomerId, withinDays: 10 },
        NOW,
      );
      assert.ok(!keys(notYet.items).includes("a3:PREVENTIVE"));
    });

    it("a fajta szűrő csak azt a fajtát adja", async () => {
      const general = await queryMaintenanceDue(
        { customerId: mirrorCustomerId, kind: "GENERAL" },
        NOW,
      );
      assert.deepEqual(keys(general.items), ["a2:GENERAL"]);
    });

    it("a helyszín-szűrő a részfát is hozza, a gyerek helyszín csak a sajátját, az ismeretlen semmit", async () => {
      const root = await queryMaintenanceDue(
        { customerId: mirrorCustomerId, departmentId: rootId },
        NOW,
      );
      // a gyökér és az alegysége: a6 a gyökéren, a1 és a2 a gyereken
      assert.deepEqual(keys(root.items), [
        "a1:PREVENTIVE",
        "a2:GENERAL",
        "a2:PREVENTIVE",
        "a6:PREVENTIVE",
      ]);
      const child = await queryMaintenanceDue(
        { customerId: mirrorCustomerId, departmentId: childId },
        NOW,
      );
      assert.deepEqual(keys(child.items), [
        "a1:PREVENTIVE",
        "a2:GENERAL",
        "a2:PREVENTIVE",
      ]);
      const unknown = await queryMaintenanceDue(
        { customerId: mirrorCustomerId, departmentId: "nincs-ilyen-helyszin" },
        NOW,
      );
      assert.deepEqual(unknown.items, []);
    });

    it("a helyszín útja a gyökértől áll a soron", async () => {
      const result = await queryMaintenanceDue(
        { customerId: mirrorCustomerId, departmentId: childId },
        NOW,
      );
      assert.deepEqual(result.items[0]?.departmentPath, ["Gyökér", "Gyerek"]);
    });

    it("a nyitott, ugyanilyen fajtájú lap jelölve van; a lezárt és a másik fajtájú nem", async () => {
      const result = await queryMaintenanceDue(
        { customerId: mirrorCustomerId },
        NOW,
      );
      const row = (key: string, kind: string) =>
        result.items.find(
          (item) => item.assetId === ids[key] && item.kind === kind,
        );
      // a1 megelőzőjén a NYITOTT megelőző lap (J1) áll, nem az általános (J3)
      assert.match(row("a1", "PREVENTIVE")?.openJob?.jobNumber ?? "", /J1$/);
      // a2 megelőző lapja lezárt: nincs jelölő
      assert.equal(row("a2", "PREVENTIVE")?.openJob, null);
      // az általános fajtának a1-en nincs sora (nincs bekapcsolva), a2 általánosán nincs lap
      assert.equal(row("a2", "GENERAL")?.openJob, null);
    });

    it("az indítás előtöltése a munkalap-választó azonosítóit adja: a tükör-vevő, a név, a kód, a helyszín, a legsürgősebb fajta", async () => {
      const start = await queryMaintenanceStart(ids.a1!, NOW);
      assert.equal(start?.assetId, ids.a1);
      assert.deepEqual(start?.partner, {
        customerId: mirrorCustomerId,
        name: `${PREFIX} Szerviz Partner`,
        partnerCode: suffix.slice(0, 4),
      });
      assert.equal(start?.departmentId, childId);
      assert.equal(start?.suggestedKind, "PREVENTIVE");
    });

    it("a nem választható tulajdonosnál nincs kitalált partner, a nem létező eszközre null jön", async () => {
      // a nem szolgáltató szállító tükör-vevővel: a munkalap-választó nem kínálja
      const plain = await prisma.supplier.create({
        data: {
          code: `${PREFIX}-P`,
          name: `${PREFIX} Sima szállító`,
          isService: false,
          customerId: otherCustomerId,
        },
      });
      const dep = await prisma.worksheetDepartment.create({
        data: { customerId: otherCustomerId, code: "X", name: "Másik hely" },
      });
      const orphan = await prisma.asset.create({
        data: {
          assetNumber: `${PREFIX}-a7`,
          name: "Eszköz a7",
          supplierId: plain.id,
          departmentId: dep.id,
          preventiveIntervalMonths: 1,
        },
      });
      const start = await queryMaintenanceStart(orphan.id, NOW);
      assert.equal(start?.partner, null);
      assert.equal(start?.departmentId, dep.id);
      assert.equal(
        await queryMaintenanceStart("nincs-ilyen-eszkoz", NOW),
        null,
      );
    });
  },
);
