import { render, screen, within } from "@testing-library/react";
import type { InventoryCountMovedLine } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InventoryCountMovedNotice } from "./inventory-count-moved-lines";

/*
  MI PIROSÍT: a beírás után mozgott tétel a csak átnézendők közé keveredik; a mennyiség vagy az ok nem látszik; egy elbukott olvasás úgy
  néz ki, mintha semmi nem mozgott volna.
*/
const api = vi.hoisted(() => ({ movedLines: vi.fn() }));
vi.mock("@/lib/api/inventory", () => ({ inventoryApi: api }));

const moved = (
  n: number,
  patch: Partial<InventoryCountMovedLine>,
): InventoryCountMovedLine => ({
  lineId: `line-${n}`,
  sku: `SKU-${n}`,
  productName: `Termék ${n}`,
  countedQty: "10",
  netMoved: "-2",
  lastMovedAt: "2027-01-02T10:00:00.000Z",
  movedAfterCount: false,
  kinds: ["SALE"],
  ...patch,
});
const show = () =>
  render(<InventoryCountMovedNotice token="token-1" countId="count-1" />);

beforeEach(() => {
  api.movedLines.mockReset();
});

describe("what moved during the count, before the close", () => {
  it("lists the line moved after its number was written apart from the ones to look at", async () => {
    api.movedLines.mockResolvedValue({
      items: [
        moved(1, { movedAfterCount: true }),
        moved(2, {
          netMoved: "5",
          kinds: ["OLD_SHOP_ORDER", "RECEIPT"],
        }),
      ],
    });
    show();
    const after = within(
      await screen.findByTestId("close-moved-after"),
    ).getAllByRole("listitem");
    expect(after.map((item) => item.textContent)).toEqual([
      "SKU-1 Termék 1: -2 (eladás), leltározva 10",
    ]);
    const other = within(screen.getByTestId("close-moved-other")).getAllByRole(
      "listitem",
    );
    expect(other.map((item) => item.textContent)).toEqual([
      "SKU-2 Termék 2: +5 (régi webshop-rendelés, bevételezés), leltározva 10",
    ]);
    expect(api.movedLines).toHaveBeenCalledWith("token-1", "count-1");
  });

  it("says that nothing moved", async () => {
    api.movedLines.mockResolvedValue({ items: [] });
    show();
    expect(
      await screen.findByText(/egyetlen tétel készlete sem mozgott/),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed read is said, not shown as nothing moved", async () => {
    api.movedLines.mockRejectedValue(new Error("503"));
    show();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Nem sikerült megnézni",
    );
    expect(screen.queryByText(/sem mozgott/)).toBeNull();
  });
});
