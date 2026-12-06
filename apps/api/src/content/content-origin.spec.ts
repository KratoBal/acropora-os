import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { ConflictException } from "@nestjs/common";

import type { ContentChannel, ContentOrigin } from "@acropora/types";

import {
  MIRROR_READONLY_MESSAGE,
  assertNotMirrored,
  isMirrored,
} from "./content-origin.js";
import type { ContentRepository } from "./content.repository.js";
import { ContentService } from "./content.service.js";
import type { ContentState } from "./content-state.js";

/*
  A TÜKRÖZÖTT TÉTEL CSAK OLVASHATÓ (Tartalom menüpont, B alak, S0; task tartalom-b-s0). WHAT TURNS RED: a mirrored item that can be moved,
  commented on or revised by the agent (the refusal must come BEFORE any rule about the move, with the reason, and must write nothing); a
  mirrored item that is offered a move in a list or in the detail; a mirrored scheduled post that gets our draft fuse; any "waiting"
  list (for me, on me, for an image, the ideas, the approval count) that would show a mirrored item; a database write on a content item
  (`updateMany`) whose `where` does not say `origin: "OWN"`; one of the guarded entry points (claims, weekly results) losing its guard.
*/

describe("assertNotMirrored", () => {
  it("refuses a mirrored item with the reason, and lets the others through", () => {
    assert.equal(isMirrored("MIRROR"), true);
    for (const origin of ["OWN", null, undefined] as const) {
      assert.equal(isMirrored(origin), false);
      assert.doesNotThrow(() => assertNotMirrored(origin));
    }
    assert.throws(
      () => assertNotMirrored("MIRROR"),
      (error) =>
        error instanceof ConflictException &&
        error.message === MIRROR_READONLY_MESSAGE,
    );
  });
});

interface Row {
  id: string;
  state: ContentState;
  channel: ContentChannel;
  origin: ContentOrigin;
  scheduleAnchoredAt: Date | null;
}

function fakeRepository(row: Row) {
  const calls = {
    moveState: 0,
    addComment: 0,
    reviseText: 0,
    lists: [] as unknown[],
  };
  const repository = {
    headOf: async () => ({ channel: row.channel, origin: row.origin }),
    channelOf: async () => row.channel,
    detail: async () => ({
      ...row,
      title: "T",
      body: "B",
      authorId: "agent-1",
      imageRequired: false,
      imageAttachedAt: null,
      comments: [],
      stateEvents: [],
    }),
    userNames: async () => new Map<string, string>(),
    claimsOf: async () => [],
    moveState: async () => {
      calls.moveState += 1;
      return true;
    },
    addComment: async () => {
      calls.addComment += 1;
      return {};
    },
    reviseText: async () => {
      calls.reviseText += 1;
      return true;
    },
    list: async (where: unknown) => {
      calls.lists.push(where);
      return [row];
    },
  } as unknown as ContentRepository;
  return { service: new ContentService(repository), calls };
}

const mirrored = (state: ContentState = "SENT"): Row => ({
  id: "c1",
  state,
  channel: "FACEBOOK_POST",
  origin: "MIRROR",
  scheduleAnchoredAt: null,
});

describe("a mirrored item through the service", () => {
  it("a move is refused with the reason before anything is written, and not as a rule about the move", async () => {
    const { service, calls } = fakeRepository(mirrored("SENT"));
    await assert.rejects(
      () =>
        service.move({
          id: "c1",
          from: "SENT",
          to: "DISCARDED",
          actorCanApprove: true,
          actorUserId: "u1",
        }),
      (error) =>
        error instanceof ConflictException &&
        error.message === MIRROR_READONLY_MESSAGE,
    );
    assert.equal(calls.moveState, 0);
  });

  it("an OWN item still moves: the guard is about the mirror, not about moving", async () => {
    const own: Row = { ...mirrored("DRAFTING"), origin: "OWN" };
    const { service, calls } = fakeRepository(own);
    await service.move({
      id: "c1",
      from: "DRAFTING",
      to: "AWAITING_REVIEW",
      actorCanApprove: false,
      actorUserId: "u1",
    });
    assert.equal(calls.moveState, 1);
  });

  it("a comment is refused and not stored", async () => {
    const { service, calls } = fakeRepository(mirrored());
    await assert.rejects(
      () => service.comment({ contentId: "c1", authorId: "u1", body: "hi" }),
      (error) => error instanceof ConflictException,
    );
    assert.equal(calls.addComment, 0);
  });

  it("the agent's revision is refused and writes nothing, even for the agent that is the author", async () => {
    const { service, calls } = fakeRepository(mirrored("DRAFTING"));
    await assert.rejects(
      () =>
        service.reviseFromAgent({
          contentId: "c1",
          authorId: "agent-1",
          body: "new text",
        }),
      (error) =>
        error instanceof ConflictException &&
        error.message === MIRROR_READONLY_MESSAGE,
    );
    assert.equal(calls.reviseText, 0);
  });

  it("the calendar offers a mirrored item no move, and an OWN item its moves", async () => {
    const from = new Date("2026-12-01T00:00:00Z");
    const to = new Date("2026-12-31T00:00:00Z");
    const mirror = await fakeRepository(mirrored("DRAFTING")).service.calendar(
      from,
      to,
    );
    assert.deepEqual(mirror[0]?.moves, []);
    const ownRow: Row = { ...mirrored("DRAFTING"), origin: "OWN" };
    const own = await fakeRepository(ownRow).service.calendar(from, to);
    assert.ok((own[0]?.moves.length ?? 0) > 0);
  });

  it("the detail has no moves and no draft fuse for a mirrored scheduled post, and has both for an OWN one", async () => {
    const anchored = new Date(Date.now() - 24 * 3_600_000);
    const mirror = await fakeRepository({
      ...mirrored("SCHEDULED"),
      scheduleAnchoredAt: anchored,
    }).service.detail("c1");
    assert.deepEqual(mirror.moves, []);
    assert.equal(mirror.schedule, null);
    const own = await fakeRepository({
      ...mirrored("SCHEDULED"),
      origin: "OWN",
      scheduleAnchoredAt: anchored,
    }).service.detail("c1");
    assert.ok(own.moves.length > 0);
    assert.notEqual(own.schedule, null);
  });
});

describe("the waiting lists never carry a mirrored item", () => {
  const hasOwn = (where: unknown): boolean =>
    JSON.stringify(where).includes('"origin":"OWN"');

  it("for me, on me (every shard), for an image and the ideas all ask for OWN only", async () => {
    const { service, calls } = fakeRepository(mirrored());
    await service.waitingForMe("approver", "u1");
    await service.waitingOnMe({ userId: "u1", canApprove: true });
    await service.waitingForImage();
    await service.ideas();
    assert.equal(calls.lists.length, 4);
    for (const where of calls.lists)
      assert.ok(hasOwn(where), JSON.stringify(where));
    // the "on me" query has one clause per shard, and each of them carries the filter
    const onMe = calls.lists[1] as { OR: unknown[] };
    assert.equal(onMe.OR.length, 3);
    for (const clause of onMe.OR) assert.ok(hasOwn(clause));
  });

  it("the calendar and the plain list are NOT narrowed: the mirror is seen there", async () => {
    const { service, calls } = fakeRepository(mirrored());
    await service.calendar(new Date(0), new Date(1));
    assert.ok(!hasOwn(calls.lists[0]));
  });
});

/*
  THE SECOND LAYER, MEASURED BY THE SOURCE: every `contentItem.updateMany` outside the specs names `origin: "OWN"` in its `where`, so a
  mirrored row is never written through any path, now or when a new one is added. And the guarded entry points keep their guard.
*/
function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory())
      return name === "node_modules" || name === "dist"
        ? []
        : sourceFiles(path);
    return /\.ts$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
  });
}
// the specs run compiled from `test-dist/content/`: the TypeScript sources are two folders up, in `src/`
const API_SRC = fileURLToPath(new URL("../../src/", import.meta.url));

describe("the write guards, by source", () => {
  it("every contentItem.updateMany carries origin OWN in its where (MIRROR only in the mirror writer)", () => {
    const offenders: string[] = [];
    let seen = 0;
    for (const file of sourceFiles(API_SRC)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/contentItem\.updateMany\(/g)) {
        seen += 1;
        // the comments do not count: a sentence about `origin: "OWN"` is not the filter
        const call = text
          .slice(match.index, match.index + 400)
          .replace(/\/\/.*$/gm, "");
        // a shorthand `{ where, data }` takes a `where` built just before the call: the second scan below measures that one
        if (/updateMany\(\{\s*where,/.test(call)) continue;
        // OWN everywhere; MIRROR only in the mirror's own writer (the one place that writes a mirrored row, scoped to mirrored rows)
        const own = /origin:\s*"OWN"/.test(call);
        const mirror = /origin:\s*"MIRROR"/.test(call);
        if (!own && !(mirror && file.endsWith("content-mirror.repository.ts")))
          offenders.push(file);
      }
      // the shared `where` of the calendar follow is built before the call
      for (const match of text.matchAll(/const where = \{ id: step\.id/g)) {
        seen += 1;
        if (
          !/origin:\s*"OWN"/.test(text.slice(match.index, match.index! + 120))
        )
          offenders.push(file);
      }
    }
    assert.ok(
      seen >= 4,
      `only ${seen} write sites found: the scan lost its way`,
    );
    assert.deepEqual(offenders, []);
  });

  it("the entry points that do not go through the service keep their guard", () => {
    const guarded: [string, RegExp][] = [
      [
        "content/content-claim-links.ts",
        /function linkableItem[\s\S]{0,500}assertNotMirrored\(item\.origin\)/,
      ],
      [
        "content/results/content-results.service.ts",
        /async saveWeek[\s\S]{0,700}assertNotMirrored\(item\.origin\)/,
      ],
      ["content/content.service.ts", /assertNotMirrored\(head\?\.origin\)/],
      [
        // a mirrored item is never a slot of ours (barracuda on #3253)
        "content/calendar/calendar-slots.repository.ts",
        /async existing[\s\S]{0,900}origin:\s*"OWN"/,
      ],
      [
        "content/content.service.ts",
        /assertNotMirrored\(item\.origin\);\s*\n\s*if \(!AGENT_REVISABLE_STATES/,
      ],
    ];
    for (const [file, pattern] of guarded)
      assert.match(readFileSync(join(API_SRC, file), "utf8"), pattern, file);
  });
});
