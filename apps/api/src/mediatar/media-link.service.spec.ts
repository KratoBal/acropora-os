import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadGatewayException, NotFoundException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichStubClient, stubAssets } from "./immich-stub.client.js";
import { ImmichClient } from "./immich.client.js";
import {
  MediaLinkRepository,
  type MediaLinkRow,
} from "./media-link.repository.js";
import { MediaLinkService, mapLimited } from "./media-link.service.js";
import { MediaLinkCreateDto, MediaLinkListQueryDto } from "./mediatar.dto.js";

const ASSET = stubAssets()[0]!.id;
const OTHER_ASSET = stubAssets()[1]!.id;
const GONE = "00000000-0000-4000-8000-0000000fffff";

/** The table as a list in memory, with the same unique key the real one has; two products. */
class FakeLinks extends MediaLinkRepository {
  rows: MediaLinkRow[] = [];
  products = new Map([
    ["p1", "Acropora tenuis"],
    ["p2", "Zoanthus"],
  ]);
  override productName(id: string) {
    return Promise.resolve(this.products.get(id) ?? null);
  }
  override productNames(ids: string[]) {
    return Promise.resolve(
      new Map([...this.products].filter(([id]) => ids.includes(id))),
    );
  }
  override listBySubject(_t: "PRODUCT", subjectId: string) {
    return Promise.resolve(this.rows.filter((r) => r.subjectId === subjectId));
  }
  override listByAsset(assetId: string) {
    return Promise.resolve(this.rows.filter((r) => r.assetId === assetId));
  }
  override create(input: {
    assetId: string;
    subjectType: "PRODUCT";
    subjectId: string;
    note: string | null;
    createdById: string;
  }) {
    const same = this.rows.find(
      (r) =>
        r.assetId === input.assetId &&
        r.subjectType === input.subjectType &&
        r.subjectId === input.subjectId,
    );
    if (same) return Promise.resolve({ row: same, created: false });
    const row: MediaLinkRow = {
      id: `l${this.rows.length + 1}`,
      assetId: input.assetId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      note: input.note,
      createdAt: new Date("2026-12-07T09:00:00Z"),
      createdByName: "Teszt Elek",
    };
    this.rows.push(row);
    return Promise.resolve({ row, created: true });
  }
  override remove(id: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.id !== id);
    return Promise.resolve(this.rows.length < before);
  }
}

const make = (client: ImmichClient = new ImmichStubClient()) => {
  const repo = new FakeLinks();
  return { repo, service: new MediaLinkService(repo, client) };
};
const input = (over: Record<string, unknown> = {}) => ({
  assetId: ASSET,
  subjectType: "PRODUCT" as const,
  subjectId: "p1",
  ...over,
});

describe("MediaLinkService.create", () => {
  it("links a picture the library has to a product the OS has, with the product's name and the picture's details", async () => {
    const { service, repo } = make();
    const r = await service.create(input({ note: "  fő kép  " }), "u1");
    assert.equal(r.created, true);
    assert.equal(r.view.subjectLabel, "Acropora tenuis");
    assert.equal(r.view.note, "fő kép");
    assert.equal(r.view.assetState, "ok");
    assert.equal(r.view.asset?.id, ASSET);
    assert.equal(repo.rows.length, 1);
  });

  it("the same picture on the same product twice is one link, and the second call says it made nothing", async () => {
    const { service, repo } = make();
    await service.create(input(), "u1");
    const again = await service.create(input(), "u2");
    assert.equal(again.created, false);
    assert.equal(repo.rows.length, 1);
    // another picture on the same product, and the same picture on another product, are new links
    assert.equal(
      (await service.create(input({ assetId: OTHER_ASSET }), "u1")).created,
      true,
    );
    assert.equal(
      (await service.create(input({ subjectId: "p2" }), "u1")).created,
      true,
    );
    assert.equal(repo.rows.length, 3);
  });

  it("a product the OS does not have is 404 with its own code, and nothing is written", async () => {
    const { service, repo } = make();
    await assert.rejects(
      service.create(input({ subjectId: "nincs" }), "u1"),
      (e: NotFoundException) =>
        e instanceof NotFoundException &&
        (e.getResponse() as { code: string }).code === "subject_not_found",
    );
    assert.equal(repo.rows.length, 0);
  });

  it("a picture the library does not have is 404, and one it cannot confirm (library down) is 502: neither is written", async () => {
    const { service, repo } = make();
    await assert.rejects(
      service.create(input({ assetId: GONE }), "u1"),
      (e: Error) => e instanceof NotFoundException,
    );
    const down = Object.assign(new ImmichStubClient(), {
      asset: () => Promise.reject(new ImmichApiError("unreachable")),
    }) as ImmichClient;
    const m = make(down);
    await assert.rejects(
      m.service.create(input(), "u1"),
      (e: Error) => e instanceof BadGatewayException,
    );
    assert.equal(repo.rows.length + m.repo.rows.length, 0);
  });

  it("an empty or blank note is stored as no note", async () => {
    const { service } = make();
    assert.equal(
      (await service.create(input({ note: "   " }), "u1")).view.note,
      null,
    );
  });
});

describe("MediaLinkService: the lists", () => {
  it("lists the links of a product, and of a picture (where it is already attached)", async () => {
    const { service } = make();
    await service.create(input(), "u1");
    await service.create(input({ subjectId: "p2" }), "u1");
    assert.equal((await service.forSubject("PRODUCT", "p1")).length, 1);
    const where = await service.forAsset(ASSET);
    assert.deepEqual(where.map((v) => v.subjectLabel).sort(), [
      "Acropora tenuis",
      "Zoanthus",
    ]);
  });

  it("a link whose picture is gone from the library stays in the list as missing; a library that cannot answer makes it unavailable; neither hides it", async () => {
    const { service, repo } = make();
    await service.create(input(), "u1");
    repo.rows.push({ ...repo.rows[0]!, id: "l9", assetId: GONE });
    const list = await service.forSubject("PRODUCT", "p1");
    assert.deepEqual(
      list.map((v) => [v.assetId, v.assetState, v.asset === null]),
      [
        [ASSET, "ok", false],
        [GONE, "missing", true],
      ],
    );
    const down = Object.assign(new ImmichStubClient(), {
      asset: () => Promise.reject(new ImmichApiError("timeout")),
    }) as ImmichClient;
    const m = new MediaLinkService(repo, down);
    const states = (await m.forSubject("PRODUCT", "p1")).map(
      (v) => v.assetState,
    );
    assert.deepEqual(states, ["unavailable", "unavailable"]);
  });

  it("an error that is not the library's own surfaces and is not turned into a state", async () => {
    const { repo } = make();
    repo.rows.push({
      id: "l1",
      assetId: ASSET,
      subjectType: "PRODUCT",
      subjectId: "p1",
      note: null,
      createdAt: new Date(),
      createdByName: null,
    });
    const bug = new TypeError("not ours");
    const broken = Object.assign(new ImmichStubClient(), {
      asset: () => Promise.reject(bug),
    }) as ImmichClient;
    // a programming error is not shown as "unavailable": it surfaces, so it gets fixed
    await assert.rejects(
      new MediaLinkService(repo, broken).forSubject("PRODUCT", "p1"),
      (e: Error) => e === bug,
    );
  });
});

describe("MediaLinkService: the library is asked a few links at a time", () => {
  it("a list of twelve links never has more than five asks of the library running at once, and keeps the order", async () => {
    const { repo } = make();
    for (let n = 1; n <= 12; n++)
      repo.rows.push({
        id: `l${n}`,
        assetId: ASSET,
        subjectType: "PRODUCT",
        subjectId: "p1",
        note: null,
        createdAt: new Date(),
        createdByName: null,
      });
    let running = 0;
    let peak = 0;
    const slow = Object.assign(new ImmichStubClient(), {
      asset: async (id: string) => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return stubAssets().find((a) => a.id === id)!;
      },
    }) as ImmichClient;
    const list = await new MediaLinkService(repo, slow).forSubject(
      "PRODUCT",
      "p1",
    );
    assert.equal(list.length, 12);
    assert.deepEqual(
      list.map((v) => v.id),
      repo.rows.map((r) => r.id),
    );
    assert.ok(peak > 1 && peak <= 5, `peak ${peak}`);
  });

  it("mapLimited keeps the order whatever the finishing order, and rejects with the first failure", async () => {
    const out = await mapLimited([30, 1, 15, 2], 2, async (ms) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return ms;
    });
    assert.deepEqual(out, [30, 1, 15, 2]);
    await assert.rejects(
      mapLimited([1, 2, 3], 2, (n) =>
        n === 2 ? Promise.reject(new Error("two")) : Promise.resolve(n),
      ),
      /two/,
    );
  });
});

describe("MediaLinkService.remove", () => {
  it("removes a link, and a link that is already gone is 404", async () => {
    const { service, repo } = make();
    const { view } = await service.create(input(), "u1");
    await service.remove(view.id);
    assert.equal(repo.rows.length, 0);
    await assert.rejects(
      service.remove(view.id),
      (e: Error) => e instanceof NotFoundException,
    );
  });
});

describe("the link DTOs bound what reaches the OS", () => {
  const props = async (cls: new () => object, q: Record<string, unknown>) =>
    (await validate(plainToInstance(cls, q))).map((e) => e.property);

  it("accepts a normal create and rejects a bad asset id, an unknown kind, an empty or too long record id and a too long note", async () => {
    assert.deepEqual(await props(MediaLinkCreateDto, input()), []);
    assert.deepEqual(await props(MediaLinkCreateDto, input({ assetId: "x" })), [
      "assetId",
    ]);
    assert.deepEqual(
      await props(MediaLinkCreateDto, input({ subjectType: "ORDER" })),
      ["subjectType"],
    );
    assert.deepEqual(
      await props(MediaLinkCreateDto, input({ subjectId: "" })),
      ["subjectId"],
    );
    assert.deepEqual(
      await props(MediaLinkCreateDto, input({ subjectId: "x".repeat(101) })),
      ["subjectId"],
    );
    assert.deepEqual(
      await props(MediaLinkCreateDto, input({ note: "x".repeat(501) })),
      ["note"],
    );
  });

  it("the list query needs a kind and a record id", async () => {
    assert.deepEqual(
      await props(MediaLinkListQueryDto, {
        subjectType: "PRODUCT",
        subjectId: "p1",
      }),
      [],
    );
    assert.deepEqual((await props(MediaLinkListQueryDto, {})).sort(), [
      "subjectId",
      "subjectType",
    ]);
  });
});
