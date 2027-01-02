import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  InventoryCountDetailPage,
  restorableDrafts,
} from "./inventory-count-detail-page";

/*
  A BE NEM MENTETT BEÍRÁS NEM VÉSZ EL (leltár-átnézés 9. pont). MI PIROSÍT: egy frissítés után a korábban beírt, de el nem mentett szám
  nem áll vissza a mezőbe; a beírás nem kerül a böngésző tárába; a mentett szám a tárban marad, és a következő betöltéskor
  felülírná a mentettet; a tár hibája a lapot is elrontja.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  updateLineCount: vi.fn(),
}));
vi.mock("@/lib/api/inventory", () => ({ inventoryApi: api }));

const session: Session = {
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "user-1",
    email: "raktar@acropora.local",
    displayName: "Raktáros",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session }),
}));

const line = (n: number, counted: boolean): InventoryCountLineDetail => ({
  id: `line-${n}`,
  variantId: `variant-${n}`,
  sku: `SKU-${String(n).padStart(4, "0")}`,
  productName: n === 77 ? "Korallsó 20 kg" : `Termék ${n}`,
  expectedQty: "5",
  countedQty: counted ? "5" : null,
  differenceQty: counted ? "0" : null,
  syncStatus: "PENDING",
  syncError: null,
});

const lines = [line(1, true), line(2, true)];

const detail: InventoryCountDetail = {
  id: "count-1",
  countNumber: "LELT-2026-001",
  status: "DRAFT",
  warehouseId: "wh-1",
  warehouseName: "Bolt",
  startedByName: "Raktáros",
  createdAt: "2026-11-25T10:00:00.000Z",
  uploadedAt: null,
  correctedAt: null,
  lines,
};

const KEY = "acropora.leltar-piszkozat.v1.count-1";

beforeEach(() => {
  localStorage.clear();
  api.detail.mockReset().mockResolvedValue(detail);
  api.updateLineCount.mockReset().mockResolvedValue(detail);
});

describe("an unsaved entry survives a reload", () => {
  it("puts a stored, unsaved number back into its field and says so", async () => {
    localStorage.setItem(KEY, JSON.stringify({ "line-2": "7" }));
    render(<InventoryCountDetailPage countId="count-1" />);
    const input = (await screen.findByLabelText(
      "Leltározott mennyiség – SKU-0002",
    )) as HTMLInputElement;
    expect(input.value).toBe("7");
    expect(screen.getByText("1 tétel száma nincs elmentve")).toBeTruthy();
    // named, so it is found among two thousand lines
    expect(screen.getByText(/\(SKU-0002\): 7/)).toBeTruthy();
    // saving it clears it from the store
    fireEvent.click(screen.getByRole("button", { name: "Mentés újra" }));
    await waitFor(() =>
      expect(api.updateLineCount).toHaveBeenCalledWith(
        "token-1",
        "count-1",
        "line-2",
        { countedQty: 7, seenCountedQty: null, repeat: true },
      ),
    );
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it("keeps a typed, unsaved number in the store", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    const input = await screen.findByLabelText(
      "Leltározott mennyiség – SKU-0001",
    );
    fireEvent.change(input, { target: { value: "9" } });
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({
        "line-1": "9",
      }),
    );
  });

  it("restores only an open count's existing lines, and not a value already saved", () => {
    expect(
      restorableDrafts(detail, { "line-1": "5", "line-2": "8", "line-9": "3" }),
    ).toEqual({ "line-2": "8" });
    // what is not a count is not offered for saving
    expect(restorableDrafts(detail, { "line-2": "4260119450486" })).toEqual({});
    expect(
      restorableDrafts({ ...detail, status: "CORRECTED" }, { "line-2": "8" }),
    ).toEqual({});
  });

  it("works without a store", async () => {
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    render(<InventoryCountDetailPage countId="count-1" />);
    expect(
      await screen.findByLabelText("Leltározott mennyiség – SKU-0001"),
    ).toBeTruthy();
    getItem.mockRestore();
  });
});
