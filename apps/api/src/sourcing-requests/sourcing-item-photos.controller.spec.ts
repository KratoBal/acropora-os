import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import type { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import { SourcingItemPhotosController } from "./sourcing-item-photos.controller.js";
import type { SourcingRequestsRepository } from "./sourcing-requests.repository.js";
import { SourcingRequestsService } from "./sourcing-requests.service.js";

/**
 * THE ITEM'S DOOR COMES BEFORE THE STORE (beszerzes-kep). Every route asks the sourcing service first: an internal caller and an item of
 * THIS request. A partner-bound account is refused as on every sourcing route; an item of another request, or an unknown one, is 404; in
 * none of those cases is the store asked, so a photo id from another item cannot even be tried. A PDF is refused before any of the batch
 * is stored, and the list is one store read for all the request's items, each photo saying whose it is.
 */
const internal = { id: "u1" } as AuthenticatedUser;
const customerBound = { id: "u2", customerId: "c1" } as AuthenticatedUser;

const jpeg = {
  originalname: "korall.jpg",
  mimetype: "image/jpeg",
  buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]),
} as Express.Multer.File;
const pdf = {
  originalname: "arlista.pdf",
  mimetype: "application/pdf",
  buffer: Buffer.from("%PDF-1.4\n"),
} as Express.Multer.File;

/** The request "r1" has the items "i1" and "i2"; anything else is not one of its items. */
function setup() {
  const calls: string[] = [];
  const repository = {
    item: async (id: string, itemId: string) =>
      id === "r1" && (itemId === "i1" || itemId === "i2")
        ? {
            status: "NEW",
            quotedPrice: null,
            description: "x",
            species: null,
          }
        : null,
    itemIds: async (id: string) => (id === "r1" ? ["i1", "i2"] : null),
  } as unknown as SourcingRequestsRepository;
  const store = new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        async (...args: unknown[]) => {
          calls.push(`store.${method}:${JSON.stringify(args.slice(0, 2))}`);
          if (method === "bytes")
            return {
              bytes: Buffer.from("x"),
              contentType: "image/jpeg",
              fileName: "a.jpg",
            };
          if (method === "listMany")
            return [
              { id: "d1", ownerId: "i2", fileName: "a.jpg" },
              { id: "d2", ownerId: "i1", fileName: "b.jpg" },
            ];
          return {};
        },
    },
  ) as unknown as OwnedDocumentsService;
  return {
    controller: new SourcingItemPhotosController(
      new SourcingRequestsService(repository),
      store,
    ),
    calls,
  };
}

const ITEM = (itemId: string) =>
  JSON.stringify({ ownerType: "SOURCING_REQUEST_ITEM", ownerId: itemId });

describe("a megkeresés tételének képei", () => {
  it("a belső hívó a tétel kapuján megy át, és a tár a tétel gazdájával kérdeződik", async () => {
    const { controller, calls } = setup();
    await controller.upload("r1", "i2", {}, [jpeg], internal);
    await controller.download("r1", "i2", "d1", internal, "thumbnail");
    await controller.remove("r1", "i2", "d1", internal);
    assert.deepEqual(calls, [
      `store.upload:[${ITEM("i2")},"PHOTO"]`,
      `store.bytes:[${ITEM("i2")},"d1"]`,
      `store.unlink:[${ITEM("i2")},"d1"]`,
    ]);
  });

  it("a lista egyetlen tár-olvasás a kérés összes tételére, és minden kép megmondja, melyik tételé", async () => {
    const { controller, calls } = setup();
    const answer = await controller.list("r1", internal);
    assert.deepEqual(calls, [
      `store.listMany:["SOURCING_REQUEST_ITEM",["i1","i2"]]`,
    ]);
    assert.deepEqual(
      answer.items.map((photo) => [photo.id, photo.itemId]),
      [
        ["d1", "i2"],
        ["d2", "i1"],
      ],
    );
    assert.equal("ownerId" in answer.items[0]!, false);
  });

  it("másik kérés tétele vagy ismeretlen tétel: 404, és a tár nem kérdeződik", async () => {
    const { controller, calls } = setup();
    const routes = [
      () => controller.list("r2", internal),
      () => controller.upload("r2", "i1", {}, [jpeg], internal),
      () => controller.upload("r1", "i9", {}, [jpeg], internal),
      () => controller.download("r2", "i1", "d1", internal),
      () => controller.remove("r1", "i9", "d1", internal),
    ];
    for (const route of routes)
      await assert.rejects(route(), NotFoundException);
    assert.deepEqual(calls, []);
  });

  it("a partnerhez kötött fiók minden útvonalon elutasítást kap, a tár nem kérdeződik", async () => {
    const { controller, calls } = setup();
    const routes = [
      () => controller.list("r1", customerBound),
      () => controller.upload("r1", "i1", {}, [jpeg], customerBound),
      () => controller.download("r1", "i1", "d1", customerBound),
      () => controller.remove("r1", "i1", "d1", customerBound),
    ];
    for (const route of routes)
      await assert.rejects(route(), ForbiddenException);
    assert.deepEqual(calls, []);
  });

  it("PDF nem csatolható: a köteg egyetlen darabja sem kerül a tárba", async () => {
    const { controller, calls } = setup();
    await assert.rejects(
      controller.upload("r1", "i1", {}, [jpeg, pdf], internal),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /arlista\.pdf/.test(error.message),
    );
    await assert.rejects(
      controller.upload("r1", "i1", {}, [], internal),
      BadRequestException,
    );
    assert.deepEqual(calls, []);
  });
});
