import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadGatewayException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import type { MediaLibraryAsset } from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import type { ImmichClient } from "../immich.client.js";
import type { MediaShareService } from "../media-share.service.js";
import { ErasedFilteringImmichClient } from "./erased-filtering-immich.client.js";
import { MediaErasedRegistry } from "./media-erased.registry.js";
import {
  erasureNotesFromEnv,
  type ErasureNotes,
} from "./media-erasure.notes.js";
import type {
  ErasureRequestRow,
  MediaErasureRepository,
} from "./media-erasure.repository.js";
import {
  ERASURE_IMMICH_STEP_MS,
  MediaErasureService,
} from "./media-erasure.service.js";

/*
  THE IMMICH STEP DONE, AND THE REQUEST AS IT STANDS (os-mediatar-eltunt-kepek PR 3c). What turns this red: a request marked done while
  the library still shows a picture (asked past the gate), while a link that showed one is live, or while links are pending; the library
  asked when links are pending; a request already done checked again; the overdue flag or the answer's completeness wrong; the gate's
  bypass answering anything but "shown" for a picture the library has, or swallowing a failure of the library.
*/
const NOW = new Date("2026-12-10T12:00:00.000Z");
const P1 = "00000000-0000-4000-8000-0000000000d1";
const P2 = "00000000-0000-4000-8000-0000000000d2";
const ALL_ERASED = new (class extends MediaErasedRegistry {
  protected override async read() {
    return new Set([P1, P2]);
  }
})();

const request = (over: Partial<ErasureRequestRow> = {}): ErasureRequestRow => ({
  id: "r1",
  reference: "T-1",
  assetIds: [P1, P2],
  requestedById: "u1",
  requestedAt: new Date(NOW.getTime() - 24 * 3_600_000),
  linksPending: [],
  linksRevoked: ["L1"],
  linksFailed: [],
  immichDoneAt: null,
  immichDoneById: null,
  ...over,
});

function build(opts: {
  row?: ErasureRequestRow | null;
  inLibrary?: string[];
  live?: string[];
  libraryDown?: boolean;
  notes?: ErasureNotes;
}) {
  const asked: string[] = [];
  const marked: [string, string][] = [];
  let row = opts.row === undefined ? request() : opts.row;
  const inner = {
    asset: async (id: string) => {
      asked.push(id);
      if (opts.libraryDown) throw new ImmichApiError("unreachable", "down");
      if (opts.inLibrary?.includes(id)) return { id } as MediaLibraryAsset;
      throw new ImmichApiError("not_found", "gone");
    },
  } as unknown as ImmichClient;
  const gate = new ErasedFilteringImmichClient(inner, ALL_ERASED);
  const repo = {
    find: async () => row,
    liveLinks: async () => opts.live ?? [],
    markDone: async (id: string, userId: string) => {
      marked.push([id, userId]);
      row = { ...row!, immichDoneAt: NOW, immichDoneById: userId };
      return true;
    },
  } as unknown as MediaErasureRepository;
  const service = new MediaErasureService(
    gate,
    ALL_ERASED,
    {} as MediaShareService,
    repo,
    opts.notes ?? { backup: null, ai: "ai sentence" },
  );
  return { service, asked, marked };
}

const code = (e: unknown) =>
  JSON.stringify((e as ConflictException).getResponse());

describe("the Immich step done", () => {
  it("with no picture shown by the library and no live link: marked, and the request answers done", async () => {
    const { service, asked, marked } = build({});
    const done = await service.immichDone("r1", "u2", NOW);
    assert.deepEqual(
      asked,
      [P1, P2],
      "each picture asked of the library itself, past the gate",
    );
    assert.deepEqual(marked, [["r1", "u2"]]);
    assert.deepEqual([done.state, done.overdue], ["done", false]);
  });

  it("a picture the library still shows: 409 not_done naming it, nothing marked", async () => {
    const { service, marked } = build({ inLibrary: [P2] });
    await assert.rejects(service.immichDone("r1", "u2", NOW), (e: unknown) => {
      assert.ok(e instanceof ConflictException);
      assert.deepEqual(e.getResponse(), {
        message:
          "not done: the library still shows a picture, or a share link that showed one is live",
        code: "not_done",
        stillInLibrary: [P2],
        liveLinks: [],
      });
      return true;
    });
    assert.deepEqual(marked, []);
  });

  it("a share link that showed a picture still live: 409 not_done naming it", async () => {
    const { service, marked } = build({ live: ["L9"] });
    await assert.rejects(service.immichDone("r1", "u2", NOW), (e: unknown) =>
      code(e).includes('"liveLinks":["L9"]'),
    );
    assert.deepEqual(marked, []);
  });

  it("links left pending (the process stopped after the transaction): 409 links_pending, the library not even asked", async () => {
    const { service, asked } = build({
      row: request({ linksPending: ["L7"] }),
    });
    await assert.rejects(service.immichDone("r1", "u2", NOW), (e: unknown) =>
      code(e).includes("links_pending"),
    );
    assert.deepEqual(asked, []);
  });

  it("a library that cannot answer fails the check (502), it does not pass it", async () => {
    const { service, marked } = build({ libraryDown: true });
    await assert.rejects(
      service.immichDone("r1", "u2", NOW),
      (e: Error) => e instanceof BadGatewayException,
    );
    assert.deepEqual(marked, []);
  });

  it("a request already done answers as it is, nothing asked; an unknown one is 404", async () => {
    const { service, asked, marked } = build({
      row: request({ immichDoneAt: NOW, immichDoneById: "u2" }),
    });
    assert.equal((await service.immichDone("r1", "u3", NOW)).state, "done");
    assert.deepEqual([asked, marked], [[], []]);
    await assert.rejects(
      build({ row: null }).service.get("r9", NOW),
      NotFoundException,
    );
  });
});

describe("the request as it stands", () => {
  it("waiting past the 72 hours is overdue; before them it is not", async () => {
    const late = build({
      row: request({
        requestedAt: new Date(NOW.getTime() - ERASURE_IMMICH_STEP_MS - 1000),
      }),
    });
    const early = build({
      row: request({
        requestedAt: new Date(NOW.getTime() - ERASURE_IMMICH_STEP_MS + 60_000),
      }),
    });
    assert.deepEqual(
      [
        (await late.service.get("r1", NOW)).overdue,
        (await early.service.get("r1", NOW)).overdue,
      ],
      [true, false],
    );
  });

  it("the answer carries the two sentences from the settings, complete only when both are set", async () => {
    const half = await build({
      notes: { backup: null, ai: "ai sentence" },
    }).service.get("r1", NOW);
    assert.deepEqual(half.answer, {
      backupNote: null,
      aiNote: "ai sentence",
      complete: false,
    });
    const whole = await build({
      notes: { backup: "30 nap", ai: "ai sentence" },
    }).service.get("r1", NOW);
    assert.equal(whole.answer.complete, true);
  });

  it("the settings: a sentence is trimmed, an empty or missing one is none", () => {
    assert.deepEqual(
      erasureNotesFromEnv({
        MEDIATAR_ERASURE_BACKUP_NOTE: "  ",
        MEDIATAR_ERASURE_AI_NOTE: " x ",
      }),
      {
        backup: null,
        ai: "x",
      },
    );
    assert.deepEqual(erasureNotesFromEnv({}), { backup: null, ai: null });
  });
});

describe("the gate's one bypass", () => {
  it("answers shown for an erased picture the library still has, not shown for one it does not, and throws any other failure", async () => {
    const shown = new ErasedFilteringImmichClient(
      { asset: async (id: string) => ({ id }) } as unknown as ImmichClient,
      ALL_ERASED,
    );
    assert.equal(await shown.stillInLibrary(P1), true);
    const gone = new ErasedFilteringImmichClient(
      {
        asset: async () =>
          Promise.reject(new ImmichApiError("not_found", "gone")),
      } as unknown as ImmichClient,
      ALL_ERASED,
    );
    assert.equal(await gone.stillInLibrary(P1), false);
    const down = new ErasedFilteringImmichClient(
      {
        asset: async () =>
          Promise.reject(new ImmichApiError("unreachable", "down")),
      } as unknown as ImmichClient,
      ALL_ERASED,
    );
    await assert.rejects(
      down.stillInLibrary(P1),
      (e: unknown) => e instanceof ImmichApiError && e.code === "unreachable",
    );
  });
});
