import { act, render, screen } from "@testing-library/react";
import type { BrandDetail, BrandShopPage } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BrandShopPageStatus } from "./brand-shop-page-status";

const detail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/brands", () => ({ brandsApi: { detail } }));

/*
  THE LINE ABOUT THE BRAND'S PAGE IN THE WEBSHOP (card 5f75af52). What turns this red: the editor told that the page is out before it is; a save that did not get out
  passing without a word; asking for ever, or asking when there is nothing to wait for; an answer about somebody else's later save taken for ours.
*/
const V1 = "2026-12-31T08:00:00.000Z";
const V2 = "2026-12-31T09:00:00.000Z";
const brand = (shopPage?: BrandShopPage, updatedAt = V1) =>
  ({ id: "b1", updatedAt, shopPage }) as BrandDetail;
const show = (value: BrandDetail) =>
  render(<BrandShopPageStatus brand={value} token="t" />);
const line = () => screen.queryByTestId("brand-shop-page")?.textContent ?? null;
/** Second by second: each answer has to be drawn before the next question is timed. */
const pass = async (seconds: number) => {
  for (let i = 0; i < seconds; i += 1)
    await act(() => vi.advanceTimersByTimeAsync(1_000));
};

beforeEach(() => {
  vi.useFakeTimers();
  detail.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("the brand page's line", () => {
  it("turns from on its way to out by itself, and stops asking", async () => {
    detail
      .mockResolvedValueOnce(brand({ state: "waiting" }))
      .mockResolvedValue(brand({ state: "carried", carriedAt: V2 }));
    show(brand({ state: "waiting" }));
    expect(line()).toBe("A mentés megvan, a webshop oldala most frissül.");
    await pass(2);
    expect(line()).toContain("most frissül");
    await pass(2);
    expect(line()).toContain("A webshopban a mentett változat látszik");
    await pass(60);
    expect(detail).toHaveBeenCalledTimes(2);
  });

  it("a failed one says that the save is kept and nothing has to be done", async () => {
    detail.mockResolvedValue(brand({ state: "failed", failedAt: V2 }));
    show(brand({ state: "waiting" }));
    await pass(2);
    expect(line()).toMatch(
      /^A mentés megvan, de a webshopba még nem ment ki \(utolsó próba: .+\)\. A rendszer magától újra próbálja, nem kell újra menteni\.$/,
    );
  });

  it("after half a minute, or without an answer, it no longer says that it is under way", async () => {
    detail.mockRejectedValue(new Error("offline"));
    show(brand({ state: "waiting" }));
    await pass(28);
    expect(line()).toContain("most frissül");
    await pass(2);
    expect(line()).toBe(
      "A mentés megvan, de a webshopba még nem ment ki. A rendszer magától újra próbálja, nem kell újra menteni.",
    );
    await pass(60);
    expect(detail).toHaveBeenCalledTimes(15);
  });

  it("an answer about another saved version is not ours", async () => {
    detail.mockResolvedValue(brand({ state: "carried" }, V2));
    show(brand({ state: "waiting" }));
    await pass(4);
    expect(line()).toContain("most frissül");
  });

  it("the next save starts again from its own answer", async () => {
    detail.mockResolvedValue(brand({ state: "carried" }));
    const { rerender } = show(brand({ state: "waiting" }));
    await pass(2);
    expect(line()).toContain("látszik");
    rerender(
      <BrandShopPageStatus brand={brand({ state: "waiting" }, V2)} token="t" />,
    );
    expect(line()).toContain("most frissül");
  });

  it("says when there is no page, and nothing where the shop is not fed", async () => {
    const { rerender } = show(brand({ state: "no-product" }));
    expect(line()).toContain("nincs olyan terméke");
    rerender(
      <BrandShopPageStatus brand={brand({ state: "archived" })} token="t" />,
    );
    expect(line()).toContain("Archivált márka");
    for (const none of [brand({ state: "off" }), brand(undefined)]) {
      rerender(<BrandShopPageStatus brand={none} token="t" />);
      expect(line()).toBeNull();
    }
    await pass(10);
    expect(detail).not.toHaveBeenCalled();
  });
});
