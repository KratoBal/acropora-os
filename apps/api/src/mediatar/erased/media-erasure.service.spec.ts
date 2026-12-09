import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadGatewayException,
  ConflictException,
  UnprocessableEntityException,
} from "@nestjs/common";

import { ImmichApiError } from "../immich-api.error.js";
import type { ImmichClient } from "../immich.client.js";
import type { MediaShareService } from "../media-share.service.js";
import type { MediaErasedRegistry } from "./media-erased.registry.js";
import type {
  ErasureTask,
  ErasureTraces,
  MediaErasureRepository,
} from "./media-erasure.repository.js";
import {
  ERASURE_IMMICH_STEP_MS,
  MediaErasureService,
  erasureConfirmHash,
} from "./media-erasure.service.js";

/*
  THE ERASURE REQUEST'S STEPS (os-mediatar-eltunt-kepek PR 3b). What turns this red: the albums not read before the erasure (after it
  the gate answers none), or a library failure there not stopping the request before anything is written; the gate's memory not
  forgotten; a live link not revoked, or a link the library refused not named on the requester's task; a revoked link's maker not told
  (or told about a link that was not revoked); the requester's task without the ids, the reference or its 72-hour deadline.
  THE PREVIEW (card e3c2977b, barracuda 69298 and on #3349): an id neither the library nor the OS knows (a typo, an erased picture)
  passing the preview or the request; a picture the library no longer shows but the OS keeps traces of refused (the typical person's
  request), or its albums asked from the library instead of the OS memory; the request going without the preview's hash, or with one for
  other pictures (a name, a date or the shown state changed since); anything read from or written to the library before the ids are checked.
*/
const NOW = new Date("2026-12-10T12:00:00.000Z");
const P1 = "00000000-0000-4000-8000-0000000000b1";
const P2 = "00000000-0000-4000-8000-0000000000b2";
/** A well-formed id the library does not show (a typo of P1). */
const TYPO = "00000000-0000-4000-8000-0000000000b9";
/** A picture the library no longer shows (deleted in Immich, or out of the shared album), whose traces the OS still keeps. */
const GONE = "00000000-0000-4000-8000-0000000000b7";
const NO_TRACES: ErasureTraces = {
  fileName: null,
  facts: 0,
  tags: 0,
  runs: 0,
  links: 0,
  albumSightings: 0,
  missing: 0,
  shareLinks: 0,
};
/** GONE's traces: its file name, a person's tag, a link to a service record, and the album it was last seen in. */
const GONE_TRACES: ErasureTraces = {
  ...NO_TRACES,
  fileName: "vevo-akvarium.jpg",
  facts: 1,
  tags: 1,
  links: 1,
  albumSightings: 1,
};

function build(
  opts: {
    albumsDown?: boolean;
    refuse?: string[];
    detailsDown?: boolean;
    /** The library's pictures; changeable between the preview and the request. */
    library?: Map<string, { fileName: string; takenAt: string }>;
    /** What the OS keeps of a picture (none when not listed); changeable between the preview and the request. */
    traces?: Map<string, ErasureTraces>;
  } = {},
) {
  const steps: string[] = [];
  const tasks: ErasureTask[] = [];
  let recorded: { revoked: string[]; failed: string[] } | null = null;
  const library =
    opts.library ??
    new Map([
      [P1, { fileName: "IMG_0001.JPG", takenAt: "2026-11-01T10:00:00.000Z" }],
      [P2, { fileName: "IMG_0002.JPG", takenAt: "2026-11-02T10:00:00.000Z" }],
    ]);
  const client = {
    asset: async (id: string) => {
      steps.push(`asset ${id}`);
      if (opts.detailsDown) throw new ImmichApiError("unreachable", "down");
      const known = library.get(id);
      if (!known) throw new ImmichApiError("not_found", "no such picture");
      return { id, type: "IMAGE", ...known };
    },
    albumsOfAsset: async (id: string) => {
      steps.push(`albums ${id}`);
      if (opts.albumsDown) throw new ImmichApiError("unreachable", "down");
      return id === P1 ? ["A1", "A2"] : ["A2"];
    },
  } as unknown as ImmichClient;
  const erased = {
    forget: () => steps.push("forget"),
  } as unknown as MediaErasedRegistry;
  const shares = {
    revoke: async (id: string, userId: string) => {
      steps.push(`revoke ${id} ${userId}`);
      if (opts.refuse?.includes(id)) throw new Error("library down");
      return {};
    },
  } as unknown as MediaShareService;
  const traces = opts.traces ?? new Map([[GONE, GONE_TRACES]]);
  const repo = {
    tracesOf: async (ids: readonly string[]) => {
      steps.push(`traces ${ids.join(",")}`);
      return new Map(ids.map((id) => [id, traces.get(id) ?? NO_TRACES]));
    },
    albumsSeenOf: async (ids: readonly string[]) => {
      steps.push(`seen ${ids.join(",")}`);
      return ids.includes(GONE) ? ["A9"] : [];
    },
    erase: async (input: {
      assetIds: string[];
      albumIds: string[];
      reference: string;
    }) => {
      steps.push(
        `erase ${input.assetIds.join(",")} albums ${[...input.albumIds].sort().join(",")} ${input.reference}`,
      );
      return {
        requestId: "r1",
        counts: {
          facts: 2,
          tags: 3,
          runs: 1,
          links: 1,
          albumSightings: 2,
          missing: 0,
          shareLinksScrubbed: 3,
          shareEventsScrubbed: 4,
        },
        linksToRevoke: [
          { id: "L1", createdById: "maker-1" },
          { id: "L2", createdById: null },
          { id: "L3", createdById: "maker-3" },
        ],
      };
    },
    recordLinks: async (_id: string, revoked: string[], failed: string[]) => {
      recorded = { revoked: [...revoked], failed: [...failed] };
    },
    createTasks: async (list: ErasureTask[]) => {
      tasks.push(...list);
      return list.length;
    },
  } as unknown as MediaErasureRepository;
  return {
    service: new MediaErasureService(client, erased, shares, repo, {
      backup: null,
      ai: "ai",
    }),
    steps,
    tasks,
    recorded: () => recorded,
    library,
    traces,
  };
}

/** A request as the screen makes it: the preview first, its hash carried back. */
async function confirmed(
  service: MediaErasureService,
  assetIds: string[],
  reference = "T-17",
) {
  const { confirmHash } = await service.preview({ assetIds });
  return { assetIds, reference, confirmHash };
}

describe("an erasure request", () => {
  it("reads the albums first, erases in one call with them, forgets the gate's memory, then revokes every live link", async () => {
    const { service, steps } = build();
    const input = await confirmed(service, [P2, P1, P1]);
    steps.length = 0;
    await service.request(input, "u1", NOW);
    assert.deepEqual(steps, [
      // the ids are read again first: the preview's check holds at the moment of the erasure, not only when it was shown
      `asset ${P1}`,
      `asset ${P2}`,
      `albums ${P1}`,
      `albums ${P2}`,
      "seen ",
      `erase ${P1},${P2} albums A1,A2 T-17`,
      "forget",
      "revoke L1 u1",
      "revoke L2 u1",
      "revoke L3 u1",
    ]);
  });

  it("a library that cannot tell the albums stops the request (502) before anything is written", async () => {
    const { service, steps } = build({ albumsDown: true });
    await assert.rejects(
      service.request(await confirmed(service, [P1]), "u1", NOW),
      (e: Error) => e instanceof BadGatewayException,
    );
    assert.ok(!steps.some((s) => s.startsWith("erase")), steps.join("; "));
  });

  it("a link the library would not revoke is written down and named on the requester's task; the others are revoked", async () => {
    const { service, recorded, tasks } = build({ refuse: ["L3"] });
    const view = await service.request(
      await confirmed(service, [P1]),
      "u1",
      NOW,
    );
    assert.deepEqual(recorded(), { revoked: ["L1", "L2"], failed: ["L3"] });
    assert.deepEqual(
      [view.linksRevoked, view.linksFailed],
      [["L1", "L2"], ["L3"]],
    );
    assert.match(tasks[0]!.description, /vond vissza kézzel: L3/);
  });

  it("the requester's task: the ids, the reference, due in 72 hours, one per request", async () => {
    const { service, tasks } = build();
    const view = await service.request(
      await confirmed(service, [P1, P2]),
      "u1",
      NOW,
    );
    const mine = tasks[0]!;
    assert.equal(mine.assigneeId, "u1");
    assert.equal(mine.sourceRef, "erasure:r1");
    assert.equal(mine.dueAt!.getTime(), NOW.getTime() + ERASURE_IMMICH_STEP_MS);
    assert.match(mine.title, /T-17/);
    assert.ok(mine.description.includes(`${P1}, ${P2}`));
    assert.match(
      mine.description,
      /véglegesen \(force\) törölted, és ezt a jelölő vállalja/,
      "the done mark is the marker's word: the check cannot prove the force deletion",
    );
    assert.ok(
      !mine.description.includes("vond vissza kézzel"),
      "no failed link, no such line",
    );
    assert.equal(
      view.immichStepDueAt,
      new Date(NOW.getTime() + ERASURE_IMMICH_STEP_MS).toISOString(),
    );
  });

  it("each revoked link's maker is told why it is gone; a link without a maker, or one not revoked, tells no one", async () => {
    const { service, tasks } = build({ refuse: ["L3"] });
    await service.request(await confirmed(service, [P1]), "u1", NOW);
    const told = tasks.slice(1).map((t) => [t.assigneeId, t.sourceRef]);
    assert.deepEqual(told, [["maker-1", "erasure-link:L1"]]);
  });
});

describe("the preview of an erasure (card e3c2977b, barracuda 69298)", () => {
  it("shows every picture once, in id order, with its name, kind and date, and the hash of exactly that", async () => {
    const { service, steps } = build();
    const preview = await service.preview({ assetIds: [P2, P1, P2] });
    assert.deepEqual(preview.assets, [
      {
        id: P1,
        shown: true,
        fileName: "IMG_0001.JPG",
        type: "IMAGE",
        takenAt: "2026-11-01T10:00:00.000Z",
      },
      {
        id: P2,
        shown: true,
        fileName: "IMG_0002.JPG",
        type: "IMAGE",
        takenAt: "2026-11-02T10:00:00.000Z",
      },
    ]);
    assert.equal(preview.confirmHash, erasureConfirmHash(preview.assets));
    assert.match(preview.confirmHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(steps, [`asset ${P1}`, `asset ${P2}`], "only reads");
  });

  it("an id neither the library nor the OS knows (a typo) refuses the preview with 422 unknown_assets and names it", async () => {
    const { service } = build();
    await assert.rejects(
      service.preview({ assetIds: [P1, TYPO] }),
      (e: Error) => {
        assert.ok(
          e instanceof UnprocessableEntityException,
          e.constructor.name,
        );
        const body = (
          e as UnprocessableEntityException
        ).getResponse() as Record<string, unknown>;
        assert.equal(body.code, "unknown_assets");
        assert.deepEqual(body.unknownAssetIds, [TYPO]);
        return true;
      },
    );
  });

  it("a library that cannot answer is a 502, not an unknown picture", async () => {
    const { service } = build({ detailsDown: true });
    await assert.rejects(
      service.preview({ assetIds: [P1] }),
      (e: Error) => e instanceof BadGatewayException,
    );
  });

  it("a request with a typed id is refused (422) before the albums are read or anything is erased", async () => {
    const { service, steps } = build();
    // the hash of the real picture, sent with a typo next to it: the request checks the ids itself
    const { confirmHash } = await service.preview({ assetIds: [P1] });
    steps.length = 0;
    await assert.rejects(
      service.request(
        { assetIds: [P1, TYPO], reference: "T-17", confirmHash },
        "u1",
        NOW,
      ),
      (e: Error) => e instanceof UnprocessableEntityException,
    );
    assert.deepEqual(
      steps,
      [`asset ${P1}`, `asset ${TYPO}`, `traces ${TYPO}`],
      "only the check ran",
    );
  });

  it("a request whose hash is not the preview's for these pictures is refused (409 preview_changed), nothing erased", async () => {
    const { service, steps, library } = build();
    const input = await confirmed(service, [P1, P2]);
    // a hash for other pictures, and a picture renamed since the preview: both are pictures nobody confirmed
    const other = await confirmed(service, [P1]);
    library.set(P2, {
      fileName: "IMG_0002-mas.JPG",
      takenAt: "2026-11-02T10:00:00.000Z",
    });
    for (const confirmHash of [other.confirmHash, input.confirmHash]) {
      steps.length = 0;
      await assert.rejects(
        service.request({ ...input, confirmHash }, "u1", NOW),
        (e: Error) => {
          assert.ok(e instanceof ConflictException, e.constructor.name);
          assert.equal(
            ((e as ConflictException).getResponse() as Record<string, unknown>)
              .code,
            "preview_changed",
          );
          return true;
        },
      );
      assert.ok(
        !steps.some((s) => s.startsWith("albums") || s.startsWith("erase")),
        steps.join("; "),
      );
    }
  });

  it("a picture erased between the preview and the request is unknown at the request (422), not erased twice", async () => {
    const { service, steps, library } = build();
    const input = await confirmed(service, [P1, P2]);
    library.delete(P2);
    steps.length = 0;
    await assert.rejects(
      service.request(input, "u1", NOW),
      (e: Error) => e instanceof UnprocessableEntityException,
    );
    assert.ok(!steps.some((s) => s.startsWith("erase")), steps.join("; "));
  });

  it("a picture the library no longer shows but the OS keeps traces of is listed as not shown, with them (barracuda on #3349)", async () => {
    const { service } = build();
    const preview = await service.preview({ assetIds: [GONE, P1] });
    // in id order: P1 (…b1) before GONE (…b7)
    assert.equal(preview.assets[0]!.shown, true);
    assert.deepEqual(preview.assets[1], {
      id: GONE,
      shown: false,
      traces: GONE_TRACES,
    });
    assert.equal(preview.confirmHash, erasureConfirmHash(preview.assets));
  });

  it("the request erases it with the preview's hash: its albums from the OS memory, the library not asked for them", async () => {
    const { service, steps } = build();
    const input = await confirmed(service, [GONE, P1]);
    steps.length = 0;
    await service.request(input, "u1", NOW);
    assert.deepEqual(steps.slice(0, 6), [
      `asset ${P1}`,
      `asset ${GONE}`,
      `traces ${GONE}`,
      `albums ${P1}`,
      `seen ${GONE}`,
      `erase ${P1},${GONE} albums A1,A2,A9 T-17`,
    ]);
  });

  it("a picture that left the library since the preview, or whose traces are gone, is not the one confirmed", async () => {
    // shown at the preview, not shown (but with traces) at the request: 409, the screen showed another state
    const left = build();
    const input = await confirmed(left.service, [P1, P2]);
    left.library.delete(P2);
    left.traces.set(P2, GONE_TRACES);
    await assert.rejects(
      left.service.request(input, "u1", NOW),
      (e: Error) => e instanceof ConflictException,
    );
    // not shown at the preview, its traces erased since: 422, nothing to erase twice
    const erased = build();
    const gone = await confirmed(erased.service, [GONE]);
    erased.traces.delete(GONE);
    await assert.rejects(
      erased.service.request(gone, "u1", NOW),
      (e: Error) => e instanceof UnprocessableEntityException,
    );
    assert.ok(
      ![...left.steps, ...erased.steps].some((s) => s.startsWith("erase")),
    );
  });
});
