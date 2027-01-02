import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { urlNavigation } from "@/test/url-navigation";

import { InventoryCountDetailPage } from "./inventory-count-detail-page";

/*
  LELTÁR ELVETÉSE = TÖRLÉSE (acrobot 75691, 75930). MI PIROSÍT: az elvetés megerősítés nélkül fut; a mégse is elvet; a megerősítés
  nem mondja, hogy a leltár törlődik; az elvetés után a lap a (már nem létező) leltáron marad, nem a listára visz; a lezárt
  leltáron elvetés kínálkozik.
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
  api.discard
    .mockReset()
    .mockResolvedValue({ deleted: true, countNumber: detail.countNumber });
});

describe("discarding a count", () => {
  it("asks first (saying it deletes), does nothing on cancel, and after the discard goes back to the list", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Leltár elvetése" }),
    );
    expect(screen.getByText("Elveted a leltárt?")).toBeTruthy();
    expect(screen.getByText(/a beírt számokkal együtt törlődik/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));
    expect(api.discard).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Leltár elvetése" }));
    // a reader's Enter over the open window lands on the way back; the discard itself needs its tick
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Mégsem" }),
    );
    const discard = screen.getByRole<HTMLButtonElement>("button", {
      name: "Elvetés",
    });
    expect(discard.disabled).toBe(true);
    fireEvent.click(
      screen.getByLabelText("Tudom, hogy a beírt számok végleg elvesznek."),
    );
    fireEvent.click(discard);
    await waitFor(() =>
      expect(api.discard).toHaveBeenCalledWith("token-1", "count-1"),
    );
    await waitFor(() =>
      expect(urlNavigation.push).toHaveBeenCalledWith("/raktar"),
    );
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
