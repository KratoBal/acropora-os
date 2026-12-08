import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { FRESH_RETRY_DELAYS_MS, MediaImage } from "./media-image";

/**
 * A FRISSEN FELTÖLTÖTT KÉP CSEMPÉJE (56d7a410): az Immich a bélyegképet a feltöltés után néhány másodperccel készíti el, addig
 * 404. Egy friss kép csempéje ilyenkor „Előnézet készül…”, és korlátozott számban újrakér; egy régi kép 404-e, és minden más hiba,
 * azonnal „A kép nem tölthető be”.
 */
const api = vi.hoisted(() => ({ thumbnail: vi.fn() }));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const notReady = () => Promise.reject(new ApiError("x", 404, "not_found"));
const ready = () => Promise.resolve(new Blob(["x"], { type: "image/jpeg" }));

const show = (fresh: boolean) =>
  render(
    <MediaImage
      token="t"
      assetId="00000000-0000-4000-8000-000000000001"
      size="thumbnail"
      alt="kép"
      fresh={fresh}
    />,
  );

/** Lets the pending promises settle, then moves the clock. */
async function after(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  // without IntersectionObserver the picture loads at once (the component's own fallback): the test is about what comes after
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.useFakeTimers();
  api.thumbnail.mockReset();
  URL.createObjectURL = vi.fn(() => "blob:kep");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MediaImage, a fresh upload", () => {
  it("a 404 while the library makes the thumbnail: it waits, asks again, and shows the picture", async () => {
    api.thumbnail
      .mockImplementationOnce(notReady)
      .mockImplementationOnce(ready);
    show(true);
    await after(0);
    expect(screen.getByText("Előnézet készül…")).toBeTruthy();
    expect(screen.queryByText("A kép nem tölthető be")).toBeNull();
    await after(FRESH_RETRY_DELAYS_MS[0]);
    expect(api.thumbnail).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("img", { name: "kép" }).getAttribute("src")).toBe(
      "blob:kep",
    );
  });

  it("asks again a limited number of times, then says it cannot be loaded", async () => {
    api.thumbnail.mockImplementation(notReady);
    show(true);
    await after(0);
    for (const delay of FRESH_RETRY_DELAYS_MS) await after(delay);
    expect(api.thumbnail).toHaveBeenCalledTimes(
      FRESH_RETRY_DELAYS_MS.length + 1,
    );
    expect(screen.getByText("A kép nem tölthető be")).toBeTruthy();
    await after(60_000);
    expect(api.thumbnail).toHaveBeenCalledTimes(
      FRESH_RETRY_DELAYS_MS.length + 1,
    );
  });

  it("another error than 404 is an error at once, even for a fresh upload", async () => {
    api.thumbnail.mockImplementation(() =>
      Promise.reject(new ApiError("x", 502, "upstream_error")),
    );
    show(true);
    await after(0);
    expect(screen.getByText("A kép nem tölthető be")).toBeTruthy();
    await after(10_000);
    expect(api.thumbnail).toHaveBeenCalledTimes(1);
  });
});

describe("MediaImage, an older picture", () => {
  it("a 404 is an error at once, and nothing is asked again", async () => {
    api.thumbnail.mockImplementation(notReady);
    show(false);
    await after(0);
    expect(screen.getByText("A kép nem tölthető be")).toBeTruthy();
    await after(20_000);
    expect(api.thumbnail).toHaveBeenCalledTimes(1);
  });
});
