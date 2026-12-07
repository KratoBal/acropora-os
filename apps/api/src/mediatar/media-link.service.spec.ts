import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadGatewayException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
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
import type { AuthenticatedUser, MediaLinkSubjectType } from "@acropora/types";
import { PERMISSIONS } from "@acropora/types";

/** A colleague who may do everything the link kinds ask for (product, service); the access rules have their own spec. */
const U = {
  id: "u1",
  email: "u@example.invalid",
  displayName: "Teszt Elek",
  role: "MANAGER",
  customerId: null,
  supplierId: null,
  permissions: [
    PERMISSIONS.MEDIATAR_VIEW,
    PERMISSIONS.PRODUCTS_MANAGE,
    PERMISSIONS.SERVICE_VIEW,
    PERMISSIONS.SERVICE_MANAGE,
  ],
} as unknown as AuthenticatedUser;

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
  override listBySubject(_t: MediaLinkSubjectType, subjectId: string) {
    return Promise.resolve(this.rows.filter((r) => r.subjectId === subjectId));
  }
  override listByAsset(assetId: string) {
    return Promise.resolve(this.rows.filter((r) => r.assetId === assetId));
  }
  override create(input: {
    assetId: string;
    subjectType: MediaLinkSubjectType;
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
  override findById(id: string) {
    return Promise.resolve(this.rows.find((r) => r.id === id) ?? null);
  }
  jobs = new Map([["j1", "SZ-2026-0001"]]);
  sheets = new Map([["w1", "MK-2026-0007"]]);
  override serviceJobNumber(id: string) {
    return Promise.resolve(this.jobs.get(id) ?? null);
  }
  override serviceJobNumbers(ids: string[]) {
    return Promise.resolve(
      new Map([...this.jobs].filter(([id]) => ids.includes(id))),
    );
  }
  override worksheetLabel(id: string) {
    return Promise.resolve(this.sheets.get(id) ?? null);
  }
  override worksheetLabels(ids: string[]) {
    return Promise.resolve(
      new Map([...this.sheets].filter(([id]) => ids.includes(id))),
    );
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
    const r = await service.create(U, input({ note: "  fő kép  " }));
    assert.equal(r.created, true);
    assert.equal(r.view.subjectLabel, "Acropora tenuis");
    assert.equal(r.view.note, "fő kép");
    assert.equal(r.view.assetState, "ok");
    assert.equal(r.view.asset?.id, ASSET);
    assert.equal(repo.rows.length, 1);
  });

  it("the same picture on the same product twice is one link, and the second call says it made nothing", async () => {
    const { service, repo } = make();
    await service.create(U, input());
    const again = await service.create(U, input());
    assert.equal(again.created, false);
    assert.equal(repo.rows.length, 1);
    // another picture on the same product, and the same picture on another product, are new links
    assert.equal(
      (await service.create(U, input({ assetId: OTHER_ASSET }))).created,
      true,
    );
    assert.equal(
      (await service.create(U, input({ subjectId: "p2" }))).created,
      true,
    );
    assert.equal(repo.rows.length, 3);
  });

  it("a product the OS does not have is 404 with its own code, and nothing is written", async () => {
    const { service, repo } = make();
    await assert.rejects(
      service.create(U, input({ subjectId: "nincs" })),
      (e: NotFoundException) =>
        e instanceof NotFoundException &&
        (e.getResponse() as { code: string }).code === "subject_not_found",
    );
    assert.equal(repo.rows.length, 0);
  });

  it("a picture the library does not have is 404, and one it cannot confirm (library down) is 502: neither is written", async () => {
    const { service, repo } = make();
    await assert.rejects(
      service.create(U, input({ assetId: GONE })),
      (e: Error) => e instanceof NotFoundException,
    );
    const down = Object.assign(new ImmichStubClient(), {
      asset: () => Promise.reject(new ImmichApiError("unreachable")),
    }) as ImmichClient;
    const m = make(down);
    await assert.rejects(
      m.service.create(U, input()),
      (e: Error) => e instanceof BadGatewayException,
    );
    assert.equal(repo.rows.length + m.repo.rows.length, 0);
  });

  it("an empty or blank note is stored as no note", async () => {
    const { service } = make();
    assert.equal(
      (await service.create(U, input({ note: "   " }))).view.note,
      null,
    );
  });
});

describe("MediaLinkService: the lists", () => {
  it("lists the links of a product, and of a picture (where it is already attached)", async () => {
    const { service } = make();
    await service.create(U, input());
    await service.create(U, input({ subjectId: "p2" }));
    assert.equal((await service.forSubject(U, "PRODUCT", "p1")).length, 1);
    const where = await service.forAsset(U, ASSET);
    assert.deepEqual(where.map((v) => v.subjectLabel).sort(), [
      "Acropora tenuis",
      "Zoanthus",
    ]);
  });

  it("a link whose picture is gone from the library stays in the list as missing; a library that cannot answer makes it unavailable; neither hides it", async () => {
    const { service, repo } = make();
    await service.create(U, input());
    repo.rows.push({ ...repo.rows[0]!, id: "l9", assetId: GONE });
    const list = await service.forSubject(U, "PRODUCT", "p1");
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
    const states = (await m.forSubject(U, "PRODUCT", "p1")).map(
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
      new MediaLinkService(repo, broken).forSubject(U, "PRODUCT", "p1"),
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
      U,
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
    const { view } = await service.create(U, input());
    await service.remove(U, view.id);
    assert.equal(repo.rows.length, 0);
    await assert.rejects(
      service.remove(U, view.id),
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

/** The people of the service kinds (os-mediatar-szerviz-foto; acrobot 68285): who gets which answer. */
const who = (
  permissions: (typeof PERMISSIONS)[keyof typeof PERMISSIONS][],
  over: Partial<AuthenticatedUser> = {},
): AuthenticatedUser =>
  ({
    id: "u2",
    email: "x@example.invalid",
    displayName: "X",
    role: "MANAGER",
    customerId: null,
    supplierId: null,
    permissions,
    ...over,
  }) as unknown as AuthenticatedUser;
const P = PERMISSIONS;
/** The service technician: the service rights, NOT the library. */
const TECH = who([P.SERVICE_VIEW, P.SERVICE_MANAGE]);
/** A partner with the service rights (the PARTNER_SERVICE role carries them) AND the library right. */
const PARTNER = who([P.SERVICE_VIEW, P.SERVICE_MANAGE, P.MEDIATAR_VIEW], {
  customerId: "c1",
});
const LIBRARY_VIEWER = who([P.MEDIATAR_VIEW]);
const PRODUCT_MANAGER = who([P.MEDIATAR_VIEW, P.PRODUCTS_MANAGE]);
const job = (over: Record<string, unknown> = {}) =>
  input({ subjectType: "SERVICE_JOB", subjectId: "j1", ...over });
const sheet = (over: Record<string, unknown> = {}) =>
  input({ subjectType: "WORKSHEET", subjectId: "w1", ...over });

describe("MediaLinkService: the service kinds (a ticket and a worksheet)", () => {
  it("links a library picture to a ticket and to a worksheet the OS has, with the ticket's number and the worksheet's number as labels", async () => {
    const { service, repo } = make();
    const a = await service.create(U, job());
    const b = await service.create(U, sheet());
    assert.deepEqual(
      [a.view.subjectLabel, b.view.subjectLabel],
      ["SZ-2026-0001", "MK-2026-0007"],
    );
    assert.deepEqual(
      repo.rows.map((r) => r.subjectType),
      ["SERVICE_JOB", "WORKSHEET"],
    );
    const list = await service.forSubject(U, "SERVICE_JOB", "j1");
    assert.deepEqual(
      list.map((v) => v.subjectLabel),
      ["SZ-2026-0001"],
    );
  });

  it("a ticket or a worksheet the OS does not have is 404 subject_not_found, and nothing is written", async () => {
    const { service, repo } = make();
    for (const bad of [
      job({ subjectId: "nincs" }),
      sheet({ subjectId: "nincs" }),
    ])
      await assert.rejects(
        service.create(U, bad),
        (e: NotFoundException) =>
          e instanceof NotFoundException &&
          (e.getResponse() as { code: string }).code === "subject_not_found",
      );
    assert.equal(repo.rows.length, 0);
  });

  it("creating needs the library right AND the service right: the technician (no mediatar.view), the partner and the library viewer are 403, and nothing is written", async () => {
    const { service, repo } = make();
    for (const who of [TECH, PARTNER, LIBRARY_VIEWER, PRODUCT_MANAGER])
      await assert.rejects(
        service.create(who, job()),
        (e: Error) => e instanceof ForbiddenException,
      );
    assert.equal(repo.rows.length, 0);
  });

  it("the technician reads the links of a ticket without the library right; the partner and the library viewer are 403 on the list", async () => {
    const { service } = make();
    await service.create(U, job());
    assert.equal(
      (await service.forSubject(TECH, "SERVICE_JOB", "j1")).length,
      1,
    );
    for (const who of [PARTNER, LIBRARY_VIEWER])
      await assert.rejects(
        service.forSubject(who, "SERVICE_JOB", "j1"),
        (e: Error) => e instanceof ForbiddenException,
      );
  });

  it("a person without the library right gets only what a card needs of the picture (name, kind, time): the place, the description, the size and the dimensions stay in the library; a library viewer gets everything (barracuda on #3283)", async () => {
    const { service } = make();
    await service.create(U, job());
    const [seen] = await service.forSubject(TECH, "SERVICE_JOB", "j1");
    const asset = seen!.asset!;
    assert.equal(asset.id, ASSET);
    assert.ok(asset.fileName.length > 0 && asset.takenAt.length > 0);
    assert.deepEqual(
      [
        asset.city,
        asset.country,
        asset.description,
        asset.fileSizeBytes,
        asset.width,
        asset.height,
      ],
      [null, null, null, null, null, null],
    );
    const [full] = await service.forSubject(U, "SERVICE_JOB", "j1");
    assert.ok(full!.asset!.description !== null && full!.asset!.city !== null);
  });

  it("the picture's own list in the library shows only the kinds the caller may read: a library viewer sees the product link and learns nothing of the ticket", async () => {
    const { service } = make();
    await service.create(U, input());
    await service.create(U, job());
    assert.deepEqual(
      (await service.forAsset(LIBRARY_VIEWER, ASSET)).map((v) => v.subjectType),
      ["PRODUCT"],
    );
    assert.deepEqual(
      (await service.forAsset(U, ASSET)).map((v) => v.subjectType).sort(),
      ["PRODUCT", "SERVICE_JOB"],
    );
  });

  it("detaching follows the kind: the technician detaches a service photo (no library right needed), a product manager cannot, the technician cannot detach a product link; all refusals are the SAME 404 as a link that is not there", async () => {
    const { service, repo } = make();
    const ticket = (await service.create(U, job())).view;
    const product = (await service.create(U, input())).view;
    const body = async (run: () => Promise<unknown>) =>
      run().then(
        () => null,
        (e: NotFoundException) =>
          e instanceof NotFoundException ? e.getResponse() : e,
      );
    const none = await body(() => service.remove(U, "nincs-ilyen-link"));
    assert.deepEqual(none, {
      message: "there is no such link",
      code: "not_found",
    });
    assert.deepEqual(
      await body(() => service.remove(PRODUCT_MANAGER, ticket.id)),
      none,
    );
    assert.deepEqual(
      await body(() => service.remove(PARTNER, ticket.id)),
      none,
    );
    assert.deepEqual(await body(() => service.remove(TECH, product.id)), none);
    assert.equal(repo.rows.length, 2);
    await service.remove(TECH, ticket.id);
    await service.remove(PRODUCT_MANAGER, product.id);
    assert.equal(repo.rows.length, 0);
  });
});

describe("MediaLinkService.thumbnail: the picture through a link", () => {
  it("the technician without the library right gets the small picture of a picture linked to HIS ticket", async () => {
    const { service } = make();
    const link = (await service.create(U, job())).view;
    const image = await service.thumbnail(TECH, link.id, "thumbnail");
    assert.equal(image.contentType, "image/svg+xml");
    assert.ok(image.bytes.length > 0);
  });

  it("the large preview is the library's: without mediatar.view it is 403, with it it is served", async () => {
    const { service } = make();
    const link = (await service.create(U, job())).view;
    await assert.rejects(
      service.thumbnail(TECH, link.id, "preview"),
      (e: Error) => e instanceof ForbiddenException,
    );
    assert.ok(
      (await service.thumbnail(U, link.id, "preview")).bytes.length > 0,
    );
  });

  it("THE NEGATIVE CASES (acrobot 68285): a partner with service.view, an internal person without mediatar.view on a PRODUCT link, and a link id that does not exist ALL answer the same 404 body: the answer does not say whether the link exists", async () => {
    const { service } = make();
    const ticket = (await service.create(U, job())).view;
    const product = (await service.create(U, input())).view;
    const body = (run: () => Promise<unknown>) =>
      run().then(
        () => "served",
        (e: Error) => (e instanceof NotFoundException ? e.getResponse() : e),
      );
    const unknown = await body(() =>
      service.thumbnail(U, "nincs-ilyen-link", "thumbnail"),
    );
    assert.deepEqual(unknown, {
      message: "there is no such link",
      code: "not_found",
    });
    // a partner with the service right (and the library right): the service kind is for our own staff only
    assert.deepEqual(
      await body(() => service.thumbnail(PARTNER, ticket.id, "thumbnail")),
      unknown,
    );
    // the same partner on a PRODUCT link: its picture is a library picture, internal only (os-mediatar-belsos-kapu)
    assert.deepEqual(
      await body(() => service.thumbnail(PARTNER, product.id, "thumbnail")),
      unknown,
    );
    // the technician has service.view but no mediatar.view: the PRODUCT link is the library's
    assert.deepEqual(
      await body(() => service.thumbnail(TECH, product.id, "thumbnail")),
      unknown,
    );
    // someone with neither right
    assert.deepEqual(
      await body(() => service.thumbnail(who([]), ticket.id, "thumbnail")),
      unknown,
    );
    // a library viewer on a SERVICE link
    assert.deepEqual(
      await body(() =>
        service.thumbnail(LIBRARY_VIEWER, ticket.id, "thumbnail"),
      ),
      unknown,
    );
  });

  it("a product link is read by whoever has the library right, a service link not by the library right alone", async () => {
    const { service } = make();
    const product = (await service.create(U, input())).view;
    assert.ok(
      (await service.thumbnail(LIBRARY_VIEWER, product.id, "thumbnail")).bytes
        .length > 0,
    );
  });

  it("a picture the library no longer has is 404 not_found for a reader (the link is there, the picture is not), and a library that cannot answer is 502", async () => {
    const { service, repo } = make();
    const link = (await service.create(U, job())).view;
    repo.rows.find((r) => r.id === link.id)!.assetId = GONE;
    await assert.rejects(
      service.thumbnail(TECH, link.id, "thumbnail"),
      (e: Error) => e instanceof NotFoundException,
    );
    const down = Object.assign(new ImmichStubClient(), {
      thumbnail: () => Promise.reject(new ImmichApiError("unreachable")),
    }) as ImmichClient;
    const m = make(down);
    const made = (await m.service.create(U, job())).view;
    await assert.rejects(
      m.service.thumbnail(TECH, made.id, "thumbnail"),
      (e: Error) => e instanceof BadGatewayException,
    );
  });
});
