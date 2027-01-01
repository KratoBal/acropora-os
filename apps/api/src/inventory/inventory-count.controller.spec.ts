import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ValidationPipe } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { ApplyInventoryCountDto } from "./dto/apply-inventory-count.dto.js";
import { UpdateInventoryCountLineDto } from "./dto/update-inventory-count-line.dto.js";
import { InventoryCountController } from "./inventory-count.controller.js";
import type { InventoryCountService } from "./inventory-count.service.js";

function permissionsFor(method: (...args: never[]) => unknown) {
  return Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method);
}

describe("InventoryCountController permissions", () => {
  it("requires inventory.view to list and read counts", () => {
    assert.deepEqual(permissionsFor(InventoryCountController.prototype.list), [
      PERMISSIONS.INVENTORY_VIEW,
    ]);
    assert.deepEqual(
      permissionsFor(InventoryCountController.prototype.detail),
      [PERMISSIONS.INVENTORY_VIEW],
    );
    assert.deepEqual(
      permissionsFor(InventoryCountController.prototype.downloadTemplate),
      [PERMISSIONS.INVENTORY_VIEW],
    );
    assert.deepEqual(
      permissionsFor(InventoryCountController.prototype.closePreview),
      [PERMISSIONS.INVENTORY_VIEW],
    );
  });

  it("requires inventory.manage to start, upload and apply counts", () => {
    assert.deepEqual(
      permissionsFor(InventoryCountController.prototype.create),
      [PERMISSIONS.INVENTORY_MANAGE],
    );
    assert.deepEqual(
      permissionsFor(InventoryCountController.prototype.upload),
      [PERMISSIONS.INVENTORY_MANAGE],
    );
    assert.deepEqual(
      permissionsFor(InventoryCountController.prototype.updateLine),
      [PERMISSIONS.INVENTORY_MANAGE],
    );
    assert.deepEqual(permissionsFor(InventoryCountController.prototype.apply), [
      PERMISSIONS.INVENTORY_MANAGE,
    ]);
  });
});

describe("InventoryCountController delegation", () => {
  it("passes the current user's id when starting a new count", async () => {
    let capturedUserId: string | undefined;
    const controller = new InventoryCountController({
      createCount: async (userId: string) => {
        capturedUserId = userId;
        return { id: "count-1" };
      },
    } as unknown as InventoryCountService);

    await controller.create({ id: "user-42" } as never);

    assert.equal(capturedUserId, "user-42");
  });

  it("passes the uploaded file's buffer and the uploader to the service", async () => {
    let captured: [Buffer, string] | undefined;
    const controller = new InventoryCountController({
      uploadCounts: async (_id: string, buffer: Buffer, userId: string) => {
        captured = [buffer, userId];
        return { detail: {}, unmatchedRows: [] };
      },
    } as unknown as InventoryCountService);

    const file = { buffer: Buffer.from("test") } as Express.Multer.File;
    // the uploader becomes the barcode's verifiedBy (os-leltar-s4)
    await controller.upload("count-1", { id: "user-7" } as never, file);

    assert.equal(captured?.[0].toString(), "test");
    assert.equal(captured?.[1], "user-7");
  });

  it("passes id, lineId, the code and the user when a barcode is added on a line", async () => {
    let captured: unknown[] | undefined;
    const controller = new InventoryCountController({
      addLineBarcode: async (...args: unknown[]) => {
        captured = args;
        return {};
      },
    } as unknown as InventoryCountService);

    await controller.addLineBarcode(
      "count-1",
      "line-1",
      { code: "5998200310010" },
      { id: "user-7" } as never,
    );

    assert.deepEqual(captured, [
      "count-1",
      "line-1",
      "5998200310010",
      "user-7",
    ]);
  });

  it("passes id, lineId, counted quantity and the user when editing a single line", async () => {
    let captured: unknown[] | undefined;
    const controller = new InventoryCountController({
      updateLineCount: async (...args: unknown[]) => {
        captured = args;
        return {};
      },
    } as unknown as InventoryCountService);

    await controller.updateLine(
      "count-1",
      "line-1",
      { countedQty: 9, seenCountedQty: null, repeat: true },
      { id: "user-7" } as never,
    );

    assert.deepEqual(captured, [
      "count-1",
      "line-1",
      9,
      "user-7",
      { seenCountedQty: null, repeat: true },
    ]);
  });

  // null says "the page saw no number", a missing field "the page is an old one": turned into each other the wrong write goes through
  it("keeps the difference between a line seen empty and a page that does not say", async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const body = (value: unknown) =>
      pipe.transform(value, {
        type: "body",
        metatype: UpdateInventoryCountLineDto,
      }) as Promise<UpdateInventoryCountLineDto>;
    const empty = await body({ countedQty: 5, seenCountedQty: null });
    assert.equal(empty.seenCountedQty, null);
    assert.equal((await body({ countedQty: 5 })).seenCountedQty, undefined);
    assert.equal(
      (await body({ countedQty: 5, seenCountedQty: 0 })).seenCountedQty,
      0,
    );
    await assert.rejects(body({ countedQty: 5, seenCountedQty: "5" }));
    await assert.rejects(body({ countedQty: 5, repeat: "igen" }));
  });

  // ffe35453: the confirmed number reaches the close; a page loaded before the field existed sends no body, which confirms nothing
  it("passes the confirmed number of zeroed lines at the close, none when the body is missing", async () => {
    const captured: unknown[][] = [];
    const controller = new InventoryCountController({
      applyCorrection: async (...args: unknown[]) => {
        captured.push(args);
        return {};
      },
    } as unknown as InventoryCountService);
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const body = (value: unknown) =>
      pipe.transform(value, {
        type: "body",
        metatype: ApplyInventoryCountDto,
      }) as Promise<ApplyInventoryCountDto>;
    const user = { id: "user-7" } as never;

    await controller.apply(
      "count-1",
      await body({ confirmedZeroedLines: 12 }),
      user,
    );
    await controller.apply("count-1", await body(undefined), user);
    await controller.apply(
      "count-1",
      await body({
        confirmedSuspicious: ["line-1:500"],
        confirmedMoved: ["line-2:9:1"],
      }),
      user,
    );
    assert.deepEqual(captured, [
      ["count-1", "user-7", 12, [], []],
      ["count-1", "user-7", 0, [], []],
      ["count-1", "user-7", 0, ["line-1:500"], ["line-2:9:1"]],
    ]);
    await assert.rejects(body({ confirmedSuspicious: "line-1:500" }));
    await assert.rejects(body({ confirmedSuspicious: [5] }));
    await assert.rejects(body({ confirmedMoved: "line-2:9:1" }));
    await assert.rejects(body({ confirmedZeroedLines: "sok" }));
    await assert.rejects(body({ confirmedZeroedLines: -1 }));
  });
});
