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
  THE PREVIEW (card e3c2977b, barracuda 69298): an id the library does not show (a typo, an erased picture) passing the preview or the
  request; the request going without the preview's hash, or with one for other pictures (a name or a date changed since); anything read
  from or written to the library before the ids are checked.
*/
const NOW = new Date("2026-12-10T12:00:00.000Z");
const P1 = "00000000-0000-4000-8000-0000000000b1";
const P2 = "00000000-0000-4000-8000-0000000000b2";
/** A well-formed id the library does not show (a typo of P1). */
const TYPO = "00000000-0000-4000-8000-0000000000b9";

function build(
  opts: {
    albumsDown?: boolean;
    refuse?: string[];
    detailsDown?: boolean;
    /** The library's pictures; changeable between the preview and the request. */
    library?: Map<string, { fileName: string; takenAt: string }>;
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
  const repo = {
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
        fileName: "IMG_0001.JPG",
        type: "IMAGE",
        takenAt: "2026-11-01T10:00:00.000Z",
      },
      {
        id: P2,
        fileName: "IMG_0002.JPG",
        type: "IMAGE",
        takenAt: "2026-11-02T10:00:00.000Z",
      },
    ]);
    assert.equal(preview.confirmHash, erasureConfirmHash(preview.assets));
    assert.match(preview.confirmHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(steps, [`asset ${P1}`, `asset ${P2}`], "only reads");
  });

  it("an id the library does not show refuses the preview with 422 unknown_assets and names it", async () => {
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
      [`asset ${P1}`, `asset ${TYPO}`],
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
});
