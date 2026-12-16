import { fireEvent, render, screen } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InventoryCountDetailPage } from "./inventory-count-detail-page";

/*
  A FELÜLETEN SZÁMOLT LELTÁR (os-leltar-s1). MI PIROSÍT: egy számolt sor változatlan elhagyása is írást küld; a javított szám nem megy
  el; a feltöltés nélkül végigszámolt piszkozatnál nincs lezárás, vagy a hiányos piszkozatnál van.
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

beforeEach(() => {
  api.detail.mockReset().mockResolvedValue(detail);
  api.updateLineCount.mockReset().mockResolvedValue(detail);
});

describe("a count recorded in the UI", () => {
  it("saves a corrected line, and leaving a line unchanged writes nothing", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    const input = (await screen.findByLabelText(
      "Leltározott mennyiség – SKU-0001",
    )) as HTMLInputElement;
    expect(input.value).toBe("5");
    fireEvent.blur(input, { target: { value: "5" } });
    expect(api.updateLineCount).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "8" } });
    fireEvent.blur(input, { target: { value: "8" } });
    expect(api.updateLineCount).toHaveBeenCalledWith(
      "token-1",
      "count-1",
      "line-1",
      8,
    );
  });

  it("offers the close on a draft counted line by line, not on one with an uncounted line", async () => {
    const first = render(<InventoryCountDetailPage countId="count-1" />);
    expect(
      await screen.findByRole("button", { name: "Korrekció indítása" }),
    ).toBeInTheDocument();
    // the close locks the stock for a few seconds: the page says when to do it (acrobot 75488)
    expect(screen.getByText(/Bolt zárása után zárd le/)).toBeInTheDocument();
    first.unmount();
    api.detail.mockResolvedValue({
      ...detail,
      lines: [line(1, true), line(2, false)],
    });
    render(<InventoryCountDetailPage countId="count-1" />);
    await screen.findByLabelText("Leltározott mennyiség – SKU-0002");
    expect(
      screen.queryByRole("button", { name: "Korrekció indítása" }),
    ).toBeNull();
  });
});
