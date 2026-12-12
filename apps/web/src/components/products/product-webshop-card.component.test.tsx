import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ProductDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProductWebshopCard } from "./product-webshop-card";

const api = vi.hoisted(() => ({ setWebshopExcluded: vi.fn() }));
vi.mock("@/lib/api/products", () => ({ productApi: api }));

const product = (webshopExcluded?: boolean): ProductDetail =>
  ({
    id: "product-1",
    name: "Ozmózisvíz",
    origin: "LOCAL",
    catalogAuthority: "ACROPORA",
    ...(webshopExcluded === undefined ? {} : { webshopExcluded }),
  }) as unknown as ProductDetail;

const renderCard = (webshopExcluded: boolean | undefined, canManage = true) => {
  const onChanged = vi.fn();
  render(
    <ProductWebshopCard
      token="token-1"
      product={product(webshopExcluded)}
      canManage={canManage}
      onChanged={onChanged}
    />,
  );
  return onChanged;
};

/*
  A WEBSHOP KÁRTYA (kártya 94f8e5d0, S1, acrobot 71091). MI PIROSÍT: ha a hiányzó jelző (régi szerver) webshopos terméknek látszana; ha az átállítás nem a MEGFORDÍTOTT értéket küldené; ha a szerver
  tiltásának oka (409 üzenet) nem látszana szó szerint; ha jog nélkül lenne gomb; ha a felvételnél nem szólna, hogy a termék még nem látszik a boltban.
*/
describe("ProductWebshopCard", () => {
  beforeEach(() => {
    api.setWebshopExcluded.mockReset();
  });

  it("reads a missing flag as shop-only, and a false flag as a webshop product", () => {
    renderCard(undefined);
    expect(screen.getByText("Csak bolti")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Webshopra is felveszem" }),
    ).toBeTruthy();
  });

  it("sends the opposite value and hands the answer on", async () => {
    api.setWebshopExcluded.mockResolvedValue({ id: "product-1" });
    const onChanged = renderCard(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Webshopra is felveszem" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(api.setWebshopExcluded).toHaveBeenCalledWith(
      "token-1",
      "product-1",
      false,
    );
  });

  it("shows the server's reason when the exclusion is refused, and calls nothing on", async () => {
    api.setWebshopExcluded.mockImplementation(() =>
      Promise.reject(
        new Error("A termék vásárolható jelölésű: előbb vedd le."),
      ),
    );
    const onChanged = renderCard(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Csak boltinak teszem" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("előbb vedd le");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("says a webshop product is not visible in the shop until the purchasable flag is on", () => {
    renderCard(false);
    expect(screen.getByText("Webshopos")).toBeTruthy();
    expect(screen.getByText(/a boltban nem látszik/)).toBeTruthy();
  });

  it("offers no button without the management right", () => {
    renderCard(true, false);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
