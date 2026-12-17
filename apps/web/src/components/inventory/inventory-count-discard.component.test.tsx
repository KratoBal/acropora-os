import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InventoryCountDetailPage } from "./inventory-count-detail-page";

/*
  LELTÁR ELVETÉSE (acrobot 75691). MI PIROSÍT: az elvetés megerősítés nélkül fut; a mégse is elvet; az elvetett leltáron még
  lezárás vagy elvetés kínálkozik, vagy nem látszik, ki vetette el; a lezárt leltáron elvetés kínálkozik.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  missingLines: vi.fn(),
  discard: vi.fn(),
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

const line: InventoryCountLineDetail = {
  id: "line-1",
  variantId: "variant-1",
  sku: "SKU-0001",
  productName: "Termék 1",
  expectedQty: "5",
  countedQty: "5",
  differenceQty: "0",
  syncStatus: "PENDING",
  syncError: null,
};

const detail: InventoryCountDetail = {
  id: "count-1",
  countNumber: "LELTAR-20261113-220214-4D8C",
  status: "UPLOADED",
  warehouseId: "wh-1",
  warehouseName: "Bolt",
  startedByName: "Raktáros",
  createdAt: "2026-11-13T22:02:14.000Z",
  uploadedAt: "2026-11-13T22:10:00.000Z",
  correctedAt: null,
  lines: [line],
};

beforeEach(() => {
  api.detail.mockReset().mockResolvedValue(detail);
  api.missingLines.mockReset().mockResolvedValue({ count: 0 });
  api.discard.mockReset().mockResolvedValue({
    ...detail,
    status: "DISCARDED",
    discardedByName: "Kiss Anna",
    discardedAt: "2026-12-17T01:05:00.000Z",
  });
});

describe("discarding a count", () => {
  it("asks first, does nothing on cancel, and after the discard shows who did it and offers no close", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Leltár elvetése" }),
    );
    expect(screen.getByText("Elveted a leltárt?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));
    expect(api.discard).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Leltár elvetése" }));
    fireEvent.click(screen.getByRole("button", { name: "Elvetés" }));
    await waitFor(() =>
      expect(api.discard).toHaveBeenCalledWith("token-1", "count-1"),
    );
    expect(await screen.findByText("Elvetve")).toBeTruthy();
    expect(screen.getByText(/Kiss Anna ·/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Leltár elvetése" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Korrekció indítása" }),
    ).toBeNull();
    expect(
      screen.queryByLabelText("Leltározott mennyiség – SKU-0001"),
    ).toBeNull();
  });

  it("offers no discard on a closed count", async () => {
    api.detail.mockResolvedValue({ ...detail, status: "CORRECTED" });
    render(<InventoryCountDetailPage countId="count-1" />);
    await screen.findByText("Korrigálva");
    expect(
      screen.queryByRole("button", { name: "Leltár elvetése" }),
    ).toBeNull();
  });
});
