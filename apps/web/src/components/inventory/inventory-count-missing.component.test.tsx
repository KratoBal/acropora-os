import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InventoryCountDetailPage } from "./inventory-count-detail-page";

/*
  A LELTÁR KÖZBEN FELVETT TERMÉK (leltár-átnézés 18. pont, acrobot 75670). MI PIROSÍT: a lap betöltése magától felvesz (a gomb
  nélkül); a gomb nem mondja meg, hány hiányzik; a felvett sor nem jelölt; lezárt leltáron is ott a gomb; a hiányzó-szám
  olvasásának hibája a lapra hibát tesz.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  missingLines: vi.fn(),
  addMissingLines: vi.fn(),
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
  extra: Partial<InventoryCountLineDetail> = {},
): InventoryCountLineDetail => ({
  id: `line-${n}`,
  variantId: `variant-${n}`,
  sku: `SKU-${String(n).padStart(4, "0")}`,
  productName: `Termék ${n}`,
  expectedQty: "5",
  countedQty: null,
  differenceQty: null,
  syncStatus: "PENDING",
  syncError: null,
  ...extra,
});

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
  lines: [line(1)],
};

beforeEach(() => {
  api.detail.mockReset().mockResolvedValue(detail);
  api.missingLines.mockReset().mockResolvedValue({ count: 2 });
  api.addMissingLines.mockReset().mockResolvedValue({
    count: 2,
    detail: {
      ...detail,
      lines: [
        line(1),
        line(2, {
          addedByName: "Kiss Anna",
          addedAt: "2026-12-16T19:05:00.000Z",
        }),
      ],
    },
  });
});

describe("the products added during a count", () => {
  it("offers them with their number, adds them only on the click, and marks the added line", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    const button = await screen.findByRole("button", {
      name: "Hiányzó termékek felvétele (2)",
    });
    expect(api.missingLines).toHaveBeenCalledWith("token-1", "count-1");
    expect(api.addMissingLines).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.addMissingLines).toHaveBeenCalledWith("token-1", "count-1"),
    );
    expect(
      await screen.findByText(
        "2 tétel felvéve a leltárba, a mostani készlettel; a lista végén állnak.",
      ),
    ).toBeTruthy();
    const badge = screen.getByText("Leltár közben felvéve");
    expect(badge.closest("[title]")?.getAttribute("title")).toBe(
      "Felvette Kiss Anna · 12. 16. 20:05; a Jelenlegi a felvételkori készlet",
    );
    expect(
      screen.queryByRole("button", { name: /Hiányzó termékek felvétele/ }),
    ).toBeNull();
  });

  it("has no button on a closed count, and a failed read shows no error", async () => {
    api.detail.mockResolvedValue({ ...detail, status: "CORRECTED" });
    const closed = render(<InventoryCountDetailPage countId="count-1" />);
    await screen.findByText("Korrigálva");
    expect(api.missingLines).not.toHaveBeenCalled();
    closed.unmount();

    api.detail.mockResolvedValue(detail);
    api.missingLines.mockRejectedValue(new Error("hálózat"));
    render(<InventoryCountDetailPage countId="count-1" />);
    await screen.findByText("SKU-0001");
    await waitFor(() => expect(api.missingLines).toHaveBeenCalled());
    // let the failed read settle, and whatever it would set, before looking
    await (api.missingLines.mock.results[0]!.value as Promise<unknown>).catch(
      () => undefined,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("Hiba történt")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Hiányzó termékek felvétele/ }),
    ).toBeNull();
  });
});
