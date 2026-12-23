import { fireEvent, render, screen, within } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  closeSummary,
  InventoryCountDetailPage,
} from "./inventory-count-detail-page";

/*
  MEGERŐSÍTÉS A LEZÁRÁS ELŐTT (leltár-átnézés 16. pont). MI PIROSÍT: a „Korrekció indítása” kérdés nélkül lezár; a megerősítés nem
  mondja meg, hány tételnél és mennyivel változik a készlet; az elírás-gyanús legnagyobb eltérés nincs elöl; a mégse is lezár.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  apply: vi.fn(),
  movedLines: vi.fn(),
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

const line = (
  n: number,
  expectedQty: string,
  countedQty: string,
): InventoryCountLineDetail => ({
  id: `line-${n}`,
  variantId: `variant-${n}`,
  sku: `SKU-${String(n).padStart(4, "0")}`,
  productName: `Termék ${n}`,
  expectedQty,
  countedQty,
  differenceQty: String(Number(countedQty) - Number(expectedQty)),
  syncStatus: "PENDING",
  syncError: null,
});

// a typo (5000 for 50), a small shortage, an unchanged line
const lines = [line(1, "10", "8"), line(2, "50", "5000"), line(3, "4", "4")];

const detail: InventoryCountDetail = {
  id: "count-1",
  countNumber: "LELT-2026-001",
  status: "UPLOADED",
  warehouseId: "wh-1",
  warehouseName: "Bolt",
  startedByName: "Raktáros",
  createdAt: "2026-11-25T10:00:00.000Z",
  uploadedAt: "2026-11-25T11:00:00.000Z",
  correctedAt: null,
  lines,
};

beforeEach(() => {
  api.movedLines.mockReset().mockResolvedValue({ items: [] });
  api.detail.mockReset().mockResolvedValue(detail);
  api.apply.mockReset().mockResolvedValue({
    detail: { ...detail, status: "CORRECTED" },
    movementNumber: "MOZG-1",
    successCount: 2,
    failedCount: 0,
  });
});

describe("the close asks first, with the largest differences", () => {
  it("names how many lines change and by how much, the typo first, and closes only on confirm", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Korrekció indítása" }),
    );
    expect(api.apply).not.toHaveBeenCalled();
    expect(screen.getByText("Lezárod a leltárt?")).toBeTruthy();
    // the moves of the count are asked for in the same dialog (acrobot 78832)
    expect(await screen.findByText(/sem mozgott/)).toBeTruthy();
    expect(api.movedLines).toHaveBeenCalledWith("token-1", "count-1");
    expect(
      screen.getByText(
        /2 tételnél van eltérés: többlet \+4\u00a0?950, hiány -2/,
      ),
    ).toBeTruthy();
    const first = within(screen.getByTestId("close-largest")).getAllByRole(
      "listitem",
    )[0]!;
    expect(first.textContent).toContain("SKU-0002");
    expect(first.textContent).toContain("50 → 5000 (+4950)");

    fireEvent.click(screen.getByRole("button", { name: "Lezárás" }));
    expect(api.apply).toHaveBeenCalledWith("token-1", "count-1");
    expect(
      await screen.findByText("Korrekció mozgásszám: MOZG-1"),
    ).toBeTruthy();
    expect(screen.queryByText("Lezárod a leltárt?")).toBeNull();
  });

  it("does not close on cancel", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Korrekció indítása" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));
    expect(screen.queryByText("Lezárod a leltárt?")).toBeNull();
    expect(api.apply).not.toHaveBeenCalled();
  });

  it("sums the plus and the minus apart, and leaves out the unchanged lines", () => {
    expect(closeSummary(lines)).toMatchObject({
      changed: 2,
      plus: 4950,
      minus: -2,
    });
    expect(closeSummary(lines).largest.map((row) => row.id)).toEqual([
      "line-2",
      "line-1",
    ]);
  });
});
