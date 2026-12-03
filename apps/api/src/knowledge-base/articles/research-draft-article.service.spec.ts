import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import {
  UnverifiedArticleService,
  UnverifiedDraftConflict,
  UnverifiedDraftNotFound,
  type UnverifiedArticleStore,
} from "./research-draft-article.service.js";

/*
  AZ ELLENŐRIZETLEN VÁZLAT SZOLGÁLTATÁSA (R3). MI PIROSÍT: ha a kutatás kapcsolója nélkül (élesben) is készül vázlat; ha a
  tároló hibái nem 404 és 409.
*/
const USER = { id: "u-1" } as AuthenticatedUser;

function setup(env: NodeJS.ProcessEnv, fail?: Error) {
  const calls: string[] = [];
  const store: UnverifiedArticleStore = {
    create: async (id) => {
      calls.push(id);
      if (fail) throw fail;
      return { contentId: "c-1", title: "t" };
    },
  };
  return { service: new UnverifiedArticleService(store, env), calls };
}

describe("UnverifiedArticleService.create", () => {
  it("makes the draft only where the research switch is on", async () => {
    const on = setup({ KNOWLEDGE_DISCOVERY: "on" });
    assert.deepEqual(await on.service.create("d-1", USER), {
      contentId: "c-1",
      title: "t",
    });
    for (const env of [
      {},
      { KNOWLEDGE_DISCOVERY: "off" },
      { KNOWLEDGE_DISCOVERY: "ON" },
    ]) {
      const off = setup(env);
      await assert.rejects(off.service.create("d-1", USER), ForbiddenException);
      assert.deepEqual(off.calls, []);
    }
  });

  it("an unknown draft is a 404, an unfinished one a 409", async () => {
    await assert.rejects(
      setup(
        { KNOWLEDGE_DISCOVERY: "on" },
        new UnverifiedDraftNotFound("x"),
      ).service.create("d", USER),
      NotFoundException,
    );
    await assert.rejects(
      setup(
        { KNOWLEDGE_DISCOVERY: "on" },
        new UnverifiedDraftConflict("x"),
      ).service.create("d", USER),
      ConflictException,
    );
  });
});
