import { beforeEach, describe, expect, it, vi } from "vitest";

import { webshopOrdersApi } from "./webshop-orders";

/*
  THE LIST QUERY KEEPS THE TILES' FILTERS (cards ac167fc2 and 5f3248f4). WHAT TURNS IT RED: the shortage or the
  "Számla hiányzik" filter dropped from the request (the list would show every order while the page says it filters), or an unknown parameter let through.
*/
const request = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock("./client", () => ({
  apiRequest: request.apiRequest,
  apiAuthHeaders: () => ({}),
}));
vi.mock("./billing-documents", () => ({ pdfBlob: vi.fn() }));

describe("webshopOrdersApi.list", () => {
  beforeEach(() => request.apiRequest.mockReset().mockResolvedValue({}));

  it("sends the tiles' filters and drops an unknown parameter", async () => {
    await webshopOrdersApi.list(
      "tok",
      new URLSearchParams(
        "shortage=active&stage=invoice&invoiceOwed=due&evil=1",
      ),
    );
    const path = request.apiRequest.mock.calls[0]![0] as string;
    const query = new URLSearchParams(path.split("?")[1]);
    expect(query.get("shortage")).toBe("active");
    expect(query.get("stage")).toBe("invoice");
    expect(query.get("invoiceOwed")).toBe("due");
    expect(query.has("evil")).toBe(false);
  });
});
