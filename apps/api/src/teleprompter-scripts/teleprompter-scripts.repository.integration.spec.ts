import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { TeleprompterScriptsRepository } from "./teleprompter-scripts.repository.js";

/**
 * THE PROMPTER'S TEXTS ON THE REAL DATABASE (task os-sugo-hangkovetes). The owner filter is the protection, so only the real queries
 * prove it. WHAT TURNS IT RED: another user's row listed, read, changed or deleted through its id; the list not newest first; a user's
 * texts left behind when the user is deleted (the cascade).
 */
const gate = integrationDatabaseGate(process.env);

describe(
  "Teleprompter scripts, on the database",
  { skip: gate.mode === "skip" },
  () => {
    const prefix = `sugo-int-${Date.now() % 1_000_000}`;
    const repository = new TeleprompterScriptsRepository();
    const users: string[] = [];

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      for (const n of [1, 2]) {
        const user = await prisma.user.create({
          data: {
            email: `${prefix}-${n}@example.invalid`,
            displayName: `${prefix} ${n}`,
            role: "OWNER",
          },
          select: { id: true },
        });
        users.push(user.id);
      }
    });

    after(async () => {
      await prisma.teleprompterScript.deleteMany({
        where: { userId: { in: users } },
      });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
      nincsMaradek([
        {
          nev: "TeleprompterScript (sugo test)",
          darab: await prisma.teleprompterScript.count({
            where: { userId: { in: users } },
          }),
        },
        {
          nev: "User (sugo test)",
          darab: await prisma.user.count({ where: { id: { in: users } } }),
        },
      ]);
    });

    it("another user's text cannot be listed, read, changed or deleted through its id", async () => {
      const [mine, theirs] = users as [string, string];
      const created = await repository.create(mine, {
        title: "Kalcium v4",
        body: "=== 1 ===\nEgy sor.",
      });
      assert.deepEqual(await repository.list(theirs), []);
      assert.equal(await repository.find(theirs, created.id), null);
      assert.equal(
        await repository.update(theirs, created.id, {
          title: "Átírva",
          body: "y",
        }),
        null,
      );
      assert.equal(await repository.remove(theirs, created.id), false);
      const still = await repository.find(mine, created.id);
      assert.deepEqual(
        [still?.title, still?.body],
        ["Kalcium v4", "=== 1 ===\nEgy sor."],
      );
    });

    it("lists newest change first; an update moves the text up; a delete removes it", async () => {
      const [mine] = users as [string];
      const a = await repository.create(mine, { title: "A", body: "" });
      const b = await repository.create(mine, { title: "B", body: "" });
      await repository.update(mine, a.id, { title: "A2", body: "uj" });
      const titles = (await repository.list(mine)).map((s) => s.title);
      assert.deepEqual(titles.slice(0, 2), ["A2", "B"]);
      assert.equal(await repository.remove(mine, b.id), true);
      assert.equal(await repository.find(mine, b.id), null);
    });

    it("a deleted user's texts go with the user (cascade)", async () => {
      const extra = await prisma.user.create({
        data: {
          email: `${prefix}-3@example.invalid`,
          displayName: `${prefix} 3`,
          role: "OWNER",
        },
        select: { id: true },
      });
      await repository.create(extra.id, { title: "x", body: "" });
      await prisma.user.delete({ where: { id: extra.id } });
      assert.equal(
        await prisma.teleprompterScript.count({ where: { userId: extra.id } }),
        0,
      );
    });
  },
);
