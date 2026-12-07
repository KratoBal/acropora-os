import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException, NotFoundException } from "@nestjs/common";
import {
  PERMISSIONS,
  TELEPROMPTER_SCRIPT_LIMITS,
  type TeleprompterScriptDetail,
} from "@acropora/types";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { TeleprompterScriptDto } from "./dto/teleprompter-script.dto.js";
import { TeleprompterScriptsController } from "./teleprompter-scripts.controller.js";
import type { TeleprompterScriptsRepository } from "./teleprompter-scripts.repository.js";
import { TeleprompterScriptsService } from "./teleprompter-scripts.service.js";

/*
  THE PROMPTER'S TEXTS ARE THE USER'S OWN (task os-sugo-hangkovetes, acrobot 68682). What turns these red: another user's text read,
  changed or deleted (it must be "not found", the same as a missing one); the per-user limit not kept; a blank title or an oversized body
  accepted; a route without the prompter's right. The repository is an in-memory double of the REAL contract (a Pick), keyed by the owner
  as the real one filters by it; the integration spec checks the real filter on the database.
*/
function make() {
  const rows: (TeleprompterScriptDetail & { userId: string })[] = [];
  let next = 0;
  const now = () => new Date(Date.UTC(2026, 11, 7, 22, 0, next)).toISOString();
  const own = (userId: string, id: string) =>
    rows.find((r) => r.userId === userId && r.id === id);
  const repository: Pick<
    TeleprompterScriptsRepository,
    "list" | "count" | "find" | "create" | "update" | "remove"
  > = {
    list: async (userId) =>
      rows
        .filter((r) => r.userId === userId)
        .map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
    count: async (userId) => rows.filter((r) => r.userId === userId).length,
    find: async (userId, id) => {
      const row = own(userId, id);
      return row
        ? {
            id: row.id,
            title: row.title,
            body: row.body,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          }
        : null;
    },
    create: async (userId, input) => {
      const at = now();
      const row = {
        id: `s${++next}`,
        userId,
        ...input,
        createdAt: at,
        updatedAt: at,
      };
      rows.push(row);
      return {
        id: row.id,
        title: row.title,
        body: row.body,
        createdAt: at,
        updatedAt: at,
      };
    },
    update: async (userId, id, input) => {
      const row = own(userId, id);
      if (!row) return null;
      Object.assign(row, input, { updatedAt: now() });
      return {
        id: row.id,
        title: row.title,
        body: row.body,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    },
    remove: async (userId, id) => {
      const index = rows.findIndex((r) => r.userId === userId && r.id === id);
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    },
  };
  return {
    rows,
    service: new TeleprompterScriptsService(
      repository as TeleprompterScriptsRepository,
    ),
  };
}

describe("TeleprompterScriptsService", () => {
  it("saves, lists and opens a user's own text; the title is trimmed, the body kept as typed", async () => {
    const { service } = make();
    const body = "=== 1. FEJEZET ===\nEgy sor.\n[SZÜNET]\n";
    const created = await service.create("u1", {
      title: "  Kalcium v4  ",
      body,
    });
    assert.equal(created.title, "Kalcium v4");
    assert.equal(created.body, body);
    assert.deepEqual(
      (await service.list("u1")).items.map((i) => i.title),
      ["Kalcium v4"],
    );
    assert.equal((await service.get("u1", created.id)).body, body);
  });

  it("another user's text is not found: not read, not changed, not deleted", async () => {
    const { service, rows } = make();
    const mine = await service.create("u1", { title: "Az enyém", body: "x" });
    assert.deepEqual((await service.list("u2")).items, []);
    await assert.rejects(service.get("u2", mine.id), NotFoundException);
    await assert.rejects(
      service.update("u2", mine.id, { title: "Átírva", body: "y" }),
      NotFoundException,
    );
    await assert.rejects(service.remove("u2", mine.id), NotFoundException);
    assert.deepEqual(
      rows.map((r) => [r.title, r.body]),
      [["Az enyém", "x"]],
    );
  });

  it("keeps the per-user limit, and the limit is per user", async () => {
    const { service, rows } = make();
    for (let i = 0; i < TELEPROMPTER_SCRIPT_LIMITS.maxPerUser; i++)
      rows.push({
        id: `x${i}`,
        userId: "u1",
        title: "t",
        body: "",
        createdAt: "",
        updatedAt: "",
      });
    await assert.rejects(
      service.create("u1", { title: "egy túl sok", body: "" }),
      BadRequestException,
    );
    assert.equal(
      (await service.create("u2", { title: "másé", body: "" })).title,
      "másé",
    );
  });

  it("a missing id is the same not found", async () => {
    const { service } = make();
    await assert.rejects(service.get("u1", "nincs"), NotFoundException);
    await assert.rejects(service.remove("u1", "nincs"), NotFoundException);
  });
});

describe("TeleprompterScriptDto", () => {
  const errors = async (body: object) =>
    (await validate(plainToInstance(TeleprompterScriptDto, body))).length;
  it("a title that is not blank and within the limit; a body within the limit, empty allowed", async () => {
    assert.equal(await errors({ title: "Kalcium", body: "" }), 0);
    assert.equal(await errors({ title: "   ", body: "x" }), 1);
    assert.equal(
      await errors({
        title: "x".repeat(TELEPROMPTER_SCRIPT_LIMITS.titleMax + 1),
        body: "x",
      }),
      1,
    );
    assert.equal(
      await errors({
        title: "x",
        body: "x".repeat(TELEPROMPTER_SCRIPT_LIMITS.bodyMax + 1),
      }),
      1,
    );
    assert.equal(await errors({ body: "x" }), 1);
  });
});

describe("TeleprompterScriptsController: the right of every route", () => {
  it("every route needs the prompter's right (mediatar.view), and nothing more", () => {
    const proto = TeleprompterScriptsController.prototype as unknown as Record<
      string,
      unknown
    >;
    const own = Object.getOwnPropertyNames(
      TeleprompterScriptsController.prototype,
    )
      .filter((n) => n !== "constructor")
      .sort();
    assert.deepEqual(own, ["create", "get", "list", "remove", "update"]);
    for (const name of own)
      assert.deepEqual(
        Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[name] as object),
        [PERMISSIONS.MEDIATAR_VIEW],
        name,
      );
  });
});
