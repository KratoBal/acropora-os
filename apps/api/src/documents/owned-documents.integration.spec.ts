import "reflect-metadata";

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { NotFoundException } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import {
  FilesystemDocumentStore,
  MARKER_FILE,
} from "../service-assets/document-store/filesystem-document-store.js";

import {
  OwnedDocumentsRepository,
  type OwnedDocumentOwner,
} from "./owned-documents.repository.js";
import { OwnedDocumentsService } from "./owned-documents.service.js";

/**
 * THE STORE'S OWN DOCUMENTS, ON A REAL DATABASE (task t-20261204-dokumodell-tar, step 2, the shared layer).
 *
 * What it measures:
 *   1. an upload writes an own document (`mirrored` false, set by the database), its link and its bytes, inline or on the volume
 *   2. the list carries no bytes; a document is reached only through its owner's link; a mirror is not reachable here
 *   3. a second owner; the last unlink keeps the document unless its class is HOST_LIFETIME with no hold (barracuda 66312)
 *   4. THE RACES (barracuda 66312, murena 66314): two unlinks of the same document, and an unlink against a new link, forced to
 *      overlap; the row lock serialises them, so no document is left without a link and no new link is cascaded away
 *
 * The owners are bare ids: a link has no foreign key to its owner, and the owner's existence is the owner module's check.
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "OWNDOC-INT-";
const PDF = Buffer.from("%PDF-1.4\n% owned document test\n%%EOF\n");

function pdf(name: string): Express.Multer.File {
  return {
    originalname: `${PREFIX}${name}`,
    mimetype: "application/pdf",
    buffer: PDF,
  } as Express.Multer.File;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe(
  "A kozos dokumentum-tar sajat dokumentumai",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`;
    const aquarium: OwnedDocumentOwner = {
      ownerType: "AQUARIUM",
      ownerId: `${PREFIX}medence-${suffix}`,
    };
    const partner: OwnedDocumentOwner = {
      ownerType: "PARTNER",
      ownerId: `${PREFIX}partner-${suffix}`,
    };
    const repository = new OwnedDocumentsRepository();
    let userId = "";
    let root = "";
    let store: FilesystemDocumentStore;
    let inline: OwnedDocumentsService;
    let volume: OwnedDocumentsService;
    const previousRoot = process.env.DOCUMENT_STORE_ROOT;

    async function cleanUp() {
      await prisma.document.deleteMany({
        where: { fileName: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({
        where: { email: { startsWith: PREFIX.toLowerCase() } },
      });
    }

    /** An upload on the inline path (no volume configured), with the class the test needs. */
    async function own(
      name: string,
      retentionClass: string | null,
      hold = false,
    ): Promise<string> {
      const { id } = await inline.upload(
        aquarium,
        "ICP_RESULT",
        pdf(name),
        userId,
      );
      await prisma.document.update({
        where: { id },
        data: {
          retentionClass,
          ...(hold
            ? { retentionHoldAt: new Date(), retentionHoldReason: "proba" }
            : {}),
        },
      });
      return id;
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      delete process.env.DOCUMENT_STORE_ROOT;
      await cleanUp();
      userId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX.toLowerCase()}${suffix}@example.invalid`,
            displayName: "Sajat dokumentum teszt",
            role: "ADMIN",
          },
        })
      ).id;
      root = await mkdtemp(join(tmpdir(), "owndoc-"));
      // a mounted volume carries the marker; without it the intake falls back to the database (and this suite would not measure
      // the volume path at all)
      await writeFile(join(root, MARKER_FILE), "");
      store = new FilesystemDocumentStore(root);
      // the intake decides inline or volume from this variable at call time; the inline service runs with it unset
      inline = new OwnedDocumentsService(repository, store);
      volume = new OwnedDocumentsService(repository, store);
    });

    after(async () => {
      if (previousRoot === undefined) delete process.env.DOCUMENT_STORE_ROOT;
      else process.env.DOCUMENT_STORE_ROOT = previousRoot;
      if (gate.mode !== "run") return;
      await cleanUp();
      await rm(root, { recursive: true, force: true });
      nincsMaradek([
        {
          nev: "a suite sajat dokumentumai bent maradtak",
          darab: await prisma.document.count({
            where: { fileName: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite linkjei bent maradtak",
          darab: await prisma.documentLink.count({
            where: { ownerId: { startsWith: PREFIX } },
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

    it("a feltoltes sajat dokumentumot, linket es bajtot ir; a lista bajt nelkul jon", async () => {
      delete process.env.DOCUMENT_STORE_ROOT;
      const summary = await inline.upload(
        aquarium,
        "ICP_RESULT",
        pdf("icp.pdf"),
        userId,
        " elso ",
      );
      assert.equal(summary.role, "ICP_RESULT");
      assert.equal(summary.caption, "elso");
      const row = await prisma.document.findUniqueOrThrow({
        where: { id: summary.id },
        select: {
          mirrored: true,
          content: true,
          storageKey: true,
          retentionClass: true,
          createdById: true,
        },
      });
      assert.equal(
        row.mirrored,
        false,
        "the database sets mirrored, and an own document is not one",
      );
      assert.ok(row.content && Buffer.from(row.content).equals(PDF));
      assert.equal(row.storageKey, null);
      // an aquarium pair the retention function does not know yet: NULL, "not decided, keep"
      assert.equal(row.retentionClass, null);
      assert.equal(row.createdById, userId);

      const list = await inline.list(aquarium);
      assert.deepEqual(
        Object.keys(list.find((d) => d.id === summary.id) ?? {}).sort(),
        [
          "caption",
          "contentType",
          "createdAt",
          "fileName",
          "id",
          "role",
          "sha256",
          "sizeBytes",
        ],
      );
      const got = await inline.bytes(aquarium, summary.id);
      assert.ok("bytes" in got && Buffer.from(got.bytes).equals(PDF));
      await assert.rejects(
        inline.bytes(partner, summary.id),
        NotFoundException,
        "another owner does not reach it",
      );
      await prisma.document.delete({ where: { id: summary.id } });
    });

    it("a kotet-utas feltoltes a gazda-fuggetlen kulcsra ir, es a tarolobol olvas", async () => {
      process.env.DOCUMENT_STORE_ROOT = root;
      try {
        const summary = await volume.upload(
          aquarium,
          "ICP_RESULT",
          pdf("kotet.pdf"),
          userId,
        );
        const row = await prisma.document.findUniqueOrThrow({
          where: { id: summary.id },
          select: { content: true, storageKey: true },
        });
        assert.equal(row.content, null);
        assert.equal(row.storageKey, `documents/${summary.id}/${summary.id}`);
        const stored = await store.get({
          owner: "document",
          ownerId: summary.id,
          documentId: summary.id,
        });
        assert.ok(stored && Buffer.from(stored).equals(PDF));
        const got = await volume.bytes(aquarium, summary.id);
        assert.ok("bytes" in got && Buffer.from(got.bytes).equals(PDF));

        // HOST_LIFETIME, no hold, last link: the row and the FILE go
        await prisma.document.update({
          where: { id: summary.id },
          data: { retentionClass: "HOST_LIFETIME" },
        });
        assert.deepEqual(await volume.unlink(aquarium, summary.id), {
          removed: true,
          documentDeleted: true,
        });
        assert.equal(
          await prisma.document.count({ where: { id: summary.id } }),
          0,
        );
        assert.equal(
          await store.get({
            owner: "document",
            ownerId: summary.id,
            documentId: summary.id,
          }),
          null,
          "the volume file went after the commit",
        );
      } finally {
        delete process.env.DOCUMENT_STORE_ROOT;
      }
    });

    it("tukor-dokumentum ezen az uton nem erheto el es nem kotheto", async () => {
      const mirror = await prisma.document.findFirst({
        where: { mirrored: true },
        select: { id: true },
      });
      if (!mirror) return; // no mirrored row in this database: the other suites create them, this one does not depend on it
      await assert.rejects(
        inline.bytes(aquarium, mirror.id),
        NotFoundException,
      );
      await assert.rejects(
        inline.link(aquarium, mirror.id, "ICP_RESULT"),
        NotFoundException,
      );
    });

    it("masodik gazda; az utolso unlink csak HOST_LIFETIME es hold nelkul viszi a dokumentumot", async () => {
      const shared = await own("ket-gazda.pdf", "HOST_LIFETIME");
      await inline.link(partner, shared, "ICP_RESULT");
      await inline.link(partner, shared, "ICP_RESULT"); // twice: a no-op
      assert.equal(
        await prisma.documentLink.count({ where: { documentId: shared } }),
        2,
      );
      assert.deepEqual(await inline.unlink(aquarium, shared), {
        removed: true,
        documentDeleted: false,
      });
      assert.equal(
        await prisma.document.count({ where: { id: shared } }),
        1,
        "the partner still has it",
      );
      await assert.rejects(
        inline.unlink(aquarium, shared),
        NotFoundException,
        "the aquarium's link is gone",
      );
      assert.deepEqual(await inline.unlink(partner, shared), {
        removed: true,
        documentDeleted: true,
      });

      for (const [name, klass, hold] of [
        ["null.pdf", null, false],
        ["permanent.pdf", "PERMANENT", false],
        ["hold.pdf", "HOST_LIFETIME", true],
      ] as const) {
        const id = await own(name, klass, hold);
        assert.deepEqual(
          await inline.unlink(aquarium, id),
          { removed: true, documentDeleted: false },
          name,
        );
        const row = await prisma.document.findUniqueOrThrow({
          where: { id },
          select: { content: true, _count: { select: { links: true } } },
        });
        assert.ok(row.content, `${name}: the bytes stay`);
        assert.equal(
          row._count.links,
          0,
          `${name}: the document stays without an owner`,
        );
      }
    });

    /**
     * TWO UNLINKS OF THE SAME DOCUMENT, FORCED TO OVERLAP. The first one stops after counting the remaining links (it sees the
     * second's link); the second one starts during that stop. With the row lock it waits, then counts what the first committed
     * (no link left) and deletes the document. Without the lock both would count the other's link and the document would stay
     * with no link at all.
     */
    it("ket egyideju unlink nem hagy link nelkuli dokumentumot", async () => {
      const id = await own("verseny-unlink.pdf", "HOST_LIFETIME");
      await inline.link(partner, id, "ICP_RESULT");
      const first = repository.unlink(aquarium, id, {
        afterCount: () => sleep(600),
      });
      await sleep(150);
      const second = repository.unlink(partner, id);
      const results = await Promise.all([first, second]);
      assert.deepEqual(
        results.map((r) => r.found && r.documentDeleted),
        [false, true],
        "the second unlink must see the first one's committed delete",
      );
      assert.equal(await prisma.document.count({ where: { id } }), 0);
    });

    /**
     * AN UNLINK AND A NEW LINK, FORCED TO OVERLAP. The unlink takes the last link, counts zero and stops before deleting the
     * document; the link to a second owner starts during that stop. With the row lock it waits and then finds the document gone:
     * a loud "not found". Without the lock it would insert its link, and the unlink's delete would cascade it away in silence.
     */
    it("unlink es kozben erkezo link: a link nem tunik el nemaan", async () => {
      const id = await own("verseny-link.pdf", "HOST_LIFETIME");
      const unlinking = repository.unlink(aquarium, id, {
        afterCount: () => sleep(600),
      });
      await sleep(150);
      const linking = repository.link(partner, id, "ICP_RESULT");
      const [unlinked, linked] = await Promise.all([unlinking, linking]);
      assert.ok(unlinked.found && unlinked.documentDeleted);
      assert.equal(
        linked,
        false,
        "the new link must be refused, not cascaded away",
      );
      assert.equal(
        await prisma.documentLink.count({ where: { documentId: id } }),
        0,
      );
    });
  },
);
