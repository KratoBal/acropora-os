import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadGatewayException, BadRequestException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { MediaTagKind } from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichStubClient, stubAssets } from "./immich-stub.client.js";
import type { ImmichClient } from "./immich.client.js";
import { MediatarSearchQueryDto } from "./mediatar.dto.js";
import { MediatarService } from "./mediatar.service.js";
import type { MediaTagService } from "./tags/media-tag.service.js";

/** THE TAG SEARCH of the Mediatar (os-mediatar-menu; the function is nautilus's `MediaTagService.assetIdsByTag`): the tag table gives the ids, the library the pictures. */
const A = stubAssets();

interface Call {
  kind: MediaTagKind;
  key: string;
  page: number;
  size: number;
}
/** The tag table as a fake: a fixed id list and the exact total, recording what it was asked. */
function fakeTags(ids: string[], total = ids.length) {
  const calls: Call[] = [];
  const tags = {
    assetIdsByTag: (
      kind: MediaTagKind,
      key: string,
      page: number,
      size: number,
    ) => {
      calls.push({ kind, key, page, size });
      return Promise.resolve({ ids, total });
    },
  } as unknown as MediaTagService;
  return { tags, calls };
}
const GONE = "00000000-0000-4000-8000-0000000fffff";

describe("the tag search: the tag table gives the ids, the library the pictures", () => {
  it("asks the tag table with the kind, key, page and size, and returns the pictures in the tag table's order with the exact count", async () => {
    const { tags, calls } = fakeTags([A[3]!.id, A[1]!.id, A[2]!.id], 3);
    const r = await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "TAXON:ACROPORA",
      page: 1,
      size: 48,
    });
    assert.deepEqual(calls, [
      { kind: "TAXON", key: "ACROPORA", page: 1, size: 48 },
    ]);
    assert.deepEqual(
      r.items.map((a) => a.id),
      [A[3]!.id, A[1]!.id, A[2]!.id],
    );
    assert.deepEqual(
      [r.total, r.totalIsExact, r.page, r.nextPage],
      [3, true, 1, null],
    );
  });

  it("the next page is known from the exact total (the tag table's), and the default page and size are 1 and 50", async () => {
    const { tags, calls } = fakeTags([A[0]!.id, A[1]!.id], 120);
    const first = await new MediatarService(
      new ImmichStubClient(),
      tags,
    ).search({
      tag: "EQUIPMENT:VILAGITAS",
      size: 2,
    });
    assert.deepEqual([first.total, first.page, first.nextPage], [120, 1, 2]);
    const last = await new MediatarService(new ImmichStubClient(), tags).search(
      {
        tag: "EQUIPMENT:VILAGITAS",
        page: 60,
        size: 2,
      },
    );
    assert.equal(last.nextPage, null);
    await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "PERSON:NONE",
    });
    assert.deepEqual(calls.at(-1), {
      kind: "PERSON",
      key: "NONE",
      page: 1,
      size: 50,
    });
  });

  it("a picture the library no longer has is left out of the page, the count stays the tag table's", async () => {
    const { tags } = fakeTags([A[0]!.id, GONE, A[1]!.id], 3);
    const r = await new MediatarService(new ImmichStubClient(), tags).search({
      tag: "SCENE:CLOSE_UP",
    });
    assert.deepEqual(
      r.items.map((a) => a.id),
      [A[0]!.id, A[1]!.id],
    );
    assert.equal(r.total, 3);
  });

  it("any other failure of the library is the search's failure (502), never a half-filled page", async () => {
    const down = Object.assign(new ImmichStubClient(), {
      asset: () => Promise.reject(new ImmichApiError("unreachable")),
    }) as ImmichClient;
    const { tags } = fakeTags([A[0]!.id]);
    await assert.rejects(
      new MediatarService(down, tags).search({ tag: "TAXON:ACROPORA" }),
      (e: Error) => e instanceof BadGatewayException,
    );
  });

  it("asks the library five pictures at a time, no more", async () => {
    let running = 0;
    let peak = 0;
    const slow = Object.assign(new ImmichStubClient(), {
      asset: async (id: string) => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return A.find((a) => a.id === id)!;
      },
    }) as ImmichClient;
    const { tags } = fakeTags(A.slice(0, 20).map((a) => a.id));
    const r = await new MediatarService(slow, tags).search({
      tag: "TAXON:ACROPORA",
      size: 20,
    });
    assert.equal(r.items.length, 20);
    assert.ok(peak > 1 && peak <= 5, `peak ${peak}`);
  });

  it("an empty tag set is an empty page with a zero exact count, and the library is not asked", async () => {
    let asked = 0;
    const client = Object.assign(new ImmichStubClient(), {
      asset: () => {
        asked++;
        return Promise.reject(new Error("must not be asked"));
      },
    }) as ImmichClient;
    const r = await new MediatarService(client, fakeTags([], 0).tags).search({
      tag: "TAXON:ACROPORA",
    });
    assert.deepEqual([r.items.length, r.total, r.totalIsExact], [0, 0, true]);
    assert.equal(asked, 0);
  });
});

describe("the tag filter stands alone and has a fixed shape", () => {
  const service = () =>
    new MediatarService(new ImmichStubClient(), fakeTags([A[0]!.id]).tags);

  it("another filter next to the tag is 400, whichever it is, and the tag table is not asked", async () => {
    const { tags, calls } = fakeTags([A[0]!.id]);
    const s = new MediatarService(new ImmichStubClient(), tags);
    for (const other of [
      { text: "koral" },
      { fileName: "a" },
      { description: "d" },
      { type: "VIDEO" as const },
      { takenAfter: "2026-01-01" },
      { takenBefore: "2026-12-31" },
      { city: "Szeged" },
      { country: "HU" },
      { albumId: "00000000-0000-4000-9000-000000000001" },
    ])
      await assert.rejects(
        s.search({ tag: "TAXON:ACROPORA", ...other }),
        (e: Error) => e instanceof BadRequestException,
        JSON.stringify(other),
      );
    assert.equal(calls.length, 0);
  });

  it("a tag that is not <KIND>:<KEY> with a known kind is 400", async () => {
    for (const bad of [
      "",
      "TAXON",
      "TAXON:",
      "ORDER:1",
      "taxon:acropora",
      ":X",
    ])
      await assert.rejects(
        service().search({ tag: bad }),
        (e: Error) => e instanceof BadRequestException,
        bad,
      );
  });

  it("the page and the size do go with the tag", async () => {
    await service().search({ tag: "TAXON:ACROPORA", page: 2, size: 10 });
  });
});

describe("MediatarSearchQueryDto: the tag parameter", () => {
  const props = async (q: Record<string, unknown>) =>
    (await validate(plainToInstance(MediatarSearchQueryDto, q))).map(
      (e) => e.property,
    );

  it("accepts <KIND>:<KEY> in capitals and rejects other shapes before they reach the service", async () => {
    assert.deepEqual(await props({ tag: "TAXON:ACROPORA_MILLEPORA" }), []);
    assert.deepEqual(await props({ tag: "PERSON:NONE", page: "2" }), []);
    for (const bad of ["taxon:acropora", "TAXON", "TAXON:a b", "X".repeat(120)])
      assert.deepEqual(await props({ tag: bad }), ["tag"], bad);
  });
});
