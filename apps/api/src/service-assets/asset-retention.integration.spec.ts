import "reflect-metadata";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { InMemoryDocumentStore } from "./document-store/in-memory-document-store.js";
import { ServiceAssetsController } from "./service-assets.controller.js";
import { ServiceAssetsRepository } from "./service-assets.repository.js";
import { ServiceAssetsService } from "./service-assets.service.js";

/**
 * THE RETENTION GUARD ON ASSET DELETION AND ON ASSET DOCUMENT-ROW DELETION, AND THE FILES THAT NO LONGER STAY BEHIND (task
 * t-20261204-dokumodell-leltar, c1b; barracuda's check of 2026-12-05, finding 2; card 43178945).
 *
 * Two things, because they share the code they touch. (1) The guard: an asset with an uploaded INVOICE (PERMANENT since the retention step), a
 * held document or a dated class that has not expired cannot be deleted, nor can that document's row; the sentence names the document and the
 * reason, and NOTHING is written (the asset, the original row, the mirror row and the stored file all stay). (2) The orphan: deleting an asset, or
 * one of its documents, removes the stored file AFTER the commit; until now it stayed in the store (card 43178945).
 *
 * The store is the in-memory one, so "the file is gone" is a measurement of a real key, not of a mock call.
 *
 * WHAT TURNS IT RED: a refused deletion that still removes a row or a file; a HOST_LIFETIME asset or document that is now refused; a deletion that
 * leaves its file in the store; and the hold race, where a hold set while the deletion runs is missed and the document goes anyway.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "AST-RET-";

const INTERNAL_USER = {
  id: "internal-test-user",
  email: "internal@asset-retention.invalid",
  displayName: "Belsős",
  role: "OWNER",
  customerId: null,
  supplierId: null,
} as AuthenticatedUser;

describe(
  "az eszköz törlése és dokumentumának törlése: megőrzés és árva fájl (valódi adatbázis)",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`;
    const store = new InMemoryDocumentStore();
    const controller = new ServiceAssetsController(
      new ServiceAssetsService(new ServiceAssetsRepository(), store),
    );
    let customerId = "";
    let departmentId = "";
    let supplierId = "";
    let actorId = "";
    let counter = 0;

    async function removeLeftovers() {
      await prisma.asset.deleteMany({
        where: { assetNumber: { startsWith: PREFIX } },
      });
      await prisma.supplier.deleteMany({
        where: { code: { startsWith: PREFIX } },
      });
      const customers = await prisma.customer.findMany({
        where: { customerNumber: { startsWith: PREFIX } },
        select: { id: true },
      });
      const ids = customers.map((customer) => customer.id);
      if (ids.length) {
        await prisma.worksheetDepartment.deleteMany({
          where: { customerId: { in: ids } },
        });
        await prisma.customer.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.user.deleteMany({
        where: { email: "asset-retention-test@example.invalid" },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      actorId = (
        await prisma.user.create({
          data: {
            email: "asset-retention-test@example.invalid",
            displayName: "Eszkoz megorzes teszt felhasznalo",
            role: "OWNER",
          },
          select: { id: true },
        })
      ).id;
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}${suffix}`,
            type: "COMPANY",
            displayName: `Eszkoz megorzes teszt ${suffix}`,
          },
          select: { id: true },
        })
      ).id;
      departmentId = (
        await prisma.worksheetDepartment.create({
          data: { customerId, code: "ARG", name: "Megorzes" },
          select: { id: true },
        })
      ).id;
      supplierId = (
        await prisma.supplier.create({
          data: {
            code: `${PREFIX}${suffix}`,
            name: "Eszkoz megorzes teszt szallito",
          },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      await removeLeftovers();
    });

    const asset = async () => {
      counter += 1;
      return (
        await prisma.asset.create({
          data: {
            assetNumber: `${PREFIX}${suffix}-${counter}`,
            name: `Megorzes teszt ${counter}`,
            supplierId,
            departmentId,
          },
          select: { id: true },
        })
      ).id;
    };
    /** A document whose bytes live in the store (as a real upload does when the store is on): the row carries a `storageKey`, the store the bytes. */
    const storedDocument = async (
      assetId: string,
      type: "INVOICE" | "PHOTO",
    ) => {
      const id = randomUUID();
      await store.put(
        { owner: "asset", ownerId: assetId, documentId: id },
        Uint8Array.from([1, 2, 3]),
      );
      await prisma.assetDocument.create({
        data: {
          id,
          assetId,
          type,
          fileName: `${PREFIX}${type}-${id.slice(0, 6)}.pdf`,
          contentType: "application/pdf",
          sizeBytes: 3,
          sha256: "c".repeat(64),
          storageKey: `asset/${assetId}/${id}`,
        },
      });
      return id;
    };
    const inlineDocument = async (assetId: string) => {
      const id = randomUUID();
      await prisma.assetDocument.create({
        data: {
          id,
          assetId,
          type: "PHOTO",
          fileName: `${PREFIX}inline-${id.slice(0, 6)}.pdf`,
          contentType: "application/pdf",
          sizeBytes: 3,
          sha256: "d".repeat(64),
          content: Uint8Array.from([1, 2, 3]),
        },
      });
      return id;
    };
    const inStore = async (assetId: string, documentId: string) =>
      (await store.get({ owner: "asset", ownerId: assetId, documentId })) !==
      null;
    const hold = (id: string) =>
      prisma.document.update({
        where: { id },
        data: {
          retentionHoldAt: new Date(),
          retentionHoldReason: "NAV ellenorzes",
          retentionHoldById: actorId,
        },
      });

    /** A refusal is judged by what STAYED: the asset, the original row, the mirror row and the stored file. */
    async function assertStayed(assetId: string, documentId: string) {
      assert.equal(await prisma.asset.count({ where: { id: assetId } }), 1);
      assert.equal(
        await prisma.assetDocument.count({ where: { id: documentId } }),
        1,
      );
      assert.equal(
        await prisma.document.count({ where: { id: documentId } }),
        1,
      );
      assert.equal(await inStore(assetId, documentId), true);
    }

    it("a feltöltött számlát (PERMANENT) tartalmazó eszköz nem törölhető: 409, a mondat megnevezi a dokumentumot és az okot, és semmi nem törlődik, a fájl sem", async () => {
      const id = await asset();
      const documentId = await storedDocument(id, "INVOICE");
      assert.equal(
        (
          await prisma.document.findUniqueOrThrow({
            where: { id: documentId },
            select: { retentionClass: true },
          })
        ).retentionClass,
        "PERMANENT",
        "a kiindulás: a számla örök",
      );

      await assert.rejects(
        () => controller.remove(id),
        (error: Error) =>
          error instanceof ConflictException &&
          error.message.includes("megőrzés alatt álló dokumentum") &&
          error.message.includes(documentId) &&
          error.message.includes("PERMANENT"),
      );
      await assertStayed(id, documentId);
    });

    it("a visszatartott és a lejáratlan lejáratos dokumentum is megállítja az eszköz törlését", async () => {
      const held = await asset();
      const heldDocument = await storedDocument(held, "PHOTO");
      await hold(heldDocument);
      await assert.rejects(
        () => controller.remove(held),
        (error: Error) =>
          error instanceof ConflictException &&
          /visszatartva .* óta: NAV ellenorzes/.test(error.message),
      );
      await assertStayed(held, heldDocument);

      const dated = await asset();
      const datedDocument = await storedDocument(dated, "PHOTO");
      await prisma.document.update({
        where: { id: datedDocument },
        data: {
          retentionClass: "ACCOUNTING_8Y",
          retentionUntil: new Date("2099-01-01T00:00:00Z"),
        },
      });
      await assert.rejects(
        () => controller.remove(dated),
        (error: Error) =>
          error instanceof ConflictException &&
          error.message.includes("ACCOUNTING_8Y osztályú, lejár: 2099-01-01"),
      );
      await assertStayed(dated, datedDocument);
    });

    /** THE ORPHAN (card 43178945): the asset and its HOST_LIFETIME documents go, and the stored file goes WITH them, after the commit. */
    it("a gazdával élő dokumentumú eszköz törölhető, és a tárolt fájl is eltűnik a tárolóból (nem marad árván)", async () => {
      const id = await asset();
      const stored = await storedDocument(id, "PHOTO");
      const inline = await inlineDocument(id);
      assert.equal(await inStore(id, stored), true, "a kiindulás: a fájl bent");

      assert.deepEqual(await controller.remove(id), { ok: true });

      assert.equal(await prisma.asset.count({ where: { id } }), 0);
      assert.equal(
        await prisma.document.count({
          where: { id: { in: [stored, inline] } },
        }),
        0,
      );
      assert.equal(await inStore(id, stored), false, "árva fájl maradt");
    });

    it("a sortörlés is megtagadja a megőrzés alatt álló dokumentumot: 409, és a sor, a tükör és a fájl megmarad", async () => {
      const id = await asset();
      const documentId = await storedDocument(id, "INVOICE");

      await assert.rejects(
        () => controller.deleteDocument(id, documentId, INTERNAL_USER),
        ConflictException,
      );
      await assertStayed(id, documentId);
      assert.equal(
        await prisma.assetEvent.count({
          where: { assetId: id, type: "DOCUMENT_DELETED" },
        }),
        0,
        "a megtagadott törlés nem írhat eseményt",
      );
    });

    it("a gazdával élő dokumentum sora törölhető, és a tárolt fájlja is megy; a beágyazott tartalomnál nincs mit törölni a tárolóból", async () => {
      const id = await asset();
      const stored = await storedDocument(id, "PHOTO");
      const inline = await inlineDocument(id);
      const user = { ...INTERNAL_USER, id: actorId } as AuthenticatedUser;

      await controller.deleteDocument(id, stored, user);
      await controller.deleteDocument(id, inline, user);

      assert.equal(
        await prisma.assetDocument.count({
          where: { id: { in: [stored, inline] } },
        }),
        0,
      );
      assert.equal(await inStore(id, stored), false, "árva fájl maradt");
    });

    /**
     * THE RACE: a hold is set (not yet committed) on a document of the asset, and the deletion starts after that. The deletion runs Serializable and the
     * mirror trigger removes the `Document` row the hold changed, so when the hold commits the deletion must fail (P2034, answered as 409), and the
     * document and its file stay. Ordered by construction: the hold's update is awaited before the deletion starts.
     * WHAT TURNS IT RED: an asset deletion that does not run Serializable, or that reads the retention facts outside its transaction.
     */
    it("a törlés közben véglegesülő hold elbuktatja az eszköz törlését (409), a dokumentum és a fájl megmarad", async () => {
      const id = await asset();
      const documentId = await storedDocument(id, "PHOTO");

      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holding: () => void = () => undefined;
      const holdSet = new Promise<void>((resolve) => {
        holding = resolve;
      });
      const holder = prisma.$transaction(async (tx) => {
        await tx.document.update({
          where: { id: documentId },
          data: {
            retentionHoldAt: new Date(),
            retentionHoldReason: "NAV ellenorzes",
            retentionHoldById: actorId,
          },
        });
        holding();
        await released;
      });
      await holdSet;

      const deletion = controller.remove(id);
      // the deletion is now waiting on the row the mirror trigger wants to delete; let the hold commit
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      await holder;

      await assert.rejects(
        deletion,
        (error: Error) =>
          error instanceof ConflictException &&
          error.message.includes("közben megváltozott"),
      );
      await assertStayed(id, documentId);
    });

    it("a sortörlés a másik kapcsolat még nem véglegesített holdját megvárja és látja, tehát nem töröl", async () => {
      const id = await asset();
      const documentId = await storedDocument(id, "PHOTO");

      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holding: () => void = () => undefined;
      const holdSet = new Promise<void>((resolve) => {
        holding = resolve;
      });
      const holder = prisma.$transaction(async (tx) => {
        await tx.document.update({
          where: { id: documentId },
          data: {
            retentionHoldAt: new Date(),
            retentionHoldReason: "NAV ellenorzes",
            retentionHoldById: actorId,
          },
        });
        holding();
        await released;
      });
      await holdSet;

      const deletion = controller.deleteDocument(id, documentId, INTERNAL_USER);
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      await holder;

      await assert.rejects(deletion, ConflictException);
      await assertStayed(id, documentId);
    });
  },
);
