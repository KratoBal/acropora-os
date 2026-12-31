import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ProductDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProductStockTrackingCard } from "./product-stock-tracking-card";

const api = vi.hoisted(() => ({ setStockTracked: vi.fn() }));
vi.mock("@/lib/api/products", () => ({ productApi: api }));

const product = (stockTracked?: boolean): ProductDetail =>
  ({
    id: "product-1",
    name: "Vízmérés",
    origin: "LOCAL",
    catalogAuthority: "ACROPORA",
    ...(stockTracked === undefined ? {} : { stockTracked }),
  }) as unknown as ProductDetail;

const renderCard = (stockTracked: boolean | undefined, canManage = true) => {
  const onChanged = vi.fn();
  render(
    <ProductStockTrackingCard
      token="token-1"
      product={product(stockTracked)}
      canManage={canManage}
      onChanged={onChanged}
    />,
  );
  return onChanged;
};

/*
  A KÉSZLETKEZELÉS KÁRTYÁJA (kártya 94f8e5d0, acrobot 71040). MI PIROSÍT: ha a hiányzó jelző (régi szerver) készlet nélkülinek látszana; ha az átkapcsolás nem a MEGFORDÍTOTT értéket küldené; ha a
  szerver tiltásának oka (409 üzenet) nem látszana szó szerint; ha jog nélkül lenne gomb; ha a bekapcsolás előtt nem szólna a pénztári következményről.
*/
describe("ProductStockTrackingCard", () => {
  beforeEach(() => {
    api.setStockTracked.mockReset();
  });

  it("reads a missing flag as stock-tracked, and a false flag as stock-free", () => {
    renderCard(undefined);
    expect(screen.getByText("Készletkezelt")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Készlet nélkülivé teszem" }),
    ).toBeTruthy();
  });

  it("sends the opposite value and hands the answer on", async () => {
    api.setStockTracked.mockResolvedValue({ id: "product-1" });
    const onChanged = renderCard(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Készlet nélkülivé teszem" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(api.setStockTracked).toHaveBeenCalledWith(
      "token-1",
      "product-1",
      false,
    );
  });

  it("shows the server's reason when the switch is refused, and calls nothing on", async () => {
    api.setStockTracked.mockImplementation(() =>
      Promise.reject(
        new Error("A terméknek van készlete: előbb nullázd le leltárral."),
      ),
    );
    const onChanged = renderCard(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Készlet nélkülivé teszem" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "előbb nullázd le leltárral",
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("says what stock-tracking means before switching a stock-free product to stock-tracked", () => {
    renderCard(false);
    expect(screen.getByText("Készlet nélküli")).toBeTruthy();
    expect(
      screen.getByText(
        /minden eladás levonja a készletét\. A készlete 0-ról indul/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Készletkezeltté teszem" }),
    ).toBeTruthy();
  });

  it("offers no button without the management right", () => {
    renderCard(true, false);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
