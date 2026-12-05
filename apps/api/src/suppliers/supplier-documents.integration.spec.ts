import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import { SUPPLIER_DOCUMENT_ROLES } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";
import { OwnedDocumentsRepository } from "../documents/owned-documents.repository.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import { planPartnerDeletion } from "./partner-deletion.js";
import { SuppliersRepository } from "./suppliers.repository.js";
import { SuppliersService } from "./suppliers.service.js";

/**
 * THE SUPPLIER'S DOCUMENTS IN THE DATABASE (task t-20261204-dokumodell-tar, step 2, the supplier slice).
 *
 *   1. each supplier role gets its class from `document_retention_class_for`: the contract a decided NULL (the dated class is the next
 *      slice's), the price list and "other" HOST_LIFETIME; so unlinking the last link takes a HOST_LIFETIME document and leaves the
 *      contract without an owner, for the cleanup to judge
 *   2. a supplier that still has documents is not physically deleted by the database (the backstop), and the partner deletion plan counts
 *      them as a reason to KEEP the row, so the application marks it deleted and the documents stay reachable
 *   3. a role with no right on the links can still delete a supplier that has none (the guard runs with its owner's rights)
 *
 * The route gates (the internal door before the store) are the controller spec's.
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "SUPDOC-INT-";
const PDF = Buffer.from("%PDF-1.4\n% supplier document test\n%%EOF\n");

describe("A szallito dokumentumai", { skip: gate.mode === "skip" }, () => {
  const suffix = `${Date.now() % 1_000_000}`;
  const service = new OwnedDocumentsService(
    new OwnedDocumentsRepository(),
    new InMemoryDocumentStore(),
    false, // the inline path: no volume in this suite
  );
  const suppliers = new SuppliersService(new SuppliersRepository());
  let userId = "";
  let counter = 0;

  async function cleanUp() {
    await prisma.document.deleteMany({
      where: { fileName: { startsWith: PREFIX } },
    });
    await prisma.supplier.deleteMany({
      where: { code: { startsWith: PREFIX } },
    });
    await prisma.customer.deleteMany({
      where: { customerNumber: { startsWith: PREFIX } },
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
          displayName: "Szallito dokumentum teszt",
          role: "ADMIN",
        },
      })
    ).id;
  });

  after(async () => {
    if (gate.mode !== "run") return;
    await cleanUp();
    nincsMaradek([
      {
        nev: "a suite dokumentumai bent maradtak",
        darab: await prisma.document.count({
          where: { fileName: { startsWith: PREFIX } },
        }),
      },
      {
        nev: "a suite szallitoi bent maradtak",
        darab: await prisma.supplier.count({
          where: { code: { startsWith: PREFIX } },
        }),
      },
      {
        nev: "a suite vevoi bent maradtak",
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

  const supplier = async (customerId?: string) => {
    counter += 1;
    return (
      await prisma.supplier.create({
        data: {
          code: `${PREFIX}${suffix}-${counter}`,
          name: `Szallito dokumentum teszt ${counter}`,
          customerId,
        },
        select: { id: true },
      })
    ).id;
  };
  const upload = (
    ownerType: "SUPPLIER" | "PARTNER",
    ownerId: string,
    role: string,
    name = role,
  ) =>
    service.upload(
      { ownerType, ownerId },
      role,
      {
        originalname: `${PREFIX}${name}.pdf`,
        mimetype: "application/pdf",
        buffer: PDF,
      } as Express.Multer.File,
      userId,
    );
  const classOf = async (id: string) =>
    (
      await prisma.document.findUniqueOrThrow({
        where: { id },
        select: { retentionClass: true },
      })
    ).retentionClass;

  it("a szerződés ACCOUNTING_8Y osztályt kap (c2) és gazdátlanul marad az utolsó leválasztás után; az árlista és az egyéb HOST_LIFETIME, és a leválasztás viszi", async () => {
    const id = await supplier();
    const owner = { ownerType: "SUPPLIER" as const, ownerId: id };
    const expected: Record<string, string | null> = {
      // c2 (t-20261205-dokumodell-torlo): a contract supports invoices, 8 years from the day it was stored
      CONTRACT: "ACCOUNTING_8Y",
      PRICE_LIST: "HOST_LIFETIME",
      OTHER: "HOST_LIFETIME",
    };
    assert.deepEqual(
      Object.keys(expected).sort(),
      [...SUPPLIER_DOCUMENT_ROLES].sort(),
      "a teszt minden szerepet lefed",
    );
    for (const role of SUPPLIER_DOCUMENT_ROLES) {
      const { id: documentId } = await upload("SUPPLIER", id, role);
      assert.equal(await classOf(documentId), expected[role], role);
      const result = await service.unlink(owner, documentId);
      assert.deepEqual(
        result,
        { removed: true, documentDeleted: expected[role] === "HOST_LIFETIME" },
        role,
      );
      assert.equal(
        await prisma.document.count({ where: { id: documentId } }),
        expected[role] === "HOST_LIFETIME" ? 0 : 1,
        `${role}: a dokumentum sora`,
      );
    }
  });

  it("a dokumentummal bíró szállító fizikai törlését az adatbázis elutasítja, a linkek maradnak", async () => {
    const id = await supplier();
    const owner = { ownerType: "SUPPLIER" as const, ownerId: id };
    const { id: documentId } = await upload("SUPPLIER", id, "PRICE_LIST");
    await assert.rejects(
      prisma.supplier.delete({ where: { id } }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(`supplier ${id} still has 1 document link(s)`),
    );
    assert.equal(
      await prisma.documentLink.count({
        where: { ownerType: "SUPPLIER", ownerId: id },
      }),
      1,
    );
    // after its documents go, the supplier can go
    await service.unlink(owner, documentId);
    await prisma.supplier.delete({ where: { id } });
  });

  /**
   * THE APPLICATION'S PATH. The partner deletion plan counts the documents, so a supplier with one is KEPT, marked deleted, and the document is
   * still there under its link: nothing for the backstop to refuse, nothing lost. WHAT TURNS IT RED: a plan that does not count the documents (the
   * delete would then reach the database, and the guard would refuse with a raw error instead of the plan's sentence).
   */
  it("a terv a dokumentumot visszatartó okként számolja: a szállító törölt jelöléssel marad, a dokumentuma vele", async () => {
    const id = await supplier();
    const { id: documentId } = await upload("SUPPLIER", id, "CONTRACT");

    const counts = await new SuppliersRepository().referenceCounts(id);
    assert.equal(counts.documents, 1);
    assert.deepEqual(planPartnerDeletion(counts), {
      action: "mark-deleted",
      blockedBy: [{ label: "dokumentum", count: 1 }],
    });

    const plan = await suppliers.remove(id);
    assert.equal(plan.action, "mark-deleted");
    const row = await prisma.supplier.findUniqueOrThrow({
      where: { id },
      select: { deletedAt: true, isActive: true },
    });
    assert.ok(row.deletedAt, "törölt jelöléssel marad");
    assert.equal(row.isActive, false);
    assert.equal(
      await prisma.documentLink.count({
        where: { documentId, ownerType: "SUPPLIER", ownerId: id },
      }),
      1,
    );
  });

  it("a tükör vevő-sorhoz kötött dokumentum is visszatartó ok (PARTNER gazda): a számolás mindkét sort nézi", async () => {
    const customerId = (
      await prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}${suffix}-vevo`,
          type: "COMPANY",
          displayName: "Szallito dokumentum teszt vevo",
        },
        select: { id: true },
      })
    ).id;
    const id = await supplier(customerId);
    await upload("PARTNER", customerId, "CONTRACT", "partner-szerzodes");

    const counts = await new SuppliersRepository().referenceCounts(id);
    assert.equal(counts.documents, 1);
    assert.equal(planPartnerDeletion(counts).action, "mark-deleted");

    const none = await supplier();
    assert.equal(
      (await new SuppliersRepository().referenceCounts(none)).documents,
      0,
    );
    assert.equal(planPartnerDeletion({ documents: 0 }).action, "delete");
  });

  /**
   * A ROLE WITH NO RIGHT ON THE LINKS deletes a supplier that has none: the guard runs as its owner (SECURITY DEFINER); without that the count
   * would fail for every caller like it, links or not. A role made for the run, with exactly the rights that delete needs.
   */
  it("egy dokumentum-jog nélküli szerep törölhet link nélküli szállítót", async () => {
    const role = `supdoc_int_${suffix}`;
    const id = await supplier();
    await prisma.$executeRawUnsafe(`CREATE ROLE "${role}" NOLOGIN`);
    try {
      await prisma.$executeRawUnsafe(
        `GRANT USAGE ON SCHEMA public TO "${role}"`,
      );
      await prisma.$executeRawUnsafe(
        `GRANT SELECT, DELETE ON "Supplier" TO "${role}"`,
      );
      await prisma.$transaction([
        prisma.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`),
        prisma.$executeRawUnsafe(`DELETE FROM "Supplier" WHERE "id" = $1`, id),
      ]);
      assert.equal(await prisma.supplier.count({ where: { id } }), 0);
    } finally {
      await prisma.supplier.deleteMany({ where: { id } });
      await prisma.$executeRawUnsafe(`DROP OWNED BY "${role}"`);
      await prisma.$executeRawUnsafe(`DROP ROLE "${role}"`);
    }
  });
});
