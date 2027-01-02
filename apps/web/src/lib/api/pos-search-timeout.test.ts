import { afterEach, describe, expect, it, vi } from "vitest";

import { POS_PRODUCT_SEARCH_TIMEOUT_MS, posApi } from "./pos";

// the payment waits for a scanned code's answer, and later scans queue behind it: a hung request must end
describe("the till's product search", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("gives up after eight seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetched = vi.fn().mockResolvedValue(
      new Response("[]", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetched);

    await posApi.searchProducts("token", "4006381333931");

    expect(POS_PRODUCT_SEARCH_TIMEOUT_MS).toBe(8_000);
    expect(timeout).toHaveBeenCalledWith(POS_PRODUCT_SEARCH_TIMEOUT_MS);
    expect(fetched.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });
});
