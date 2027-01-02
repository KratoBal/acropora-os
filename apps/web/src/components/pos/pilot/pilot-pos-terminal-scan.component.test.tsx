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
  THE SEARCH FIELD ITSELF (release rehearsal, 2027-01-02): what a code left behind stayed unselected, so the next scan was typed
  after it and nothing was found until somebody cleared the field. WHAT TURNS IT RED: the answered code that stays is not
  selected; the next scan lands behind it; it is selected before the answer, where a second scan would overwrite it unseen.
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
  const selection = () => [search().selectionStart, search().selectionEnd];
  const answered = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });

  it.each([
    ["an unknown code", []],
    [
      "a barcode, listed but not sold by itself",
      [{ ...product, exactSku: undefined }],
    ],
  ])(
    "%s is selected once answered, and the next scan replaces it",
    async (_name, found) => {
      api.searchProducts.mockReset().mockResolvedValue(found);
      render(createElement(PilotPosTerminalPage));

      over(CODE);
      await answered();

      expect(search().value).toBe(CODE);
      expect(selection()).toEqual([0, CODE.length]);

      over("5901234123457");
      await answered();

      expect(search().value).toBe("5901234123457");
      expect(api.searchProducts).toHaveBeenLastCalledWith(
        "token-1",
        "5901234123457",
      );
    },
  );

  it("is not selected before the answer: a second scan must not overwrite the first unseen", async () => {
    api.searchProducts
      .mockReset()
      .mockReturnValue(new Promise(() => undefined));
    render(createElement(PilotPosTerminalPage));

    over(CODE);
    await answered();

    expect(selection()).toEqual([CODE.length, CODE.length]);
  });

  it("is selected at once when the answer was there before the Enter", async () => {
    api.searchProducts.mockReset().mockResolvedValue([]);
    render(createElement(PilotPosTerminalPage));
    fireEvent.change(search(), { target: { value: CODE } });
    await answered();
    expect(selection()).toEqual([CODE.length, CODE.length]);

    fireEvent.keyDown(search(), { key: "Enter" });

    expect(selection()).toEqual([0, CODE.length]);
  });

  it("a code moved over from a number field is selected too", async () => {
    await cartWithOne();
    act(() => field("Mennyiség (db)").focus());
    keys(field("Mennyiség (db)"), CODE, false);
    await answered();

    expect(search().value).toBe(CODE);
    expect(selection()).toEqual([0, CODE.length]);
  });
});
