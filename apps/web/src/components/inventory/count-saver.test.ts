import {
  INVENTORY_COUNT_LINE_CHANGED,
  type InventoryCountDetail,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { CountSaver, type CountSave } from "./count-saver";

/*
  ONE SAVE OF A LINE AT A TIME (barracuda, #3875). WHAT TURNS IT RED: two saves of a line are in the air together; the last typed number
  is not the one that ends up written; a number goes out by itself after the one before it failed.
*/
type Answer = { resolve: () => void; reject: (cause: unknown) => void };
let calls: CountSave[];
let answers: Answer[];
let standing: { value: number; own: boolean };
const hooks = {
  send: vi.fn(),
  reload: vi.fn(),
  isOwn: vi.fn(() => standing.own),
  onSaved: vi.fn(),
  onFailed: vi.fn(),
  onConflict: vi.fn(),
  onBusy: vi.fn(),
};
const detail = () =>
  ({
    lines: [{ id: "a", countedQty: String(standing.value) }],
  }) as unknown as InventoryCountDetail;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const changed = new ApiError("x", 409, INVENTORY_COUNT_LINE_CHANGED);

beforeEach(() => {
  calls = [];
  answers = [];
  standing = { value: 7, own: false };
  for (const hook of Object.values(hooks)) hook.mockClear();
  hooks.send.mockImplementation((save: CountSave) => {
    calls.push(save);
    return new Promise((resolve, reject) =>
      answers.push({ resolve: () => resolve(detail()), reject }),
    );
  });
  hooks.reload.mockImplementation(async () => detail());
});

const saver = () => new CountSaver(() => hooks);

describe("the saves of a count", () => {
  it("the next number of a line waits for the answer, then goes over what the one before it wrote", async () => {
    const line = saver();
    line.save({ lineId: "a", value: 5, seen: null });
    line.save({ lineId: "a", value: 6, seen: null });
    line.save({ lineId: "a", value: 8, seen: null });
    line.save({ lineId: "b", value: 1, seen: null });
    expect(calls.map((row) => [row.lineId, row.value])).toEqual([
      ["a", 5],
      ["b", 1],
    ]);
    expect(line.pending("a")).toBe(8);
    answers[0]!.resolve();
    await settle();
    expect(calls.at(-1)).toEqual({ lineId: "a", value: 8, seen: 5 });
    answers[2]!.resolve();
    await settle();
    expect(line.pending("a")).toBeUndefined();
    expect(hooks.onBusy).toHaveBeenLastCalledWith(["b"]);
  });

  it("back to the number on its way sends nothing more, in either order", async () => {
    const line = saver();
    line.save({ lineId: "a", value: 6, seen: 5 });
    line.save({ lineId: "a", value: 5, seen: 5 });
    answers[0]!.resolve();
    await settle();
    expect(calls.map((row) => row.value)).toEqual([6, 5]);
    answers[1]!.resolve();
    await settle();
    line.save({ lineId: "a", value: 6, seen: 5 });
    line.save({ lineId: "a", value: 9, seen: 5 });
    line.save({ lineId: "a", value: 6, seen: 5 });
    answers[2]!.resolve();
    await settle();
    expect(calls).toHaveLength(3);
  });

  it("after a failure the waiting number does not go out: the last typed one is named, over what was seen", async () => {
    const line = saver();
    line.save({ lineId: "a", value: 5, seen: null });
    line.save({ lineId: "a", value: 6, seen: null });
    answers[0]!.reject(new ApiError("Nincs hálózat.", 0));
    await settle();
    expect(calls).toHaveLength(1);
    expect(hooks.onFailed).toHaveBeenCalledWith(
      { lineId: "a", value: 6, seen: null, decidedOver: 5 },
      expect.any(ApiError),
    );
    expect(hooks.reload).not.toHaveBeenCalled();
  });

  it("somebody's number on the line is a question about the last typed one", async () => {
    const line = saver();
    line.save({ lineId: "a", value: 5, seen: null });
    line.save({ lineId: "a", value: 6, seen: null });
    answers[0]!.reject(changed);
    await settle();
    expect(calls).toHaveLength(1);
    expect(hooks.onConflict.mock.calls[0]![0]).toMatchObject({ value: 6 });
    expect(hooks.onConflict.mock.calls[0]![1]).toMatchObject({
      countedQty: "7",
    });
  });

  it("the counter's own number they already decided over is no question; a colleague's same number is", async () => {
    const line = saver();
    standing = { value: 5, own: true };
    line.save({ lineId: "a", value: 8, seen: null, decidedOver: 5 });
    answers[0]!.reject(changed);
    await settle();
    expect(calls.at(-1)).toEqual({ lineId: "a", value: 8, seen: 5 });
    standing = { value: 5, own: false };
    answers[1]!.reject(changed);
    await settle();
    line.save({ lineId: "a", value: 8, seen: null, decidedOver: 5 });
    answers[2]!.reject(changed);
    await settle();
    expect(hooks.onConflict).toHaveBeenCalledTimes(2);
  });

  it("knows the number it waited for, also when the page sends the key without a value", async () => {
    const line = saver();
    line.save({ lineId: "a", value: 5, seen: null, decidedOver: undefined });
    line.save({ lineId: "a", value: 6, seen: null, decidedOver: undefined });
    answers[0]!.reject(new ApiError("Nincs hálózat.", 0));
    await settle();
    expect(hooks.onFailed.mock.calls[0]![0]).toMatchObject({
      value: 6,
      decidedOver: 5,
    });
  });

  it("asks about every number of the counter's that did not arrive, and only about the last when the others did", async () => {
    const line = saver();
    const sum = { value: 8, seen: null, decidedOver: 5, typed: 8, overOwn: 3 };
    line.save({ lineId: "a", ...sum });
    answers[0]!.reject(changed);
    await vi.waitFor(() => expect(hooks.onConflict).toHaveBeenCalledTimes(1));
    expect(hooks.onConflict.mock.calls[0]![0]).toMatchObject({ typed: 8 });
    // the 5 had arrived after all: 8 goes over it, and a colleague's number after that is about the 3
    standing = { value: 5, own: true };
    line.save({ lineId: "a", ...sum });
    answers[1]!.reject(changed);
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toMatchObject({ value: 8, seen: 5, typed: 3 });
  });

  it("without the fresh count the number is named as not saved", async () => {
    hooks.reload.mockRejectedValue(new Error("x"));
    saver().save({ lineId: "a", value: 5, seen: null });
    answers[0]!.reject(changed);
    await vi.waitFor(() => expect(hooks.onFailed).toHaveBeenCalledTimes(1));
    expect(hooks.onConflict).not.toHaveBeenCalled();
  });
});
