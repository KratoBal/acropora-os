import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { StoreCategoryImportReport } from "../../integrations/medusa/medusa-store-category-import.service.js";
import { StoreCategoryAdminError } from "./store-category-admin.repository.js";
import type { StoreCategoryAdminRepository } from "./store-category-admin.repository.js";
import { StoreCategoryAdminService } from "./store-category-admin.service.js";
import { StoreCategoryProjectionTrigger } from "./store-category-projection.js";
import { describeStoreCategoryRun } from "./store-category-projector.js";

/*
  THE STORE TREE TO THE SHOP ON SAVE (card adf9ee85, slice 3b). What turns this red: a run where the flag is not exactly "true"; two
  runs at once; a request during a run lost, or one run per request; a failed run thrown at the save, or stopping the next one; a
  save, create or reorder that does not ask for a run, a delete or a refused write that does.
*/
const ON = { MEDUSA_PROJECT_STORE_CATEGORIES: "true" };

/** A projector that holds each run until released, and counts the runs and the most at once. */
function heldProjector() {
  let runs = 0;
  let going = 0;
  let mostAtOnce = 0;
  const waiting: (() => void)[] = [];
  const project = async () => {
    runs += 1;
    going += 1;
    mostAtOnce = Math.max(mostAtOnce, going);
    await new Promise<void>((resolve) => waiting.push(resolve));
    going -= 1;
    return `run ${runs}`;
  };
  return {
    project,
    releaseOne: () => waiting.shift()?.(),
    stats: () => ({ runs, mostAtOnce }),
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("the projection on save", () => {
  it("is off unless the flag is exactly true", async () => {
    let runs = 0;
    for (const env of [
      {},
      { MEDUSA_PROJECT_STORE_CATEGORIES: "false" },
      { MEDUSA_PROJECT_STORE_CATEGORIES: "1" },
      { MEDUSA_PROJECT_STORE_CATEGORIES: "TRUE" },
    ]) {
      const trigger = new StoreCategoryProjectionTrigger(async () => {
        runs += 1;
        return "";
      }, env);
      assert.equal(trigger.request(), "off");
      await trigger.idle();
    }
    assert.equal(runs, 0);
  });

  it("requests during a run make exactly one more run, never two at once", async () => {
    const held = heldProjector();
    const trigger = new StoreCategoryProjectionTrigger(held.project, ON);

    assert.equal(trigger.request(), "queued");
    await tick();
    trigger.request();
    trigger.request();
    trigger.request();
    held.releaseOne();
    await tick();
    held.releaseOne();
    await trigger.idle();

    assert.deepEqual(held.stats(), { runs: 2, mostAtOnce: 1 });
  });

  it("a failed run is not thrown at the caller, and the next request runs again", async () => {
    let runs = 0;
    const trigger = new StoreCategoryProjectionTrigger(async () => {
      runs += 1;
      if (runs === 1) throw new Error("a bolt nem elérhető");
      return "ok";
    }, ON);

    trigger.request();
    await trigger.idle();
    trigger.request();
    await trigger.idle();

    assert.equal(runs, 2);
  });
});

describe("the manager's writes ask for the projection", () => {
  const detail = { id: "c1" };
  function service(fail = false) {
    const asked: string[] = [];
    const repository = {
      create: async () => {
        if (fail) throw new StoreCategoryAdminError("SLUG_TAKEN");
        return detail;
      },
      update: async () => detail,
      reorder: async () => undefined,
      remove: async () => undefined,
    } as unknown as StoreCategoryAdminRepository;
    const trigger = {
      request: () => {
        asked.push("run");
        return "queued" as const;
      },
    } as unknown as StoreCategoryProjectionTrigger;
    return { svc: new StoreCategoryAdminService(repository, trigger), asked };
  }

  it("after a create, a save and a reorder; not after a delete", async () => {
    const { svc, asked } = service();
    await svc.create({ name: "Szivattyúk" });
    assert.equal(asked.length, 1);
    await svc.update("c1", { name: "Pumpák", expectedUpdatedAt: "x" }, "u");
    assert.equal(asked.length, 2);
    await svc.reorder(null, ["c1"]);
    assert.equal(asked.length, 3);
    await svc.remove("c1");
    assert.equal(asked.length, 3);
  });

  it("not after a refused write", async () => {
    const { svc, asked } = service(true);
    await assert.rejects(svc.create({ name: "Szivattyúk" }));
    assert.deepEqual(asked, []);
  });
});

describe("the run's log line", () => {
  it("names what was written, what waits for a person, and the cache", () => {
    const report = {
      created: 1,
      relinked: 1,
      linkedOnly: 0,
      adopted: 5,
      updates: [{}, {}, {}],
      reranked: 4,
      unchanged: 210,
      conflicts: ["a"],
      handleTaken: [],
      blockedByConflict: ["b"],
      outOfOrderAfter: 1,
      switchedOffOrphans: ["c"],
      revalidate: "ok",
    } as unknown as StoreCategoryImportReport;

    assert.equal(
      describeStoreCategoryRun(report),
      "Kategóriafa a webshopba: létrehozva 2, leképezve 0, átvéve 5, frissítve 3, sorrend-írás 4, változatlan 210; emberre vár 4; gyorsítótár: ok",
    );
  });
});
