import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PurchaseInvoiceDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PurchaseInvoiceDraftLineForm } from "./purchase-invoice-draft-line-form";

const api = vi.hoisted(() => ({
  addLines: vi.fn(),
  searchProducts: vi.fn(),
}));
vi.mock("@/lib/api/purchasing", () => ({ purchasingApi: api }));

const detail = {
  id: "pi-1",
  status: "DRAFT",
  currency: "HUF",
  updatedAt: "2027-01-02T10:00:00.000Z",
  lines: [],
} as unknown as PurchaseInvoiceDetail;

const product = {
  variantId: "v1",
  sku: "SKU-1",
  productName: "Teszt termék",
  origin: "LOCAL",
  unit: "karton",
  lastPurchaseNetPrice: "1200",
  lastPurchaseCurrency: "HUF",
  currentStock: "0",
  exactBarcode: true,
};

const form = () => {
  const onSaved = vi.fn();
  render(
    <PurchaseInvoiceDraftLineForm
      token="t"
      detail={detail}
      onSaved={onSaved}
      onClose={() => {}}
    />,
  );
  return onSaved;
};
const search = () => screen.getByLabelText("Termék keresése");
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByText("Sor mentése"));

describe("Sor hozzáadása a piszkozathoz", () => {
  beforeEach(() => {
    api.addLines.mockReset();
    api.searchProducts.mockReset();
  });

  it("a scanned barcode picks the product, and the line goes in its unit with its last price", async () => {
    api.searchProducts.mockResolvedValue([product]);
    const next = { ...detail, updatedAt: "2027-01-02T10:01:00.000Z" };
    api.addLines.mockResolvedValue(next);
    const onSaved = form();
    fireEvent.change(search(), { target: { value: "5991234567890" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    await screen.findByText("Másik termék");
    type(/^Mennyiség \(karton\)/, "3");
    save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(next));
    expect(api.addLines).toHaveBeenCalledWith("t", "pi-1", {
      expectedUpdatedAt: "2027-01-02T10:00:00.000Z",
      lines: [
        {
          variantId: "v1",
          unit: "karton",
          orderedQuantity: 3,
          actualQuantity: 3,
          unitNet: 1200,
        },
      ],
    });
    // ready for the next line
    expect(screen.queryByText("Másik termék")).toBeNull();
  });

  it("a product not in the catalogue goes in with its name; without a price nothing is sent", async () => {
    api.addLines.mockResolvedValue(detail);
    form();
    type(/^Megnevezés a számlán/, " Ismeretlen szűrő ");
    save();
    screen.getByText("Add meg a nettó egységárat.");
    expect(api.addLines).not.toHaveBeenCalled();
    type(/^Nettó egységár/, "990,5");
    save();
    await waitFor(() => expect(api.addLines).toHaveBeenCalled());
    expect(api.addLines.mock.calls[0]![2].lines).toEqual([
      {
        sourceDescription: "Ismeretlen szűrő",
        unit: "db",
        orderedQuantity: 1,
        actualQuantity: 1,
        unitNet: 990.5,
      },
    ]);
  });

  it("a barcode scanned into the quantity is refused, and a refusal by the server is shown", async () => {
    form();
    type(/^Megnevezés a számlán/, "X");
    type(/^Nettó egységár/, "1");
    type(/^Mennyiség/, "5991234567890");
    save();
    expect(api.addLines).not.toHaveBeenCalled();
    api.addLines.mockRejectedValue(new Error("A számla közben megváltozott."));
    type(/^Mennyiség/, "2");
    save();
    await screen.findByText("A számla közben megváltozott.");
  });
});
