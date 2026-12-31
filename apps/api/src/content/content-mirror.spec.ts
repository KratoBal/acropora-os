import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { ContentAgentController } from "./content-agent.controller.js";
import { contentMirrorTokenIds } from "./content-agent.config.js";
import { ContentMirrorGuard } from "./content-mirror.guard.js";
import {
  MIRROR_VANISHED_REASON,
  hasPossibleOwn,
  matchingOwn,
  planMirror,
  type OwnCandidate,
  type IdentifiedOwnCandidate,
  vanishedScheduled,
  type ExistingMirrorRow,
  type MirrorPostInput,
} from "./content-mirror.js";
import type { MirrorImageCopier } from "./content-mirror-image.copier.js";
import type { ContentMirrorRepository } from "./content-mirror.repository.js";
import { ContentMirrorService } from "./content-mirror.service.js";
import {
  ContentMirrorDto,
  ContentMirrorReconcileDto,
} from "./dto/content-mirror.dto.js";

/*
  A FACEBOOK-TÜKÖR (Tartalom menüpont, B alak, S2; task tartalom-b-s2). WHAT TURNS RED: a second identical run that writes again (the
  idempotence is the point); an OWN item overwritten or duplicated by its mirror; a SENT post stepping back to SCHEDULED from an older
  read; a vanished scheduled post discarded on an INCOMPLETE read (a broken paging looks exactly like a deleted post), or a post that is in
  the read discarded; one item's failure stopping the others or being swallowed; the mirror endpoints reachable with a token that is only
  on the draft entry's list, or with an empty mirror list; a loose id or an http link or a hundred-and-one items accepted by the validation.
*/

const AT = new Date("2026-12-01T10:00:00.000Z");
const post = (over: Partial<MirrorPostInput> = {}): MirrorPostInput => ({
  channel: "FACEBOOK_POST",
  externalPostId: "111_222",
  externalUrl: "https://www.facebook.com/111/posts/222",
  title: "Új halak",
  body: "Megérkeztek az új halak.",
  state: "SENT",
  at: AT,
  ...over,
});
const row = (over: Partial<ExistingMirrorRow> = {}): ExistingMirrorRow => ({
  id: "c1",
  origin: "MIRROR",
  state: "SENT",
  title: "Új halak",
  body: "Megérkeztek az új halak.",
  externalUrl: "https://www.facebook.com/111/posts/222",
  plannedFor: AT,
  scheduledFor: null,
  sentAt: AT,
  ...over,
});

describe("planMirror", () => {
  it("creates when there is no row, with the dates by state", () => {
    const sent = planMirror(null, post());
    assert.equal(sent.kind, "create");
    if (sent.kind === "create") {
      assert.deepEqual(
        [sent.fields.plannedFor, sent.fields.scheduledFor, sent.fields.sentAt],
        [AT, null, AT],
      );
    }
    const scheduled = planMirror(null, post({ state: "SCHEDULED" }));
    if (scheduled.kind === "create")
      assert.deepEqual(
        [
          scheduled.fields.plannedFor,
          scheduled.fields.scheduledFor,
          scheduled.fields.sentAt,
        ],
        [AT, AT, null],
      );
  });

  it("an identical read is unchanged, and an OWN row is skipped whatever the read says", () => {
    assert.deepEqual(planMirror(row(), post()), { kind: "unchanged" });
    assert.deepEqual(
      planMirror(row({ origin: "OWN", title: "másik" }), post()),
      { kind: "skip-own" },
    );
  });

  it("a changed text, link or time is an update of exactly those fields", () => {
    const plan = planMirror(row(), post({ title: "Új", externalUrl: null }));
    assert.equal(plan.kind, "update");
    if (plan.kind === "update") {
      assert.deepEqual(Object.keys(plan.data).sort(), ["externalUrl", "title"]);
      assert.equal(plan.stateChange, null);
    }
  });

  it("scheduled turns sent with its dates, and the state change is named for the log", () => {
    const later = new Date("2026-12-03T09:00:00.000Z");
    const plan = planMirror(
      row({ state: "SCHEDULED", scheduledFor: AT, sentAt: null }),
      post({ state: "SENT", at: later }),
    );
    assert.equal(plan.kind, "update");
    if (plan.kind === "update") {
      assert.deepEqual(plan.stateChange, { from: "SCHEDULED", to: "SENT" });
      assert.equal(plan.data.scheduledFor, null);
      assert.deepEqual(plan.data.sentAt, later);
    }
  });

  it("a sent post does not step back to scheduled from an older read", () => {
    const plan = planMirror(
      row(),
      post({ state: "SCHEDULED", at: new Date("2026-12-20T00:00:00Z") }),
    );
    assert.deepEqual(plan, { kind: "unchanged" });
  });

  it("a discarded (vanished) post that shows up again is mirrored as it now is", () => {
    const plan = planMirror(
      row({ state: "DISCARDED", sentAt: null, scheduledFor: AT }),
      post({ state: "SENT" }),
    );
    assert.equal(plan.kind, "update");
    if (plan.kind === "update")
      assert.deepEqual(plan.stateChange, { from: "DISCARDED", to: "SENT" });
  });
});

describe("hasPossibleOwn (the twin rule)", () => {
  const own = (over: Partial<OwnCandidate>): OwnCandidate => ({
    sentAt: null,
    scheduledFor: null,
    plannedFor: null,
    ...over,
  });
  it("is true when any of the three dates of an own item falls on the post's Budapest day", () => {
    for (const field of ["sentAt", "scheduledFor", "plannedFor"] as const)
      assert.equal(
        hasPossibleOwn(AT, [
          own({ [field]: new Date("2026-12-01T16:00:00Z") }),
        ]),
        true,
        field,
      );
  });
  it("counts the day in Budapest, not in UTC: 23:30 UTC on the 1st is the 2nd in Budapest", () => {
    const lateEvening = new Date("2026-12-01T23:30:00.000Z");
    assert.equal(
      hasPossibleOwn(lateEvening, [
        own({ sentAt: new Date("2026-12-02T08:00:00Z") }),
      ]),
      true,
    );
    assert.equal(
      hasPossibleOwn(lateEvening, [
        own({ sentAt: new Date("2026-12-01T10:00:00Z") }),
      ]),
      false,
    );
  });
  it("is false for another day, and for no candidate at all", () => {
    assert.equal(
      hasPossibleOwn(AT, [own({ sentAt: new Date("2026-12-02T10:00:00Z") })]),
      false,
    );
    assert.equal(hasPossibleOwn(AT, [own({})]), false);
    assert.equal(hasPossibleOwn(AT, []), false);
  });
});

describe("matchingOwn (which own items a held-back post may be)", () => {
  it("returns the ids of the candidates that share the post's Budapest day, and none for another day", () => {
    const candidates = [
      {
        id: "a",
        sentAt: new Date("2026-12-01T12:00:00Z"),
        scheduledFor: null,
        plannedFor: null,
      },
      {
        id: "b",
        sentAt: null,
        scheduledFor: null,
        plannedFor: new Date("2026-12-01T08:00:00Z"),
      },
      {
        id: "c",
        sentAt: new Date("2026-12-02T12:00:00Z"),
        scheduledFor: null,
        plannedFor: null,
      },
    ];
    assert.deepEqual(matchingOwn(AT, candidates), ["a", "b"]);
    assert.deepEqual(
      matchingOwn(new Date("2026-12-09T10:00:00Z"), candidates),
      [],
    );
  });
});

describe("vanishedScheduled", () => {
  const scheduledMirrors = [
    { id: "a", externalPostId: "1_1" },
    { id: "b", externalPostId: "1_2" },
  ];
  it("on an INCOMPLETE read nothing is ever discarded", () => {
    assert.deepEqual(
      vanishedScheduled({
        complete: false,
        seenIds: new Set(),
        scheduledMirrors,
      }),
      [],
    );
  });
  it("on a complete read only the ones not seen are", () => {
    assert.deepEqual(
      vanishedScheduled({
        complete: true,
        seenIds: new Set(["1_1"]),
        scheduledMirrors,
      }),
      ["b"],
    );
  });
});

/** A fake store that behaves like the repository: the same rows, the same unique key. */
function fakeRepository(
  seed: (ExistingMirrorRow & { externalPostId: string })[] = [],
) {
  const store = new Map<
    string,
    ExistingMirrorRow & { externalPostId: string }
  >();
  for (const r of seed) store.set(r.externalPostId, r);
  const calls = {
    creates: 0,
    updates: 0,
    discarded: [] as string[],
    failOn: new Set<string>(),
    raceOn: new Set<string>(),
    /** The OWN items without an external id that the twin rule looks at (a test sets them). */
    ownCandidates: [] as IdentifiedOwnCandidate[],
    ownQueries: 0,
    /** The decided suggestions the repository answers (a test sets them). */
    suggestionRows: [] as {
      contentId: string;
      externalPostId: string;
      status: "PENDING" | "DISMISSED";
    }[],
    suggested: [] as string[],
    /** The image addresses the copier was asked for, and whether it fails now (os-friss-a-boltbol). */
    copies: [] as string[],
    copyFails: false,
  };
  const repository = {
    possibleOwn: async () => {
      calls.ownQueries += 1;
      return calls.ownCandidates;
    },
    suggestionsFor: async () => calls.suggestionRows,
    suggest: async (input: { contentId: string; externalPostId: string }) => {
      calls.suggested.push(`${input.contentId}|${input.externalPostId}`);
    },
    existing: async (_c: string, ids: readonly string[]) =>
      new Map(
        ids.flatMap((id) =>
          store.has(id) ? [[id, store.get(id)!] as const] : [],
        ),
      ),
    create: async (input: {
      externalPostId: string;
      fields: Record<string, unknown>;
    }) => {
      if (calls.failOn.has(input.externalPostId)) throw new Error("db down");
      if (calls.raceOn.has(input.externalPostId)) {
        // the other run created it first
        store.set(
          input.externalPostId,
          row({
            id: "raced",
            externalPostId: input.externalPostId,
          } as never) as never,
        );
        calls.raceOn.delete(input.externalPostId);
        return null;
      }
      calls.creates += 1;
      store.set(input.externalPostId, {
        id: `c${calls.creates}`,
        origin: "MIRROR",
        externalPostId: input.externalPostId,
        ...input.fields,
      } as never);
      return `c${calls.creates}`;
    },
    update: async (input: { id: string; data: Record<string, unknown> }) => {
      calls.updates += 1;
      for (const [k, v] of store)
        if (v.id === input.id) store.set(k, { ...v, ...input.data } as never);
      return true;
    },
    scheduledMirrors: async () =>
      [...store.values()]
        .filter((r) => r.origin === "MIRROR" && r.state === "SCHEDULED")
        .map((r) => ({ id: r.id, externalPostId: r.externalPostId })),
    discardVanished: async (input: { ids: readonly string[] }) => {
      calls.discarded.push(...input.ids);
      return input.ids.length;
    },
    setImage: async (input: {
      id: string;
      mirrorImageId: string | null;
      mirrorImageSource: string | null;
    }) => {
      for (const [k, v] of store)
        if (v.id === input.id)
          store.set(k, {
            ...v,
            mirrorImageId: input.mirrorImageId,
            mirrorImageSource: input.mirrorImageSource,
          });
      return true;
    },
  } as unknown as ContentMirrorRepository;
  const copier = {
    copy: async (url: string) => {
      calls.copies.push(url);
      if (calls.copyFails) throw new Error("fbcdn 503");
      return `img${calls.copies.length}`;
    },
  } as unknown as MirrorImageCopier;
  return {
    service: new ContentMirrorService(repository, copier),
    calls,
    store,
  };
}

describe("ContentMirrorService.sync", () => {
  it("is idempotent: the same list a second time changes nothing and writes nothing", async () => {
    const { service, calls } = fakeRepository();
    const items = [
      post(),
      post({ externalPostId: "111_333", title: "Másik", state: "SCHEDULED" }),
    ];
    const first = await service.sync({
      channel: "FACEBOOK_POST",
      items,
      actorUserId: "u",
    });
    assert.deepEqual(first.counts, {
      created: 2,
      updated: 0,
      unchanged: 0,
      skipped_own: 0,
      skipped_possible_own: 0,
      failed: 0,
    });
    const second = await service.sync({
      channel: "FACEBOOK_POST",
      items,
      actorUserId: "u",
    });
    assert.deepEqual(second.counts, {
      created: 0,
      updated: 0,
      unchanged: 2,
      skipped_own: 0,
      skipped_possible_own: 0,
      failed: 0,
    });
    assert.equal(calls.creates, 2);
    assert.equal(calls.updates, 0);
  });

  it("an OWN item with the same external id is skipped and said so, never rewritten", async () => {
    const own = {
      ...row({ origin: "OWN", title: "A mi posztunk" }),
      externalPostId: "111_222",
    };
    const { service, calls, store } = fakeRepository([own]);
    const result = await service.sync({
      channel: "FACEBOOK_POST",
      items: [post({ title: "Más" })],
      actorUserId: "u",
    });
    assert.equal(result.results[0]?.outcome, "skipped_own");
    assert.equal(calls.updates + calls.creates, 0);
    assert.equal(store.get("111_222")?.title, "A mi posztunk");
  });

  it("a post that falls on the day of an own item without an external id is NOT created as a twin: skipped_possible_own, nothing written, the count returned (barracuda, #3254)", async () => {
    const { service, calls, store } = fakeRepository();
    calls.ownCandidates = [
      {
        id: "own1",
        sentAt: new Date("2026-12-01T12:00:00Z"),
        scheduledFor: null,
        plannedFor: null,
      },
    ];
    const result = await service.sync({
      channel: "FACEBOOK_POST",
      items: [
        post(),
        post({
          externalPostId: "111_333",
          at: new Date("2026-12-05T10:00:00Z"),
        }),
      ],
      actorUserId: "u",
    });
    assert.deepEqual(
      result.results.map((r) => r.outcome),
      ["skipped_possible_own", "created"],
    );
    assert.equal(result.counts.skipped_possible_own, 1);
    assert.equal(calls.creates, 1);
    assert.equal(store.has("111_222"), false, "no twin row was made");
  });

  it("a held-back post is recorded as a suggestion on EACH matching own item, so that a person can decide (S2b)", async () => {
    const { service, calls } = fakeRepository();
    calls.ownCandidates = [
      { id: "own1", sentAt: AT, scheduledFor: null, plannedFor: null },
      { id: "own2", sentAt: null, scheduledFor: null, plannedFor: AT },
      {
        id: "far",
        sentAt: new Date("2026-12-04T10:00:00Z"),
        scheduledFor: null,
        plannedFor: null,
      },
    ];
    const result = await service.sync({
      channel: "FACEBOOK_POST",
      items: [post()],
      actorUserId: "u",
    });
    assert.equal(result.results[0]?.outcome, "skipped_possible_own");
    assert.deepEqual(calls.suggested.sort(), ["own1|111_222", "own2|111_222"]);
  });

  it("a candidate a person already dismissed for this post is not asked again, and when EVERY candidate is dismissed the post is foreign and gets mirrored", async () => {
    const { service, calls } = fakeRepository();
    calls.ownCandidates = [
      { id: "own1", sentAt: AT, scheduledFor: null, plannedFor: null },
      { id: "own2", sentAt: null, scheduledFor: null, plannedFor: AT },
    ];
    calls.suggestionRows = [
      { contentId: "own1", externalPostId: "111_222", status: "DISMISSED" },
    ];
    const partial = await service.sync({
      channel: "FACEBOOK_POST",
      items: [post()],
      actorUserId: "u",
    });
    assert.equal(partial.results[0]?.outcome, "skipped_possible_own");
    assert.deepEqual(
      calls.suggested,
      ["own2|111_222"],
      "only the undecided candidate gets a suggestion",
    );

    calls.suggested.length = 0;
    calls.suggestionRows = [
      { contentId: "own1", externalPostId: "111_222", status: "DISMISSED" },
      { contentId: "own2", externalPostId: "111_222", status: "DISMISSED" },
    ];
    const all = await service.sync({
      channel: "FACEBOOK_POST",
      items: [post()],
      actorUserId: "u",
    });
    assert.equal(all.results[0]?.outcome, "created");
    assert.deepEqual(calls.suggested, []);
  });

  it("the twin rule only guards the CREATION: an existing mirror of the same day is still updated (while a new post of that day is held back)", async () => {
    const mirror = { ...row({ title: "régi" }), externalPostId: "111_222" };
    const { service, calls } = fakeRepository([mirror]);
    calls.ownCandidates = [
      { id: "own1", sentAt: AT, scheduledFor: null, plannedFor: null },
    ];
    const result = await service.sync({
      channel: "FACEBOOK_POST",
      items: [post({ title: "új" }), post({ externalPostId: "111_999" })],
      actorUserId: "u",
    });
    assert.deepEqual(
      result.results.map((r) => r.outcome),
      ["updated", "skipped_possible_own"],
    );
    assert.equal(calls.ownQueries, 1);
  });

  it("nothing to create: the own items are not even asked for", async () => {
    const mirror = { ...row(), externalPostId: "111_222" };
    const { service, calls } = fakeRepository([mirror]);
    await service.sync({
      channel: "FACEBOOK_POST",
      items: [post()],
      actorUserId: "u",
    });
    assert.equal(calls.ownQueries, 0);
  });

  it("one item's failure is reported as failed and does not stop the next", async () => {
    const { service, calls } = fakeRepository();
    calls.failOn.add("111_222");
    const result = await service.sync({
      channel: "FACEBOOK_POST",
      items: [post(), post({ externalPostId: "111_333" })],
      actorUserId: "u",
    });
    assert.deepEqual(
      result.results.map((r) => r.outcome),
      ["failed", "created"],
    );
    assert.equal(result.counts.failed, 1);
  });

  it("two runs at once: the loser of the unique key reads again and treats it as an update or as unchanged", async () => {
    const { service, calls } = fakeRepository();
    calls.raceOn.add("111_222");
    const result = await service.sync({
      channel: "FACEBOOK_POST",
      items: [post({ title: "Új cím" })],
      actorUserId: "u",
    });
    assert.equal(result.results[0]?.outcome, "updated");
  });
});

/*
  THE POST'S IMAGE (os-friss-a-boltbol). WHAT TURNS RED: a re-apply with another image address that keeps the old image, or a failed copy
  that the next apply does not try again (barracuda's two required tests, 71579); a re-signed address of the same picture (only the query
  differs) downloaded again; an absent key (the sender's switch is off) touching the stored image; a post outside the row fetched; a failed
  copy turning the post's own outcome into `failed`.
*/
describe("ContentMirrorService.sync, the post's image", () => {
  const RECENT = new Date(Date.now() - 86_400_000);
  const tagged = (over: Partial<MirrorPostInput> = {}) =>
    post({ body: "Friss halak #acroporafriss", at: RECENT, ...over });
  const PIC = "https://scontent-vie1-1.xx.fbcdn.net/v/t39.30808-6/1_n.jpg";
  const sync = (service: ContentMirrorService, items: MirrorPostInput[]) =>
    service.sync({ channel: "FACEBOOK_POST", items, actorUserId: "u" });

  it("copies a row post's image once; a re-signed address is not copied again; another address replaces the stored image", async () => {
    const { service, calls, store } = fakeRepository();
    const first = await sync(service, [tagged({ imageUrl: `${PIC}?oe=1` })]);
    const resigned = await sync(service, [
      tagged({ imageUrl: `${PIC}?oe=2&_nc_ohc=x` }),
    ]);
    const other = await sync(service, [
      tagged({
        imageUrl:
          "https://scontent-vie1-1.xx.fbcdn.net/v/t39.30808-6/2_n.jpg?oe=3",
      }),
    ]);
    const stored = store.get("111_222")!;
    assert.deepEqual(
      {
        copies: calls.copies,
        images: [first.images, resigned.images, other.images],
        outcomes: [
          first.counts.created,
          resigned.counts.unchanged,
          other.counts.unchanged,
        ],
        stored: [stored.mirrorImageId, stored.mirrorImageSource],
      },
      {
        copies: [
          `${PIC}?oe=1`,
          "https://scontent-vie1-1.xx.fbcdn.net/v/t39.30808-6/2_n.jpg?oe=3",
        ],
        images: [
          { copied: 1, cleared: 0, failed: 0 },
          { copied: 0, cleared: 0, failed: 0 },
          { copied: 1, cleared: 0, failed: 0 },
        ],
        outcomes: [1, 1, 1],
        stored: ["img2", "scontent-vie1-1.xx.fbcdn.net/v/t39.30808-6/2_n.jpg"],
      },
    );
  });

  it("a failed copy keeps what is stored (the post itself is still written), and the next apply copies it", async () => {
    const { service, calls, store } = fakeRepository();
    calls.copyFails = true;
    const failed = await sync(service, [tagged({ imageUrl: PIC })]);
    const afterFail = { ...store.get("111_222")! };
    calls.copyFails = false;
    const retried = await sync(service, [tagged({ imageUrl: PIC })]);
    // an image already stored stays while a newer one fails
    calls.copyFails = true;
    const newerFails = await sync(service, [
      tagged({
        imageUrl: "https://scontent-vie1-1.xx.fbcdn.net/v/t39.30808-6/3_n.jpg",
      }),
    ]);
    assert.deepEqual(
      {
        failed: [
          failed.counts.created,
          failed.counts.failed,
          failed.images.failed,
        ],
        afterFail: [
          afterFail.mirrorImageId ?? null,
          afterFail.mirrorImageSource ?? null,
        ],
        retried: [retried.images.copied, store.get("111_222")!.mirrorImageId],
        newerFails: [newerFails.images.failed, newerFails.counts.failed],
        kept: store.get("111_222")!.mirrorImageId,
        copies: calls.copies.length,
      },
      {
        failed: [1, 0, 1],
        afterFail: [null, null],
        retried: [1, "img2"],
        newerFails: [1, 0],
        kept: "img2",
        copies: 3,
      },
    );
  });

  it("an absent key changes nothing, null clears, and a post outside the row (no tag, a longer tag, too old, scheduled) is never fetched", async () => {
    const { service, calls, store } = fakeRepository();
    await sync(service, [tagged({ imageUrl: PIC })]);
    await sync(service, [tagged()]);
    const keptOnAbsent = store.get("111_222")!.mirrorImageId;
    const cleared = await sync(service, [tagged({ imageUrl: null })]);
    const afterNull = store.get("111_222")!;
    await sync(service, [
      post({
        externalPostId: "1_1",
        body: "nincs címke",
        at: RECENT,
        imageUrl: PIC,
      }),
      post({
        externalPostId: "1_2",
        body: "#acroporafrissitett",
        at: RECENT,
        imageUrl: PIC,
      }),
      post({
        externalPostId: "1_3",
        body: "#acroporafriss",
        at: new Date(Date.now() - 61 * 86_400_000),
        imageUrl: PIC,
      }),
      post({
        externalPostId: "1_4",
        body: "#acroporafriss",
        at: RECENT,
        state: "SCHEDULED",
        imageUrl: PIC,
      }),
    ]);
    assert.deepEqual(
      {
        keptOnAbsent,
        cleared: cleared.images,
        afterNull: [afterNull.mirrorImageId, afterNull.mirrorImageSource],
        copies: calls.copies.length,
      },
      {
        keptOnAbsent: "img1",
        cleared: { copied: 0, cleared: 1, failed: 0 },
        afterNull: [null, null],
        copies: 1,
      },
    );
  });
});

describe("ContentMirrorService.reconcileScheduled", () => {
  const scheduled = (id: string, external: string) => ({
    ...row({ id, state: "SCHEDULED", scheduledFor: AT, sentAt: null }),
    externalPostId: external,
  });
  it("an incomplete read discards nothing and says it was not complete", async () => {
    const { service, calls } = fakeRepository([scheduled("a", "1_1")]);
    const out = await service.reconcileScheduled({
      channel: "FACEBOOK_POST",
      complete: false,
      seenIds: [],
      actorUserId: "u",
    });
    assert.deepEqual(out, { complete: false, discarded: 0 });
    assert.deepEqual(calls.discarded, []);
  });
  it("a complete read discards exactly the scheduled mirrors it did not see, with the reason fixed in the repository", async () => {
    const { service, calls } = fakeRepository([
      scheduled("a", "1_1"),
      scheduled("b", "1_2"),
    ]);
    const out = await service.reconcileScheduled({
      channel: "FACEBOOK_POST",
      complete: true,
      seenIds: ["1_1"],
      actorUserId: "u",
    });
    assert.deepEqual(out, { complete: true, discarded: 1 });
    assert.deepEqual(calls.discarded, ["b"]);
    assert.match(MIRROR_VANISHED_REASON, /eltűnt/);
  });
});

describe("the mirror gate", () => {
  const context = (tokenId?: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ contentAgentTokenId: tokenId }),
      }),
    }) as unknown as ExecutionContext;
  const guard = (env: NodeJS.ProcessEnv) => new ContentMirrorGuard(env);

  it("an empty or missing mirror list refuses everything, and so does a token that is not on it", () => {
    assert.throws(
      () => guard({}).canActivate(context("t1")),
      UnauthorizedException,
    );
    assert.throws(
      () =>
        guard({ ACROPORA_CONTENT_MIRROR_TOKEN_IDS: " , " }).canActivate(
          context("t1"),
        ),
      UnauthorizedException,
    );
    assert.throws(
      () =>
        guard({ ACROPORA_CONTENT_MIRROR_TOKEN_IDS: "t2" }).canActivate(
          context("t1"),
        ),
      UnauthorizedException,
    );
    assert.throws(
      () =>
        guard({ ACROPORA_CONTENT_MIRROR_TOKEN_IDS: "t1" }).canActivate(
          context(undefined),
        ),
      UnauthorizedException,
    );
  });

  it("a token on the list passes (the list is comma separated and trimmed)", () => {
    assert.equal(
      guard({ ACROPORA_CONTENT_MIRROR_TOKEN_IDS: "t0, t1 ,t2" }).canActivate(
        context("t1"),
      ),
      true,
    );
    assert.deepEqual(
      contentMirrorTokenIds({ ACROPORA_CONTENT_MIRROR_TOKEN_IDS: "a, b,," }),
      ["a", "b"],
    );
  });

  it("only the two mirror routes sit behind the mirror guard, and the draft entry does not", () => {
    const guards = (name: keyof ContentAgentController) =>
      (Reflect.getMetadata(
        "__guards__",
        ContentAgentController.prototype[name] as object,
      ) ?? []) as unknown[];
    assert.ok(guards("syncMirror").includes(ContentMirrorGuard));
    assert.ok(guards("reconcileMirror").includes(ContentMirrorGuard));
    assert.ok(!guards("create").includes(ContentMirrorGuard));
    assert.ok(!guards("revise").includes(ContentMirrorGuard));
  });
});

describe("the validation of what the exporter sends", () => {
  const item = {
    externalPostId: "111_222",
    title: "T",
    state: "SENT",
    at: "2026-12-01T10:00:00.000Z",
  };
  const check = async (body: unknown) =>
    (
      await validate(plainToInstance(ContentMirrorDto, body), {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).length;

  it("accepts a good batch, with the optional text and https link", async () => {
    assert.equal(
      await check({
        channel: "FACEBOOK_POST",
        items: [
          {
            ...item,
            body: "szöveg",
            externalUrl: "https://www.facebook.com/x/posts/1",
          },
        ],
      }),
      0,
    );
  });

  it("the image address (os-friss-a-boltbol): https up to 2000 and null pass; http, longer, or a number does not", async () => {
    const one = (imageUrl: unknown) =>
      check({ channel: "FACEBOOK_POST", items: [{ ...item, imageUrl }] });
    assert.deepEqual(
      {
        https: await one(`https://scontent.xx.fbcdn.net/${"a".repeat(1960)}`),
        nul: await one(null),
        http: await one("http://scontent.xx.fbcdn.net/a.jpg"),
        long: await one(`https://scontent.xx.fbcdn.net/${"a".repeat(1980)}`),
        number: await one(5),
      },
      { https: 0, nul: 0, http: 1, long: 1, number: 1 },
    );
  });

  it("refuses a loose id, an http link, an unknown state or channel, an empty batch and 101 items", async () => {
    const bad = [
      { channel: "FACEBOOK_POST", items: [{ ...item, externalPostId: "a b" }] },
      {
        channel: "FACEBOOK_POST",
        items: [{ ...item, externalUrl: "http://x.example" }],
      },
      { channel: "FACEBOOK_POST", items: [{ ...item, state: "DRAFTING" }] },
      { channel: "ARTICLE", items: [item] },
      { channel: "FACEBOOK_POST", items: [] },
      {
        channel: "FACEBOOK_POST",
        items: Array.from({ length: 101 }, () => item),
      },
      { channel: "FACEBOOK_POST", items: [{ ...item, at: "tegnap" }] },
    ];
    for (const body of bad)
      assert.ok((await check(body)) > 0, JSON.stringify(body).slice(0, 80));
  });

  it("the reconcile body needs the complete flag as a boolean, and bounded clean ids", async () => {
    const ok = plainToInstance(ContentMirrorReconcileDto, {
      channel: "FACEBOOK_POST",
      complete: true,
      seenIds: ["1_1"],
    });
    assert.equal((await validate(ok)).length, 0);
    for (const body of [
      { channel: "FACEBOOK_POST", seenIds: [] },
      { channel: "FACEBOOK_POST", complete: "yes", seenIds: [] },
      { channel: "FACEBOOK_POST", complete: true, seenIds: ["a b"] },
      {
        channel: "FACEBOOK_POST",
        complete: true,
        seenIds: Array.from({ length: 1001 }, () => "1_1"),
      },
    ])
      assert.ok(
        (await validate(plainToInstance(ContentMirrorReconcileDto, body)))
          .length > 0,
        JSON.stringify(body).slice(0, 80),
      );
  });
});
