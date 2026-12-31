import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ProductDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProductWebshopCard } from "./product-webshop-card";

const api = vi.hoisted(() => ({
  setWebshopExcluded: vi.fn(),
  setWebshopSlug: vi.fn(),
  detail: vi.fn(),
}));
vi.mock("@/lib/api/products", () => ({ productApi: api }));

const product = (
  webshopExcluded?: boolean,
  slug: string | null = "ozmozisviz",
): ProductDetail =>
  ({
    id: "product-1",
    name: "Ozmózisvíz",
    origin: "LOCAL",
    catalogAuthority: "ACROPORA",
    channelListings:
      slug === null
        ? []
        : [
            {
              channel: "WEBSHOP",
              slug,
              externalStatus: null,
              isPublished: false,
              productUrl: null,
              seoTitle: null,
              backorderAllowed: false,
            },
          ],
    ...(webshopExcluded === undefined ? {} : { webshopExcluded }),
  }) as unknown as ProductDetail;

const renderCard = (
  webshopExcluded: boolean | undefined,
  canManage = true,
  slug: string | null = "ozmozisviz",
) => {
  const onChanged = vi.fn();
  render(
    <ProductWebshopCard
      token="token-1"
      product={product(webshopExcluded, slug)}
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
    api.setWebshopSlug.mockReset();
    api.detail.mockReset();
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

  // A WEBSHOP-SLUG (S2). MI PIROSÍT: ha a kizárt terméken slug-mező látszana; ha a mező nem a jelenlegi slugot mutatná; ha a mentés változatlan vagy üres slugra elmenne; ha a rossz alakú slug a szerverig jutna; ha a szerver
  // tiltása nem látszana szó szerint; ha a mentés után nem a visszaolvasott termék menne tovább; ha jog nélkül lenne gomb.
  it("shows the slug field only on a webshop product, starting from the current slug", () => {
    renderCard(true);
    expect(screen.queryByLabelText("Webshop-slug")).toBeNull();
    cleanup();
    renderCard(false);
    expect(
      (screen.getByLabelText("Webshop-slug") as HTMLInputElement).value,
    ).toBe("ozmozisviz");
    expect(screen.getByText(/\/hu\/termek\/ozmozisviz/)).toBeTruthy();
  });

  it("saves a changed slug, then reads the product back and hands that on", async () => {
    api.setWebshopSlug.mockResolvedValue({ slug: "uj-slug" });
    api.detail.mockResolvedValue({ id: "product-1", read: "back" });
    const onChanged = renderCard(false);
    const save = screen.getByRole("button", { name: "Slug mentése" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Webshop-slug"), {
      target: { value: " uj-slug " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Slug mentése" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(api.setWebshopSlug).toHaveBeenCalledWith(
      "token-1",
      "product-1",
      "uj-slug",
    );
    expect(onChanged).toHaveBeenCalledWith({ id: "product-1", read: "back" });
  });

  it("does not send a badly shaped slug, and shows the server's reason for a refused one", async () => {
    const onChanged = renderCard(false);
    fireEvent.change(screen.getByLabelText("Webshop-slug"), {
      target: { value: "Rossz Alak" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Slug mentése" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("kisbetűkből");
    expect(api.setWebshopSlug).not.toHaveBeenCalled();
    api.setWebshopSlug.mockImplementation(() =>
      Promise.reject(new Error('slug "pumpa" belongs to product p2')),
    );
    fireEvent.change(screen.getByLabelText("Webshop-slug"), {
      target: { value: "pumpa" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Slug mentése" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("belongs to product"),
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("offers no slug button without the management right", () => {
    renderCard(false, false);
    expect(screen.queryByRole("button", { name: "Slug mentése" })).toBeNull();
    expect(
      (screen.getByLabelText("Webshop-slug") as HTMLInputElement).disabled,
    ).toBe(true);
  });
});
