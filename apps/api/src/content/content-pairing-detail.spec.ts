import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ContentChannel, ContentOrigin } from "@acropora/types";

import type { ContentRepository } from "./content.repository.js";
import { ContentService } from "./content.service.js";
import type { ContentState } from "./content-state.js";

/*
  A PÁROSÍTÁSI JAVASLAT CSAK OLYAN TÉTELEN LÁTSZIK, AMIHEZ MÉG KÖTHETŐ POSZT (B alak, S2b; barracuda a #3255-ön). WHAT TURNS RED: a suggestion shown on an
  item that already carries an external id (a stale one: its confirmation would be a 409) or that left the three pairable states (dropped, a draft), or on
  a mirrored item; the suggestion not shown on an item that can still be paired; the internal columns (who decided, when) leaking into the answer.
*/
const row = (over: {
  state?: ContentState;
  origin?: ContentOrigin;
  externalPostId?: string | null;
}) => ({
  id: "c1",
  title: "T",
  body: "B",
  channel: "FACEBOOK_POST" as ContentChannel,
  state: over.state ?? "SENT",
  origin: over.origin ?? "OWN",
  externalPostId:
    over.externalPostId === undefined ? null : over.externalPostId,
  imageRequired: false,
  imageAttachedAt: null,
  scheduleAnchoredAt: null,
  comments: [],
  stateEvents: [],
  pairingSuggestions: [
    {
      id: "s1",
      externalUrl: "https://www.facebook.com/p/1",
      postTitle: "Régi poszt",
      postState: "SENT",
      postAt: new Date("2026-12-01T10:00:00.000Z"),
      decidedById: "secret-user",
      decidedAt: null,
    },
  ],
});

const detailOf = (over: Parameters<typeof row>[0]) =>
  new ContentService({
    detail: async () => row(over),
    userNames: async () => new Map<string, string>(),
    claimsOf: async () => [],
  } as unknown as ContentRepository).detail("c1");

describe("the pairing suggestion on the detail", () => {
  it("shows on an own item without an external id in a pairable state, and only what the decider needs", async () => {
    for (const state of ["SENT", "SCHEDULED", "READY_TO_SEND"] as const) {
      const detail = await detailOf({ state });
      assert.deepEqual(detail.pairingSuggestions, [
        {
          id: "s1",
          externalUrl: "https://www.facebook.com/p/1",
          title: "Régi poszt",
          state: "SENT",
          at: "2026-12-01T10:00:00.000Z",
        },
      ]);
    }
    assert.ok(
      !JSON.stringify(await detailOf({})).includes("secret-user"),
      "who decided never leaves",
    );
  });

  it("is empty on an item that already carries an external id (the suggestion is stale: confirming it would be a 409)", async () => {
    assert.deepEqual(
      (await detailOf({ externalPostId: "111_1" })).pairingSuggestions,
      [],
    );
  });

  it("is empty on an item that left the pairable states, and on a mirrored item", async () => {
    for (const state of ["DRAFTING", "DISCARDED", "AWAITING_APPROVAL"] as const)
      assert.deepEqual(
        (await detailOf({ state })).pairingSuggestions,
        [],
        state,
      );
    assert.deepEqual(
      (await detailOf({ origin: "MIRROR" })).pairingSuggestions,
      [],
    );
  });
});
