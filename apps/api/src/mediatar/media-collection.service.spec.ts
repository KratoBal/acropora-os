import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import type {
  MediaCollectionMemberMode,
  MediaTagExpression,
  MediaTagView,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import type { ImmichClient } from "./immich.client.js";
import type {
  MediaCollectionRepository,
  MediaCollectionRow,
} from "./media-collection.repository.js";
import { MediaCollectionService, stateOf } from "./media-collection.service.js";
import type { MediaShareRepository } from "./media-share.repository.js";
import { MISSING_RETRY_MS, type MediatarService } from "./mediatar.service.js";
import type { MediaTagService } from "./tags/media-tag.service.js";

/*
  THE COLLECTION SERVICE, WITH FAKES (card b4058c7e). What turns this red: a name, a description or an expression saved without its check
  (the expression only through `mediaTagExpressionProblem`); a taken name saved as a second collection; the count or the page asked of a
  second engine instead of nautilus' `assetIdsMatching` / the search's page, or asked WITHOUT the hand lists; the hand beaten by the rule in
  the picture's state; a rejected AI tag counted as a tag; a hand row made for a picture the library does not have; a corrupt stored
  expression searched with.
*/
const EXPR: MediaTagExpression = {
  match: "any",
  terms: [{ kind: "TAXON", key: "SURGEONFISH" }],
};
const ASSET = "00000000-0000-4000-8000-0000000000a1";
const now = new Date("2026-12-08T12:00:00.000Z");

const row = (over: Partial<MediaCollectionRow> = {}): MediaCollectionRow => ({
  id: "c1",
  name: "Doktorhalak",
  description: null,
  expression: EXPR,
  createdByName: "Anna",
  createdAt: now,
  updatedAt: now,
  included: 1,
  excluded: 2,
  ...over,
});
const tag = (
  kind: MediaTagView["kind"],
  key: string,
  rejected = false,
): MediaTagView => ({
  id: `${kind}-${key}`,
  kind,
  key,
  level: null,
  confidence: null,
  source: rejected ? "AI" : "HUMAN",
  rejected,
});

function build(
  opts: {
    rows?: MediaCollectionRow[];
    hand?: { include: string[]; exclude: string[] };
    handRows?: Array<{ collectionId: string; mode: MediaCollectionMemberMode }>;
    tags?: MediaTagView[];
    createReturns?: string | null;
    updateReturns?: boolean | "name_taken";
    nameOwner?: string | null;
    libraryHas?: boolean;
    /** Live share links by collection id, for the picture asked about. */
    liveLinks?: Record<string, number>;
  } = {},
) {
  const rows = opts.rows ?? [row()];
  const calls: Array<[string, unknown]> = [];
  const repo = {
    list: async () => rows,
    find: async (id: string) => rows.find((r) => r.id === id) ?? null,
    idByName: async () => opts.nameOwner ?? null,
    create: async (input: unknown) => {
      calls.push(["create", input]);
      return opts.createReturns === undefined ? "c1" : opts.createReturns;
    },
    update: async (id: string, input: unknown) => {
      calls.push(["update", { id, input }]);
      return opts.updateReturns ?? true;
    },
    remove: async (id: string) => {
      calls.push(["remove", id]);
      return rows.some((r) => r.id === id);
    },
    hand: async () => opts.hand ?? { include: [], exclude: [] },
    handRowsOfAsset: async () => opts.handRows ?? [],
    setMember: async (...args: unknown[]) =>
      void calls.push(["setMember", args]),
    clearMember: async (...args: unknown[]) => {
      calls.push(["clearMember", args]);
      return true;
    },
  } as unknown as MediaCollectionRepository;
  const tagService = {
    forAsset: async () => opts.tags ?? [],
    assetIdsMatching: async (expression: unknown, options: unknown) => {
      calls.push(["assetIdsMatching", { expression, options }]);
      return { ids: [], total: 7 };
    },
  } as unknown as MediaTagService;
  const mediatar = {
    pageOfExpression: async (
      expression: unknown,
      request: unknown,
      options: unknown,
    ) => {
      calls.push(["pageOfExpression", { expression, request, options }]);
      return {
        items: [],
        total: 7,
        totalIsExact: true,
        page: 1,
        nextPage: null,
      };
    },
  } as unknown as MediatarService;
  const shareRepo = {
    liveCollectionLinkCounts: async (assetId: string) => {
      calls.push(["liveCollectionLinkCounts", assetId]);
      return new Map(Object.entries(opts.liveLinks ?? {}));
    },
  } as unknown as MediaShareRepository;
  const client = {
    asset: async (id: string) => {
      calls.push(["asset", id]);
      if (opts.libraryHas === false) throw new ImmichApiError("not_found", "x");
      return {};
    },
  } as unknown as ImmichClient;
  return {
    calls,
    service: new MediaCollectionService(
      repo,
      tagService,
      mediatar,
      client,
      shareRepo,
    ),
  };
}
const rejects = (
  p: Promise<unknown>,
  type: new (...a: never[]) => Error,
  code: string,
) =>
  assert.rejects(p, (e: Error & { getResponse?: () => { code?: string } }) => {
    assert.ok(e instanceof type, String(e));
    assert.equal(e.getResponse?.().code, code);
    return true;
  });

describe("what is saved is checked first", () => {
  it("a name is trimmed and one-spaced, 1 to 80 characters; the description is trimmed, empty is none, over 300 is refused", async () => {
    const { service, calls } = build();
    await service.create(
      { name: "  Doktor   halak ", description: "  ", expression: EXPR },
      "u1",
    );
    assert.deepEqual(calls.find(([n]) => n === "create")![1], {
      name: "Doktor halak",
      description: null,
      expression: EXPR,
      createdById: "u1",
    });
    // a pasted name in the decomposed form is saved in the composed one
    const pasted = build();
    await pasted.service.create(
      { name: "A\u0301rvi\u0301z", expression: EXPR },
      "u1",
    );
    assert.equal(
      (pasted.calls.find(([n]) => n === "create")![1] as { name: string }).name,
      "Árvíz",
    );
    for (const name of ["", "   ", "x".repeat(81)])
      await rejects(
        build().service.create({ name, expression: EXPR }, "u1"),
        BadRequestException,
        "invalid_collection",
      );
    await rejects(
      build().service.create(
        { name: "n", description: "x".repeat(301), expression: EXPR },
        "u1",
      ),
      BadRequestException,
      "invalid_collection",
    );
  });

  it("an expression off the lists, with an extra field, twice, or empty is refused before anything is written", async () => {
    for (const expression of [
      { match: "any", terms: [] },
      { match: "some", terms: EXPR.terms },
      { match: "any", terms: [{ kind: "TAXON", key: "NO_SUCH_FISH" }] },
      { match: "any", terms: [...EXPR.terms, ...EXPR.terms] },
      { ...EXPR, extra: 1 },
      "TAXON:SURGEONFISH",
      null,
    ]) {
      const { service, calls } = build();
      await rejects(
        service.create(
          {
            name: "n",
            expression: expression as unknown as MediaTagExpression,
          },
          "u1",
        ),
        BadRequestException,
        "invalid_expression",
      );
      assert.equal(calls.filter(([n]) => n === "create").length, 0);
    }
  });

  it("a taken name is 409 name_taken, whether the check or the write found it; an update with nothing to change is 400; an unknown collection is 404", async () => {
    await rejects(
      build({ nameOwner: "c9" }).service.create(
        { name: "n", expression: EXPR },
        "u1",
      ),
      ConflictException,
      "name_taken",
    );
    await rejects(
      build({ createReturns: null }).service.create(
        { name: "n", expression: EXPR },
        "u1",
      ),
      ConflictException,
      "name_taken",
    );
    await rejects(
      build({ updateReturns: "name_taken" }).service.update("c1", {
        name: "n",
      }),
      ConflictException,
      "name_taken",
    );
    await rejects(
      build().service.update("c1", {}),
      BadRequestException,
      "invalid_collection",
    );
    await rejects(
      build({ updateReturns: false }).service.update("nincs", { name: "n" }),
      NotFoundException,
      "not_found",
    );
    await rejects(
      build({ rows: [] }).service.get("nincs"),
      NotFoundException,
      "not_found",
    );
    await rejects(
      build({ rows: [] }).service.remove("nincs"),
      NotFoundException,
      "not_found",
    );
  });
});

describe("who is in it comes from the one engine, with the hand lists", () => {
  it("the count is the engine's total for the rule, handed the hand-in and the hand-out, without the pictures the library no longer has", async () => {
    const { service, calls } = build({
      hand: { include: ["a"], exclude: ["b", "c"] },
    });
    const [view] = await service.list();
    assert.deepEqual(
      [view!.total, view!.included, view!.excluded, view!.createdAt],
      [7, 1, 2, now.toISOString()],
    );
    assert.deepEqual(calls.find(([n]) => n === "assetIdsMatching")![1], {
      expression: EXPR,
      options: {
        page: 1,
        size: 1,
        alsoInclude: ["a"],
        except: ["b", "c"],
        skipMissingFor: MISSING_RETRY_MS,
      },
    });
  });

  it("the pictures are the search's own page for the rule, with the hand lists and the asked page, order and album", async () => {
    const { service, calls } = build({
      hand: { include: ["a"], exclude: ["b"] },
    });
    await service.assets(
      "c1",
      { page: 2, size: 25, sort: "name", albumId: "al" },
      { place: false },
    );
    assert.deepEqual(calls.find(([n]) => n === "pageOfExpression")![1], {
      expression: EXPR,
      request: {
        page: 2,
        size: 25,
        sort: "name",
        albumId: "al",
        alsoInclude: ["a"],
        except: ["b"],
      },
      options: { place: false },
    });
  });

  it("a stored expression that is not valid is never searched with: 500 collection_corrupt", async () => {
    const { service, calls } = build({
      rows: [row({ expression: { match: "any", terms: [] } })],
    });
    await rejects(
      service.get("c1"),
      InternalServerErrorException,
      "collection_corrupt",
    );
    await rejects(
      service.assets("c1", {}, { place: true }),
      InternalServerErrorException,
      "collection_corrupt",
    );
    assert.equal(
      calls.filter(
        ([n]) => n === "assetIdsMatching" || n === "pageOfExpression",
      ).length,
      0,
    );
  });
});

describe("where one picture stands", () => {
  it("the hand beats the rule, both ways, and the table of the four states is whole", () => {
    assert.equal(stateOf(true, undefined), "IN_BY_RULE");
    assert.equal(stateOf(false, undefined), "NOT_IN");
    assert.equal(stateOf(true, "INCLUDE"), "IN_BY_HAND");
    assert.equal(stateOf(false, "INCLUDE"), "IN_BY_HAND");
    assert.equal(stateOf(true, "EXCLUDE"), "OUT_BY_HAND");
    assert.equal(stateOf(false, "EXCLUDE"), "OUT_BY_HAND");
  });

  it("matches the rule from the tags that count: a taxon's parent and a person's tag, not a turned-down AI tag", async () => {
    const two = [
      row(),
      row({
        id: "c2",
        name: "Korallok",
        expression: {
          match: "all",
          terms: [
            { kind: "SCENE", key: "CLOSE_UP" },
            { kind: "TAXON", key: "SURGEONFISH" },
          ],
        },
      }),
    ];
    const view = (
      tags: MediaTagView[],
      handRows: Array<{
        collectionId: string;
        mode: MediaCollectionMemberMode;
      }> = [],
    ) => build({ rows: two, tags, handRows }).service.ofAsset(ASSET);
    // a tag on the rule, one collection met, the other (all of two) not
    assert.deepEqual(
      (await view([tag("TAXON", "SURGEONFISH")])).map((v) => [
        v.name,
        v.state,
        v.matchesRule,
      ]),
      [
        ["Doktorhalak", "IN_BY_RULE", true],
        ["Korallok", "NOT_IN", false],
      ],
    );
    // the same tag turned down by a person: it counts for nothing
    assert.deepEqual(
      (await view([tag("TAXON", "SURGEONFISH", true)])).map((v) => v.state),
      ["NOT_IN", "NOT_IN"],
    );
    // taken out by hand while the rule still matches: out, and the screen can still offer "back to the rule"
    assert.deepEqual(
      (
        await view(
          [tag("TAXON", "SURGEONFISH")],
          [{ collectionId: "c1", mode: "EXCLUDE" }],
        )
      ).map((v) => [v.state, v.matchesRule]),
      [
        ["OUT_BY_HAND", true],
        ["NOT_IN", false],
      ],
    );
  });
});

describe("the live links of a picture", () => {
  it("each collection's view carries how many live links made from it name the picture (zero where none), asked once for the picture", async () => {
    const two = [row(), row({ id: "c2", name: "Korallok" })];
    const { service, calls } = build({ rows: two, liveLinks: { c1: 2 } });
    const views = await service.ofAsset(ASSET);
    assert.deepEqual(
      views.map((v) => [v.collectionId, v.liveLinks]),
      [
        ["c1", 2],
        ["c2", 0],
      ],
    );
    assert.deepEqual(
      calls.filter(([n]) => n === "liveCollectionLinkCounts"),
      [["liveCollectionLinkCounts", ASSET]],
    );
    // the moves answer the same shape, so the screen's warning follows a hand move at once
    const moved = await build({ liveLinks: { c1: 1 } }).service.setMember(
      "c1",
      ASSET,
      "EXCLUDE",
      "u1",
    );
    assert.equal(moved[0]!.liveLinks, 1);
  });
});

describe("the hand lists", () => {
  it("putting in checks the collection and the picture in the library first; a picture the library does not have is 404 and no row is made", async () => {
    const ok = build();
    const states = await ok.service.setMember("c1", ASSET, "INCLUDE", "u1");
    assert.deepEqual(
      ok.calls.map(([n]) => n),
      ["asset", "setMember", "liveCollectionLinkCounts"],
    );
    assert.deepEqual(ok.calls[1]![1], ["c1", ASSET, "INCLUDE", "u1"]);
    assert.equal(states.length, 1);
    const gone = build({ libraryHas: false });
    await rejects(
      gone.service.setMember("c1", ASSET, "EXCLUDE", "u1"),
      NotFoundException,
      "not_found",
    );
    assert.equal(gone.calls.filter(([n]) => n === "setMember").length, 0);
    const nowhere = build({ rows: [] });
    await rejects(
      nowhere.service.setMember("c1", ASSET, "INCLUDE", "u1"),
      NotFoundException,
      "not_found",
    );
    assert.equal(nowhere.calls.length, 0);
  });

  it("back to the rule asks no library (a picture the library lost can still be cleared) and answers where the picture stands now", async () => {
    const { service, calls } = build({ libraryHas: false });
    const states = await service.clearMember("c1", ASSET);
    assert.deepEqual(
      calls.map(([n]) => n),
      ["clearMember", "liveCollectionLinkCounts"],
    );
    assert.equal(states[0]!.collectionId, "c1");
  });
});
