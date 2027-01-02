import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  PosCustomerLookup,
  PosProductSearchResult,
  PosSaleListResponse,
  PosSaleResult,
  Session,
} from "@acropora/types";
import { POS_REQUEST_KEY_PATTERN } from "@acropora/types";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CART_ADD_HIGHLIGHT_MS,
  PilotPosTerminalPage,
  getCartStockWarnings,
  loyaltySentence,
} from "./pilot-pos-terminal-page";
import { readPosInvoiceHandoff } from "@/components/billing/pos-invoice-handoff";
import { ApiError } from "@/lib/api/client";

/**
 * A `next/font/local` HÍVÁSA A NEXT.JS FORDÍTÓI MAKRÓJA -- vitest alatt,
 * Next build nélkül nem futtatható, `TypeError: default is not a
 * function`-nal bukik. Tranzitíven kerül ide (`pilot-ui.tsx` ->
 * `pilot-font.ts`), lásd ugyanezt a mockot a
 * `pilot-service-job-detail-page.component.test.tsx`-ben.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

/**
 * A `pilot-pos-terminal-page.tsx` LOGIKÁJA SZÓ SZERINT A RÉGI
 * `pos-terminal-page.tsx`-BŐL JÖN (lásd annak fejlécét) -- ez a fájl ezért
 * a régi `pos-terminal-page.component.test.tsx` szűkített, a Figma-kör
 * brief-je szerint kért állításait ismétli a PILOT komponensre: a
 * "Fizetés" gomb csak `orders.manage` joggal látszik, és a kosár összege a
 * tételek és a kedvezmények szerint számol. Nem duplikálja a régi fájl
 * TELJES lefedettségét (pl. cookie-session ág), mert az az ÉRINTETLEN régi
 * komponenst teszteli, nem ezt.
 */

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
}));

const api = vi.hoisted(() => ({
  searchProducts: vi.fn(),
  lookupCustomer: vi.fn(),
  createSale: vi.fn(),
  listSales: vi.fn(),
  getSale: vi.fn(),
  createInternalUse: vi.fn(),
  listInternalUses: vi.fn(),
  webshopOrders: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  session: null as Session | null,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
}));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: auth.session,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock("@/lib/api/pos", () => ({ posApi: api }));

function sessionWithRole(role: "OWNER" | "WAREHOUSE"): Session {
  return {
    id: `session-${role}`,
    token: `token-${role}`,
    expiresAt: "2099-01-01T00:00:00.000Z",
    user: {
      id: role,
      email: `${role.toLowerCase()}@acropora.local`,
      displayName: "Teszt Felhasználó",
      role,
      customerId: null,
      supplierId: null,
    },
  };
}

const emptySalesResponse: PosSaleListResponse = {
  items: [],
  pagination: { page: 1, pageSize: 10, totalItems: 0, totalPages: 0 },
};

const searchResult: PosProductSearchResult = {
  productId: "product-1",
  variantId: "variant-1",
  sku: "RS-RM500",
  productName: "Red Sea ReefMat 500",
  unit: "db",
  vatRate: "27",
  grossPrice: "24900",
  currentStock: "12",
  isPackageProduct: false,
};

function saleResult(): PosSaleResult {
  return {
    detail: {
      id: "sale-1",
      orderNumber: "POS-0001",
      status: "COMPLETED",
      paymentMethod: "CASH",
      customerName: null,
      soldByName: "Teszt Felhasználó",
      currency: "HUF",
      totalNet: "19606",
      totalTax: "5294",
      totalGross: "24900",
      discountPercent: null,
      createdAt: "2026-07-25T10:00:00.000Z",
      completedAt: "2026-07-25T10:00:01.000Z",
      lines: [],
    },
    stockWarnings: [],
    successCount: 1,
    failedCount: 0,
  };
}

beforeEach(() => {
  auth.session = sessionWithRole("OWNER");
  navigation.push.mockReset();
  api.searchProducts.mockReset().mockResolvedValue([]);
  api.lookupCustomer.mockReset();
  api.createSale.mockReset();
  api.listSales.mockReset().mockResolvedValue(emptySalesResponse);
  api.getSale.mockReset();
  api.createInternalUse.mockReset();
  api.listInternalUses.mockReset().mockResolvedValue(emptySalesResponse);
  api.webshopOrders
    .mockReset()
    .mockResolvedValue({ state: "READ", ordered: 0 });
});

describe("PilotPosTerminalPage", () => {
  it("orders.view jogosultság nélkül megtagadja a hozzáférést", () => {
    auth.session = null;

    render(createElement(PilotPosTerminalPage));

    expect(
      screen.getByText("Nincs hozzáférésed a pénztárhoz"),
    ).toBeInTheDocument();
    expect(api.listSales).not.toHaveBeenCalled();
  });

  /** A MAI 10 ELADÁS MELLETT AZ EGÉSZ LISTA (Balázs, 2026-12-16): az "Eladások listája" gomb a dátumszűrős lapra visz. MI PIROSÍT: ha a gomb nincs, vagy máshová visz. */
  it("az Eladások listája gomb a dátumszűrős eladáslistára visz", async () => {
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Eladások listája" }));
    expect(navigation.push).toHaveBeenCalledWith("/pos/eladasok");
  });

  /**
   * A WAREHOUSE SZEREPNEK VAN `orders.view`-JA, DE NINCS `orders.manage`-JE
   * (packages/types/src/auth.ts) -- ez a fixture ezt a szétválasztást
   * használja ki: a lap MEGNYÍLIK (látja a keresést, a kosarat), de a
   * "Fizetés" gomb NEM jelenik meg. MI PIROSÍT: ha a gomb feltétel nélkül
   * renderelne.
   */
  it("orders.manage jog nélkül a lap megnyílik, de a Fizetés gomb nem jelenik meg", async () => {
    auth.session = sessionWithRole("WAREHOUSE");

    render(createElement(PilotPosTerminalPage));

    await waitFor(() => expect(api.listSales).toHaveBeenCalled());
    expect(
      screen.getByRole("textbox", { name: "Termék keresése" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Fizetés/ }),
    ).not.toBeInTheDocument();
  });

  it("orders.manage joggal a Fizetés gomb megjelenik, és rögzíti az eladást", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    api.createSale.mockResolvedValue(saleResult());

    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));

    expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));

    expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));

    await waitFor(() =>
      expect(api.createSale).toHaveBeenCalledWith(
        "token-OWNER",
        expect.objectContaining({
          paymentMethod: "CASH",
          lines: [
            expect.objectContaining({ variantId: "variant-1", quantity: 1 }),
          ],
        }),
      ),
    );
    expect(
      await screen.findByText("Eladás rögzítve: POS-0001"),
    ).toBeInTheDocument();
  });

  // EL NEM ADHATÓ TERMÉK (kártya ddadadf0). MI PIROSÍT: ha az ár vagy ÁFA nélküli találat ok nélkül állna a listában; ha kattintásra (vagy a csippantás jelzésével) 0 forintos sorként a kosárba kerülne.
  it("az el nem adható találat megmondja, mi hiányzik, és nem tehető a kosárba", async () => {
    api.searchProducts.mockResolvedValue([
      {
        ...searchResult,
        grossPrice: null,
        unsellableReason: "nincs eladási ára",
      },
    ]);
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    const hit = await screen.findByRole("button", { name: /Red Sea ReefMat/ });
    expect(hit).toHaveTextContent("Nem adható el: nincs eladási ára");
    expect(hit).toBeDisabled();
    fireEvent.click(hit);
    expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /eltávolítása/ }),
    ).not.toBeInTheDocument();
  });

  // AKCIÓS TERMÉK (Balázs, 2026-12-31). MI PIROSÍT: ha a pénztár a rendes árral számolna; ha a találat vagy a kosár sora nem mondaná, hogy akciós; ha a jel a kézzel visszaírt rendes ár mellett is állva maradna.
  it("az akciós termék az akciós áron megy a kosárba, és a találat és a sor is kiírja a rendes árat", async () => {
    api.searchProducts.mockResolvedValue([
      { ...searchResult, grossPrice: "19900", regularGrossPrice: "24900" },
    ]);
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    const hit = await screen.findByRole("button", { name: /Red Sea ReefMat/ });
    expect(hit).toHaveTextContent(/19\s900\sFt.*Akciós.*24\s900\sFt/);
    fireEvent.click(hit);
    const cart = screen.getByTestId("pos-cart-lines");
    expect(cart).toHaveTextContent(/Akciós.*rendes ár:.*24\s900\sFt/);
    const price = within(cart).getByLabelText("Egységár (Ft, bruttó)");
    expect(price).toHaveValue(19900);
    // the seller may still write the price by hand; at the regular price there is no sale to show
    fireEvent.change(price, { target: { value: "24900" } });
    expect(cart).not.toHaveTextContent("Akciós");
  });

  // BELSŐ FELHASZNÁLÁS ÁR NÉLKÜL (acrobot 79276). MI PIROSÍT: ha a szerelési anyag (nincs eladási ára) ott sem lenne
  // kivehető; ha eladásra váltva a kosárban maradt ár nélküli tétel kifizethető lenne.
  it("belső felhasználásnál az ár nélküli termék is a kosárba tehető, eladásra váltva a fizetés tiltott", async () => {
    api.searchProducts.mockResolvedValue([
      {
        ...searchResult,
        grossPrice: null,
        unsellableReason: "nincs eladási ára",
      },
    ]);
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Belső felhasználás" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    const hit = await screen.findByRole("button", { name: /Red Sea ReefMat/ });
    expect(hit).toBeEnabled();
    fireEvent.click(hit);
    fireEvent.change(screen.getByRole("textbox", { name: /Miért vették ki/ }), {
      target: { value: "műhely" },
    });
    expect(
      screen.getByRole("button", { name: "Belső felhasználás rögzítése" }),
    ).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Pénztárgép" }));
    expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeDisabled();
    expect(
      screen.getByText(/Vedd ki a kosárból: .*nincs eladási ára/),
    ).toBeInTheDocument();
  });

  // A PÉNZTÁRI OLVASÓ (QR-lap, Balázs 2026-12-12). MI PIROSÍT: ha a pontos cikkszám-találat nem kerülne rögtön a kosárba; ha a keresőmező nem ürülne (a következő csippantás a régi szövegre fűzne); ha egy sima
  // (nem pontos) egy találat is magától a kosárba menne (az eladó nem választott); ha a pontos találat a listában is ottmaradna.
  it("a pontos cikkszám-találat (csippantás) rögtön a kosárba kerül, és a keresőmező kiürül; a sima találat a listában marad", async () => {
    api.searchProducts.mockResolvedValue([{ ...searchResult, exactSku: true }]);
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));
    const input = screen.getByRole("textbox", { name: "Termék keresése" });
    fireEvent.change(input, { target: { value: "RS-RM500" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeEnabled(),
    );
    expect((input as HTMLInputElement).value).toBe("");
    // a találati lista üres: a pontos találat nem maradt ott
    expect(screen.queryByText("1 találat")).toBeNull();

    // egy sima találat, ami nem pontos cikkszám: marad a listában, a kosár üres
    api.searchProducts.mockResolvedValue([searchResult]);
    fireEvent.change(input, { target: { value: "reef" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(await screen.findByText("1 találat")).toBeInTheDocument();
    expect((input as HTMLInputElement).value).toBe("reef");
  });

  /**
   * A MAI KÉPLET: soronként `unitGross * quantity * (1 - lineDiscount/100)`,
   * összegezve, majd a teljes összegre `* (1 - overallDiscount/100)` --
   * lásd a régi komponens `subtotalGross`/`totalGross`-át. 24900 Ft egy
   * darabon 10%-os tételkedvezménnyel 22410, majd 20%-os végösszeg-
   * kedvezménnyel 17928 -- ugyanaz a szám, amit a régi teszt is ellenőriz.
   */
  it("a tétel- és a végösszeg-kedvezményt is a mai képlet szerint számítja, és mindkettőt elküldi", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    api.createSale.mockResolvedValue(saleResult());

    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));

    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: "Red Sea ReefMat 500 kedvezmény",
      }),
      { target: { value: "10" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Végösszeg kedvezmény" }),
      { target: { value: "20" } },
    );

    expect(screen.getAllByText(/17.928\s?Ft/)).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));

    await waitFor(() =>
      expect(api.createSale).toHaveBeenCalledWith("token-OWNER", {
        key: expect.any(String),
        paymentMethod: "CASH",
        discountPercent: 20,
        lines: [
          {
            variantId: "variant-1",
            quantity: 1,
            unitGross: 24900,
            discountPercent: 10,
          },
        ],
      }),
    );
  });

  it("a fizetési mód nagy gombjai a helyes CASH/CARD értéket küldik", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    api.createSale.mockResolvedValue(saleResult());

    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));

    fireEvent.click(screen.getByRole("button", { name: "Kártya" }));
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));

    await waitFor(() =>
      expect(api.createSale).toHaveBeenCalledWith(
        "token-OWNER",
        expect.objectContaining({ paymentMethod: "CARD" }),
      ),
    );
    expect(
      screen.queryByRole("button", { name: "Utalás" }),
    ).not.toBeInTheDocument();
  });

  /**
   * TASK pos-penztargep-kassza (Balázs): a CASH érték felirata "Pénztárgép",
   * és a három gomb alatt teljes szélességű "Kassza" gomb van, ami saját
   * fizetési módot (CASH_DESK) küld. MI PIROSÍT: ha a Kassza gomb CASH-t
   * küldene (a statisztikában összeolvadna a pénztárgéppel), ha az alapértelmezett
   * fizetés nem CASH maradna, vagy ha a gomb a három gomb rácsában állna.
   */
  it("a Pénztárgép az alapértelmezés (CASH), a Kassza külön sorban a három gomb alatt, mellette a Belső felhasználás", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    api.createSale.mockResolvedValue(saleResult());

    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));

    const cashButton = screen.getByRole("button", { name: "Pénztárgép" });
    const deskButton = screen.getByRole("button", { name: "Kassza" });
    expect(cashButton).toHaveAttribute("aria-pressed", "true");
    expect(deskButton).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Készpénz" })).toBeNull();
    // külön sorban a három gomb alatt, mellette a Belső felhasználás (Balázs 2026-11-20, kártya ec51e614)
    expect(deskButton.parentElement).not.toBe(cashButton.parentElement);
    expect(deskButton.parentElement?.className).toContain("grid-cols-2");
    expect(
      screen.getByRole("button", { name: "Belső felhasználás" }).parentElement,
    ).toBe(deskButton.parentElement);
    expect(
      cashButton.parentElement?.compareDocumentPosition(
        deskButton.parentElement!,
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await waitFor(() =>
      expect(api.createSale).toHaveBeenLastCalledWith(
        "token-OWNER",
        expect.objectContaining({ paymentMethod: "CASH" }),
      ),
    );
  });

  /**
   * A BELSŐ FELHASZNÁLÁS (kártya ec51e614). MI PIROSÍT: ha eladásként menne (createSale); ha megjegyzés nélkül is rögzítene, vagy
   * a csupa szóközt elfogadná; ha árat vagy kedvezményt küldene; ha kézi tétellel is engedné; ha rögzítés után a kosár, a
   * megjegyzés vagy a mód megmaradna; ha a napi lista nem kérné le, vagy nem mutatná a megjegyzést.
   */
  it("a Belső felhasználás megjegyzés nélkül nem rögzít; megjegyzéssel termék és mennyiség megy, ár nélkül, nem eladásként", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    api.createInternalUse.mockResolvedValue({
      detail: {
        id: "bfh-1",
        number: "BFH-0001",
        note: "bemutató akvárium",
        performedByName: "Teszt Felhasználó",
        occurredAt: new Date().toISOString(),
        totalCost: "15000.00",
        lines: [],
      },
      stockWarnings: [],
    });

    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    // the same search result twice: one cart line of 2
    const result = await screen.findByText("Red Sea ReefMat 500");
    fireEvent.click(result);
    fireEvent.click(result);

    fireEvent.click(screen.getByRole("button", { name: "Belső felhasználás" }));
    expect(screen.getByTestId("pos-internal-use-notice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Fizetés/ })).toBeNull();
    const record = screen.getByRole("button", {
      name: "Belső felhasználás rögzítése",
    });
    expect(record).toBeDisabled();
    const note = screen.getByRole("textbox", {
      name: /Miért vették ki\? \(kötelező\)/,
    });
    fireEvent.change(note, { target: { value: "   " } });
    expect(record).toBeDisabled();
    fireEvent.change(note, { target: { value: "  bemutató akvárium  " } });
    expect(record).toBeEnabled();
    fireEvent.click(record);

    await waitFor(() =>
      expect(api.createInternalUse).toHaveBeenCalledWith("token-OWNER", {
        key: expect.any(String),
        note: "bemutató akvárium",
        lines: [{ variantId: "variant-1", quantity: 2 }],
      }),
    );
    expect(api.createSale).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Belső felhasználás rögzítve: BFH-0001"),
    ).toBeInTheDocument();
    // the cart, the note and the mode are reset: the next customer is a sale again
    expect(screen.getByRole("button", { name: "Pénztárgép" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.queryByRole("textbox", { name: /Miért vették ki/ }),
    ).toBeNull();
    expect(screen.getByText("0 tétel")).toBeInTheDocument();
  });

  it("kézi tétellel a Belső felhasználás nem rögzíthető, és megmondja, mit kell kivenni", async () => {
    render(createElement(PilotPosTerminalPage));
    fireEvent.click(screen.getByRole("button", { name: "Kézi tétel" }));
    const form = within(screen.getByRole("form", { name: "Kézi tétel" }));
    fireEvent.change(form.getByRole("textbox", { name: "Megnevezés" }), {
      target: { value: "Vágott korall" },
    });
    fireEvent.change(form.getByRole("spinbutton", { name: "Darabszám" }), {
      target: { value: "1" },
    });
    fireEvent.change(
      form.getByRole("spinbutton", { name: "Bruttó egységár (Ft)" }),
      { target: { value: "1000" } },
    );
    fireEvent.click(form.getByRole("button", { name: "Hozzáadás a kosárhoz" }));

    fireEvent.click(screen.getByRole("button", { name: "Belső felhasználás" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Miért vették ki/ }), {
      target: { value: "teszt" },
    });
    expect(
      screen.getByText("Kézi tétel nem lehet belső felhasználás"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Belső felhasználás rögzítése" }),
    ).toBeDisabled();
  });

  it("a mai belső felhasználásokat külön listában mutatja, a megjegyzéssel és a beszerzési értékkel", async () => {
    api.listInternalUses.mockResolvedValue({
      ...emptySalesResponse,
      items: [
        {
          id: "bfh-1",
          number: "BFH-TODAY",
          note: "műhely, szivattyú-próba",
          performedByName: "Teszt Felhasználó",
          occurredAt: new Date().toISOString(),
          totalCost: null,
          lineCount: 2,
        },
      ],
    });
    render(createElement(PilotPosTerminalPage));
    const list = await screen.findByTestId("pos-internal-uses");
    expect(within(list).getByText("BFH-TODAY")).toBeInTheDocument();
    expect(
      within(list).getByText("műhely, szivattyú-próba"),
    ).toBeInTheDocument();
    expect(within(list).getByText("ár nélkül")).toBeInTheDocument();
    expect(api.listInternalUses.mock.calls[0]![1]).toEqual(
      api.listSales.mock.calls[0]![1],
    );
  });

  it("a Kassza gomb kiválasztva CASH_DESK-et küld a fizetésnél", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    api.createSale.mockResolvedValue(saleResult());

    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));

    const deskButton = screen.getByRole("button", { name: "Kassza" });
    fireEvent.click(deskButton);
    expect(deskButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Pénztárgép" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await waitFor(() =>
      expect(api.createSale).toHaveBeenCalledWith(
        "token-OWNER",
        expect.objectContaining({ paymentMethod: "CASH_DESK" }),
      ),
    );
  });

  /**
   * KÁRTYA cdc2771b (Balázs, 2026-10-08): az "Utalás" helyén "Számlázás" áll.
   * Nem rögzít eladást (a kiállított számla mozgatja a készletet), hanem a
   * kosarat a munkamenet-tárba teszi, és az Új számla oldalra visz a kulcsával.
   * A kedvezmények a sor bruttójában vannak, a pénztár végösszegével azonosan.
   */
  it("with site data blocked, the cart is not handed to the invoice and the page says why", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    navigation.push.mockReset();
    const blocked = vi
      .spyOn(window, "sessionStorage", "get")
      .mockImplementation(() => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      });
    try {
      render(createElement(PilotPosTerminalPage));
      fireEvent.change(
        screen.getByRole("textbox", { name: "Termék keresése" }),
        { target: { value: "reef" } },
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));
      fireEvent.click(screen.getByRole("button", { name: "Számlázás" }));
      fireEvent.click(
        screen.getByRole("button", { name: /^Tovább a számlához/ }),
      );
      expect(navigation.push).not.toHaveBeenCalled();
      expect(
        await screen.findByText(/A böngésző nem engedi a webhely-adatot/),
      ).toBeInTheDocument();
    } finally {
      blocked.mockRestore();
    }
  });

  it("a Számlázás eladás nélkül az Új számla oldalra viszi a kosarat, kedvezménnyel", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    window.sessionStorage.clear();

    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));
    fireEvent.click(
      screen.getAllByText("Red Sea ReefMat 500")[0]!.closest("button")!,
    );
    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: "Red Sea ReefMat 500 kedvezmény",
      }),
      { target: { value: "10" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Végösszeg kedvezmény" }),
      { target: { value: "20" } },
    );

    fireEvent.click(screen.getByRole("button", { name: "Számlázás" }));
    expect(
      screen.queryByRole("button", { name: /^Fizetés/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /^Tovább a számlához/ }),
    );

    expect(api.createSale).not.toHaveBeenCalled();
    expect(navigation.push).toHaveBeenCalledTimes(1);
    const target = new URL(
      navigation.push.mock.calls[0]![0] as string,
      "http://localhost",
    );
    expect(target.pathname).toBe("/penzugy/szamlazas/uj");
    const key = target.searchParams.get("pos");
    expect(key).toBeTruthy();
    expect(readPosInvoiceHandoff(() => window.sessionStorage, key!)).toEqual([
      {
        productId: "product-1",
        variantId: "variant-1",
        sku: "RS-RM500",
        productName: "Red Sea ReefMat 500",
        unit: "db",
        quantity: 2,
        vatRatePercent: "27",
        // 2 × 24 900 × 0,9 × 0,8
        lineGross: 35856,
      },
    ]);
  });

  /*
    A KÉZI TÉTEL (hétfői lista M3): megnevezés, darabszám, bruttó ár, készlet
    nélkül, de a végösszegben és a számlán benne. MI PIROSÍT: ha a kézi sor
    termékként (variantId-vel) menne a szervernek; ha kimaradna a végösszegből;
    ha készlet-figyelmeztetést adna; ha a számlára termékkel menne át; ha egy
    hiányos űrlap felkerülne a kosárba.
  */
  async function addManualLine(fields: {
    description: string;
    quantity: string;
    unitGross: string;
    vat?: string;
  }) {
    fireEvent.click(screen.getByRole("button", { name: "Kézi tétel" }));
    const form = within(screen.getByRole("form", { name: "Kézi tétel" }));
    fireEvent.change(form.getByRole("textbox", { name: "Megnevezés" }), {
      target: { value: fields.description },
    });
    fireEvent.change(form.getByRole("spinbutton", { name: "Darabszám" }), {
      target: { value: fields.quantity },
    });
    fireEvent.change(
      form.getByRole("spinbutton", { name: "Bruttó egységár (Ft)" }),
      { target: { value: fields.unitGross } },
    );
    if (fields.vat)
      fireEvent.change(form.getByRole("combobox", { name: "ÁFA" }), {
        target: { value: fields.vat },
      });
    fireEvent.click(form.getByRole("button", { name: "Hozzáadás a kosárhoz" }));
  }

  it("a kézi tétel készlet nélkül, a végösszegben, megnevezéssel és ÁFÁ-val megy az eladásba", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    api.createSale.mockResolvedValue(saleResult());
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));

    await addManualLine({
      description: "Akvárium beüzemelés",
      quantity: "2",
      unitGross: "5900",
      vat: "18",
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));

    expect(
      [
        screen.queryByRole("form", { name: "Kézi tétel" }),
        screen.getByText("Kézi tétel · 18% ÁFA · készlet nélkül"),
        screen.queryByTestId("pos-stock-warning"),
        // a hu-HU ezres-tagolás nem törő szóköz
        screen
          .getByRole("button", { name: /^Fizetés/ })
          .textContent?.replace(/\s/g, " "),
      ].map((found) => (typeof found === "string" ? found : found !== null)),
      "POS-WEB-MANUAL-CART",
    ).toEqual([false, true, false, "Fizetés · 36 700 Ft"]);

    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await waitFor(() => expect(api.createSale).toHaveBeenCalledTimes(1));
    expect(
      api.createSale.mock.calls[0]![1].lines,
      "POS-WEB-MANUAL-SALE",
    ).toEqual([
      {
        description: "Akvárium beüzemelés",
        vatRatePercent: 18,
        quantity: 2,
        unitGross: 5900,
        discountPercent: 0,
      },
      {
        variantId: "variant-1",
        quantity: 1,
        unitGross: 24900,
        discountPercent: 0,
      },
    ]);
  });

  it("a kézi tétel termék nélkül megy át a számlára", async () => {
    window.sessionStorage.clear();
    render(createElement(PilotPosTerminalPage));
    await addManualLine({
      description: "Szerviz kiszállás",
      quantity: "1",
      unitGross: "12700",
    });
    fireEvent.click(screen.getByRole("button", { name: "Számlázás" }));
    fireEvent.click(
      screen.getByRole("button", { name: /^Tovább a számlához/ }),
    );
    const key = new URL(
      navigation.push.mock.calls[0]![0] as string,
      "http://localhost",
    ).searchParams.get("pos")!;
    expect(
      readPosInvoiceHandoff(() => window.sessionStorage, key),
      "POS-WEB-MANUAL-INVOICE",
    ).toEqual([
      {
        productId: null,
        variantId: null,
        sku: "KÉZI",
        productName: "Szerviz kiszállás",
        unit: "db",
        quantity: 1,
        vatRatePercent: "27",
        lineGross: 12700,
      },
    ]);
    expect(api.createSale).not.toHaveBeenCalled();
  });

  it("hiányos kézi tétel nem kerül a kosárba, és megmondja, mi hiányzik", async () => {
    render(createElement(PilotPosTerminalPage));
    await addManualLine({ description: "  ", quantity: "1", unitGross: "100" });
    const missingName = screen.getByRole("alert").textContent;
    fireEvent.change(screen.getByRole("textbox", { name: "Megnevezés" }), {
      target: { value: "Munkadíj" },
    });
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Bruttó egységár (Ft)" }),
      { target: { value: "" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Hozzáadás a kosárhoz" }),
    );
    expect(
      [
        missingName,
        screen.getByRole("alert").textContent,
        screen.getByText("0 tétel") !== null,
      ],
      "POS-WEB-MANUAL-INVALID",
    ).toEqual([
      "Add meg a tétel megnevezését.",
      "Add meg a bruttó árat.",
      true,
    ]);
  });

  /**
   * KEREKÍTÉS (barracuda, #1642): a számla tételenként egész forintra kerekít,
   * ezért Számlázásnál a gombon a KEREKÍTETT sorok összege áll, nem a
   * kerekítetlen részösszeg szorozva a kosár-kedvezménnyel. A két páratlan ár
   * és a két kedvezmény úgy van választva, hogy a kettő eltérjen: 5127,435 +
   * 738,15 kerekítve 5127 + 738 = 5865, a régi képlet 5865,585 -> 5866.
   */
  it("Számlázásnál a gomb összege a forintra kerekített sorok összege", async () => {
    api.searchProducts.mockResolvedValue([
      {
        ...searchResult,
        productId: "product-a",
        variantId: "variant-a",
        sku: "AF-1",
        productName: "Aqua Forest Pro",
        grossPrice: "1999",
      },
      {
        ...searchResult,
        productId: "product-b",
        variantId: "variant-b",
        sku: "CM-1",
        productName: "Coral Mix",
        grossPrice: "777",
      },
    ]);
    window.sessionStorage.clear();

    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "a" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Aqua Forest Pro"));
    fireEvent.click(await screen.findByText("Coral Mix"));
    fireEvent.change(
      screen.getAllByRole("spinbutton", { name: "Mennyiség (db)" })[0]!,
      { target: { value: "3" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Aqua Forest Pro kedvezmény" }),
      { target: { value: "10" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Végösszeg kedvezmény" }),
      { target: { value: "5" } },
    );

    fireEvent.click(screen.getByRole("button", { name: "Számlázás" }));
    const button = screen.getByRole("button", { name: /^Tovább a számlához/ });
    expect(button.textContent).toMatch(/5\s?865\s?Ft$/);
    fireEvent.click(button);

    const key = new URL(
      navigation.push.mock.calls[0]![0] as string,
      "http://localhost",
    ).searchParams.get("pos")!;
    expect(
      readPosInvoiceHandoff(() => window.sessionStorage, key)!.map(
        (line) => line.lineGross,
      ),
    ).toEqual([5127, 738]);
  });

  it("billing.create jog nélkül a Számlázás nem jelenik meg, a választó kétgombos", async () => {
    auth.session = sessionWithRole("WAREHOUSE");
    render(createElement(PilotPosTerminalPage));

    const cashButton = await screen.findByRole("button", {
      name: "Pénztárgép",
    });
    expect(
      screen.queryByRole("button", { name: "Számlázás" }),
    ).not.toBeInTheDocument();
    expect(cashButton.parentElement?.className).toContain("grid-cols-2");
  });

  /**
   * KALIBRÁCIÓ (kártya 5bf263a2, Balázs képe, 2026-09-25 16:21): az ELSŐ
   * verzió `PilotSegmentedControl`-t használt (kis, tömör pill-váltó,
   * `bg-pilot-grey-100 p-0.5` burok, `px-3 py-1` gombok) a terv három NAGY
   * gombja helyett. Ez az állítás a JAVÍTOTT alakra megy: három önálló
   * gomb egy `grid-cols-3` rácsban, `py-2.5` (nem `py-1`) magassággal, a
   * kiválasztott aqua háttérrel. Visszaállítva a régi kódra (git stash) ez
   * az assertion PIROSRA VÁLT: a burok-osztály jelen van, a gomb-osztály
   * `py-1`.
   */
  it("a fizetési mód VÁLASZTÓJA három nagy gomb, nem a kis szegmentált pill-váltó", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);

    const { container } = render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));

    expect(
      container.querySelector(".bg-pilot-grey-100.p-0\\.5"),
    ).not.toBeInTheDocument();

    const cashButton = screen.getByRole("button", { name: "Pénztárgép" });
    expect(cashButton.className).toContain("py-2.5");
    expect(cashButton.className).toContain("bg-pilot-aqua-600");

    const cardButton = screen.getByRole("button", { name: "Kártya" });
    expect(cardButton.className).toContain("py-2.5");
    expect(cardButton.className).not.toContain("bg-pilot-aqua-600");

    const paymentGrid = cashButton.parentElement;
    expect(paymentGrid?.className).toContain("grid-cols-3");
  });

  /*
    AZ ÜRES MENTA DOBOZ (acropora 2. söprés, /pos 390 px): a kereső alatti visszajelző sor a hely lefoglalása
    miatt mindig ott áll, de a menta háttér eddig üresen is látszott, és kósza elemnek tűnt. A háttér most csak
    akkor jelenik meg, ha van mit mondani (hozzáadás után). MI PIROSÍT: ha az üres sor újra színes hátteret kap,
    vagy a hozzáadás után a háttér elmarad.
  */
  it("a visszajelző sor menta háttere csak hozzáadás után látszik, az üres sor átlátszó", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    render(createElement(PilotPosTerminalPage));
    expect(screen.getByRole("status").className).not.toContain(
      "bg-pilot-aqua-50",
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));
    expect(screen.getByRole("status").className).toContain("bg-pilot-aqua-50");
  });

  /**
   * KÁRTYA 18c5f3a3 (Balázs, 2026-10-02): több tételnél az új sor a lista
   * ALJÁRA került, nem látszott, hogy a kattintás hatott, és a kolléga újra
   * kattintott. Ez az állítás a látható visszajelzést méri: azonos termék
   * kétszer -> EGY sor 2 darabbal, a kereső alatti állapotsor kiírja a
   * darabszámot, a sor kiemelt, és a fókusz a keresőn marad. MI PIROSÍT:
   * ha a hozzáadás csendben menne (nincs állapotsor, nincs kiemelés), vagy a
   * fókusz a találat-gombon maradna.
   */
  it("azonos termék kétszer: egy sor 2 db, látható visszajelzés, kiemelt sor, fókusz a keresőn", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);

    const { container } = render(createElement(PilotPosTerminalPage));
    const search = screen.getByRole("textbox", { name: "Termék keresése" });
    fireEvent.change(search, { target: { value: "reef" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    const result = await screen.findByText("Red Sea ReefMat 500");
    fireEvent.click(result);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Hozzáadva: Red Sea ReefMat 500. A kosárban: 1 db",
    );

    // A real click moves focus to the clicked button; `fireEvent.click`
    // does not, so without this the search box would keep its autoFocus
    // and the focus assertion below could not fail.
    const resultButton = screen
      .getAllByText("Red Sea ReefMat 500")[0]!
      .closest("button")!;
    resultButton.focus();
    expect(document.activeElement).toBe(resultButton);
    fireEvent.click(resultButton);

    const rows = container.querySelectorAll("[data-variant-id]");
    expect(rows).toHaveLength(1);
    expect(
      screen.getByRole("spinbutton", { name: "Mennyiség (db)" }),
    ).toHaveValue(2);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Hozzáadva: Red Sea ReefMat 500. A kosárban: 2 db",
    );
    expect(rows[0]).toHaveAttribute("data-just-added", "true");
    expect(document.activeElement).toBe(search);
  });

  /**
   * A kiemelés és az állapotsor RÖVID ideig áll, utána eltűnik -- különben
   * a következő hozzáadás nem lenne megkülönböztethető az előzőtől. A
   * kattintás ELŐTT kapcsolunk ál-időzítőre, hogy a hatás által indított
   * `setTimeout` már az ál-órára kerüljön. MI PIROSÍT: ha a kiemelés
   * örökre a soron maradna.
   */
  it("a kiemelés és a visszajelzés a megadott idő után eltűnik", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);

    const { container } = render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    const result = await screen.findByText("Red Sea ReefMat 500");

    vi.useFakeTimers();
    try {
      fireEvent.click(result);
      const row = container.querySelector("[data-variant-id]");
      expect(row).toHaveAttribute("data-just-added", "true");

      act(() => {
        vi.advanceTimersByTime(CART_ADD_HIGHLIGHT_MS - 1);
      });
      expect(row).toHaveAttribute("data-just-added", "true");

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(row).not.toHaveAttribute("data-just-added");
      expect(screen.getByRole("status")).toHaveTextContent("");
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * A FIX HELYŰ LÁBRÉSZ: a görgetés a tétel-listán van, a Fizetés gomb és a
   * végösszeg a listán KÍVÜL, külön, nem zsugorodó blokkban. Az állítás a
   * szerkezetet és az `lg` felett érvényes osztályokat méri; magát a
   * görgetést happy-dom nem rajzolja ki (nincs elrendezés), az a kézi
   * próba dolga. MI PIROSÍT: ha a Fizetés gomb a görgetett listába
   * kerülne, vagy a lista nem kapna saját görgetést, vagy a kártya nem
   * lenne a látótér magasságára korlátozva.
   */
  it("a hozzáadott sorra a lista odagörget", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    // nothing is laid out here: the row stands 400 px below the top of a 300 px high list
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return this.dataset.variantId
          ? new DOMRect(0, 500, 300, 120)
          : new DOMRect(0, 100, 300, 300);
      });
    try {
      render(createElement(PilotPosTerminalPage));
      fireEvent.change(
        screen.getByRole("textbox", { name: "Termék keresése" }),
        { target: { value: "reef" } },
      );
      fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));
      await waitFor(() =>
        expect(screen.getByTestId("pos-cart-lines").scrollTop).toBe(220),
      );
    } finally {
      rect.mockRestore();
    }
  });

  it("a tétel-lista külön görget, az összesítő és a Fizetés gomb a listán kívül, fix helyen áll", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);

    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));

    const lines = screen.getByTestId("pos-cart-lines");
    const footer = screen.getByTestId("pos-cart-footer");
    const payButton = screen.getByRole("button", { name: /^Fizetés/ });

    expect(lines.className).toContain("lg:overflow-y-auto");
    expect(lines.className).toContain("lg:min-h-0");
    expect(lines.className).toContain("lg:flex-1");
    expect(lines.contains(payButton)).toBe(false);
    expect(footer.contains(payButton)).toBe(true);
    expect(footer.className).toContain("shrink-0");
    expect(lines.parentElement).toBe(footer.parentElement);
    expect(lines.parentElement?.className).toContain(
      "lg:h-[min(830px,calc(100dvh-12.5rem))]",
    );
    // Below lg the list must not become a second scroll area inside the
    // scrolling page: no unprefixed overflow or height cap on it.
    expect(lines.className).not.toMatch(/(^|\s)overflow-y-auto/);
    expect(lines.className).not.toMatch(/(^|\s)max-h-/);
  });
  it("összeadja az azonos változat ÖSSZES darabját; nem hasonlít más változatot és kihagyja a csomagot", () => {
    const line = { ...searchResult, quantity: 0.6, currentStock: "1" };
    const warnings = getCartStockWarnings([
      line,
      line,
      { ...line, variantId: "other", quantity: 0.8 },
      { ...line, variantId: "package", quantity: 99, isPackageProduct: true },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      variantId: "variant-1",
      quantity: 1.2,
    });
    expect(getCartStockWarnings([{ ...line, quantity: 1 }])).toHaveLength(0);
    expect(
      getCartStockWarnings([{ ...line, currentStock: "-1" }]),
    ).toHaveLength(1);
  });

  /*
    A KÉSZLET NÉLKÜLI TERMÉK (kártya 94f8e5d0, Balázs 2026-12-12). MI PIROSÍT: ha a készlet nélküli termék is készlettúllépést jelezne (a keresési készlete 0); ha a találati sor "Készlet: 0 db"-ot
    írna ahelyett, hogy "Készlet nélkül"; ha a készletkezelt termék ezt a feliratot kapná.
  */
  it("a készlet nélküli termék nem ad készlettúllépés-figyelmeztetést, a találati sor készlet nélkülinek mondja", async () => {
    const water = {
      ...searchResult,
      variantId: "variant-water",
      sku: "ACR-L-000200",
      productName: "Ozmózisvíz",
      currentStock: "0",
      stockTracked: false,
    };
    api.searchProducts.mockResolvedValue([water]);
    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "víz" },
    });
    const result = (await screen.findByText("Ozmózisvíz")).closest("button")!;
    expect(result).toHaveTextContent("Készlet nélkül");
    expect(result).not.toHaveTextContent("Készlet: 0");
    fireEvent.click(result);
    fireEvent.click(result);
    expect(screen.queryByTestId("pos-stock-warning")).not.toBeInTheDocument();
    expect(
      getCartStockWarnings([{ ...water, quantity: 5, manual: undefined }]),
    ).toHaveLength(0);
    // a készletkezelt, azonos készletű termék ugyanitt figyelmeztet
    expect(
      getCartStockWarnings([
        { ...water, quantity: 5, stockTracked: undefined },
      ]),
    ).toHaveLength(1);
  });

  it("készlettúllépés előtt figyelmeztet, mennyiségcsökkentéskor eltűnik, és nem tiltja az eladást", async () => {
    api.searchProducts.mockResolvedValue([
      { ...searchResult, currentStock: "1" },
    ]);
    api.createSale.mockResolvedValue({
      ...saleResult(),
      stockWarnings: [
        {
          sku: searchResult.sku,
          productName: searchResult.productName,
          resultingQty: "-1",
        },
      ],
    });
    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "RS-RM500" },
    });
    const result = (await screen.findByText(searchResult.productName)).closest(
      "button",
    )!;
    fireEvent.click(result);
    expect(screen.queryByTestId("pos-stock-warning")).not.toBeInTheDocument();
    fireEvent.click(result);
    expect(screen.getByTestId("pos-stock-warning")).toHaveTextContent(
      "kosár 2 db, készlet 1 db",
    );
    expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeEnabled();
    const quantity = screen.getByRole("spinbutton", { name: "Mennyiség (db)" });
    fireEvent.change(quantity, { target: { value: "1" } });
    expect(screen.queryByTestId("pos-stock-warning")).not.toBeInTheDocument();
    fireEvent.change(quantity, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    expect(
      await screen.findByText(/Figyelem, negatívba fordult/),
    ).toBeInTheDocument();
    expect(api.createSale).toHaveBeenCalledWith(
      "token-OWNER",
      expect.objectContaining({
        lines: [expect.objectContaining({ quantity: 2 })],
      }),
    );
  });

  it("csomagra nincs előzetes warning; a hiányzó ÁFA a footerben látható és tilt", async () => {
    api.searchProducts.mockResolvedValue([
      {
        ...searchResult,
        currentStock: "0",
        isPackageProduct: true,
        vatRate: null,
      },
    ]);
    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "csomag" },
    });
    fireEvent.click(await screen.findByText(searchResult.productName));
    expect(screen.queryByTestId("pos-stock-warning")).not.toBeInTheDocument();
    expect(screen.getByTestId("pos-cart-footer")).toHaveTextContent(
      "Nincs beállítva ÁFA kulcs ehhez a termékhez: RS-RM500",
    );
    expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeDisabled();
    expect(api.createSale).not.toHaveBeenCalled();
  });

  it("a mai napot és 10 sort kér le; a listából a részletre navigál", async () => {
    api.listSales.mockResolvedValue({
      ...emptySalesResponse,
      items: [
        {
          id: "today",
          orderNumber: "POS-TODAY",
          createdAt: new Date().toISOString(),
          paymentMethod: "CARD",
          totalGross: "100",
          lineCount: 1,
        },
      ],
    });
    render(createElement(PilotPosTerminalPage));
    fireEvent.click(await screen.findByText("POS-TODAY"));
    expect(navigation.push).toHaveBeenCalledWith("/pos/today");
    const query = api.listSales.mock.calls[0]![1];
    const now = new Date();
    expect(query).toEqual({
      page: 1,
      pageSize: 10,
      createdFrom: new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
      ).toISOString(),
      createdTo: new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
      ).toISOString(),
    });
  });

  it("a szerver elutasítása a footerben marad, a kosár megmarad és javítva újra küldhető, új kulccsal", async () => {
    api.searchProducts.mockResolvedValue([searchResult]);
    api.createSale.mockRejectedValue(new ApiError("Teszt mentési hiba", 400));
    render(createElement(PilotPosTerminalPage));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    fireEvent.click(await screen.findByText(searchResult.productName));
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    expect(await screen.findByText("Teszt mentési hiba")).toBeInTheDocument();
    expect(screen.getByTestId("pos-cart-footer")).toHaveTextContent(
      "Teszt mentési hiba",
    );
    expect(
      screen.getByRole("spinbutton", { name: "Mennyiség (db)" }),
    ).toHaveValue(1);
    const pay = screen.getByRole("button", { name: /^Fizetés/ });
    expect(pay).toBeEnabled();
    fireEvent.click(pay);
    await waitFor(() => expect(api.createSale).toHaveBeenCalledTimes(2));
    const keys = api.createSale.mock.calls.map(
      (call) => (call[1] as { key: string }).key,
    );
    expect(keys[1]).not.toBe(keys[0]);
  });
  it("éjfélkor törli a tegnapi listát és az új nap 10 eladását kéri", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 4, 23, 59, 59));
    try {
      api.listSales.mockResolvedValueOnce({
        ...emptySalesResponse,
        items: [
          {
            id: "yesterday",
            orderNumber: "POS-YESTERDAY",
            createdAt: new Date().toISOString(),
            paymentMethod: "CARD",
            totalGross: "100",
            lineCount: 1,
          },
        ],
      });
      api.listSales.mockImplementationOnce(() => new Promise(() => {}));
      await act(async () => {
        render(createElement(PilotPosTerminalPage));
      });
      expect(screen.getByText("POS-YESTERDAY")).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByText("POS-YESTERDAY")).not.toBeInTheDocument();
      expect(api.listSales).toHaveBeenCalledTimes(2);
      expect(api.listSales.mock.calls[1]![1]).toEqual({
        page: 1,
        pageSize: 10,
        createdFrom: new Date(2026, 9, 5).toISOString(),
        createdTo: new Date(2026, 9, 6).toISOString(),
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * A VEVŐ-MEZŐ (e295215d, 3. szelet; Balázs 2026-12-02: a bolti és a webshop pont közös egyenleg). A vevőszám beírva vagy a QR beolvasva
 * (a szkenner billentyűzetként ír, Enterrel zár), a találat az eladás vevője, és az eladás utáni sor megmondja, mi lett a ponttal.
 * MI PIROSÍT: ha a vevő nem megy át az eladással, ha a találat az eladás után ott marad (a következő vevő előtt), vagy ha a pont
 * nem írható jóvá és az eladó ezt nem látja.
 */
describe("PilotPosTerminalPage: a vevő-mező és a hűségpont", () => {
  // the customer field shows only where the server serves the loyalty card (`LOYALTY_CARD=on`, acrobot 65143)
  beforeEach(() => {
    auth.session = {
      ...sessionWithRole("OWNER"),
      navigation: [{ id: "pos-loyalty", surfaces: ["web"] }],
    };
  });

  it("shows no customer field where the loyalty card is off (no served feature)", async () => {
    auth.session = sessionWithRole("OWNER");
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("pos-customer")).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "Vevőszám vagy QR" }),
    ).toBeNull();
  });

  const customer: PosCustomerLookup = {
    id: "os-cus-1",
    customerNumber: "VEVO-0001",
    name: "Teszt Vevő",
    email: "teszt@example.com",
    loyaltyBalance: 120,
    redemption: null,
  };

  async function cartWithOneProduct() {
    api.searchProducts.mockResolvedValue([searchResult]);
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));
  }

  const scan = (number: string) => {
    const field = screen.getByRole("textbox", { name: "Vevőszám vagy QR" });
    fireEvent.change(field, { target: { value: number } });
    fireEvent.keyDown(field, { key: "Enter" });
  };

  it("a vevőszám Enterrel keres, a találat kiírja a nevet, a számot és az egyenleget, és a vevő megy az eladással", async () => {
    api.lookupCustomer.mockResolvedValue(customer);
    api.createSale.mockResolvedValue({
      ...saleResult(),
      loyalty: { state: "ACCRUED", points: 747, reason: null },
    });
    await cartWithOneProduct();

    scan(" VEVO-0001 ");
    await waitFor(() =>
      expect(api.lookupCustomer).toHaveBeenCalledWith(
        "token-OWNER",
        "VEVO-0001",
      ),
    );
    const chosen = await screen.findByTestId("pos-customer-chosen");
    expect(within(chosen).getByText("Teszt Vevő")).toBeInTheDocument();
    expect(chosen).toHaveTextContent("VEVO-0001 · teszt@example.com");
    expect(chosen).toHaveTextContent("Egyenleg: 120 pont");

    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await waitFor(() =>
      expect(api.createSale).toHaveBeenCalledWith(
        "token-OWNER",
        expect.objectContaining({ customerId: "os-cus-1" }),
      ),
    );
    // az eladás után a sor megmondja, mi lett a ponttal, és a vevő nem marad a következő eladáson
    expect(
      await screen.findByText(/Hűségpont jóváírva: 747 pont\./),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("pos-customer-chosen")).not.toBeInTheDocument();
  });

  it("a fizetés megvárja a vevő keresését: a vevő arra az eladásra kerül, amelyhez beolvasták", async () => {
    let found: (value: PosCustomerLookup) => void = () => undefined;
    api.lookupCustomer.mockReturnValueOnce(
      new Promise((resolve) => {
        found = resolve;
      }),
    );
    api.createSale.mockResolvedValue(saleResult());
    await cartWithOneProduct();
    scan("VEVO-0001");
    expect(
      await screen.findByRole("button", { name: "Vevő keresése…" }),
    ).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^Fizetés/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Belső felhasználás" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Miért vették ki/ }), {
      target: { value: "Bolti minta" },
    });
    expect(
      screen.getByRole("button", { name: "Belső felhasználás rögzítése" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Kártya" }));

    await act(async () => found(customer));
    const pay = screen.getByRole("button", { name: /^Fizetés/ });
    expect(pay).toBeEnabled();
    fireEvent.click(pay);
    await waitFor(() =>
      expect(api.createSale).toHaveBeenCalledWith(
        "token-OWNER",
        expect.objectContaining({ customerId: "os-cus-1" }),
      ),
    );
  });

  it("ha a kapcsolat megszakad, a keresés magától feladja, és a fizetés kinyílik", async () => {
    const real =
      await vi.importActual<typeof import("@/lib/api/pos")>("@/lib/api/pos");
    api.lookupCustomer.mockImplementation(real.posApi.lookupCustomer);
    const clock = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(clock.signal);
    // no answer ever comes: only the signal ends it
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener("abort", () =>
              reject(init.signal!.reason),
            ),
          ),
      ),
    );
    try {
      await cartWithOneProduct();
      scan("VEVO-0001");
      await screen.findByRole("button", { name: "Vevő keresése…" });
      expect(timeout).toHaveBeenCalledWith(8_000);
      clock.abort(new DOMException("signal timed out", "TimeoutError"));
      expect(await screen.findByTestId("pos-customer-error")).toHaveTextContent(
        "A szerver nem érhető el.",
      );
      expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeEnabled();
    } finally {
      timeout.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("a vevő keresésének hibája után a fizetés vevő nélkül is mehet", async () => {
    api.lookupCustomer.mockRejectedValue(new Error("Nincs ilyen vevőszám."));
    await cartWithOneProduct();
    scan("VEVO-9999");
    await screen.findByText("Nincs ilyen vevőszám.");
    expect(screen.getByRole("button", { name: /^Fizetés/ })).toBeEnabled();
  });

  it("vevő nélkül az eladás nem küld customerId-t", async () => {
    api.createSale.mockResolvedValue(saleResult());
    await cartWithOneProduct();
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await waitFor(() => expect(api.createSale).toHaveBeenCalled());
    expect(api.createSale.mock.calls[0]![1]).not.toHaveProperty("customerId");
    expect(api.lookupCustomer).not.toHaveBeenCalled();
  });

  it("ismeretlen vevőszám: a szerver szövege áll ott, és nincs kiválasztott vevő", async () => {
    api.lookupCustomer.mockRejectedValue(new Error("Nincs ilyen vevőszám."));
    await cartWithOneProduct();
    scan("NINCS");
    expect(await screen.findByTestId("pos-customer-error")).toHaveTextContent(
      "Nincs ilyen vevőszám.",
    );
    expect(screen.queryByTestId("pos-customer-chosen")).not.toBeInTheDocument();
  });

  it("a vevő e-mail nélkül: a mező előre szól, hogy a pont nem írható jóvá; az egyenleg nélküli vevő is választható", async () => {
    api.lookupCustomer.mockResolvedValue({
      ...customer,
      email: null,
      loyaltyBalance: null,
      redemption: null,
    });
    await cartWithOneProduct();
    scan("VEVO-0001");
    const chosen = await screen.findByTestId("pos-customer-chosen");
    expect(chosen).toHaveTextContent(
      "Nincs e-mail-címe: a pont nem írható jóvá.",
    );
    fireEvent.click(
      within(chosen).getByRole("button", { name: "Vevő levétele" }),
    );
    expect(screen.queryByTestId("pos-customer-chosen")).not.toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Vevőszám vagy QR" }),
    ).toBeInTheDocument();
  });

  it("egy vevő, akinek még nincs egyenlege a webshopban, ezt írja ki", async () => {
    api.lookupCustomer.mockResolvedValue({ ...customer, loyaltyBalance: null });
    await cartWithOneProduct();
    scan("VEVO-0001");
    expect(await screen.findByTestId("pos-customer-chosen")).toHaveTextContent(
      "Még nincs pont-egyenlege a webshopban.",
    );
  });

  it("a UNAS-egyenleg útjának mondatai: próbafuttatás, eltérés, és a három UNAS-ok (c6607f50)", () => {
    expect(
      loyaltySentence({ state: "DRY_RUN", points: 300, reason: "WRITE_OFF" }),
    ).toBe(
      "Próbafuttatás: 300 pont járna a webshop-egyenlegre, írás nem történt.",
    );
    expect(
      loyaltySentence({
        state: "DIVERGED",
        points: 300,
        reason: "READBACK_MISMATCH",
      }),
    ).toMatch(/kézi ellenőrzésre vár/);
    expect(
      loyaltySentence({
        state: "SKIPPED",
        points: 300,
        reason: "NO_UNAS_ACCOUNT",
      }),
    ).toMatch(/nincs webshop-fiók \(300 pont járna\)/);
    expect(
      loyaltySentence({
        state: "SKIPPED",
        points: 5,
        reason: "UNAS_AMBIGUOUS",
      }),
    ).toMatch(/két webshop-fiók/);
    expect(
      loyaltySentence({
        state: "SKIPPED",
        points: 5,
        reason: "BALANCE_UNKNOWN",
      }),
    ).toMatch(/nem adta meg a pontegyenleget/);
  });

  it("a hűségpont mondata: jóváírva, később, és minden ok kimondva (a nem jóváírható pontot az eladó látja)", () => {
    expect(
      loyaltySentence({ state: "ACCRUED", points: 300, reason: null }),
    ).toBe("Hűségpont jóváírva: 300 pont.");
    expect(
      loyaltySentence({ state: "PENDING", points: 0, reason: null }),
    ).toMatch(/később megy át/);
    expect(
      loyaltySentence({ state: "SKIPPED", points: 300, reason: "NO_EMAIL" }),
    ).toMatch(/nincs e-mail-címe \(300 pont járna\)/);
    expect(
      loyaltySentence({ state: "SKIPPED", points: 0, reason: "ACCRUAL_OFF" }),
    ).toMatch(/nincs bekapcsolva/);
    expect(
      loyaltySentence({
        state: "SKIPPED",
        points: 0,
        reason: "BELOW_ONE_POINT",
      }),
    ).toMatch(/egy pontot/);
    expect(
      loyaltySentence({ state: "SKIPPED", points: 5, reason: "LINK_CONFLICT" }),
    ).toMatch(/ütközik/);
    expect(
      loyaltySentence({
        state: "SKIPPED",
        points: 5,
        reason: "NO_MEDUSA_CUSTOMER",
      }),
    ).toMatch(/nem ismeri/);
    expect(
      loyaltySentence({ state: "SKIPPED", points: 5, reason: "GAVE_UP" }),
    ).toMatch(/többszöri próba/);
  });
});

describe("PilotPosTerminalPage: a pont beváltása a pénztárnál (e295215d, 4. szelet)", () => {
  // the customer field (and so the redemption box) shows only where the server serves the loyalty card (`LOYALTY_CARD=on`, acrobot 65143)
  beforeEach(() => {
    auth.session = {
      ...sessionWithRole("OWNER"),
      navigation: [{ id: "pos-loyalty", surfaces: ["web"] }],
    };
  });

  // a keresett termék ára 24 900 Ft: az 50% plafon 12 450 pont, a minimum rendelés 5 000 Ft
  const rules = {
    pointValueHuf: 1,
    minPoints: 100,
    minOrderHuf: 5000,
    maxPercent: 50,
  };
  const customer: PosCustomerLookup = {
    id: "os-cus-1",
    customerNumber: "VEVO-0001",
    name: "Teszt Vevő",
    email: "teszt@example.com",
    loyaltyBalance: 3000,
    redemption: rules,
  };

  async function readyWith(found: PosCustomerLookup) {
    api.lookupCustomer.mockResolvedValue(found);
    api.searchProducts.mockResolvedValue([searchResult]);
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("textbox", { name: "Termék keresése" }), {
      target: { value: "reef" },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    fireEvent.click(await screen.findByText("Red Sea ReefMat 500"));
    const field = screen.getByRole("textbox", { name: "Vevőszám vagy QR" });
    fireEvent.change(field, { target: { value: "VEVO-0001" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await screen.findByTestId("pos-customer-chosen");
  }

  const pointsField = () =>
    screen.getByRole("spinbutton", { name: "Beváltott pont" });

  it("a beváltás-mező csak akkor jelenik meg, ha a szerver szabályt adott és van egyenleg; különben nincs", async () => {
    await readyWith({ ...customer, redemption: null });
    expect(screen.queryByTestId("pos-redeem")).not.toBeInTheDocument();
  });

  it("egyenleg nélkül sincs mező", async () => {
    await readyWith({ ...customer, loyaltyBalance: 0 });
    expect(screen.queryByTestId("pos-redeem")).not.toBeInTheDocument();
  });

  it("a pont levonja a fizetendőt és a Fizetés gomb összegét, és a pont meg a kulcs megy az eladással", async () => {
    api.createSale.mockResolvedValue({
      ...saleResult(),
      detail: {
        ...saleResult().detail,
        loyaltyRedeemedPoints: 1000,
        loyaltyRedeemedHuf: "1000",
      },
    });
    await readyWith(customer);
    fireEvent.change(pointsField(), { target: { value: "1000" } });
    expect(screen.getByTestId("pos-redeem-value")).toHaveTextContent("1");
    const pay = screen.getByRole("button", { name: /^Fizetés/ });
    expect(pay.textContent).toMatch(/23\s?900/);
    fireEvent.click(pay);
    await waitFor(() => expect(api.createSale).toHaveBeenCalled());
    const sent = api.createSale.mock.calls[0]![1] as {
      loyaltyRedeem: { points: number; key: string };
    };
    expect(sent.loyaltyRedeem.points).toBe(1000);
    expect(sent.loyaltyRedeem.key).toMatch(/^pos-[A-Za-z0-9-]{8,}$/);
    expect(
      await screen.findByText(/Pontból fizetve: 1000 pont\./),
    ).toBeInTheDocument();
    // a következő eladáson a vevő és a pont nem marad
    expect(screen.queryByTestId("pos-redeem")).not.toBeInTheDocument();
  });

  it("a Mind gomb a legtöbbet adja, amit a szabály elfogad: az egyenleget, ha az kevesebb a plafonnál", async () => {
    await readyWith(customer);
    fireEvent.click(screen.getByRole("button", { name: "Mind" }));
    expect((pointsField() as HTMLInputElement).value).toBe("3000");
    expect(screen.queryByTestId("pos-redeem-error")).not.toBeInTheDocument();
  });

  it("a szabályt sértő pont megmondja az okot, és a Fizetés nem megy el", async () => {
    await readyWith(customer);
    fireEvent.change(pointsField(), { target: { value: "50" } });
    expect(await screen.findByTestId("pos-redeem-error")).toHaveTextContent(
      /Legalább 100 pont/,
    );
    const pay = screen.getByRole("button", { name: /^Fizetés/ });
    expect(pay).toBeDisabled();
    fireEvent.click(pay);
    expect(api.createSale).not.toHaveBeenCalled();
  });

  it("pont nélkül az eladás nem visz loyaltyRedeem mezőt", async () => {
    api.createSale.mockResolvedValue(saleResult());
    await readyWith(customer);
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await waitFor(() => expect(api.createSale).toHaveBeenCalled());
    expect(api.createSale.mock.calls[0]![1]).not.toHaveProperty(
      "loyaltyRedeem",
    );
  });

  it("elveszett válasz után ugyanaz a beváltás megy újra; a szerver elutasítása után a pont új kulccsal", async () => {
    api.createSale
      .mockRejectedValueOnce(new ApiError("A szerver nem érhető el.", 0))
      .mockRejectedValueOnce(
        new ApiError("Ez a beváltási kísérlet már lezárult.", 409),
      )
      .mockResolvedValue(saleResult());
    await readyWith(customer);
    fireEvent.change(pointsField(), { target: { value: "1000" } });
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: /^Újrapróbálás/ }),
    );
    // refused: the customer and the points are still there, and the next request takes them under a new key
    await screen.findByText(/már lezárult/);
    expect(pointsField()).toHaveValue(1000);
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await screen.findByText(/Eladás rögzítve/);
    const sent = api.createSale.mock.calls.map((call) => call[1]) as {
      key: string;
      loyaltyRedeem: { key: string };
    }[];
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]!.key).not.toBe(sent[0]!.key);
    expect(sent[2]!.loyaltyRedeem.key).not.toBe(sent[0]!.loyaltyRedeem.key);
  });

  it("belső felhasználásnál és számlázásnál nincs beváltás-mező", async () => {
    await readyWith(customer);
    // a mező előbb ott van (különben a hiány semmit nem bizonyítana), a belső felhasználásra váltva eltűnik
    expect(screen.getByTestId("pos-redeem")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Belső felhasználás" }));
    expect(screen.queryByTestId("pos-redeem")).not.toBeInTheDocument();
  });
});

/*
  A LOST ANSWER AT THE TILL (53db2255), through the REAL client. WHAT TURNS IT RED: the next press sends a new request, so the same goods
  are recorded twice; the cart can be changed while it is not known whether it was recorded; the lock stays after the server's answer.
*/
describe("PilotPosTerminalPage: a lost answer", () => {
  const answer = (status: number, body: unknown) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
    });
  let fetched: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const real =
      await vi.importActual<typeof import("@/lib/api/pos")>("@/lib/api/pos");
    api.createSale.mockImplementation(real.posApi.createSale);
    api.createInternalUse.mockImplementation(real.posApi.createInternalUse);
    api.searchProducts.mockResolvedValue([searchResult]);
    fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
  });
  afterEach(() => vi.unstubAllGlobals());

  const bodies = () =>
    fetched.mock.calls.map(
      (call) =>
        JSON.parse((call[1] as RequestInit).body as string) as {
          key: string;
        },
    );
  const search = () => screen.getByRole("textbox", { name: "Termék keresése" });
  async function withCart() {
    render(createElement(PilotPosTerminalPage));
    fireEvent.change(search(), { target: { value: "reef" } });
    fireEvent.click(await screen.findByText(searchResult.productName));
  }

  it("a sale: the cart is locked and only the same request goes again, until the recorded sale comes back", async () => {
    fetched
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // the proxy, while the server behind it is being replaced
      .mockResolvedValueOnce(answer(404, "404 page not found"))
      .mockResolvedValueOnce(answer(201, '{"detail":{"id":"sa'))
      .mockResolvedValueOnce(answer(201, saleResult()));
    await withCart();
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));

    for (let times = 2; times <= 4; times++) {
      const again = await screen.findByRole("button", {
        name: /^Újrapróbálás · /,
      });
      await waitFor(() => expect(again).toBeEnabled());
      expect(
        screen.getByText("Nem tudni, hogy az eladás rögzült-e"),
      ).toBeVisible();
      expect(screen.queryByText(/JSON|Unexpected|Unterminated/)).toBeNull();
      // nothing that could make it another cart, or a second sale
      expect(search()).toBeDisabled();
      expect(
        screen.getByRole("spinbutton", { name: "Mennyiség (db)" }),
      ).toBeDisabled();
      expect(
        screen.getByRole("button", { name: /eltávolítása$/ }),
      ).toBeDisabled();
      expect(screen.getByRole("button", { name: "Kézi tétel" })).toBeDisabled();
      expect(screen.queryByRole("button", { name: /^Fizetés/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "Kártya" })).toBeNull();
      expect(
        screen.queryByRole("spinbutton", { name: "Végösszeg kedvezmény" }),
      ).toBeNull();
      // a real press takes the focus along, fireEvent does not
      again.focus();
      expect(search()).not.toHaveFocus();
      fireEvent.click(again);
      await waitFor(() => expect(fetched).toHaveBeenCalledTimes(times));
    }

    await screen.findByText("Eladás rögzítve: POS-0001");
    // the repeat's answer carries no stock warnings: that is not "the stock is fine"
    expect(
      screen.getByText(/negatívba fordult-e valamelyik készlet/),
    ).toBeVisible();
    const sent = bodies();
    expect(sent[0]!.key).toMatch(POS_REQUEST_KEY_PATTERN);
    for (const body of sent) expect(body).toEqual(sent[0]);
    expect(screen.getByText(/A kosár üres/)).toBeVisible();
    // the next customer: the scanner's field is open and has the focus
    expect(search()).toBeEnabled();
    // an effect after the render gives it back: the text above can be found before that ran
    await waitFor(() => expect(search()).toHaveFocus());
  });

  it("while the first request is on its way, what was sent cannot be changed", async () => {
    let arrive: (response: Response) => void = () => undefined;
    fetched.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        arrive = resolve;
      }),
    );
    await withCart();
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await screen.findByRole("button", { name: "Fizetés folyamatban…" });
    expect(search()).toBeDisabled();
    for (const name of ["Mennyiség (db)", "Végösszeg kedvezmény"])
      expect(screen.getByRole("spinbutton", { name })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Kártya" })).toBeDisabled();
    arrive(answer(201, saleResult()));
    await screen.findByText("Eladás rögzítve: POS-0001");
    expect(search()).toBeEnabled();
    expect(screen.queryByText(/negatívba fordult-e/)).toBeNull();
  });

  describe("a scan that is still being looked up when the payment is pressed", () => {
    const scanned = {
      ...searchResult,
      productId: "product-2",
      variantId: "variant-2",
      sku: "SCAN-2",
      productName: "Beolvasott termék",
      exactSku: true,
    };
    /** The cart has one item, a second one is scanned, and the payment is pressed before (`typed`) or while (`asked`) it is searched. */
    async function scanAndPay(when: "typed" | "asked") {
      await withCart();
      let found: (results: unknown[]) => void = () => undefined;
      api.searchProducts.mockReset();
      api.searchProducts.mockReturnValueOnce(
        new Promise((resolve) => {
          found = resolve;
        }),
      );
      api.searchProducts.mockResolvedValue([scanned]);
      fireEvent.change(search(), { target: { value: "SCAN-2" } });
      if (when === "asked")
        await waitFor(() =>
          expect(api.searchProducts).toHaveBeenCalledTimes(1),
        );
      fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
      const late = () =>
        act(async () => {
          found([scanned]);
          await new Promise((resolve) => setTimeout(resolve, 400));
        });
      return late;
    }

    it.each(["typed", "asked"] as const)(
      "%s: the locked cart and its total stay as they were sent, and the item comes in when the lock is off",
      async (when) => {
        fetched
          .mockRejectedValueOnce(new TypeError("Failed to fetch"))
          .mockResolvedValueOnce(answer(409, { message: "Nem adható el." }));
        const late = await scanAndPay(when);
        const again = await screen.findByRole("button", {
          name: /^Újrapróbálás · /,
        });
        const label = again.textContent;
        await late();
        expect(again.textContent).toBe(label);
        expect(screen.queryByText("Beolvasott termék")).toBeNull();
        expect(search()).toHaveValue("SCAN-2");
        fireEvent.click(again);
        await screen.findByText("Nem adható el.");
        expect(await screen.findByText("Beolvasott termék")).toBeVisible();
        expect(search()).toHaveValue("");
        expect(bodies()[1]).toEqual(bodies()[0]);
      },
    );

    it.each(["typed", "asked"] as const)(
      "%s: after a recorded sale the item opens the next cart instead of getting lost",
      async (when) => {
        fetched.mockResolvedValueOnce(answer(201, saleResult()));
        const late = await scanAndPay(when);
        await screen.findByText("Eladás rögzítve: POS-0001");
        await late();
        expect(await screen.findByText("Beolvasott termék")).toBeVisible();
        expect(screen.queryByText(searchResult.productName)).toBeNull();
      },
    );
  });

  it("the same item scanned twice: the second one, typed just before the payment, opens the next cart (2bb45fc8)", async () => {
    const scanned = { ...searchResult, sku: "SCAN-1", exactSku: true };
    api.searchProducts.mockResolvedValue([scanned]);
    fetched.mockResolvedValueOnce(answer(201, saleResult()));
    render(createElement(PilotPosTerminalPage));
    fireEvent.change(search(), { target: { value: "SCAN-1" } });
    await screen.findByRole("spinbutton", { name: "Mennyiség (db)" });
    expect(search()).toHaveValue("");
    fireEvent.change(search(), { target: { value: "SCAN-1" } });
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await screen.findByText("Eladás rögzítve: POS-0001");
    expect(
      await screen.findByRole("spinbutton", { name: "Mennyiség (db)" }),
    ).toHaveValue(1);
    expect(search()).toHaveValue("");
    expect(api.searchProducts).toHaveBeenCalledTimes(2);
  });

  it("the message of the sale before is gone while a new one is on its way", async () => {
    fetched
      .mockResolvedValueOnce(answer(201, saleResult()))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await withCart();
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await screen.findByText("Eladás rögzítve: POS-0001");
    fireEvent.change(search(), { target: { value: "reef" } });
    fireEvent.click(await screen.findByText(searchResult.productName));
    fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
    await screen.findByText("Nem tudni, hogy az eladás rögzült-e");
    expect(screen.queryByText("Eladás rögzítve: POS-0001")).toBeNull();
  });

  it.each([400, 409])(
    "the server's refusal of the retry (%i) opens the cart again, and the corrected one goes with a new key",
    async (status) => {
      fetched
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(
          answer(status, { message: "A termék a pénztárban nem adható el." }),
        )
        .mockResolvedValueOnce(answer(201, saleResult()));
      await withCart();
      fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /^Újrapróbálás/ }),
      );
      await screen.findByText("A termék a pénztárban nem adható el.");
      const quantity = screen.getByRole("spinbutton", {
        name: "Mennyiség (db)",
      });
      expect(quantity).toBeEnabled();
      fireEvent.change(quantity, { target: { value: "2" } });
      fireEvent.click(screen.getByRole("button", { name: /^Fizetés/ }));
      await screen.findByText("Eladás rögzítve: POS-0001");
      const [first, again, corrected] = bodies();
      expect(again).toEqual(first);
      expect(corrected!.key).not.toBe(first!.key);
    },
  );

  it("an internal use: the same request again, with its note", async () => {
    fetched
      .mockResolvedValueOnce(answer(502, "Bad gateway"))
      .mockResolvedValueOnce(
        answer(201, {
          detail: { id: "bfh-1", number: "BFH-0001", lines: [] },
          stockWarnings: [],
        }),
      );
    await withCart();
    fireEvent.click(screen.getByRole("button", { name: "Belső felhasználás" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Miért vették ki/ }), {
      target: { value: "Bemutató akvárium" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Belső felhasználás rögzítése" }),
    );
    const again = await screen.findByRole("button", { name: "Újrapróbálás" });
    expect(
      screen.getByText("Nem tudni, hogy a belső felhasználás rögzült-e"),
    ).toBeVisible();
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);
    await screen.findByText("Belső felhasználás rögzítve: BFH-0001");
    expect(
      screen.getByText(/negatívba fordult-e valamelyik készlet/),
    ).toBeVisible();
    const [first, second] = bodies();
    expect(first!.key).toMatch(POS_REQUEST_KEY_PATTERN);
    expect(second).toEqual(first);
  });
});

/*
 * THE CARD AT THE TILL, AS THE STORE'S READER SENDS IT (Balázs, 2027-01-02: the customer is found, but no Enter comes and the button
 * has to be pressed; card 2f75a0ff). One key at a time; on the shop's Mac 0 comes out as `ö` and the dash as `ü`.
 * WHAT TURNS IT RED: a whole card that waits for a hand, a second lookup, a half typed number looked up, or a card taken for a product.
 */
describe("PilotPosTerminalPage: a loyalty card read at the till", () => {
  const CARD = "VEVO-20270102-101530-0A3F";
  const AS_READ = CARD.replaceAll("0", "ö").replaceAll("-", "ü");
  const found: PosCustomerLookup = {
    id: "os-cus-1",
    customerNumber: CARD,
    name: "Teszt Vevő",
    email: "teszt@example.com",
    loyaltyBalance: 120,
    redemption: null,
  };

  beforeEach(() => {
    auth.session = {
      ...sessionWithRole("OWNER"),
      navigation: [{ id: "pos-loyalty", surfaces: ["web"] }],
    };
    api.lookupCustomer.mockReset().mockResolvedValue(found);
    api.searchProducts.mockReset().mockResolvedValue([]);
  });

  const cardField = () =>
    screen.getByRole<HTMLInputElement>("textbox", {
      name: "Vevőszám vagy QR",
    });
  const productField = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Termék keresése" });
  const read = (field: HTMLInputElement, text: string) => {
    for (let n = 1; n <= text.length; n += 1)
      fireEvent.change(field, { target: { value: text.slice(0, n) } });
  };
  const pause = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
  const open = async () => {
    render(createElement(PilotPosTerminalPage));
    await waitFor(() => expect(api.listSales).toHaveBeenCalledTimes(1));
  };
  const chosen = () => screen.getByTestId("pos-customer-chosen").textContent;

  it("without an Enter the whole card looks the customer up by itself, once", async () => {
    await open();

    read(cardField(), AS_READ);
    await pause();

    expect(api.lookupCustomer).toHaveBeenCalledTimes(1);
    expect(api.lookupCustomer).toHaveBeenCalledWith("token-OWNER", CARD);
    expect(chosen()).toContain("Teszt Vevő");
  });

  it.each([
    ["Enter", { key: "Enter" }],
    ["Tab", { key: "Tab" }],
    ["a line feed", { key: "j", ctrlKey: true }],
  ])(
    "closed with %s it is asked at once, and not a second time",
    async (_n, key) => {
      await open();
      read(cardField(), AS_READ);

      expect(fireEvent.keyDown(cardField(), key)).toBe(false);
      expect(api.lookupCustomer).toHaveBeenCalledTimes(1);
      await pause();

      expect(api.lookupCustomer).toHaveBeenCalledTimes(1);
    },
  );

  it("a card the server does not know stays in the field as the card says it, and is not asked again by itself", async () => {
    api.lookupCustomer.mockRejectedValue(new Error("Nincs ilyen vevőszám."));
    await open();

    read(cardField(), AS_READ);
    await pause();
    await pause();

    expect(cardField().value).toBe(CARD);
    expect(api.lookupCustomer).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("pos-customer-error")).toHaveTextContent(
      "Nincs ilyen vevőszám.",
    );
  });

  it("a number that is not whole starts nothing, and what is typed stays as typed", async () => {
    await open();

    read(cardField(), "VEVOü2ö27ö1ö2ü1ö153ö");
    await pause();

    expect(api.lookupCustomer).not.toHaveBeenCalled();
    expect(cardField().value).toBe("VEVOü2ö27ö1ö2ü1ö153ö");
  });

  it.each([
    ["without an Enter", false],
    ["with Enter", true],
  ])(
    "read into the product field %s, it brings the customer and is no product",
    async (_n, enter) => {
      await open();

      read(productField(), AS_READ);
      if (enter) fireEvent.keyDown(productField(), { key: "Enter" });
      await pause();

      expect(api.lookupCustomer).toHaveBeenCalledTimes(1);
      expect(api.lookupCustomer).toHaveBeenCalledWith("token-OWNER", CARD);
      expect(api.searchProducts).not.toHaveBeenCalledWith(
        "token-OWNER",
        AS_READ,
      );
      expect(productField().value).toBe("");
      expect(screen.queryByTestId("pos-unsold-scans")).toBeNull();
      expect(chosen()).toContain("Teszt Vevő");
    },
  );

  it("where there is no customer to take on, the product field says it is a card", async () => {
    auth.session = sessionWithRole("OWNER");
    await open();

    read(productField(), AS_READ);
    await pause();

    expect(
      screen.getByText(
        new RegExp(`Ez vevőszám \\(hűségkártya\\), nem termék: ${CARD}`),
      ),
    ).toBeVisible();
    expect(api.lookupCustomer).not.toHaveBeenCalled();
    expect(api.searchProducts).not.toHaveBeenCalled();
    expect(productField().value).toBe("");
  });

  const pay = () =>
    screen.getByRole("button", { name: /^(Fizetés|Vevő keresése)/ });
  const putInCart = async () => {
    api.searchProducts.mockResolvedValue([{ ...searchResult, exactSku: true }]);
    read(productField(), searchResult.sku);
    await pause();
  };

  it("the sale waits while a card that was read is not asked about yet", async () => {
    await open();
    await putInCart();
    expect(pay()).toBeEnabled();

    for (const field of [cardField, productField]) {
      read(field(), AS_READ);
      expect(pay()).toBeDisabled();
      expect(pay()).toHaveTextContent("Vevő keresése…");
      expect(api.createSale).not.toHaveBeenCalled();
      await pause();
      expect(pay()).toBeEnabled();
      fireEvent.click(screen.getByRole("button", { name: "Vevő levétele" }));
    }
  });

  it("the focus goes to the product field as soon as the card is asked, so the next product is not typed after it", async () => {
    let answer!: (found: PosCustomerLookup) => void;
    api.lookupCustomer.mockReturnValue(
      new Promise<PosCustomerLookup>((resolve) => {
        answer = resolve;
      }),
    );
    await open();
    cardField().focus();

    read(cardField(), AS_READ);
    await pause();

    expect(document.activeElement).toBe(productField());
    await act(async () => answer(found));
    expect(chosen()).toContain("Teszt Vevő");
    expect(document.activeElement).toBe(productField());
  });

  it("a typed number that finds the customer leaves the focus on the product field", async () => {
    await open();
    cardField().focus();

    fireEvent.change(cardField(), { target: { value: "VEVO-0001" } });
    fireEvent.keyDown(cardField(), { key: "Enter" });
    await waitFor(() => expect(chosen()).toContain("Teszt Vevő"));

    expect(document.activeElement).toBe(productField());
  });

  it("does not pull the focus away from where the cashier already is", async () => {
    let answer!: (found: PosCustomerLookup) => void;
    api.lookupCustomer.mockReturnValue(
      new Promise<PosCustomerLookup>((resolve) => {
        answer = resolve;
      }),
    );
    await open();
    await putInCart();
    read(cardField(), AS_READ);
    await pause();
    const quantity = screen.getByRole("spinbutton", { name: /^Mennyiség/ });
    quantity.focus();

    await act(async () => answer(found));

    expect(document.activeElement).toBe(quantity);
  });

  it("after a card nobody knows, Tab leaves the field and the next reading replaces it", async () => {
    api.lookupCustomer.mockRejectedValue(new Error("Nincs ilyen vevőszám."));
    await open();
    read(cardField(), AS_READ);
    await pause();

    expect(fireEvent.keyDown(cardField(), { key: "Tab" })).toBe(true);
    expect(api.lookupCustomer).toHaveBeenCalledTimes(1);
    cardField().blur();
    cardField().focus();
    expect([cardField().selectionStart, cardField().selectionEnd]).toEqual([
      0,
      CARD.length,
    ]);
  });

  it("a second card read while the first is on its way is asked when the first comes back with nothing", async () => {
    const second = "VEVO-20270102-101531-0B4E";
    let fail!: (cause: Error) => void;
    api.lookupCustomer
      .mockReturnValueOnce(
        new Promise<PosCustomerLookup>((_resolve, reject) => {
          fail = reject;
        }),
      )
      .mockResolvedValue({ ...found, customerNumber: second });
    await open();
    await putInCart();
    read(cardField(), AS_READ);
    await pause();
    read(productField(), second.replaceAll("0", "ö").replaceAll("-", "ü"));
    // a slow answer: both pauses (the product field's, then the customer field's) run out while the first is on its way
    await pause();
    await pause();
    expect(api.lookupCustomer).toHaveBeenCalledTimes(1);

    await act(async () => fail(new Error("Nincs ilyen vevőszám.")));
    await pause();

    expect(api.lookupCustomer).toHaveBeenLastCalledWith("token-OWNER", second);
    expect(chosen()).toContain(second);
    expect(pay()).toBeEnabled();
  });

  it("a second card read while the first is on its way gets the sale when the first is found", async () => {
    const second = "VEVO-20270102-101531-0B4E";
    let first!: (customer: PosCustomerLookup) => void;
    let later!: (customer: PosCustomerLookup) => void;
    api.lookupCustomer
      .mockReturnValueOnce(
        new Promise<PosCustomerLookup>((resolve) => {
          first = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<PosCustomerLookup>((resolve) => {
          later = resolve;
        }),
      );
    await open();
    await putInCart();
    read(cardField(), AS_READ);
    await pause();
    read(productField(), second.replaceAll("0", "ö").replaceAll("-", "ü"));
    await pause();
    await pause();

    await act(async () => first(found));
    // the first customer is on the screen, and the payment still waits for the second card
    expect(pay()).toBeDisabled();
    await pause();
    expect(api.lookupCustomer).toHaveBeenLastCalledWith("token-OWNER", second);
    await act(async () =>
      later({ ...found, name: "Második Vevő", customerNumber: second }),
    );

    expect(chosen()).toContain("Második Vevő");
    expect(pay()).toBeEnabled();
  });
});
