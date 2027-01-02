import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InventoryCountDetail } from "@acropora/types";

import type { InventoryCountXlsx } from "./inventory-count-xlsx.js";
import type { InventoryCountRepository } from "./inventory-count.repository.js";
import { InventoryCountService } from "./inventory-count.service.js";

function baseDetail(
  overrides: Partial<InventoryCountDetail> = {},
): InventoryCountDetail {
  return {
    id: "count-1",
    countNumber: "LELTAR-1",
    status: "UPLOADED",
    warehouseId: "warehouse-1",
    warehouseName: "Fő raktár",
    startedByName: "Teszt Felhasználó",
    createdAt: "2026-07-21T10:00:00.000Z",
    uploadedAt: "2026-07-21T11:00:00.000Z",
    correctedAt: null,
    lines: [
      {
        id: "line-1",
        variantId: "variant-1",
        sku: "REEF-SALT-01",
        productName: "Reef Salt",
        expectedQty: "12",
        countedQty: "10",
        differenceQty: "-2",
        syncStatus: "PENDING",
        syncError: null,
      },
      {
        id: "line-2",
        variantId: "variant-2",
        sku: "PUMP-XL",
        productName: "Reef Pumpa XL",
        expectedQty: "3",
        countedQty: "3",
        differenceQty: "0",
        syncStatus: "PENDING",
        syncError: null,
      },
    ],
    ...overrides,
  };
}

function buildService(options: {
  detail: InventoryCountDetail;
  applyCorrection?: InventoryCountRepository["applyCorrection"];
  updateLineCount?: InventoryCountRepository["updateLineCount"];
  /** counts the full loads, so a test can say how many a call made */
  fullLoads?: { count: number };
}) {
  const repository = {
    findById: async () => {
      if (options.fullLoads) options.fullLoads.count += 1;
      return options.detail;
    },
    // the light read, from the same detail the full load gives
    lineState: async (_id: string, lineId: string) => {
      const line = options.detail.lines.find((row) => row.id === lineId);
      return {
        status: options.detail.status,
        line: line ? { variantId: line.variantId, sku: line.sku } : null,
      };
    },
    applyCorrection:
      options.applyCorrection ??
      (async () => ({
        detail: options.detail,
        movementNumber: "KORR-1",
        successCount: options.detail.lines.length,
        failedCount: 0,
      })),
    updateLineCount: options.updateLineCount ?? (async () => options.detail),
  } as unknown as InventoryCountRepository;
  const xlsx = {} as InventoryCountXlsx;
  // No UnasApiClient/UnasAuthService dependency anymore - the service can no
  // longer reach UNAS synchronously at all (that's the point: the
  // constructor literally has no way to). See InventoryCountService's own
  // constructor signature.
  return new InventoryCountService(repository, xlsx);
}

describe("InventoryCountService.applyCorrection", () => {
  /*
    FELTÖLTÉS NÉLKÜL, A FELÜLETEN SZÁMOLVA (os-leltar-s1): a lezárás őre az, hogy minden tétel meg legyen számolva, nem az, hogy volt-e
    feltöltés. MI PIROSÍT: a végigszámolt piszkozat nem zárható le, vagy a hiányos piszkozat lezárható.
  */
  it("closes a draft counted line by line in the UI, with no sheet uploaded", async () => {
    let called = false;
    const service = buildService({
      detail: baseDetail({ status: "DRAFT", uploadedAt: null }),
      applyCorrection: async () => {
        called = true;
        return {
          detail: baseDetail({ status: "CORRECTED" }),
          movementNumber: "KORR-1",
          successCount: 2,
          failedCount: 0,
        };
      },
    });
    await service.applyCorrection("count-1", "user-1");
    assert.equal(called, true);
  });

  it("refuses a draft with an uncounted line", async () => {
    const detail = baseDetail({ status: "DRAFT", uploadedAt: null });
    detail.lines[0]!.countedQty = null;
    detail.lines[0]!.differenceQty = null;
    const service = buildService({ detail });
    await assert.rejects(() => service.applyCorrection("count-1", "user-1"));
  });

  it("refuses to apply a count that was already corrected", async () => {
    const service = buildService({
      detail: baseDetail({ status: "CORRECTED" }),
    });
    await assert.rejects(() => service.applyCorrection("count-1", "user-1"));
  });

  it("refuses to apply while any line is still uncounted", async () => {
    const detail = baseDetail();
    detail.lines[0]!.countedQty = null;
    detail.lines[0]!.differenceQty = null;
    const service = buildService({ detail });
    await assert.rejects(() => service.applyCorrection("count-1", "user-1"));
  });

  it("delegates directly to the repository once the guard checks pass, with no UNAS push in between", async () => {
    let capturedArgs: [string, string, number | undefined] | undefined;
    const detail = baseDetail();
    const service = buildService({
      detail,
      applyCorrection: async (id, actorUserId, confirmedZeroedLines) => {
        capturedArgs = [id, actorUserId, confirmedZeroedLines];
        return {
          detail,
          movementNumber: "KORR-1",
          successCount: 2,
          failedCount: 0,
        };
      },
    });

    const result = await service.applyCorrection("count-1", "user-1", 12);

    assert.deepEqual(capturedArgs, ["count-1", "user-1", 12]);
    assert.equal(result.movementNumber, "KORR-1");
    assert.equal(result.successCount, 2);
    assert.equal(result.failedCount, 0);
  });

  it("propagates a repository-level conflict (e.g. a detected concurrent double-apply) instead of swallowing it", async () => {
    const service = buildService({
      detail: baseDetail(),
      applyCorrection: async () => {
        throw new Error(
          "A leltár korrekciója közben egy másik feldolgozás már lekönyvelte ezt a leltárt.",
        );
      },
    });

    await assert.rejects(
      () => service.applyCorrection("count-1", "user-1"),
      /már lekönyvelte/,
    );
  });
});

describe("InventoryCountService.updateLineCount", () => {
  it("refuses to edit a line once the count has been corrected", async () => {
    const service = buildService({
      detail: baseDetail({ status: "CORRECTED" }),
    });
    await assert.rejects(() =>
      service.updateLineCount("count-1", "line-1", 5, "user-1"),
    );
  });

  it("throws when the line does not belong to the count", async () => {
    const service = buildService({ detail: baseDetail() });
    await assert.rejects(() =>
      service.updateLineCount("count-1", "line-missing", 5, "user-1"),
    );
  });

  it("rejects a negative counted quantity", async () => {
    const service = buildService({ detail: baseDetail() });
    await assert.rejects(() =>
      service.updateLineCount("count-1", "line-1", -1, "user-1"),
    );
  });

  it("refuses a barcode scanned into the count, with a sentence, and writes nothing", async () => {
    let written = false;
    const service = buildService({
      detail: baseDetail(),
      updateLineCount: async () => {
        written = true;
        return baseDetail();
      },
    });
    await assert.rejects(
      () =>
        service.updateLineCount("count-1", "line-1", 2900202701027, "user-1"),
      (error: Error & { status?: number }) => {
        assert.equal(error.status, 400);
        assert.match(
          error.message,
          /^A\(z\) 2900202701027 nem lehet darabszám/,
        );
        return true;
      },
    );
    assert.equal(written, false);
    await service.updateLineCount("count-1", "line-1", 99_999, "user-1");
    assert.equal(written, true);
  });

  it("persists the new counted quantity for the matching line", async () => {
    let captured: [string, string, string, string] | undefined;
    const service = buildService({
      detail: baseDetail(),
      updateLineCount: async (id, lineId, countedQty, actorUserId) => {
        captured = [id, lineId, countedQty, actorUserId];
        return baseDetail();
      },
    });

    await service.updateLineCount("count-1", "line-1", 14, "user-7");

    // the user is the line's counter (stock-take review point 7)
    assert.deepEqual(captured, ["count-1", "line-1", "14", "user-7"]);
  });

  it("loads the whole count once per save, not twice (stock-take review point 11)", async () => {
    const fullLoads = { count: 0 };
    const service = buildService({ detail: baseDetail(), fullLoads });
    await service.updateLineCount("count-1", "line-1", 14, "user-7");
    // the answer is the repository's own reload; the checks use the light read
    assert.equal(fullLoads.count, 0);
  });
});

/*
  EGYSZERRE EGY NYITOTT LELTÁR (leltár-átnézés 18. pont). MI PIROSÍT: egy lezáratlan leltár mellett új indul; a hiba nem nevezi meg
  a nyitottat; nyitott leltár nélkül nem indul új.
*/
describe("InventoryCountService.createCount", () => {
  const withOpen = (open: string | null, created: string[]) =>
    new InventoryCountService(
      {
        openCountNumber: async () => open,
        create: async (userId: string) => {
          created.push(userId);
          return { id: "count-new" };
        },
      } as unknown as InventoryCountRepository,
      {} as InventoryCountXlsx,
    );

  it("refuses a new count while one is open, naming it", async () => {
    const created: string[] = [];
    await assert.rejects(
      () => withOpen("LELTAR-0042", created).createCount("user-1"),
      (error: Error) =>
        error.constructor.name === "ConflictException" &&
        error.message.includes("LELTAR-0042"),
    );
    assert.deepEqual(created, []);
  });

  it("starts one when none is open", async () => {
    const created: string[] = [];
    await withOpen(null, created).createCount("user-1");
    assert.deepEqual(created, ["user-1"]);
  });
});
