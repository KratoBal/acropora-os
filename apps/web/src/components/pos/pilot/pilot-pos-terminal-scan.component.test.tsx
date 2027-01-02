import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { PosProductSearchResult, Session } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotPosTerminalPage } from "./pilot-pos-terminal-page";

/*
  A BARCODE SCANNED INTO A NUMBER FIELD OF THE CART (the stock-count rehearsal, 2027-01-01: the same trap as on the count page). WHAT
  TURNS IT RED: the code stays in the quantity, or makes the discount 100%; it does not reach the search; after an ordinary number the
  focus stays in the field, so the next scan lands there; a correction typed just before the scan is lost, or goes into the code.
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
  webshopOrders: vi.fn(async () => ({ state: "READ", ordered: 0 })),
}));
vi.mock("@/lib/api/pos", () => ({ posApi: api }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const session: Session = {
  id: "session-1",
  token: "token-1",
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

const product: PosProductSearchResult = {
  productId: "product-1",
  variantId: "variant-1",
  sku: "RS-RM500",
  productName: "Red Sea ReefMat 500",
  unit: "db",
  vatRate: "27",
  grossPrice: "24900",
  currentStock: "12",
  isPackageProduct: false,
  exactSku: true,
};
const empty = {
  items: [],
  pagination: { page: 1, pageSize: 10, totalItems: 0, totalPages: 0 },
};
const CODE = "4260119450486";

beforeEach(() => {
  api.searchProducts.mockReset().mockResolvedValueOnce([product]);
  api.searchProducts.mockResolvedValue([]);
  api.createSale.mockReset();
  api.listSales.mockReset().mockResolvedValue(empty);
  api.listInternalUses.mockReset().mockResolvedValue(empty);
});

const search = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Termék keresése" });
const field = (name: string) =>
  screen.getByRole<HTMLInputElement>("spinbutton", { name });

/** The keys as a browser gives them: a key, then the field's new value. */
function keys(input: HTMLInputElement, text: string, selected = true) {
  type(input, text, selected);
  fireEvent.keyDown(input, { key: "Enter" });
}
function type(input: HTMLInputElement, text: string, selected = true) {
  let value = selected ? "" : input.value;
  for (const key of text) {
    // the reader holds Shift before a capital
    if (/\p{Lu}/u.test(key)) fireEvent.keyDown(input, { key: "Shift" });
    fireEvent.keyDown(input, { key });
    if (/\d/.test(key)) value += key;
    fireEvent.change(input, { target: { value } });
  }
}
/** The hand puts the keyboard down and takes the reader. */
const pause = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 260));
  });

async function cartWithOne() {
  render(createElement(PilotPosTerminalPage));
  fireEvent.change(search(), { target: { value: "RS-RM500" } });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  await screen.findByRole("spinbutton", { name: "Mennyiség (db)" });
}

describe("a number field of the till's cart and the scanner", () => {
  it("an ordinary number stays, and Enter goes back to the search for the next scan", async () => {
    await cartWithOne();
    act(() => field("Mennyiség (db)").focus());
    keys(field("Mennyiség (db)"), "12");
    expect(field("Mennyiség (db)").value).toBe("12");
    expect(document.activeElement).toBe(search());
    expect(search().value).toBe("");
  });

  const FIELDS = [
    ["Mennyiség (db)", "1"],
    ["Egységár (Ft, bruttó)", "24900"],
    // the discount would have been cut to 100%: everything for nothing
    ["Red Sea ReefMat 500 kedvezmény", "0"],
    ["Végösszeg kedvezmény", "0"],
  ] as const;
  it.each(
    FIELDS.flatMap(([name, before]) => [
      [name, before, CODE, CODE] as const,
      // the shop's own label: the field takes its digits only (123), which could be a real number
      [name, before, "ACR-L-000123", "ACR-L-000123"] as const,
      // the reader's ö and ü for 0 and the dash on a Hungarian computer
      [name, before, "426ö11945ö486", CODE] as const,
      [name, before, "ACRüLüööö123", "ACR-L-000123"] as const,
    ]),
  )(
    "%s (%s) gets its number back after %s, and the code is searched for",
    async (name, before, typed, code) => {
      await cartWithOne();
      act(() => field(name).focus());
      keys(field(name), typed, false);
      expect(field(name).value).toBe(before);
      expect(search().value).toBe(code);
      expect(document.activeElement).toBe(search());
      // selected, so the next scan replaces it
      expect([search().selectionStart, search().selectionEnd]).toEqual([
        0,
        code.length,
      ]);
      expect(screen.getByRole("status").textContent).toMatch(
        /Hozzáadva|A vonalkód egy szám mezőjébe került/,
      );
    },
  );

  it("a number typed just before the scan stays, and is no part of the code", async () => {
    await cartWithOne();
    act(() => field("Mennyiség (db)").focus());
    type(field("Mennyiség (db)"), "3");
    await pause();
    keys(field("Mennyiség (db)"), CODE, false);
    expect(field("Mennyiség (db)").value).toBe("3");
    expect(search().value).toBe(CODE);
  });

  it("an emptied quantity gets back the number it had", async () => {
    await cartWithOne();
    const quantity = field("Mennyiség (db)");
    act(() => quantity.focus());
    fireEvent.keyDown(quantity, { key: "Backspace" });
    fireEvent.change(quantity, { target: { value: "" } });
    await pause();
    keys(quantity, CODE);
    expect(field("Mennyiség (db)").value).toBe("1");
    expect(search().value).toBe(CODE);
  });

  it("a slip of the hand and a paste are no code", async () => {
    await cartWithOne();
    const quantity = field("Mennyiség (db)");
    act(() => quantity.focus());
    keys(quantity, "12q");
    expect(quantity.value).toBe("12");
    expect(search().value).toBe("");
    act(() => quantity.focus());
    for (const key of ["a", "v", "a", "v", "a", "v"])
      fireEvent.keyDown(quantity, { key, ctrlKey: true });
    fireEvent.change(quantity, { target: { value: "14" } });
    fireEvent.keyDown(quantity, { key: "Enter" });
    expect(quantity.value).toBe("14");
    expect(search().value).toBe("");
  });

  it.each([
    ["Darabszám", "2"],
    ["Bruttó egységár (Ft)", "1500"],
  ])(
    "the manual line's %s gives a scanned code to the search, and the form is not sent",
    async (name, before) => {
      await cartWithOne();
      fireEvent.click(screen.getByRole("button", { name: "Kézi tétel" }));
      const form = screen.getByRole("form", { name: "Kézi tétel" });
      const sent = vi.fn();
      form.addEventListener("submit", sent);
      const input = within(form).getByLabelText<HTMLInputElement>(name);
      act(() => input.focus());
      fireEvent.change(input, { target: { value: before } });
      await pause();
      // jsdom does not send a form by itself: what the browser would do is read off the event
      type(input, "ACR-L-000123", false);
      expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
      expect(input.value).toBe(before);
      expect(search().value).toBe("ACR-L-000123");
      expect(document.activeElement).toBe(search());
      // an ordinary Enter is left to the browser, which sends the form
      act(() => input.focus());
      type(input, "3");
      expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
      expect(input.value).toBe("3");
      expect(sent).not.toHaveBeenCalled();
    },
  );

  it("a number corrected again and again is not taken for a barcode", async () => {
    await cartWithOne();
    const price = field("Egységár (Ft, bruttó)");
    act(() => price.focus());
    for (const key of ["2", "4", "9", "0", "0", "Backspace", "5", "5", "5"])
      fireEvent.keyDown(price, { key });
    fireEvent.change(price, { target: { value: "2490555" } });
    fireEvent.keyDown(price, { key: "Enter" });
    expect(price.value).toBe("2490555");
  });
});

/*
  THE SEARCH FIELD ITSELF (release rehearsal, 2027-01-02, and barracuda on #3893 and #3895). THE RULE: what the cashier has read is
  either in the cart, or it says on the screen that it is not. WHAT TURNS IT RED: the code left in the field is not selected, so
  the next scan lands behind it; a code that did not go in leaves no trace once the next one is read; the sale is sent while a
  scan is still being looked up; a failed lookup looks like an unknown product; one scan is counted twice; a second is lost.
*/
describe("a scan into the search field", () => {
  const over = (text: string) => {
    const input = search();
    const { value, selectionStart, selectionEnd } = input;
    fireEvent.change(input, {
      target: {
        value: `${value.slice(0, selectionStart!)}${text}${value.slice(selectionEnd!)}`,
      },
    });
    fireEvent.keyDown(input, { key: "Enter" });
  };
  const line = () =>
    screen.queryByTestId("pos-unsold-scans")?.textContent ?? "";
  const quantity = () => field("Mennyiség (db)").value;
  const sold = {
    detail: { id: "sale-1", orderNumber: "POS-0001", totalGross: "24900" },
    stockWarnings: [],
  };
  // the page is still there and says the sale: "no line" alone would also be true of a crashed page
  const recorded = () => screen.findByText("Eladás rögzítve: POS-0001");
  const pay = () =>
    screen.getByRole<HTMLButtonElement>("button", {
      name: /^(Fizetés ·|Beolvasás)/,
    });
  const listed = { ...product, exactSku: undefined };
  /** every lookup answered by what it asked: `SKU-1` is a product to sell, anything else is not found */
  const shop = () =>
    api.searchProducts
      .mockReset()
      .mockImplementation(async (_token: string, q: string) =>
        q === "SKU-1" ? [product] : [],
      );
  const held = () => {
    let answer: (found: PosProductSearchResult[]) => void = () => {};
    api.searchProducts
      .mockReset()
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue([]);
    return (found: PosProductSearchResult[]) => act(async () => answer(found));
  };

  it.each([
    ["an unknown code", []],
    ["a barcode listed but not sold by itself", [listed]],
  ])(
    "%s is selected at once, said on the screen, and replaced by the next scan",
    async (_name, found) => {
      api.searchProducts.mockReset().mockResolvedValue(found);
      render(createElement(PilotPosTerminalPage));

      over(CODE);
      expect([search().selectionStart, search().selectionEnd]).toEqual([
        0,
        CODE.length,
      ]);
      await pause();
      expect(line()).toContain(`Nem került a kosárba: ${CODE}.`);

      over("5901234123457");
      await pause();
      expect(search().value).toBe("5901234123457");
      expect(line()).toContain(`${CODE}, 5901234123457`);
    },
  );

  it("an unknown code stays on the screen after the next product goes into the cart", async () => {
    shop();
    render(createElement(PilotPosTerminalPage));
    over(CODE);
    await pause();
    over("SKU-1");
    await pause();

    expect(quantity()).toBe("1");
    expect(line()).toContain(CODE);
    expect(line()).not.toContain("SKU-1");

    fireEvent.click(screen.getByRole("button", { name: "Bezárás" }));
    expect(screen.queryByTestId("pos-unsold-scans")).toBeNull();
  });

  it("the line of a listed product goes once that product is in the cart", async () => {
    api.searchProducts.mockReset().mockResolvedValue([listed]);
    render(createElement(PilotPosTerminalPage));
    over(CODE);
    await pause();
    expect(line()).toContain(CODE);

    fireEvent.click(screen.getByText(product.productName));

    expect(screen.queryByTestId("pos-unsold-scans")).toBeNull();
  });

  it("a recorded sale takes the line with it, and its message names the codes that were left out", async () => {
    api.createSale.mockResolvedValue(sold);
    await cartWithOne();
    shop();
    over(CODE);
    await pause();
    expect(line()).toContain(CODE);

    fireEvent.click(pay());

    await recorded();
    expect(screen.queryByTestId("pos-unsold-scans")).toBeNull();
    expect(api.createSale).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText(
        new RegExp(`1 beolvasott kód nem került az eladásba: ${CODE}\\.`),
      ),
    ).toBeVisible();
  });

  it("a recorded internal use names them too, and a sale with nothing left out says nothing of it", async () => {
    api.createSale.mockResolvedValue(sold);
    api.createInternalUse.mockResolvedValue({
      detail: { id: "use-1", number: "BF-0001" },
      stockWarnings: [],
    });
    await cartWithOne();
    fireEvent.click(pay());
    await recorded();
    expect(screen.queryByText(/beolvasott kód nem került/)).toBeNull();

    shop();
    over("SKU-1");
    await pause();
    over(CODE);
    await pause();
    fireEvent.click(screen.getByRole("button", { name: "Belső felhasználás" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Miért vették ki/ }), {
      target: { value: "bemutató" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Belső felhasználás rögzítése" }),
    );

    await screen.findByText("Belső felhasználás rögzítve: BF-0001");
    expect(
      screen.getByText(
        new RegExp(`1 beolvasott kód nem került a rögzítésbe: ${CODE}\\.`),
      ),
    ).toBeVisible();
  });

  it("the payment waits for a scan on its way, and what it brings is in the sale", async () => {
    await cartWithOne();
    const answer = held();
    api.createSale.mockReturnValue(new Promise(() => undefined));

    over("RS-RM500");
    expect(pay()).toBeDisabled();
    expect(pay().textContent).toBe("Beolvasás…");
    fireEvent.click(pay());
    expect(api.createSale).not.toHaveBeenCalled();

    await answer([product]);
    expect(quantity()).toBe("2");
    fireEvent.click(pay());
    expect(api.createSale.mock.calls[0]![1].lines).toEqual([
      expect.objectContaining({ variantId: "variant-1", quantity: 2 }),
    ]);
  });

  it.each([
    ["Belső felhasználás", "Belső felhasználás rögzítése"],
    ["Számlázás", /^Tovább a számlához/],
  ])("%s waits for it too", async (option, action) => {
    await cartWithOne();
    fireEvent.click(screen.getByRole("button", { name: option }));
    const note = screen.queryByRole("textbox", { name: /Miért vették ki/ });
    if (note) fireEvent.change(note, { target: { value: "bemutató" } });
    const button = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: action });
    const answer = held();
    over("RS-RM500");
    expect(button()).toBeDisabled();

    await answer([product]);
    expect(quantity()).toBe("2");
    expect(button()).toBeEnabled();
  });

  it("a lookup that failed is said so, and the code stays", async () => {
    api.searchProducts.mockReset().mockRejectedValue(new Error("network"));
    render(createElement(PilotPosTerminalPage));

    over(CODE);
    await pause();

    expect(search().value).toBe(CODE);
    expect(line()).toContain(
      `A keresés nem sikerült, nem került a kosárba: ${CODE}.`,
    );
    expect(screen.getByText("A keresés nem sikerült.")).toBeVisible();
    expect(screen.queryByText("Nincs találat.")).toBeNull();
  });

  it("a sale after a failed lookup takes the code with the line: nothing is left for the next customer", async () => {
    api.createSale.mockResolvedValue(sold);
    await cartWithOne();
    api.searchProducts.mockReset().mockRejectedValue(new Error("network"));
    over(CODE);
    await pause();
    expect(search().value).toBe(CODE);

    fireEvent.click(pay());

    await recorded();
    expect(search().value).toBe("");
    expect(screen.queryByTestId("pos-unsold-scans")).toBeNull();
    expect(screen.queryByText("Nincs találat.")).toBeNull();
  });

  it("while a read code is on its way, the list does not say there is no such product", async () => {
    const answer = held();
    render(createElement(PilotPosTerminalPage));

    over(CODE);

    expect(screen.queryByText("Nincs találat.")).toBeNull();
    expect(screen.getByLabelText("Keresés folyamatban")).toBeInTheDocument();
    await answer([]);
    expect(screen.getByText("Nincs találat.")).toBeInTheDocument();
  });

  it("a held or twice pressed Enter is one scan, a second read of the same code is two", async () => {
    await cartWithOne();
    const answer = held();
    api.searchProducts.mockResolvedValue([product]);

    over("RS-RM500");
    fireEvent.keyDown(search(), { key: "Enter", repeat: true });
    fireEvent.keyDown(search(), { key: "Enter" });
    await answer([product]);
    await pause();
    expect(quantity()).toBe("2");

    over("RS-RM500");
    await pause();
    expect(quantity()).toBe("3");
  });

  it("two scans before the first answer put both products into the cart", async () => {
    await cartWithOne();
    const second = {
      ...product,
      variantId: "variant-2",
      productId: "product-2",
      sku: "SKU-2",
      productName: "Második termék",
    };
    const answer = held();
    api.searchProducts.mockResolvedValue([second]);

    over("RS-RM500");
    over("SKU-2");
    await answer([product]);
    await pause();

    expect(
      screen
        .getAllByRole("spinbutton", { name: "Mennyiség (db)" })
        .map((e) => (e as HTMLInputElement).value),
    ).toEqual(["2", "1"]);
    expect(screen.queryByTestId("pos-unsold-scans")).toBeNull();
  });

  it("the item number pasted again, without Enter, is looked up again", async () => {
    await cartWithOne();
    api.searchProducts.mockReset().mockResolvedValue([product]);
    over("RS-RM500");
    await pause();
    expect(quantity()).toBe("2");
    expect(search().value).toBe("");

    fireEvent.change(search(), { target: { value: "RS-RM500" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });

    expect(quantity()).toBe("3");
  });

  it("an item number without a digit is a read code too", async () => {
    api.searchProducts.mockReset().mockResolvedValue([]);
    render(createElement(PilotPosTerminalPage));

    over("abfoszfat");
    await pause();

    expect([search().selectionStart, search().selectionEnd]).toEqual([0, 9]);
    expect(line()).toContain("abfoszfat");
  });

  it("a typed name is not selected and is not called unsold", async () => {
    api.searchProducts.mockReset().mockResolvedValue([listed]);
    render(createElement(PilotPosTerminalPage));

    over("red sea");
    await pause();

    expect(search().selectionStart).toBe("red sea".length);
    expect(screen.queryByTestId("pos-unsold-scans")).toBeNull();
  });

  it("a code moved over from a number field is selected and accounted for", async () => {
    await cartWithOne();
    act(() => field("Mennyiség (db)").focus());
    keys(field("Mennyiség (db)"), CODE, false);
    await pause();

    expect(search().value).toBe(CODE);
    expect([search().selectionStart, search().selectionEnd]).toEqual([
      0,
      CODE.length,
    ]);
    expect(line()).toContain(CODE);
  });
});
