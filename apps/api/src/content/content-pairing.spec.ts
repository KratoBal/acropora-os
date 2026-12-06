import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConflictException, NotFoundException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { ContentAgentController } from "./content-agent.controller.js";
import { ContentMirrorGuard } from "./content-mirror.guard.js";
import { ContentPairingController } from "./content-pairing.controller.js";
import type { ContentPairingRepository } from "./content-pairing.repository.js";
import { ContentPairingService } from "./content-pairing.service.js";
import { ContentMirrorPairDto } from "./dto/content-mirror.dto.js";

/*
  A FACEBOOK-POSZT PÁROSÍTÁSA (B alak, S2b; task tartalom-b-s2b). WHAT TURNS RED: a confirmation that pairs anything but the suggestion it was
  given (the post, its url, its state and time must be the suggestion's); a confirmation of a missing or already decided suggestion going through;
  a dismissal of one that is not pending going through silently; the human routes reachable without content.manage; the exact-id route reachable
  without the mirror gate; a loose content id or an http link accepted by the exact route's validation.
*/
const AT = new Date("2026-12-01T10:00:00.000Z");
const suggestion = (over: Record<string, unknown> = {}) => ({
  id: "s1",
  contentId: "c1",
  channel: "FACEBOOK_POST",
  externalPostId: "111_222",
  externalUrl: "https://www.facebook.com/111/posts/222",
  postTitle: "Új halak",
  postState: "SENT",
  postAt: AT,
  status: "PENDING",
  ...over,
});

function fake(found: unknown, dismissed = true) {
  const calls = { pair: [] as unknown[], dismiss: [] as unknown[] };
  const repository = {
    suggestion: async () => found,
    pair: async (input: unknown) => {
      calls.pair.push(input);
      return "paired" as const;
    },
    dismiss: async (input: unknown) => {
      calls.dismiss.push(input);
      return dismissed;
    },
  } as unknown as ContentPairingRepository;
  return { service: new ContentPairingService(repository), calls };
}

describe("confirming a suggestion", () => {
  it("pairs exactly the suggestion's post, url, state and time to the item, in the confirming person's name", async () => {
    const { service, calls } = fake(suggestion());
    const result = await service.confirm({
      contentId: "c1",
      suggestionId: "s1",
      actorUserId: "luca",
    });
    assert.deepEqual(result, { outcome: "paired" });
    assert.deepEqual(calls.pair[0], {
      contentId: "c1",
      suggestionId: "s1",
      actorUserId: "luca",
      how: "megerősítette egy felhasználó",
      post: {
        channel: "FACEBOOK_POST",
        externalPostId: "111_222",
        externalUrl: "https://www.facebook.com/111/posts/222",
        state: "SENT",
        at: AT,
      },
    });
  });

  it("a missing suggestion is a 404 and a decided one a conflict, and neither pairs anything", async () => {
    const missing = fake(null);
    await assert.rejects(
      () =>
        missing.service.confirm({
          contentId: "c1",
          suggestionId: "s1",
          actorUserId: "u",
        }),
      NotFoundException,
    );
    const decided = fake(suggestion({ status: "DISMISSED" }));
    await assert.rejects(
      () =>
        decided.service.confirm({
          contentId: "c1",
          suggestionId: "s1",
          actorUserId: "u",
        }),
      ConflictException,
    );
    assert.equal(missing.calls.pair.length + decided.calls.pair.length, 0);
  });
});

describe("dismissing and the exact pair", () => {
  it("a dismissal of a suggestion that was not pending is a conflict, not a silent success", async () => {
    const { service } = fake(suggestion(), false);
    await assert.rejects(
      () =>
        service.dismiss({
          contentId: "c1",
          suggestionId: "s1",
          actorUserId: "u",
        }),
      ConflictException,
    );
    const ok = fake(suggestion(), true);
    assert.deepEqual(
      await ok.service.dismiss({
        contentId: "c1",
        suggestionId: "s1",
        actorUserId: "u",
      }),
      { dismissed: true },
    );
  });

  it("an exact pair from a tool goes through the same write, named as such, with no suggestion needed", async () => {
    const { service, calls } = fake(null);
    await service.pairExact({
      contentId: "c1",
      actorUserId: "agent",
      post: {
        channel: "FACEBOOK_POST",
        externalPostId: "111_222",
        externalUrl: null,
        state: "SCHEDULED",
        at: AT,
      },
    });
    assert.equal(
      (calls.pair[0] as { how: string }).how,
      "pontos azonosítóval, egy eszköz jelezte",
    );
  });
});

describe("who may reach the routes", () => {
  const meta = (name: keyof ContentPairingController) =>
    Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      ContentPairingController.prototype[name] as object,
    );
  it("the human routes need content.manage", () => {
    assert.deepEqual(meta("confirm"), [PERMISSIONS.CONTENT_MANAGE]);
    assert.deepEqual(meta("dismiss"), [PERMISSIONS.CONTENT_MANAGE]);
  });
  it("the exact-id route sits behind the mirror gate, and the human routes are not on the machine entry", () => {
    const guards = (Reflect.getMetadata(
      "__guards__",
      ContentAgentController.prototype.pairExact as object,
    ) ?? []) as unknown[];
    assert.ok(guards.includes(ContentMirrorGuard));
    assert.equal(
      (ContentAgentController.prototype as unknown as Record<string, unknown>)
        .confirm,
      undefined,
    );
  });
});

describe("the exact pair's validation", () => {
  const good = {
    contentId: "cmwc2jn1w001lqi07qtg441cy",
    channel: "FACEBOOK_POST",
    externalPostId: "111_222",
    state: "SENT",
    at: "2026-12-01T10:00:00.000Z",
  };
  const errors = async (body: unknown) =>
    (
      await validate(plainToInstance(ContentMirrorPairDto, body), {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).length;
  it("accepts a good body and refuses a loose content id, an http link, a bad channel or state and a bad time", async () => {
    assert.equal(
      await errors({ ...good, externalUrl: "https://www.facebook.com/x" }),
      0,
    );
    for (const bad of [
      { ...good, contentId: "x" },
      { ...good, contentId: "../etc/passwd" },
      { ...good, externalUrl: "http://x.example" },
      { ...good, channel: "ARTICLE" },
      { ...good, state: "DRAFTING" },
      { ...good, at: "tegnap" },
    ])
      assert.ok((await errors(bad)) > 0, JSON.stringify(bad));
  });
});
