import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";

import { main } from "./document-retention-dry-run.cli.js";

/**
 * THE RETENTION CLASS AND THE HOLD, ON A REAL DATABASE (task t-20261204-dokumodell-leltar, plan step 3).
 *
 * The class is written by `document_mirror_write` (called by the three mirror triggers) and guarded by three CHECKs, so none of it
 * runs without Postgres: a fake database knows no trigger and no constraint. What this measures, through the same Prisma calls the
 * services make:
 *
 *   1. an insert into each original table gets the class of its type: PERMANENT for an asset invoice, HOST_LIFETIME for photos and
 *      the like, and NOTHING (null) for a signed worksheet, whose class the owner has not decided
 *   2. a type change moves the class only when the class was the one the old type gave; a hand-set class survives
 *   3. a caption change never touches the class; a copy written again after it was removed behind the trigger's back gets its class
 *   4. the three CHECKs refuse what they must (an unknown class, a date on a class that never expires or on no class, a hold
 *      without a reason and a reason without a hold) and accept the legal cases next to them
 *   5. the dry run on the real rows names an expired dated row, does not name a held one, and never a PERMANENT or HOST_LIFETIME row
 *
 * What it does not measure: the migration's one-time fill of rows that existed before it (the CI database is migrated empty). That
 * was measured on a local Postgres with seeded rows, and is measured on stage by the dry run after the deploy.
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "DOCRET-INT-";

async function dryRun(): Promise<{ code: number; output: string }> {
  let output = "";
  const code = await main([], (text) => {
    output += text;
  });
  return { code, output };
}

describe(
  "A megorzesi osztaly es a visszatartas",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`;
    let customerId = "";
    let jobId = "";
    let worksheetId = "";
    let assetId = "";
    let userId = "";
    const docs: Record<string, string> = {};

    async function cleanUp() {
      await prisma.serviceJob.deleteMany({
        where: { jobNumber: { startsWith: PREFIX } },
      });
      await prisma.asset.deleteMany({
        where: { assetNumber: { startsWith: PREFIX } },
      });
      await prisma.worksheet.deleteMany({
        where: { customer: { customerNumber: { startsWith: PREFIX } } },
      });
      await prisma.worksheetDepartment.deleteMany({
        where: { customer: { customerNumber: { startsWith: PREFIX } } },
      });
      await prisma.customer.deleteMany({
        where: { customerNumber: { startsWith: PREFIX } },
      });
      await prisma.supplier.deleteMany({
        where: { code: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({
        where: { email: { startsWith: PREFIX.toLowerCase() } },
      });
    }

    const file = (name: string, size: number) => ({
      fileName: `${PREFIX}${name}`,
      contentType: "application/pdf",
      sizeBytes: size,
      sha256: String(size).repeat(64).slice(0, 64),
      content: Uint8Array.from([1, 2, 3]),
    });

    const classOf = async (id: string) =>
      (
        await prisma.document.findUniqueOrThrow({
          where: { id },
          select: { retentionClass: true },
        })
      ).retentionClass;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await cleanUp();
      userId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX.toLowerCase()}${suffix}@example.invalid`,
            displayName: "Megorzes teszt",
            role: "ADMIN",
          },
        })
      ).id;
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}${suffix}`,
            type: "COMPANY",
            displayName: `Megorzes teszt ${suffix}`,
          },
        })
      ).id;
      const department = await prisma.worksheetDepartment.create({
        data: { customerId, code: "DRI", name: "Megorzes teszt" },
      });
      const supplier = await prisma.supplier.create({
        data: { code: `${PREFIX}${suffix}`, name: "Megorzes teszt szallito" },
      });
      assetId = (
        await prisma.asset.create({
          data: {
            assetNumber: `${PREFIX}${suffix}`,
            name: "Megorzes teszt eszkoz",
            supplierId: supplier.id,
            departmentId: department.id,
          },
        })
      ).id;
      worksheetId = (
        await prisma.worksheet.create({
          data: { customerId, departmentId: department.id },
        })
      ).id;
      jobId = (
        await prisma.serviceJob.create({
          data: {
            jobNumber: `${PREFIX}${suffix}`,
            title: "Megorzes teszt hibajegy",
            customerId,
            departmentId: department.id,
          },
        })
      ).id;

      docs.jobPhoto = (
        await prisma.serviceJobDocument.create({
          data: { serviceJobId: jobId, type: "PHOTO", ...file("jegy.pdf", 3) },
        })
      ).id;
      docs.signedSheet = (
        await prisma.worksheetDocument.create({
          data: { worksheetId, type: "SIGNED_SHEET", ...file("alairt.pdf", 4) },
        })
      ).id;
      docs.generatedSheet = (
        await prisma.worksheetDocument.create({
          data: {
            worksheetId,
            type: "GENERATED_SHEET",
            ...file("generalt.pdf", 5),
          },
        })
      ).id;
      docs.invoice = (
        await prisma.assetDocument.create({
          data: { assetId, type: "INVOICE", ...file("szamla.pdf", 6) },
        })
      ).id;
      docs.manual = (
        await prisma.assetDocument.create({
          data: { assetId, type: "MANUAL", ...file("kezikonyv.pdf", 7) },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await cleanUp();
      nincsMaradek([
        {
          nev: "a suite dokumentuma bent maradt",
          darab: await prisma.document.count({
            where: { fileName: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite vevoje bent maradt",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite felhasznaloja bent maradt",
          darab: await prisma.user.count({
            where: { email: { startsWith: PREFIX.toLowerCase() } },
          }),
        },
      ]);
    });

    it("a beszuras a tipus osztalyat irja: szamla orok, fotok es tarsaik a gazdaval elnek, az alairt lap 8 ev a feltoltestol", async () => {
      assert.equal(await classOf(docs.invoice!), "PERMANENT");
      assert.equal(await classOf(docs.manual!), "HOST_LIFETIME");
      assert.equal(await classOf(docs.jobPhoto!), "HOST_LIFETIME");
      assert.equal(await classOf(docs.generatedSheet!), "HOST_LIFETIME");
      // c2 (t-20261205-dokumodell-torlo): the signed sheet supports an invoice, ACCOUNTING_8Y, dated from the day it was stored
      assert.equal(await classOf(docs.signedSheet!), "ACCOUNTING_8Y");
      const signed = await prisma.document.findUniqueOrThrow({
        where: { id: docs.signedSheet! },
        select: { createdAt: true, retentionUntil: true },
      });
      const expected = new Date(signed.createdAt);
      expected.setUTCFullYear(expected.getUTCFullYear() + 8);
      assert.equal(
        signed.retentionUntil?.toISOString(),
        expected.toISOString(),
      );
    });

    it("a feliratvaltas nem nyul az osztalyhoz, a kezzel allitott osztalyt a tipusvaltas sem irja felul", async () => {
      await prisma.document.update({
        where: { id: docs.manual! },
        data: { retentionClass: "ACCOUNTING_8Y" },
      });
      await prisma.assetDocument.update({
        where: { id: docs.manual! },
        data: { caption: "utolag irt felirat" },
      });
      assert.equal(await classOf(docs.manual!), "ACCOUNTING_8Y");
      await prisma.assetDocument.update({
        where: { id: docs.manual! },
        data: { type: "WARRANTY" },
      });
      assert.equal(
        await classOf(docs.manual!),
        "ACCOUNTING_8Y",
        "a kezzel allitott osztaly (nem az, amit a regi tipus adott) megmarad",
      );
    });

    it("a tipusvaltas viszi az osztalyt, ha az meg a regi tipus osztalya volt", async () => {
      assert.equal(await classOf(docs.invoice!), "PERMANENT");
      await prisma.assetDocument.update({
        where: { id: docs.invoice! },
        data: { type: "WARRANTY" },
      });
      assert.equal(await classOf(docs.invoice!), "HOST_LIFETIME");
      await prisma.assetDocument.update({
        where: { id: docs.invoice! },
        data: { type: "INVOICE" },
      });
      assert.equal(await classOf(docs.invoice!), "PERMANENT");
    });

    it("a tukorbol eltavolitott masolat a kovetkezo irasnal ujra megirodik, az osztalyaval", async () => {
      await prisma.$executeRaw`DELETE FROM "Document" WHERE "id" = ${docs.generatedSheet!}`;
      assert.equal(
        await prisma.document.count({ where: { id: docs.generatedSheet! } }),
        0,
      );
      await prisma.worksheetDocument.update({
        where: { id: docs.generatedSheet! },
        data: { caption: "ujra" },
      });
      assert.equal(await classOf(docs.generatedSheet!), "HOST_LIFETIME");
    });

    describe("a CHECK-ek", () => {
      const refuses = (id: string, data: object, constraint: string) =>
        assert.rejects(
          prisma.document.update({ where: { id }, data }),
          (error: Error) => {
            assert.match(
              String(error.message),
              new RegExp(constraint),
              `nem a ${constraint} utasitotta el`,
            );
            return true;
          },
        );

      it("ismeretlen osztalyt visszautasit", async () => {
        await refuses(
          docs.jobPhoto!,
          { retentionClass: "DELETE_ME" },
          "Document_retentionClass_known",
        );
      });

      it("lejaratot nem enged orok osztalyra, gazda-eletu osztalyra, es osztaly nelkuli sorra sem", async () => {
        const until = new Date("2031-01-01T00:00:00Z");
        await refuses(
          docs.invoice!,
          { retentionUntil: until },
          "Document_retentionUntil_dated_class",
        );
        await refuses(
          docs.jobPhoto!,
          { retentionUntil: until },
          "Document_retentionUntil_dated_class",
        );
        // the NULL class: `NULL IN (...)` would pass a plain CHECK, this one must not (no role maps to NULL on a worksheet since
        // c2, so the class is taken off by hand first, and put back after)
        await prisma.document.update({
          where: { id: docs.generatedSheet! },
          data: { retentionClass: null },
        });
        await refuses(
          docs.generatedSheet!,
          { retentionUntil: until },
          "Document_retentionUntil_dated_class",
        );
        await prisma.document.update({
          where: { id: docs.generatedSheet! },
          data: { retentionClass: "HOST_LIFETIME" },
        });
      });

      it("lejaratot elfogad lejarati osztalyon", async () => {
        await prisma.document.update({
          where: { id: docs.generatedSheet! },
          data: {
            retentionClass: "TRANSIENT",
            retentionUntil: new Date("2031-01-01T00:00:00Z"),
          },
        });
        assert.equal(await classOf(docs.generatedSheet!), "TRANSIENT");
        // and back to the mirrored state; the date goes with the dated class (the c2 trigger), no CHECK refusal
        await prisma.document.update({
          where: { id: docs.generatedSheet! },
          data: { retentionClass: "HOST_LIFETIME" },
        });
        assert.equal(
          (
            await prisma.document.findUniqueOrThrow({
              where: { id: docs.generatedSheet! },
              select: { retentionUntil: true },
            })
          ).retentionUntil,
          null,
        );
      });

      /*
        THE DATE TRIGGER (c2). MI PIROSÍT: an ACCOUNTING_8Y row left without a date (the cleanup would keep it forever as
        "no date"); a date set by hand overwritten; a class moved away from a dated one keeping its date (the CHECK would refuse the
        update, so the move would fail); a date put on a dated class by hand, then the class moved, keeping it.
      */
      it("az ACCOUNTING_8Y datumot kap, a kezzel adott datum marad, a datum nelkuli osztalyra valtas viszi a datumot", async () => {
        const hand = new Date("2040-06-30T00:00:00Z");
        await prisma.document.update({
          where: { id: docs.generatedSheet! },
          data: { retentionClass: "ACCOUNTING_8Y" },
        });
        const filled = await prisma.document.findUniqueOrThrow({
          where: { id: docs.generatedSheet! },
          select: { createdAt: true, retentionUntil: true },
        });
        assert.ok(filled.retentionUntil, "the dated class got no date");
        assert.equal(
          filled.retentionUntil.getUTCFullYear() -
            filled.createdAt.getUTCFullYear(),
          8,
        );
        await prisma.document.update({
          where: { id: docs.generatedSheet! },
          data: { retentionUntil: hand },
        });
        assert.equal(
          (
            await prisma.document.findUniqueOrThrow({
              where: { id: docs.generatedSheet! },
              select: { retentionUntil: true },
            })
          ).retentionUntil?.toISOString(),
          hand.toISOString(),
        );
        await prisma.document.update({
          where: { id: docs.generatedSheet! },
          data: { retentionClass: "HOST_LIFETIME" },
        });
        assert.deepEqual(
          await prisma.document.findUniqueOrThrow({
            where: { id: docs.generatedSheet! },
            select: { retentionClass: true, retentionUntil: true },
          }),
          { retentionClass: "HOST_LIFETIME", retentionUntil: null },
        );
      });

      it("visszatartast ok nelkul es okot visszatartas nelkul is visszautasit, a teljeset elfogadja", async () => {
        await refuses(
          docs.jobPhoto!,
          { retentionHoldAt: new Date() },
          "Document_retentionHold_complete",
        );
        await refuses(
          docs.jobPhoto!,
          { retentionHoldReason: "ok visszatartas nelkul" },
          "Document_retentionHold_complete",
        );
        await prisma.document.update({
          where: { id: docs.jobPhoto! },
          data: {
            retentionHoldAt: new Date(),
            retentionHoldReason: "NAV ellenorzes",
            retentionHoldById: userId,
          },
        });
        const held = await prisma.document.findUniqueOrThrow({
          where: { id: docs.jobPhoto! },
          select: { retentionHoldReason: true, retentionHoldById: true },
        });
        assert.deepEqual(held, {
          retentionHoldReason: "NAV ellenorzes",
          retentionHoldById: userId,
        });
        await prisma.document.update({
          where: { id: docs.jobPhoto! },
          data: {
            retentionHoldAt: null,
            retentionHoldReason: null,
            retentionHoldById: null,
          },
        });
      });
    });

    it("a szaraz futas a lejart lejaratos sort nevezi meg, a visszatartottat nem, a gazdahoz kotottet nem, az orokot es a gazda-eletut soha, es nem torol", async () => {
      const past = new Date("2026-01-01T00:00:00Z");
      // an expired dated row, an expired dated row under a hold, an expired signed sheet (host-bound, c2), and rows that never expire
      await prisma.document.update({
        where: { id: docs.generatedSheet! },
        data: { retentionClass: "TRANSIENT", retentionUntil: past },
      });
      await prisma.document.update({
        where: { id: docs.signedSheet! },
        data: { retentionUntil: past },
      });
      await prisma.document.update({
        where: { id: docs.manual! },
        data: {
          retentionClass: "CLAIM_5Y",
          retentionUntil: past,
          retentionHoldAt: new Date(),
          retentionHoldReason: "vitatott igeny",
        },
      });
      const before = await prisma.document.count();
      const { code, output } = await dryRun();
      assert.equal(code, 1, output);
      assert.match(output, new RegExp(`ELVINNE ${docs.generatedSheet}\\b`));
      // the signed sheet is expired, but its worksheet reads it: kept while the worksheet lives
      assert.doesNotMatch(output, new RegExp(`ELVINNE ${docs.signedSheet}\\b`));
      assert.match(output, /dontes keep-host-bound: [1-9]/);
      assert.doesNotMatch(output, new RegExp(`ELVINNE ${docs.manual}\\b`));
      assert.match(output, new RegExp(`VISSZATARTVA ${docs.manual}\\b`));
      for (const id of [docs.invoice!, docs.jobPhoto!])
        assert.doesNotMatch(output, new RegExp(`ELVINNE ${id}\\b`));
      assert.equal(
        await prisma.document.count(),
        before,
        "a szaraz futas torolt valamit",
      );
      assert.equal(
        await prisma.assetDocument.count({ where: { id: docs.manual! } }),
        1,
      );
    });
  },
);
