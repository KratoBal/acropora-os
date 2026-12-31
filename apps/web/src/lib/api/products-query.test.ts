import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ apiRequest: vi.fn(async () => ({})) }));
vi.mock("./client", () => ({
  apiRequest: client.apiRequest,
  apiAuthHeaders: () => ({}),
}));

import { productApi } from "./products";

/*
  A TERMÉKLISTA KÉRÉSE ÉS A QR-LAP KÉRÉSE (Balázs 2026-12-12, bolti termékek QR-lapja). MI PIROSÍT: ha a bolti szűrő nem kerülne a kérés sorába (a lista a teljes katalógust adná, és a kijelölés rossz termékekre mutatna);
  ha a hamis szűrő is a sorba kerülne; ha a QR-lap kérése az azonosítókat nem a végpontra, vesszővel elválasztva, kódolva vinné.
*/
describe("product list and QR sheet requests", () => {
  beforeEach(() => client.apiRequest.mockClear());

  it("puts the shop-only filter into the query string, and only when it is on", async () => {
    await productApi.list("t", { shopOnly: true, page: 1 });
    await productApi.list("t", { shopOnly: false, page: 1 });
    const [on, off] = client.apiRequest.mock.calls.map(
      (call) => (call as unknown as [string])[0],
    );
    expect(on).toContain("shopOnly=true");
    expect(off).not.toContain("shopOnly");
  });

  it("puts the no-shop-category filter into the query string, and only when it is on", async () => {
    await productApi.list("t", { noShopCategory: true, page: 1 });
    await productApi.list("t", { noShopCategory: false, page: 1 });
    const [on, off] = client.apiRequest.mock.calls.map(
      (call) => (call as unknown as [string])[0],
    );
    expect(on).toContain("noShopCategory=true");
    expect(off).not.toContain("noShopCategory");
  });

  it("asks the QR sheet for the comma-separated, encoded ids", async () => {
    await productApi.posQrSheet("t", ["a b", "c"]);
    expect((client.apiRequest.mock.calls[0] as unknown as [string])[0]).toBe(
      "/products/pos-qr-sheet?ids=a%20b,c",
    );
  });

  it("sends the whole store-category list in one PUT to the product's own path", async () => {
    await productApi.setStoreCategories("t", "p 1", [
      { storeCategoryId: "a", isPrimary: true },
    ]);
    const call = client.apiRequest.mock.calls[0] as unknown as [
      string,
      string,
      { method: string; body: string },
    ];
    expect(call[0]).toBe("/products/p%201/store-categories");
    expect(call[2].method).toBe("PUT");
    expect(JSON.parse(call[2].body)).toEqual({
      assignments: [{ storeCategoryId: "a", isPrimary: true }],
    });
  });
});
