import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { AttendanceSelfController } from "./attendance-self.controller.js";

/*
  WHAT TURNS THIS RED. A route taking the employee from the path or the body instead of the signed-in user (anyone could
  mark someone else's leave); a right demanded on the employee's own sheet (an ordinary colleague has none); a new route here
  without a decision.
*/
describe("AttendanceSelfController", () => {
  const prototype = AttendanceSelfController.prototype as unknown as Record<
    string,
    object
  >;

  it("asks no right, and has exactly these routes", () => {
    const handlers = Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== "constructor")
      .sort();
    assert.deepEqual(handlers, [
      "clearDay",
      "clearDayNote",
      "days",
      "markDay",
      "saveDayNote",
      "sheet",
    ]);
    for (const name of handlers)
      assert.equal(
        Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, prototype[name]!),
        undefined,
        name,
      );
  });

  it("acts on the signed-in user only", async () => {
    const seen: unknown[][] = [];
    const record =
      (name: string) =>
      async (...args: unknown[]) =>
        void seen.push([name, ...args.filter((a) => !(a instanceof Date))]);
    const controller = new AttendanceSelfController({
      sheet: record("sheet"),
      days: record("days"),
      saveOwnDay: record("saveOwnDay"),
      clearOwnDay: record("clearOwnDay"),
      saveOwnDayNote: record("saveOwnDayNote"),
      clearOwnDayNote: record("clearOwnDayNote"),
    } as never);
    const me = { id: "u-7" } as never;
    const day = { kind: "WORKED" as const, start: "08:00", end: "12:00" };
    await controller.sheet({ month: "2026-11" }, me);
    await controller.days({ from: "2026-11-01", to: "2026-11-30" }, me);
    await controller.markDay("2026-11-20", day, me);
    await controller.clearDay("2026-11-20", me);
    await controller.saveDayNote("2026-11-20", { note: "Biodom" }, me);
    await controller.clearDayNote("2026-11-20", me);
    assert.deepEqual(seen, [
      ["sheet", "u-7", "2026-11"],
      ["days", "u-7", "2026-11-01", "2026-11-30"],
      ["saveOwnDay", "u-7", "2026-11-20", day],
      ["clearOwnDay", "u-7", "2026-11-20"],
      ["saveOwnDayNote", "u-7", "2026-11-20", "Biodom"],
      ["clearOwnDayNote", "u-7", "2026-11-20"],
    ]);
  });
});
