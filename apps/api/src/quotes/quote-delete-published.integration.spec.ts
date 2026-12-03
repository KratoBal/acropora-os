import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { QuoteLifecycleService } from "./quote-lifecycle.service.js";

/**
 * A PUBLIKÁLT, DE SOSEM KIKÜLDÖTT AJÁNLAT TÖRLÉSE AZ ADATBÁZISON (Luca 2026-12-02, acrobot 64913; a mért eset: AJ-2026-0018, státusz Piszkozat, v1
 * Publikált). A valódi idegen kulcsokon és a kötelező-mező ellenőrzéseken át méri, amit a hamis tranzakciós teszt nem láthat: a verziók és a
 * kísérő sorok kitörlődnek, a PDF-ek törlése a tárhoz megy az ajánlat azonosítójával, a kiment ajánlat (esemény: SENT) viszont marad.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "AJ-QDP-IT-";
const USER_EMAIL = "quote-delete-it@example.test";
let admin = { id: "" } as unknown as AuthenticatedUser;

async function removeLeftovers() {
  await prisma.quoteEvent.deleteMany({
    where: { quote: { quoteNumber: { startsWith: PREFIX } } },
  });
  await prisma.quoteVersion.deleteMany({
    where: { quote: { quoteNumber: { startsWith: PREFIX } } },
  });
  await prisma.quote.deleteMany({
    where: { quoteNumber: { startsWith: PREFIX } },
  });
  await prisma.auditLog.deleteMany({
    where: {
      action: "quote.draft_deleted",
      metadata: { path: ["quoteNumber"], string_starts_with: PREFIX },
    },
  });
  await prisma.user.deleteMany({ where: { email: USER_EMAIL } });
}

describe(
  "a publikált, de sosem kiküldött ajánlat törlése",
  { skip: gate.mode === "skip" },
  () => {
    const removed: { owner: string; ownerId: string; documentId: string }[] =
      [];
    const service = new QuoteLifecycleService({
      delete: async (key: {
        owner: string;
        ownerId: string;
        documentId: string;
      }) => {
        removed.push(key);
        return true;
      },
    } as unknown as ConstructorParameters<typeof QuoteLifecycleService>[0]);

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      // the audit row of a delete points to a real user (foreign key)
      admin = {
        id: (
          await prisma.user.create({
            data: {
              email: USER_EMAIL,
              displayName: "Quote delete test",
              role: "ADMIN",
            },
          })
        ).id,
      } as unknown as AuthenticatedUser;
    });

    after(async () => {
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "a törlés-teszt ajánlatai bent maradtak",
          darab: await prisma.quote.count({
            where: { quoteNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a törlés-teszt verziói bent maradtak",
          darab: await prisma.quoteVersion.count({
            where: { quote: { quoteNumber: { startsWith: PREFIX } } },
          }),
        },
        {
          nev: "a törlés-teszt eseményei bent maradtak",
          darab: await prisma.quoteEvent.count({
            where: { quote: { quoteNumber: { startsWith: PREFIX } } },
          }),
        },
        {
          nev: "a törlés-teszt felhasználója bent maradt",
          darab: await prisma.user.count({ where: { email: USER_EMAIL } }),
        },
      ]);
    });

    const published = {
      status: "PUBLISHED" as const,
      publishedAt: new Date("2026-11-30T10:00:00Z"),
      publishRequestedAt: new Date("2026-11-30T10:00:00Z"),
      pdfSha256: "b".repeat(64),
      pageCount: 2,
    };

    async function makeQuote(
      key: string,
      eventKinds: Array<"CREATED" | "PUBLISHED" | "SENT" | "CANCELLED">,
      status: "DRAFT" | "CANCELLED" = "DRAFT",
    ) {
      const quote = await prisma.quote.create({
        data: {
          quoteNumber: `${PREFIX}${key}`,
          title: `QDP teszt ${key}`,
          status,
          versions: {
            create: {
              versionNumber: 1,
              validUntil: new Date("2027-12-31T00:00:00Z"),
              priceDisplay: "NET",
              pdfStorageKey: `v1-qdp-${key}`,
              ...published,
            },
          },
        },
        select: { id: true, versions: { select: { id: true } } },
      });
      for (const kind of eventKinds)
        await prisma.quoteEvent.create({
          data: { quoteId: quote.id, versionId: quote.versions[0]!.id, kind },
        });
      return quote.id;
    }

    it("deletes the quote, its published version and its events, and asks the store for the PDF with the quote's own id", async () => {
      const id = await makeQuote("A", ["CREATED", "PUBLISHED"]);
      removed.length = 0;
      assert.deepEqual(await service.deleteDraft(id, admin), {
        id,
        quoteNumber: `${PREFIX}A`,
      });
      assert.equal(await prisma.quote.count({ where: { id } }), 0);
      assert.equal(
        await prisma.quoteVersion.count({ where: { quoteId: id } }),
        0,
      );
      assert.equal(
        await prisma.quoteEvent.count({ where: { quoteId: id } }),
        0,
      );
      assert.deepEqual(removed, [
        { owner: "quote", ownerId: id, documentId: "v1-qdp-A" },
      ]);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "quote.draft_deleted", entityId: id },
      });
      assert.deepEqual(audit.metadata, {
        quoteNumber: `${PREFIX}A`,
        title: "QDP teszt A",
        status: "DRAFT",
        versionCount: 1,
        publishedVersionCount: 1,
        storedPdfCount: 1,
      });
    });

    it("a quote with a SENT event stays: the delete is refused, nothing is removed, no file is touched", async () => {
      const id = await makeQuote("B", ["CREATED", "PUBLISHED", "SENT"]);
      removed.length = 0;
      await assert.rejects(() => service.deleteDraft(id, admin), {
        name: "ConflictException",
      });
      assert.equal(await prisma.quote.count({ where: { id } }), 1);
      assert.equal(
        await prisma.quoteVersion.count({ where: { quoteId: id } }),
        1,
      );
      assert.deepEqual(removed, []);
    });

    // Luca 2026-12-02 (672b8462): a cancelled quote that never went out is deletable too; its copy survives and loses only the link
    it("a cancelled quote that never went out is deleted with its events and PDF, the audit row says CANCELLED, and its copy stays with the link cleared", async () => {
      const id = await makeQuote(
        "C",
        ["CREATED", "PUBLISHED", "CANCELLED"],
        "CANCELLED",
      );
      const sourceVersion = await prisma.quoteVersion.findFirstOrThrow({
        where: { quoteId: id },
        select: { id: true },
      });
      const copy = await prisma.quote.create({
        data: {
          quoteNumber: `${PREFIX}COPY`,
          title: "QDP másolat",
          status: "DRAFT",
          versions: {
            create: {
              versionNumber: 1,
              validUntil: new Date("2027-12-31T00:00:00Z"),
              priceDisplay: "NET",
              createdFromVersionId: sourceVersion.id,
            },
          },
        },
        select: { id: true, versions: { select: { id: true } } },
      });
      removed.length = 0;
      await service.deleteDraft(id, admin);
      assert.equal(await prisma.quote.count({ where: { id } }), 0);
      assert.equal(
        await prisma.quoteEvent.count({ where: { quoteId: id } }),
        0,
      );
      assert.deepEqual(removed, [
        { owner: "quote", ownerId: id, documentId: "v1-qdp-C" },
      ]);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "quote.draft_deleted", entityId: id },
      });
      assert.equal((audit.metadata as { status: string }).status, "CANCELLED");
      const kept = await prisma.quoteVersion.findUniqueOrThrow({
        where: { id: copy.versions[0]!.id },
        select: { createdFromVersionId: true },
      });
      assert.equal(await prisma.quote.count({ where: { id: copy.id } }), 1);
      assert.equal(kept.createdFromVersionId, null);
    });

    it("a cancelled quote that went out stays: refused, nothing removed", async () => {
      const id = await makeQuote(
        "D",
        ["CREATED", "PUBLISHED", "SENT", "CANCELLED"],
        "CANCELLED",
      );
      removed.length = 0;
      await assert.rejects(() => service.deleteDraft(id, admin), {
        name: "ConflictException",
      });
      assert.equal(await prisma.quote.count({ where: { id } }), 1);
      assert.deepEqual(removed, []);
    });
  },
);
