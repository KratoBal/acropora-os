import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BrandPagesReport } from "../integrations/medusa/medusa-brand-pages.js";
import type { RedirectProjectionOutcome } from "../integrations/medusa/medusa-redirect-projection.js";
import { brandEventConcernsProducts } from "./brand-events.js";
import { BrandShopPages } from "./brand-shop-pages.js";

const NONE: BrandPagesReport = {
  waiting: 0,
  written: 0,
  unchanged: 0,
  failed: 0,
  reason: null,
};
const SENT = {
  status: "unchanged",
  count: 1,
  hash: "x",
  retargeted: { brand: 0, gone: 0, moved: 0 },
} satisfies RedirectProjectionOutcome;
const noRedirects = async () => assert.fail("no address moved");

/*
  THE RUN A SAVE STARTS, AND THE EVENTS THAT SEND THE PRODUCTS AGAIN (card 5f75af52). What turns this red: a run where the projection round is off; a failed run
  thrown at the save, or stopping the next one; a text edit that sends every product of the brand, or a rename, a moved address, an archiving that does not.
*/
describe("the run a saved brand starts", () => {
  it("goes only where the projection round is on", async () => {
    for (const [value, expected] of [
      ["true", 1],
      ["false", 0],
      ["1", 0],
      [undefined, 0],
    ] as const) {
      let runs = 0;
      const pages = new BrandShopPages({
        environment: { MEDUSA_PROJECTION_SCHEDULE_ENABLED: value },
        carry: async () => {
          runs += 1;
          return NONE;
        },
        redirects: noRedirects,
      });
      pages.carry();
      await pages.idle();
      assert.equal(runs, expected, String(value));
    }
  });

  it("a failed run does not reach the save, and the next save runs again", async () => {
    let runs = 0;
    const pages = new BrandShopPages({
      environment: { MEDUSA_PROJECTION_SCHEDULE_ENABLED: "true" },
      carry: async () => {
        runs += 1;
        throw new Error("down");
      },
      redirects: noRedirects,
    });
    pages.carry();
    await pages.idle();
    pages.carry();
    await pages.idle();
    assert.equal(runs, 2);
  });

  it("a moved address sends the redirects after the page, once, and not when the page did not get out", async () => {
    const order: string[] = [];
    const world = (over: object = {}, failed = 0) =>
      new BrandShopPages({
        environment: {
          MEDUSA_PROJECTION_SCHEDULE_ENABLED: "true",
          MEDUSA_PROJECT_REDIRECTS: "true",
          ...over,
        },
        carry: async () => {
          order.push("page");
          return { ...NONE, waiting: 1, failed };
        },
        redirects: async () => {
          order.push("redirects");
          return SENT;
        },
      });
    const after = async (pages: BrandShopPages, moved: boolean) => {
      pages.carry(moved);
      await pages.idle();
      return order.splice(0);
    };
    const pages = world();
    assert.deepEqual(await after(pages, false), ["page"]);
    assert.deepEqual(await after(pages, true), ["page", "redirects"]);
    assert.deepEqual(await after(pages, false), ["page"]);
    assert.deepEqual(await after(world({}, 1), true), ["page"]);
    assert.deepEqual(
      await after(world({ MEDUSA_PROJECT_REDIRECTS: "false" }), true),
      ["page"],
    );

    // the move of the first save is not lost by a second save made while the run goes
    const busy = world();
    busy.carry();
    busy.carry(true);
    busy.carry(false);
    await busy.idle();
    assert.deepEqual(order.splice(0), ["page", "page", "redirects"]);
  });
});

describe("which brand events concern the products", () => {
  const updated = (payload: unknown) =>
    brandEventConcernsProducts({ eventType: "brand.updated", payload });
  const same = {
    previousName: "Oase",
    name: "Oase",
    previousSlug: "oase",
    slug: "oase",
  };

  it("a text edit does not, a new name or address does", () => {
    assert.equal(updated(same), false);
    assert.equal(updated({ ...same, name: "Oase GmbH" }), true);
    assert.equal(updated({ ...same, slug: "oase-gmbh" }), true);
  });

  it("an event from before the address was written is judged by the name", () => {
    assert.equal(updated({ previousName: "Oase", name: "Oase" }), false);
    assert.equal(updated({ previousName: "Oase", name: "OASE" }), true);
  });

  it("archiving, restoring and a paired collection always do", () => {
    for (const eventType of [
      "brand.archived",
      "brand.restored",
      "brand.collection-paired",
    ])
      assert.equal(
        brandEventConcernsProducts({ eventType, payload: {} }),
        true,
      );
  });
});
