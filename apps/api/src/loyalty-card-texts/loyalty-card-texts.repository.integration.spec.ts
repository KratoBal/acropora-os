import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { LoyaltyCardTextsRepository } from "./loyalty-card-texts.repository.js";

/**
 * THE CARD'S TEXT OVERRIDES ON A REAL POSTGRES (e295215d, acrobot 65168). WHAT TURNS RED: a second save of the same key writing a
 * second row instead of replacing (the primary key is the text's key); a save without its audit row, or an audit row without the
 * save (one transaction); a reset that leaves the row, or that writes an audit row when there was nothing to reset; the migration
 * and the schema drifting apart (the table is created by the migration and read through the model).
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "lct-it.";

async function removeLeftovers() {
  await prisma.loyaltyCardText.deleteMany({
    where: { key: { startsWith: PREFIX } },
  });
  await prisma.auditLog.deleteMany({
    where: { entityType: "LoyaltyCardText", entityId: { startsWith: PREFIX } },
  });
}

describe("LoyaltyCardTextsRepository", { skip: gate.mode === "skip" }, () => {
  const repository = new LoyaltyCardTextsRepository();
  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
  });
  after(async () => {
    if (gate.mode !== "run") return;
    await removeLeftovers();
    nincsMaradek([
      {
        nev: "a törzskártya-szöveg teszt sorai bent maradtak",
        darab: await prisma.loyaltyCardText.count({
          where: { key: { startsWith: PREFIX } },
        }),
      },
      {
        nev: "a törzskártya-szöveg teszt napló-sorai bent maradtak",
        darab: await prisma.auditLog.count({
          where: {
            entityType: "LoyaltyCardText",
            entityId: { startsWith: PREFIX },
          },
        }),
      },
    ]);
  });

  const mine = async () =>
    (await repository.all()).filter((row) => row.key.startsWith(PREFIX));
  const audits = (key: string) =>
    prisma.auditLog.findMany({
      where: { entityType: "LoyaltyCardText", entityId: key },
      select: { action: true, userId: true },
      orderBy: { createdAt: "asc" },
    });

  it("a save writes the row and one audit row; a second save of the key replaces the text, it does not add a row", async () => {
    const key = `${PREFIX}greeting`;
    await repository.set(key, "Üdv!", null);
    await repository.set(key, "Szia, vevő!", null);
    assert.deepEqual(await mine(), [{ key, hu: "Szia, vevő!" }]);
    assert.deepEqual(
      (await audits(key)).map((a) => a.action),
      ["loyalty_card_text.changed", "loyalty_card_text.changed"],
    );
  });

  it("a reset removes the row and writes one audit row; a reset with nothing to remove writes none", async () => {
    const key = `${PREFIX}signature`;
    await repository.set(key, "Acropora csapata", null);
    await repository.remove(key, null);
    assert.deepEqual(
      (await mine()).filter((row) => row.key === key),
      [],
    );
    assert.deepEqual(
      (await audits(key)).map((a) => a.action),
      ["loyalty_card_text.changed", "loyalty_card_text.reset"],
    );
    await repository.remove(key, null);
    assert.equal((await audits(key)).length, 2, "nothing to reset, no row");
  });
});
