import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Session } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProductCreatePage } from "./product-create-page";

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const api = vi.hoisted(() => ({ create: vi.fn() }));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/products/uj",
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session, isLoading: false }),
}));
vi.mock("@/lib/api/products", () => ({ productApi: api }));

const session = (role: string): Session => ({
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "u1",
    email: "u@acropora.local",
    displayName: "Teszt",
    role,
    customerId: null,
    supplierId: null,
  } as Session["user"],
});

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: label }), {
    target: { value },
  });

/*
  AZ "ÚJ TERMÉK" ŰRLAP (Balázs, 2026-12-12; kártya 94f8e5d0). MI PIROSÍT: ha az űrlap a készletkezelést, a webshopot vagy a cikkszámot küldené (a szerver adja, és az első kör bolti, készlet nélküli);
  ha az ár nélküli vagy nem egész forintos mentés elmenne a szerverre; ha a mentés után nem a termék lapjára lépne; ha a jogosultság nélküli felhasználó menthetne; ha a szerver hibája eltűnne.
*/
describe("ProductCreatePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.session = session("OWNER");
  });

  it("sends the shop-only, no-stock product and opens its page", async () => {
    api.create.mockResolvedValue({ id: "product-9" });
    render(createElement(ProductCreatePage));
    fill("Név", "  Ozmózisvíz ");
    fireEvent.change(screen.getByRole("combobox", { name: "Fajta" }), {
      target: { value: "PHYSICAL" },
    });
    fill("Bruttó eladási ár (Ft)", "1 290");
    fireEvent.change(screen.getByRole("combobox", { name: "ÁFA-kulcs (%)" }), {
      target: { value: "5" },
    });
    fill("Mértékegység", "l");
    fireEvent.click(screen.getByRole("button", { name: "Termék létrehozása" }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create).toHaveBeenCalledWith("token-1", {
      name: "Ozmózisvíz",
      productType: "PHYSICAL",
      sellingGrossPrice: "1290",
      vatRate: 5,
      unit: "l",
      stockTracked: false,
    });
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith("/products/product-9"),
    );
  });

  it("never sends a SKU, a webshop request or a stock-tracked flag, as long as the webshop box is not ticked", async () => {
    api.create.mockResolvedValue({ id: "product-9" });
    render(createElement(ProductCreatePage));
    fill("Név", "Vízmérés");
    fill("Bruttó eladási ár (Ft)", "4990");
    fireEvent.click(screen.getByRole("button", { name: "Termék létrehozása" }));
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    const input = api.create.mock.calls[0]![1] as Record<string, unknown>;
    expect(input.productType).toBe("SERVICE");
    expect(input.unit).toBe("db");
    expect(input.vatRate).toBe(27);
    expect(input.stockTracked).toBe(false);
    for (const key of ["sku", "webshopDraft", "webshopSellable"])
      expect(key in input).toBe(false);
  });

  // A WEBSHOPOS TERMÉK (S4, acrobot 71091). MI PIROSÍT: ha a jelölő nélkül is menne webshopDraft; ha a jelölővel nem menne; ha a fizikai webshopos termék nem készletkezelt, vagy a szolgáltatás az; ha a jelölő levétele után a bolti alak nem térne vissza.
  it("sends a draft webshop product: stock-tracked when physical, stock-free when a service, and the shop-only shape again once unticked", async () => {
    api.create.mockResolvedValue({ id: "product-9" });
    const created = async (type: "PHYSICAL" | "SERVICE", webshop: boolean) => {
      api.create.mockClear();
      const { unmount } = render(createElement(ProductCreatePage));
      fill("Név", "Korallszóró");
      fireEvent.change(screen.getByRole("combobox", { name: "Fajta" }), {
        target: { value: type },
      });
      fill("Bruttó eladási ár (Ft)", "2990");
      const box = screen.getByRole("checkbox", {
        name: "Webshopra is felkerül",
      });
      if (webshop) fireEvent.click(box);
      fireEvent.click(
        screen.getByRole("button", { name: "Termék létrehozása" }),
      );
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
      const input = api.create.mock.calls[0]![1] as Record<string, unknown>;
      unmount();
      return input;
    };
    const physical = await created("PHYSICAL", true);
    expect(physical.webshopDraft).toBe(true);
    expect(physical.stockTracked).toBe(true);
    const service = await created("SERVICE", true);
    expect(service.webshopDraft).toBe(true);
    expect(service.stockTracked).toBe(false);
    // a jelölő nélkül a bolti alak marad, fizikai terméknél is
    const shopOnly = await created("PHYSICAL", false);
    expect("webshopDraft" in shopOnly).toBe(false);
    expect(shopOnly.stockTracked).toBe(false);
  });

  it("says what a webshop product means before it is created: draft, stock follows the kind, the till does not sell stock-tracked yet", () => {
    render(createElement(ProductCreatePage));
    fireEvent.change(screen.getByRole("combobox", { name: "Fajta" }), {
      target: { value: "PHYSICAL" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Webshopra is felkerül" }),
    );
    expect(
      screen.getByText(
        /készletkezelt\. A készletkezelt helyi terméket a pénztár ma még nem adja el/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/piszkozatként bekerül/)).toBeTruthy();
    expect(
      screen.getByText(/Képet, kategóriát és leírást az adatlapon/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Webshopra is felkerül" }),
    );
    expect(screen.queryByText(/piszkozatként bekerül/)).toBeNull();
    expect(
      screen.queryByText(/Képet, kategóriát és leírást az adatlapon/),
    ).toBeNull();
    expect(screen.getByText(/Bolti termék, amit a pénztár elad/)).toBeTruthy();
  });

  it("refuses a missing, zero or fractional price and a too short name before any request", () => {
    render(createElement(ProductCreatePage));
    fill("Név", "Víz");
    for (const price of ["", "0", "12990.50", "abc"]) {
      fill("Bruttó eladási ár (Ft)", price);
      fireEvent.click(
        screen.getByRole("button", { name: "Termék létrehozása" }),
      );
      expect(screen.getByRole("alert")).toHaveTextContent("pozitív egész");
    }
    fill("Név", "V");
    fill("Bruttó eladási ár (Ft)", "1000");
    fireEvent.click(screen.getByRole("button", { name: "Termék létrehozása" }));
    expect(screen.getByRole("alert")).toHaveTextContent("két karakter");
    expect(api.create).not.toHaveBeenCalled();
  });

  it("shows the server's error and stays on the form", async () => {
    api.create.mockRejectedValue(
      new Error("Az ár pozitív egész forint legyen."),
    );
    render(createElement(ProductCreatePage));
    fill("Név", "Ozmózisvíz");
    fill("Bruttó eladási ár (Ft)", "1290");
    fireEvent.click(screen.getByRole("button", { name: "Termék létrehozása" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Az ár pozitív egész forint legyen.",
    );
    expect(navigation.push).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Termék létrehozása" }),
    ).toBeEnabled();
  });

  it("does not let a user without the product-management right save", () => {
    auth.session = session("WAREHOUSE");
    render(createElement(ProductCreatePage));
    expect(screen.getByText("Nincs jogosultságod")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Termék létrehozása" }),
    ).toBeDisabled();
  });
});
