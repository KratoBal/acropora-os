import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException } from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import {
  ConclusionArticleDraftService,
  type ConclusionArticleDraftStore,
} from "./conclusion-article-draft.service.js";

/*
  A VÁZLAT KIMENETÉNEK VÁLASZTÁSA (kártya 77f91576, R4). MI PIROSÍT: ha egy ismeretlen `format` a tárolóig jut (egy nem cikk és
  nem forgatókönyv csatornájú tétel kapna cikktörzset); ha a hiányzó `format` nem cikket ad (a R2 gombja mást hozna létre).
*/
const USER = { id: "u-1" } as AuthenticatedUser;

function setup() {
  const calls: unknown[][] = [];
  const store: ConclusionArticleDraftStore = {
    create: async (...args) => {
      calls.push(args);
      return { contentId: "c-1", title: "t", citations: 1 };
    },
  };
  return { service: new ConclusionArticleDraftService(store), calls };
}

describe("ConclusionArticleDraftService.create", () => {
  it("a missing format is an article; a video script is passed on", async () => {
    const { service, calls } = setup();
    await service.create("k-1", USER);
    await service.create("k-1", USER, "VIDEO_SCRIPT");
    assert.deepEqual(calls, [
      ["k-1", "u-1", "ARTICLE"],
      ["k-1", "u-1", "VIDEO_SCRIPT"],
    ]);
  });

  it("an unknown format is a 400 before the store", async () => {
    const { service, calls } = setup();
    for (const format of ["FACEBOOK_POST", "", 3])
      await assert.rejects(
        service.create("k-1", USER, format),
        BadRequestException,
        String(format),
      );
    assert.equal(calls.length, 0);
  });
});
