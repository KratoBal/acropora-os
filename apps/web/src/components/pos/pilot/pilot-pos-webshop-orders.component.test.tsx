import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  PosProductSearchResult,
  PosWebshopOrders,
  Session,
} from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotPosTerminalPage } from "./pilot-pos-terminal-page";

/*
  THE WEBSHOP'S ORDERS BESIDE THE TILL'S CART (measured 2027-01-02: the till sold a unique coral that a web order had
  already taken, without a word). WHAT TURNS IT RED: an ordered single piece without the warning; a warning where enough
  stays beside the ordered pieces; a shop that did not answer left silent, or read as "nobody ordered it"; the sale
  refused or held back by any of these; no question in production, where the session is a cookie and the token is empty.
*/
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const api = vi.hoisted(() => ({
  searchProducts: vi.fn(),
  lookupCustomer: vi.fn(),
  createSale: vi.fn(),
  listSales: vi.fn(),
  getSale: vi.fn(),
  createInternalUse: vi.fn(),
  listInternalUses: vi.fn(),
  webshopOrders:
    vi.fn<(token: string, variantId: string) => Promise<PosWebshopOrders>>(),
}));
vi.mock("@/lib/api/pos", () => ({ posApi: api }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const session: Session = {
  id: "session-1",
  token: "",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "user-1",
    email: "pult@acropora.local",
    displayName: "Teszt Felhasználó",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session, isLoading: false }),
}));

const coral: PosProductSearchResult = {
  productId: "product-1",
  variantId: "variant-1",
  sku: "195-WYSIWYG",
  productName: "Acropora divaricata",
  unit: "db",
  vatRate: "27",
  grossPrice: "24000",
  currentStock: "1",
  isPackageProduct: false,
  exactSku: false,
};
const empty = {
  items: [],
  pagination: { page: 1, pageSize: 10, totalItems: 0, totalPages: 0 },
};
const ordered = (count: number): PosWebshopOrders => ({
  state: "READ",
  ordered: count,
});

beforeEach(() => {
  api.searchProducts.mockReset().mockResolvedValue([coral]);
  api.listSales.mockReset().mockResolvedValue(empty);
  api.listInternalUses.mockReset().mockResolvedValue(empty);
  api.webshopOrders.mockReset().mockResolvedValue(ordered(0));
});

/** The cart with one piece of each product. */
async function cartOf(...products: PosProductSearchResult[]) {
  api.searchProducts.mockResolvedValue(products);
  render(createElement(PilotPosTerminalPage));
  fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
    target: { value: "termék" },
  });
  for (const product of products)
    fireEvent.click(
      (await screen.findByText(product.productName)).closest("button")!,
    );
}
const warning = () => screen.queryByTestId("pos-webshop-orders-warning");
const status = () => screen.getByTestId("pos-webshop-orders-status");
/** Every question has its answer on the page. */
const answered = () =>
  waitFor(() => expect(status()).not.toHaveTextContent("kérdezzük"));
const pay = () => screen.getByRole("button", { name: /^Fizetés/ });

describe("the till tells what the webshop has already sold", () => {
  it("a single piece a web order has taken: the warning with the count, and the sale stays possible", async () => {
    api.webshopOrders.mockResolvedValue(ordered(1));
    await cartOf(coral);
    await answered();
    expect(api.webshopOrders).toHaveBeenCalledWith("", "variant-1");
    expect(warning()).toHaveTextContent("A webshopban már megrendelték");
    expect(warning()).toHaveTextContent(
      "Acropora divaricata: 1 db megrendelve",
    );
    // it is the only line: the page does not speak of others
    expect(status()).toHaveTextContent("A webshop rendeléseit megkérdeztük.");
    expect(pay()).toBeEnabled();
  });

  it("enough stays beside the ordered piece: no warning until the cart reaches into it", async () => {
    api.webshopOrders.mockResolvedValue(ordered(1));
    await cartOf({ ...coral, currentStock: "3" });
    await answered();
    expect(warning()).not.toBeInTheDocument();
    expect(status()).toHaveTextContent(
      "Webes rendelés ezeket a darabokat nem érinti.",
    );
    const quantity = screen.getByRole("spinbutton", { name: "Mennyiség (db)" });
    fireEvent.change(quantity, { target: { value: "2" } });
    expect(warning()).not.toBeInTheDocument();
    fireEvent.change(quantity, { target: { value: "3" } });
    expect(warning()).toBeInTheDocument();
    // one product, one question, whatever its quantity does
    expect(api.webshopOrders).toHaveBeenCalledTimes(1);
  });

  it("nobody ordered it: no warning, even at zero stock", async () => {
    await cartOf({ ...coral, currentStock: "0" });
    await answered();
    expect(warning()).not.toBeInTheDocument();
    expect(status()).toHaveTextContent("nem érinti");
  });

  it.each([
    [
      "the shop was late",
      () =>
        Promise.resolve<PosWebshopOrders>({ state: "UNKNOWN", ordered: null }),
    ],
    ["the request failed", () => Promise.reject(new Error("offline"))],
  ])(
    "%s: it says the product could not be asked about, and the sale stays possible",
    async (_, answer) => {
      api.webshopOrders.mockImplementation(answer);
      await cartOf(coral);
      await answered();
      expect(warning()).not.toBeInTheDocument();
      expect(status()).toHaveTextContent(
        "A webshopot nem sikerült megkérdezni, ezért nem tudjuk, megrendelték-e már: Acropora divaricata.",
      );
      expect(pay()).toBeEnabled();
    },
  );

  it("while the shop is being asked it says so, and the payment does not wait", async () => {
    api.webshopOrders.mockReturnValue(new Promise(() => undefined));
    await cartOf(coral);
    expect(status()).toHaveTextContent("A webshop rendeléseit kérdezzük…");
    expect(pay()).toBeEnabled();
  });

  it("each product has its own answer", async () => {
    const other = {
      ...coral,
      productId: "product-2",
      variantId: "variant-2",
      productName: "Acropora austera",
    };
    api.webshopOrders.mockImplementation(async (_, id) =>
      id === "variant-1"
        ? ordered(1)
        : { state: "UNKNOWN" as const, ordered: null },
    );
    await cartOf(coral, other);
    await answered();
    expect(warning()).toHaveTextContent("Acropora divaricata");
    expect(warning()).not.toHaveTextContent("Acropora austera");
    expect(status()).toHaveTextContent("megrendelték-e már: Acropora austera.");
  });

  it("one of two is ordered: the other is said to be free", async () => {
    api.webshopOrders.mockImplementation(async (_, id) =>
      ordered(id === "variant-1" ? 1 : 0),
    );
    await cartOf(coral, {
      ...coral,
      productId: "product-2",
      variantId: "variant-2",
      productName: "Acropora austera",
    });
    await answered();
    expect(status()).toHaveTextContent(
      "A többi tételt webes rendelés nem érinti.",
    );
  });

  it("taken out and put back: asked again, and the first answer arriving late does not count", async () => {
    let first: (answer: PosWebshopOrders) => void = () => undefined;
    api.webshopOrders
      .mockReturnValueOnce(new Promise((resolve) => (first = resolve)))
      .mockResolvedValue(ordered(0));
    await cartOf(coral);
    fireEvent.click(screen.getByRole("button", { name: /törlés|eltávolít/i }));
    expect(
      screen.queryByTestId("pos-webshop-orders-status"),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByText(coral.productName).closest("button")!);
    await answered();
    first(ordered(1));
    // long enough for a wrongly taken answer to reach the page
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.webshopOrders).toHaveBeenCalledTimes(2);
    expect(status()).toHaveTextContent("nem érinti");
    expect(warning()).not.toBeInTheDocument();
  });

  it("a product without stock is not asked about", async () => {
    await cartOf({ ...coral, stockTracked: false });
    expect(api.webshopOrders).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("pos-webshop-orders-status"),
    ).not.toBeInTheDocument();
  });

  it("a package is told at any order: its own stock number says nothing", async () => {
    api.webshopOrders.mockResolvedValue(ordered(1));
    await cartOf({ ...coral, currentStock: "9", isPackageProduct: true });
    await answered();
    expect(warning()).toBeInTheDocument();
  });
});
