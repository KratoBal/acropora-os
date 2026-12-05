import "reflect-metadata";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { NotFoundException } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";

import { main } from "./document-mirror-check.cli.js";
import { OwnedDocumentsRepository } from "./owned-documents.repository.js";
import { OwnedDocumentsService } from "./owned-documents.service.js";

/**
 * THE PARTNER ORDER'S DOCUMENTS IN THE SHARED STORE (task t-20261204-dokumodell-tar, step 2, the order slice; acrobot 66325).
 *
 *   1. a row of "PartnerOrderDocument" is copied with the same id, an ORDER link, the step as its role, a hash computed from its
 *      bytes (the table keeps none), and the class the function gives its step (a decided NULL, or HOST_LIFETIME for OTHER)
 *   2. the copy is a mirror: the own-document service does not reach it, and the database refuses a second owner (barracuda
 *      66339 (a): this suite makes its own mirror, so the check does not depend on rows another suite left)
 *   3. the mirror check counts the ORDER owner, and is clean
 *   4. the row's delete takes the copy
 */
const gate = integrationDatabaseGate(process.env);

const PREFIX = "PODOC-INT-";
const PDF = Buffer.from("%PDF-1.4\n% partner order document test\n%%EOF\n");

async function run(): Promise<{ code: number; output: string }> {
  let output = "";
  const code = await main([], (text) => {
    output += text;
  });
  return { code, output };
}

describe(
  "A megrendeles dokumentumai a kozos tarban",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`;
    let orderId = "";
    let invoiceDoc = "";
    let otherDoc = "";

    async function cleanUp() {
      await prisma.partnerOrderDocument.deleteMany({
        where: { fileName: { startsWith: PREFIX } },
      });
      await prisma.partnerOrder.deleteMany({
        where: { orderNumber: { startsWith: PREFIX } },
      });
      await prisma.quoteAcceptance.deleteMany({
        where: { quote: { quoteNumber: { startsWith: PREFIX } } },
      });
      await prisma.quoteVersion.deleteMany({
        where: { quote: { quoteNumber: { startsWith: PREFIX } } },
      });
      await prisma.quote.deleteMany({
        where: { quoteNumber: { startsWith: PREFIX } },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await cleanUp();
      const quote = await prisma.quote.create({
        data: {
          quoteNumber: `${PREFIX}${suffix}`,
          title: `${PREFIX}${suffix}`,
        },
        select: { id: true },
      });
      const version = await prisma.quoteVersion.create({
        data: {
          quoteId: quote.id,
          versionNumber: 1,
          validUntil: new Date("2027-01-01"),
          priceDisplay: "NET",
        },
        select: { id: true },
      });
      const acceptance = await prisma.quoteAcceptance.create({
        data: {
          quoteId: quote.id,
          quoteVersionId: version.id,
          source: "PHONE",
          acceptedAt: new Date("2026-11-01T08:00:00Z"),
        },
        select: { id: true },
      });
      orderId = (
        await prisma.partnerOrder.create({
          data: {
            orderNumber: `${PREFIX}${suffix}`,
            quoteId: quote.id,
            quoteVersionId: version.id,
            acceptanceId: acceptance.id,
          },
          select: { id: true },
        })
      ).id;
      const file = (name: string) => ({
        orderId,
        fileName: `${PREFIX}${name}`,
        contentType: "application/pdf",
        sizeBytes: PDF.length,
        content: Uint8Array.from(PDF),
      });
      invoiceDoc = (
        await prisma.partnerOrderDocument.create({
          data: { step: "INVOICE", ...file("szamla.pdf") },
          select: { id: true },
        })
      ).id;
      otherDoc = (
        await prisma.partnerOrderDocument.create({
          data: { step: "OTHER", ...file("egyeb.pdf") },
          select: { id: true },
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
          nev: "a suite megrendelese bent maradt",
          darab: await prisma.partnerOrder.count({
            where: { orderNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    it("a megrendeles dokumentuma ugyanazzal az azonositoval, ORDER linkkel, szamolt lenyomattal tukrozodik", async () => {
      const docs = await prisma.document.findMany({
        where: { id: { in: [invoiceDoc, otherDoc] } },
        select: {
          id: true,
          kind: true,
          mirrored: true,
          sha256: true,
          caption: true,
          retentionClass: true,
          links: { select: { ownerType: true, ownerId: true, role: true } },
        },
        orderBy: { fileName: "asc" },
      });
      const hash = createHash("sha256").update(PDF).digest("hex");
      assert.deepEqual(docs, [
        {
          id: otherDoc,
          kind: "OTHER",
          mirrored: true,
          sha256: hash,
          caption: null,
          retentionClass: "HOST_LIFETIME",
          links: [{ ownerType: "ORDER", ownerId: orderId, role: "OTHER" }],
        },
        {
          id: invoiceDoc,
          kind: "INCOMING",
          mirrored: true,
          sha256: hash,
          caption: null,
          // the order's invoice supports an invoice: ACCOUNTING_8Y since c2 (Balázs 2026-12-05, t-20261205-dokumodell-torlo)
          retentionClass: "ACCOUNTING_8Y",
          links: [{ ownerType: "ORDER", ownerId: orderId, role: "INVOICE" }],
        },
      ]);
    });

    it("a tukor a sajat-dokumentum uton nem erheto el, es masik gazdat nem kaphat", async () => {
      const service = new OwnedDocumentsService(
        new OwnedDocumentsRepository(),
        new InMemoryDocumentStore(),
        false,
      );
      const aquarium = {
        ownerType: "AQUARIUM" as const,
        ownerId: `${PREFIX}medence`,
      };
      await assert.rejects(
        service.link(aquarium, invoiceDoc, "OTHER"),
        NotFoundException,
      );
      await assert.rejects(
        service.bytes(aquarium, invoiceDoc),
        NotFoundException,
      );
      await assert.rejects(
        prisma.documentLink.create({
          data: {
            documentId: invoiceDoc,
            ownerType: "AQUARIUM",
            ownerId: `${PREFIX}medence`,
            role: "OTHER",
          },
        }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes(
            `document ${invoiceDoc} is a mirror of a ORDER row`,
          ),
      );
    });

    it("a tukor-ellenorzes a megrendelest is szamolja, es tiszta", async () => {
      const { code, output } = await run();
      assert.equal(code, 0, output);
      assert.match(output, /^ORDER\s+eredeti: \d+  tukor: \d+$/m);
    });

    it("a megrendeles dokumentumanak torlese viszi a masolatot", async () => {
      await prisma.partnerOrderDocument.delete({ where: { id: otherDoc } });
      assert.equal(await prisma.document.count({ where: { id: otherDoc } }), 0);
      assert.equal(
        await prisma.document.count({ where: { id: invoiceDoc } }),
        1,
      );
    });
  },
);
