import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";

import { main } from "./document-mirror-check.cli.js";
import { DocumentMirrorCheckController } from "./document-mirror-check.controller.js";

/**
 * THE SHARED DOCUMENT STORE'S MIRROR, ON A REAL DATABASE (task t-20261204-dokumodell-tar).
 *
 * The copy is made by the migration and kept by triggers on the three original tables, so none of it runs without Postgres: a
 * fake database knows no trigger. What this measures, through the same Prisma calls the services make:
 *
 *   1. an insert into each original table writes the document and its link (kind, role, owner, size, key, author)
 *   2. a caption written later and a type change reach the copy
 *   3. deleting the original row, and deleting the OWNER (cascade), take the copy with them
 *   4. the mirror check is clean on that, and NAMES a copy removed behind the triggers' back (negative control); the next
 *      update of the original row writes the copy again
 *
 * What it does not measure: the migration's one-time copy of rows that existed before it (the CI database is migrated empty).
 * That was measured on a local Postgres with seeded rows, and is measured on stage by the same check after the deploy.
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "DOCMIRROR-INT-";

async function run(): Promise<{ code: number; output: string }> {
  let output = "";
  const code = await main([], (text) => {
    output += text;
  });
  return { code, output };
}

describe("A kozos dokumentum-tar tukre", { skip: gate.mode === "skip" }, () => {
  const suffix = `${Date.now() % 1_000_000}`;
  let customerId = "";
  let jobId = "";
  let worksheetId = "";
  let assetId = "";
  let secondAssetId = "";
  let userId = "";
  let jobDoc = "";
  let sheetDoc = "";
  let assetDoc = "";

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

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await cleanUp();
    userId = (
      await prisma.user.create({
        data: {
          email: `${PREFIX.toLowerCase()}${suffix}@example.invalid`,
          displayName: "Tukor teszt",
          role: "ADMIN",
        },
      })
    ).id;
    const customer = await prisma.customer.create({
      data: {
        customerNumber: `${PREFIX}${suffix}`,
        type: "COMPANY",
        displayName: `Tukor teszt ${suffix}`,
      },
    });
    customerId = customer.id;
    const department = await prisma.worksheetDepartment.create({
      data: { customerId, code: "DMI", name: "Tukor teszt" },
    });
    const supplier = await prisma.supplier.create({
      data: { code: `${PREFIX}${suffix}`, name: "Tukor teszt szallito" },
    });
    assetId = (
      await prisma.asset.create({
        data: {
          assetNumber: `${PREFIX}${suffix}`,
          name: "Tukor teszt eszkoz",
          supplierId: supplier.id,
          departmentId: department.id,
        },
      })
    ).id;
    secondAssetId = (
      await prisma.asset.create({
        data: {
          assetNumber: `${PREFIX}${suffix}-2`,
          name: "Tukor teszt masodik eszkoz",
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
          title: "Tukor teszt hibajegy",
          customerId,
          departmentId: department.id,
        },
      })
    ).id;

    const file = (name: string, size: number) => ({
      fileName: `${PREFIX}${name}`,
      contentType: "application/pdf",
      sizeBytes: size,
      sha256: String(size).repeat(64).slice(0, 64),
      content: Uint8Array.from([1, 2, 3]),
    });
    jobDoc = (
      await prisma.serviceJobDocument.create({
        data: {
          serviceJobId: jobId,
          type: "PHOTO",
          uploadedById: userId,
          ...file("jegy.pdf", 3),
        },
      })
    ).id;
    sheetDoc = (
      await prisma.worksheetDocument.create({
        data: { worksheetId, type: "SIGNED_SHEET", ...file("lap.pdf", 4) },
      })
    ).id;
    assetDoc = (
      await prisma.assetDocument.create({
        data: { assetId, type: "INVOICE", ...file("szamla.pdf", 5) },
      })
    ).id;
  });

  after(async () => {
    if (gate.mode !== "run") return;
    await cleanUp();
    nincsMaradek([
      {
        nev: "a suite dokumentum-tukre bent maradt",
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

  it("a beszuras mindharom tablabol dokumentumot es linket ir, ugyanazzal az azonositoval", async () => {
    const docs = await prisma.document.findMany({
      where: { id: { in: [jobDoc, sheetDoc, assetDoc] } },
      select: {
        id: true,
        kind: true,
        sizeBytes: true,
        createdById: true,
        retentionClass: true,
        links: { select: { ownerType: true, ownerId: true, role: true } },
      },
      orderBy: { sizeBytes: "asc" },
    });
    assert.deepEqual(docs, [
      {
        id: jobDoc,
        kind: "PHOTO",
        sizeBytes: 3,
        createdById: userId,
        retentionClass: "HOST_LIFETIME",
        links: [{ ownerType: "SERVICE_JOB", ownerId: jobId, role: "PHOTO" }],
      },
      {
        id: sheetDoc,
        kind: "GENERATED_SHEET",
        sizeBytes: 4,
        createdById: null,
        // c2 (t-20261205-dokumodell-torlo): the signed sheet supports an invoice
        retentionClass: "ACCOUNTING_8Y",
        links: [
          {
            ownerType: "WORKSHEET",
            ownerId: worksheetId,
            role: "SIGNED_SHEET",
          },
        ],
      },
      {
        id: assetDoc,
        kind: "INCOMING",
        sizeBytes: 5,
        createdById: null,
        retentionClass: "PERMANENT",
        links: [{ ownerType: "ASSET", ownerId: assetId, role: "INVOICE" }],
      },
    ]);
  });

  it("az utolag irt felirat es a tipusvaltas atmegy a tukorbe", async () => {
    await prisma.worksheetDocument.update({
      where: { id: sheetDoc },
      data: { caption: "utolag irt felirat" },
    });
    await prisma.assetDocument.update({
      where: { id: assetDoc },
      data: { type: "WARRANTY" },
    });
    const sheet = await prisma.document.findUniqueOrThrow({
      where: { id: sheetDoc },
      select: { caption: true },
    });
    assert.equal(sheet.caption, "utolag irt felirat");
    const asset = await prisma.document.findUniqueOrThrow({
      where: { id: assetDoc },
      select: { kind: true, links: { select: { role: true } } },
    });
    assert.deepEqual(asset, {
      kind: "INCOMING",
      links: [{ role: "WARRANTY" }],
    });
  });

  /**
   * A MIRRORED DOCUMENT TAKES NO OTHER LINK (migration 20261205080000): its bytes are deleted with the original row, so a second
   * owner would keep a link to nothing. Both ways in are refused, an insert and an update, and the message names the document.
   */
  it("a tukor-dokumentumhoz mas link sem beszurassal, sem atirassal nem kerulhet", async () => {
    const refused = (error: unknown) =>
      error instanceof Error &&
      error.message.includes(
        `document ${jobDoc} is a mirror of a SERVICE_JOB row`,
      );
    await assert.rejects(
      prisma.documentLink.create({
        data: {
          documentId: jobDoc,
          ownerType: "ASSET",
          ownerId: assetId,
          role: "PHOTO",
        },
      }),
      refused,
      "masik gazda-fajta",
    );
    await assert.rejects(
      prisma.documentLink.create({
        data: {
          documentId: jobDoc,
          ownerType: "SERVICE_JOB",
          ownerId: "masik-hibajegy",
          role: "PHOTO",
        },
      }),
      refused,
      "ugyanaz a fajta, masik gazda",
    );
    await assert.rejects(
      prisma.documentLink.update({
        where: {
          documentId_ownerType_ownerId: {
            documentId: jobDoc,
            ownerType: "SERVICE_JOB",
            ownerId: jobId,
          },
        },
        data: { ownerId: "masik-hibajegy" },
      }),
      refused,
      "a sajat link atirasa masik gazdara",
    );
    assert.deepEqual(
      await prisma.documentLink.findMany({
        where: { documentId: jobDoc },
        select: { ownerType: true, ownerId: true },
      }),
      [{ ownerType: "SERVICE_JOB", ownerId: jobId }],
      "a tukor linkje erintetlen maradt",
    );
  });

  it("az eredeti sor gazdavaltasat a tukor linkje koveti, az or atengedi", async () => {
    await prisma.assetDocument.update({
      where: { id: assetDoc },
      data: { assetId: secondAssetId },
    });
    assert.deepEqual(
      await prisma.documentLink.findMany({
        where: { documentId: assetDoc },
        select: { ownerType: true, ownerId: true },
      }),
      [{ ownerType: "ASSET", ownerId: secondAssetId }],
    );
    await prisma.assetDocument.update({
      where: { id: assetDoc },
      data: { assetId },
    });
  });

  /** The guard is about mirrors only: a document of the store's own (step 2) may belong to several owners. */
  it("a nem tukor dokumentum tobb gazdahoz is kotheto", async () => {
    const own = await prisma.document.create({
      data: {
        kind: "INCOMING",
        fileName: `${PREFIX}sajat.pdf`,
        contentType: "application/pdf",
        sizeBytes: 1,
        sha256: "9".repeat(64),
        // an own document has its bytes in exactly one place (Document_own_has_bytes)
        content: Uint8Array.from([9]),
        links: {
          create: [
            { ownerType: "ASSET", ownerId: assetId, role: "OTHER" },
            { ownerType: "ASSET", ownerId: secondAssetId, role: "OTHER" },
          ],
        },
      },
      select: { id: true, links: { select: { ownerId: true } } },
    });
    try {
      assert.equal(own.links.length, 2);
    } finally {
      // the mirror check below reads every ASSET link as a mirror: this one must not stay
      await prisma.document.delete({ where: { id: own.id } });
    }
  });

  it("a tukor-ellenorzes tiszta, es a hatuk mogott torolt masolatot megnevezi", async () => {
    // the read only admin endpoint (t-20261205-mirror-check-vegpont) calls the SAME reading as the command: it must give the same verdict, in every state
    const endpoint = new DocumentMirrorCheckController();
    const clean = await run();
    assert.equal(clean.code, 0, clean.output);
    assert.match(clean.output, /a tukor egyezik/);
    const cleanSummary = await endpoint.mirrorCheck();
    assert.equal(cleanSummary.clean, true, JSON.stringify(cleanSummary));
    assert.equal(cleanSummary.missing.total, 0);

    // NEGATIVE CONTROL: remove one copy directly (no trigger sees this), the check must name exactly that row
    await prisma.document.delete({ where: { id: jobDoc } });
    const broken = await run();
    assert.equal(broken.code, 1, broken.output);
    assert.ok(
      broken.output.includes(`HIANYZIK A TUKORBOL  SERVICE_JOB/${jobDoc}`),
      broken.output,
    );
    const brokenSummary = await endpoint.mirrorCheck();
    assert.equal(brokenSummary.clean, false);
    assert.equal(brokenSummary.missing.total, 1);
    assert.deepEqual(brokenSummary.missing.sample, [
      { owner: "SERVICE_JOB", id: jobDoc },
    ]);
    assert.equal(brokenSummary.orphan.total, 0);

    // the next write of the original row writes the copy again
    await prisma.serviceJobDocument.update({
      where: { id: jobDoc },
      data: { caption: "ujra" },
    });
    const healed = await run();
    assert.equal(healed.code, 0, healed.output);
    assert.equal((await endpoint.mirrorCheck()).clean, true);
  });

  it("az eredeti sor torlese es a gazda torlese (cascade) viszi a masolatot", async () => {
    await prisma.assetDocument.delete({ where: { id: assetDoc } });
    assert.equal(await prisma.document.count({ where: { id: assetDoc } }), 0);

    await prisma.serviceJob.delete({ where: { id: jobId } });
    await prisma.worksheet.delete({ where: { id: worksheetId } });
    assert.equal(
      await prisma.document.count({
        where: { id: { in: [jobDoc, sheetDoc] } },
      }),
      0,
    );
    assert.equal(
      await prisma.documentLink.count({
        where: { documentId: { in: [jobDoc, sheetDoc, assetDoc] } },
      }),
      0,
    );
    const after = await run();
    assert.equal(after.code, 0, after.output);
  });
});
