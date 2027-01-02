import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  InventoryCountDetailPage,
  keepLineOrder,
} from "./inventory-count-detail-page";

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
  // a number left unsaved by another case would come back on the page
  localStorage.clear();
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
      { countedQty: 8, seenCountedQty: 5 },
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

/*
  A SOR NEM UGRIK EL MENTÉSKOR (leltár-átnézés 10. pont). MI PIROSÍT: a mentett sor a szerver sorrendjében (a meg nem számoltak
  előre) a lista végére kerül, és a számoló alatt elcsúszik a lista.
*/
describe("the line order while counting", () => {
  it("keeps a saved line where it was, though the server now sorts it after the uncounted ones", async () => {
    const draft = (counted: boolean[]): InventoryCountDetail => {
      const all = [1, 2, 3].map((n, i) => line(n, counted[i]!));
      // the server's order: uncounted first, then by SKU
      return {
        ...detail,
        lines: [
          ...all.filter((row) => row.countedQty === null),
          ...all.filter((row) => row.countedQty !== null),
        ],
      };
    };
    api.detail.mockResolvedValue(draft([false, false, false]));
    const saved = draft([true, false, false]);
    // a mark of the server's answer, so the test waits for it, not for its own typed draft
    api.updateLineCount.mockResolvedValue({
      ...saved,
      lines: saved.lines.map((row) =>
        row.id === "line-1" ? { ...row, productName: "Termék 1 mentve" } : row,
      ),
    });
    render(<InventoryCountDetailPage countId="count-1" />);
    const input = await screen.findByLabelText(
      "Leltározott mennyiség – SKU-0001",
    );
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.blur(input, { target: { value: "5" } });
    await waitFor(() =>
      expect(api.updateLineCount).toHaveBeenCalledWith(
        "token-1",
        "count-1",
        "line-1",
        { countedQty: 5, seenCountedQty: null },
      ),
    );
    await screen.findByText("Termék 1 mentve");
    expect(
      screen
        .getAllByTestId("count-line-row")
        .map((row) => row.textContent?.match(/SKU-\d{4}/)?.[0]),
    ).toEqual(["SKU-0001", "SKU-0002", "SKU-0003"]);
  });

  it("puts a line it has not seen at the end, and without an order keeps the server's", () => {
    const [a, b, c] = [line(1, true), line(2, true), line(3, true)];
    expect(
      keepLineOrder(["line-2", "line-1"], [a!, b!, c!]).map((row) => row.id),
    ).toEqual(["line-2", "line-1", "line-3"]);
    expect(keepLineOrder(null, [c!, a!]).map((row) => row.id)).toEqual([
      "line-3",
      "line-1",
    ]);
  });
});
