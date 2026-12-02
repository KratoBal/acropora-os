import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import { LOYALTY_CARD_IMAGE_SLOTS } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { LoyaltyCardImagesRepository } from "./loyalty-card-images.repository.js";

/**
 * THE CARD'S WALLET IMAGES ON A REAL POSTGRES (55864e4c). WHAT TURNS RED: a second put of the place writing a second row instead of
 * replacing (the place is the primary key); the bytes not coming back as they went in; the list carrying the bytes (the page asks only
 * whether there is a picture); a put without its audit row or an audit row without the put (one transaction); a removal that leaves the
 * row, or that writes an audit row when there was nothing to remove; the migration and the schema drifting apart.
 * The two real places are used (the table holds at most those): the test cleans exactly those slots before and after, on a test database
 * only; the filter names the slots, not the whole table (the gate-coverage spec refuses an unfiltered `deleteMany`).
 */
const gate = integrationDatabaseGate(process.env);

async function removeLeftovers() {
  await prisma.loyaltyCardImage.deleteMany({
    where: {
      slot: { in: LOYALTY_CARD_IMAGE_SLOTS.map((entry) => entry.slot) },
    },
  });
  await prisma.auditLog.deleteMany({
    where: { entityType: "LoyaltyCardImage" },
  });
}

describe("LoyaltyCardImagesRepository", { skip: gate.mode === "skip" }, () => {
  const repository = new LoyaltyCardImagesRepository();
  const row = (slot: string, bytes: number[], sha256: string) => ({
    slot,
    contentType: "image/png",
    width: 4,
    height: 3,
    sha256,
    content: new Uint8Array(bytes),
  });
  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
  });
  after(async () => {
    if (gate.mode !== "run") return;
    await removeLeftovers();
    nincsMaradek([
      {
        nev: "a törzskártya-kép teszt sorai bent maradtak",
        darab: await prisma.loyaltyCardImage.count(),
      },
      {
        nev: "a törzskártya-kép teszt napló-sorai bent maradtak",
        darab: await prisma.auditLog.count({
          where: { entityType: "LoyaltyCardImage" },
        }),
      },
    ]);
  });

  const audits = (slot: string) =>
    prisma.auditLog.findMany({
      where: { entityType: "LoyaltyCardImage", entityId: slot },
      select: { action: true },
      orderBy: { createdAt: "asc" },
    });

  it("a put writes the row and one audit row; a second put of the place replaces it; the bytes come back as they went in; the list has no bytes", async () => {
    await repository.put(row("apple-strip", [1, 2, 3], "a".repeat(64)), null);
    await repository.put(
      row("apple-strip", [9, 8, 7, 6], "b".repeat(64)),
      null,
    );
    const stored = await repository.get("apple-strip");
    assert.deepEqual(Array.from(stored!.content), [9, 8, 7, 6]);
    assert.equal(stored!.sha256, "b".repeat(64));
    const all = await repository.all();
    assert.deepEqual(
      all.map((m) => [m.slot, m.sha256]),
      [["apple-strip", "b".repeat(64)]],
    );
    assert.equal("content" in all[0]!, false);
    assert.deepEqual(
      (await audits("apple-strip")).map((a) => a.action),
      ["loyalty_card_image.changed", "loyalty_card_image.changed"],
    );
  });

  it("a removal deletes the row and writes one audit row; a removal with nothing to remove writes none; a missing place reads as null", async () => {
    await repository.put(row("google-hero", [5], "c".repeat(64)), null);
    await repository.remove("google-hero", null);
    assert.equal(await repository.get("google-hero"), null);
    assert.deepEqual(
      (await audits("google-hero")).map((a) => a.action),
      ["loyalty_card_image.changed", "loyalty_card_image.removed"],
    );
    await repository.remove("google-hero", null);
    assert.equal((await audits("google-hero")).length, 2);
  });
});
