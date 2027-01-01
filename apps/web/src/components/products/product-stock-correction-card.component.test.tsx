import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  StockCorrectionVariantView,
  StockCorrectionView,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import {
  ProductStockCorrectionCard,
  parseNewStock,
} from "./product-stock-correction-card";

const api = vi.hoisted(() => ({ view: vi.fn(), correct: vi.fn() }));
vi.mock("@/lib/api/stock-corrections", () => ({ stockCorrectionApi: api }));

const variant = (
  overrides: Partial<StockCorrectionVariantView> = {},
): StockCorrectionVariantView => ({
  variantId: "v1",
  sku: "ACR-1",
  name: null,
  unit: "db",
  onHand: "5",
  reserved: "0",
  refusal: null,
  ...overrides,
});

const view = (
  overrides: Partial<StockCorrectionView> = {},
): StockCorrectionView => ({
  productId: "p1",
  variants: [variant()],
  packageComponents: [],
  history: [],
  ...overrides,
});

const onCorrected = vi.fn();

const renderCard = (canManage = true) =>
  render(
    <ProductStockCorrectionCard
      token="token-1"
      productId="p1"
      canManage={canManage}
      onCorrected={onCorrected}
    />,
  );

const openDialog = async (name = "ACR-1") =>
  fireEvent.click(
    await screen.findByRole("button", { name: `Készlet javítása: ${name}` }),
  );

const fill = (stock: string, reason: string) => {
  fireEvent.change(screen.getByLabelText("Új készlet (db)"), {
    target: { value: stock },
  });
  fireEvent.change(screen.getByLabelText("Indoklás"), {
    target: { value: reason },
  });
};

const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Készlet mentése" }));

/*
  ONE PRODUCT'S STOCK PUT RIGHT ON ITS PAGE (card f4ee9eb6). WHAT TURNS THIS RED: the write not carrying the value the user saw
  as `expectedOnHand`; a moved stock being sent again without the user, or re-sent with the stale value; a refused variant (or one
  without the right) getting a button; the server's reason not shown word for word; a package offering a correction instead of
  its components with links; the trace (who, when, why) missing; an unsaved value or a short reason reaching the server.
*/
describe("ProductStockCorrectionCard", () => {
  beforeEach(() => {
    api.view.mockReset();
    api.correct.mockReset();
    onCorrected.mockReset();
  });

  it("sends the value the user saw as the guard, with the new one and the reason", async () => {
    api.view.mockResolvedValue(view());
    api.correct.mockResolvedValue({
      variantId: "v1",
      sku: "ACR-1",
      previousOnHand: "5",
      onHand: "2.5",
      reserved: "0",
      belowReserved: false,
      movementNumber: "KORR-1",
    });
    renderCard();
    await openDialog();
    fill("2,5", "  visszahozott termék ");
    save();
    await waitFor(() => expect(onCorrected).toHaveBeenCalledTimes(1));
    expect(api.correct).toHaveBeenCalledWith("token-1", {
      variantId: "v1",
      expectedOnHand: "5",
      onHand: "2.5",
      reason: "visszahozott termék",
    });
    expect(screen.getByText("Készlet javítva: 5 → 2,5.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reads the stock again when it moved, and sends nothing until the user saves again", async () => {
    api.view
      .mockResolvedValueOnce(view())
      .mockResolvedValue(view({ variants: [variant({ onHand: "4" })] }));
    api.correct.mockRejectedValue(
      new ApiError(
        "A készlet közben változott: most 4, nem 5. Nézd meg újra, és a mostani értékkel küldd.",
        409,
        "STOCK_CORRECTION_STOCK_CHANGED",
      ),
    );
    renderCard();
    await openDialog();
    fill("3", "leltárhiba");
    save();
    await screen.findByText(/A készlet közben változott/);
    await waitFor(() => expect(screen.getByText(/most: 4/)).toBeTruthy());
    expect(api.correct).toHaveBeenCalledTimes(1);
    save();
    await waitFor(() => expect(api.correct).toHaveBeenCalledTimes(2));
    expect(api.correct.mock.calls[1]![1]).toMatchObject({
      expectedOnHand: "4",
      onHand: "3",
    });
    expect(onCorrected).not.toHaveBeenCalled();
  });

  it("keeps a bad number or a short reason on the screen", async () => {
    api.view.mockResolvedValue(view());
    renderCard();
    await openDialog();
    fill("-1", "leltárhiba");
    save();
    expect(screen.getByText(/nem negatív szám/)).toBeTruthy();
    fill("1", "  a ");
    save();
    expect(screen.getByText(/legalább 3 karakter/)).toBeTruthy();
    expect(api.correct).not.toHaveBeenCalled();
  });

  it("says the server's reason and offers nothing for a refused product", async () => {
    api.view.mockResolvedValue(
      view({
        variants: [
          variant({
            refusal: {
              code: "NOT_ACROPORA",
              message: "A termék készletét a UNAS adja.",
            },
          }),
        ],
      }),
    );
    renderCard();
    expect(
      await screen.findByText("A termék készletét a UNAS adja."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers the correction on the variants it holds for only", async () => {
    api.view.mockResolvedValue(
      view({
        variants: [
          variant({ name: "100 ml" }),
          variant({
            variantId: "v2",
            sku: "ACR-2",
            name: "1 l",
            refusal: { code: "LOCATED_STOCK", message: "Helyhez kötött." },
          }),
        ],
      }),
    );
    renderCard();
    expect(
      await screen.findByRole("button", { name: "Készlet javítása: 100 ml" }),
    ).toBeTruthy();
    expect(screen.getByText("Helyhez kötött.")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("shows no button without the right to manage the stock", async () => {
    api.view.mockResolvedValue(view());
    renderCard(false);
    expect(await screen.findByText(/Fő raktár: 5 db/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lists a package's components with links, and offers no correction", async () => {
    api.view.mockResolvedValue(
      view({
        variants: [
          variant({
            refusal: {
              code: "PACKAGE",
              message: "Csomagtermék: a készletét a részei adják.",
            },
          }),
        ],
        packageComponents: [
          { sku: "A-1", qty: "2", productId: "p2", name: "Ca pótló" },
          { sku: "A-9", qty: "1", productId: null, name: null },
        ],
      }),
    );
    renderCard();
    const link = await screen.findByRole("link", { name: "Ca pótló" });
    expect(link.getAttribute("href")).toBe("/products/p2");
    expect(screen.getByText("A-9 (nincs ilyen cikkszámú termék)")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows who corrected, by how much and why", async () => {
    api.view.mockResolvedValue(
      view({
        history: [
          {
            movementId: "m1",
            variantId: "v1",
            sku: "ACR-1",
            occurredAt: "2026-12-23T10:00:00.000Z",
            delta: "-2",
            reason: "törött doboz",
            performedBy: "Teszt Elek",
          },
        ],
      }),
    );
    renderCard();
    expect(await screen.findByText("törött doboz")).toBeTruthy();
    expect(screen.getByText("-2")).toBeTruthy();
    expect(screen.getByText(/Teszt Elek/)).toBeTruthy();
  });

  it("refuses a barcode scanned into the new stock's field", async () => {
    api.view.mockResolvedValue(view({ variants: [variant({})] }));
    renderCard();
    fireEvent.click(
      await screen.findByRole("button", { name: /Készlet javítása/ }),
    );
    fireEvent.change(screen.getByLabelText(/Új készlet/), {
      target: { value: "4260119450486" },
    });
    fireEvent.submit(screen.getByLabelText(/Új készlet/).closest("form")!);
    expect(
      await screen.findByText(/4260119450486 nem lehet darabszám/),
    ).toBeTruthy();
    expect(api.correct).not.toHaveBeenCalled();
  });

  it("reads a typed number, comma or point, and refuses the rest", () => {
    expect(parseNewStock(" 2,5 ")).toBe("2.5");
    expect(parseNewStock("0")).toBe("0");
    expect(parseNewStock("-1")).toBeNull();
    expect(parseNewStock("1e3")).toBeNull();
    expect(parseNewStock("")).toBeNull();
  });
});
