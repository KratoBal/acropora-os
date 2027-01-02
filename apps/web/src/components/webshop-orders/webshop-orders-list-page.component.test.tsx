import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Session,
  WebshopOrderListItem,
  WebshopOrderListResponse,
} from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WebshopOrdersListPage } from "./webshop-orders-list-page";

/*
  WEBSHOP / RENDELÉSEK LISTA. MI PIROSÍT: a sor nem a Figma adatait mutatja
  (#szám, jelek, „Stripe · Zárolva”, „Számlára vár”, státusz és kora); az
  elavult sor nincs kiemelve; a számláló nem szűr, vagy a második kattintás
  nem veszi le; a jelölőnégyzet megnyitja a rendelést; a rendezés nem vált
  irányt; hibánál nincs „Újra”, üres szűrésnél nincs „Szűrés törlése”; jog
  nélkül betölt.
*/
const api = vi.hoisted(() => ({
  list: vi.fn(),
  attention: vi.fn(),
  closeMplDay: vi.fn(),
  mplDayCloses: vi.fn(),
  mplManifest: vi.fn(),
}));
const nav = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  params: new URLSearchParams(),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  usePathname: () => "/webshop/rendelesek",
  useSearchParams: () => nav.params,
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session, isLoading: false }),
}));
vi.mock("@/lib/api/webshop-orders", () => ({ webshopOrdersApi: api }));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "font-pilot" }),
}));

const session = (role: "OWNER" | "SERVICE" | "VIEWER"): Session => ({
  id: "s",
  token: "token",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "u",
    email: "u@acropora.local",
    displayName: "Felhasználó",
    role,
    customerId: null,
    supplierId: null,
  },
});

const order = (
  over: Partial<WebshopOrderListItem> = {},
): WebshopOrderListItem => ({
  id: "order_38",
  displayId: 38,
  createdAt: "2026-10-05T11:21:00.000Z",
  total: 24900,
  currency: "HUF",
  customer: {
    name: "Nagy Emese",
    email: "emese@example.hu",
    phone: "+36 30 555 0137",
    isNew: true,
    unsuccessfulOrderCount: 0,
    hasOtherOpenOrder: true,
    guest: false,
  },
  shipping: {
    method: "Foxpost csomagpont",
    pickupPoint: "FOXPOST Allee",
    pointKind: null,
    storePickup: false,
  },
  payment: {
    method: "Stripe",
    state: "AUTHORIZED",
    holdExpiresAt: null,
    holdWarning: null,
  },
  invoiceNumber: null,
  parcelNumber: null,
  proformaExpired: false,
  proformaMissing: false,
  transferReceived: false,
  stockShortage: null,
  status: {
    code: "confirmed",
    label: "Visszaigazolva",
    changedAt: new Date(Date.now() - 4 * 3_600_000).toISOString(),
    stale: false,
  },
  stage: "invoice",
  relatedOrder: null,
  ...over,
});

const response = (
  items: WebshopOrderListItem[],
  over: Partial<WebshopOrderListResponse> = {},
): WebshopOrderListResponse => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 50,
  counters: { processing: 3, invoice: 5, dispatch: 4, pickup: 2, stale: 1 },
  shortageOrders: 0,
  transferRefundDue: 0,
  invoiceOwed: 0,
  shippingMethods: ["Foxpost csomagpont"],
  paymentMethods: ["Stripe"],
  truncated: false,
  ...over,
});

/*
  THE SCREEN WIDTH IS THE TEST'S CHOICE: happy-dom is 1024 px wide, which is
  the tablet frame (Figma 493:232, cards). The table needs 1280 px.
*/
const viewport = (wide: boolean) => {
  window.matchMedia = ((query: string) => ({
    matches: wide,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
};

beforeEach(() => {
  viewport(true);
  auth.session = session("OWNER");
  nav.params = new URLSearchParams();
  nav.push.mockReset();
  nav.replace.mockReset();
  api.list.mockReset();
  // nincs figyelmet kérő rendelés: a panel nem jelenik meg
  api.attention.mockReset();
  api.attention.mockResolvedValue({ available: true, count: 0, items: [] });
  api.closeMplDay.mockReset();
});

const row = async (name: RegExp) => screen.findByRole("row", { name });

describe("WebshopOrdersListPage", () => {
  // Picasso 3.11: a hosszú vevőnév nem csonkul értelmetlenül, a számlálók egy sorba tömörülnek, a sorok sűrűek
  it("a long customer name wraps on two lines and keeps its full text as a tooltip instead of being cut to one", async () => {
    const name = "Átállítás Mérés Kereskedelmi és Szolgáltató Betéti Társaság";
    api.list.mockResolvedValue(
      response([order({ customer: { ...order().customer, name } })]),
    );
    render(createElement(WebshopOrdersListPage));
    const cell = (await row(/#38 megnyitása$/)).querySelector(
      `[title="${name}"]`,
    ) as HTMLElement;
    expect(cell).not.toBeNull();
    expect(cell.className).toContain("line-clamp-2");
    expect(cell.className).not.toContain("truncate");
  });

  it("the counters are compact chips (label and number side by side), not tall stacked cards", async () => {
    api.list.mockResolvedValue(response([order()]));
    render(createElement(WebshopOrdersListPage));
    const counters = await screen.findByRole("group", {
      name: "Feldolgozási számlálók",
    });
    const chips = within(counters).getAllByRole("button");
    // five stages, the stock shortage, the missing invoices and the refunds still due
    expect(chips).toHaveLength(8);
    for (const chip of chips) {
      expect(chip.className).toContain("items-baseline");
      expect(chip.className).not.toContain("py-3");
      expect(chip.innerHTML).not.toContain("text-2xl");
    }
  });

  it("the table uses the dense row height", async () => {
    api.list.mockResolvedValue(response([order()]));
    render(createElement(WebshopOrdersListPage));
    expect((await row(/#38 megnyitása$/)).className).toContain("md:h-[44px]");
    expect((await row(/#38 megnyitása$/)).className).not.toContain(
      "md:h-[72px]",
    );
  });

  // kártya b0720d6d. MI PIROSÍT: a vissza nem igazolt rendelés jele nem látszik, vagy elavultnak olvasódik; a rendben lévőn is áll
  it("marks the order without a confirmation, in the row and in its name", async () => {
    const day = new Date(Date.now() - 26 * 3_600_000).toISOString();
    api.list.mockResolvedValue(
      response([
        order({
          id: "waiting",
          displayId: 41,
          createdAt: day,
          confirmationMissing: "status",
          status: {
            code: "pending_processing",
            label: "Feldolgozásra vár",
            changedAt: day,
            stale: true,
          },
        }),
        order({ id: "quiet", displayId: 42, confirmationMissing: "letter" }),
        order({ id: "fine", displayId: 43 }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    const waiting = await row(/#41 megnyitása, nincs visszaigazolva, elavult/);
    expect(
      within(waiting).getByText("1 napja nincs visszaigazolva"),
    ).toBeTruthy();
    expect(within(waiting).queryByText(/· elavult/)).toBeNull();
    const quiet = await row(/#42 megnyitása, nincs visszaigazolva$/);
    expect(
      within(quiet).getByText("Nem ment visszaigazoló levél"),
    ).toBeTruthy();
    expect(within(quiet).getByText("4 órája")).toBeTruthy();
    const fine = await row(/#43 megnyitása$/);
    expect(within(fine).queryByTestId("nincs-visszaigazolva")).toBeNull();
  });

  it("shows a row the way the design does, and marks the stale one", async () => {
    api.list.mockResolvedValue(
      response([
        order(),
        order({
          id: "order_37",
          displayId: 37,
          status: {
            code: "stocking",
            label: "Készletezés alatt",
            changedAt: new Date(Date.now() - 12 * 3_600_000).toISOString(),
            stale: true,
          },
        }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));

    const fresh = await row(/#38 megnyitása$/);
    expect(within(fresh).getByText("#38")).toBeTruthy();
    expect(within(fresh).getByText("Nagy Emese")).toBeTruthy();
    expect(within(fresh).getByTitle("Új vásárló")).toBeTruthy();
    expect(
      within(fresh).getByTitle("Van másik nyitott rendelése"),
    ).toBeTruthy();
    expect(within(fresh).getByText("24 900 Ft")).toBeTruthy();
    expect(
      within(fresh).getByText("Foxpost csomagpont · FOXPOST Allee"),
    ).toBeTruthy();
    expect(within(fresh).getByText("Stripe · Zárolva")).toBeTruthy();
    expect(within(fresh).getByText("Számlára vár")).toBeTruthy();
    expect(within(fresh).getByText("Visszaigazolva")).toBeTruthy();
    expect(within(fresh).getByText("4 órája")).toBeTruthy();
    expect(fresh.className).not.toContain("bg-pilot-amber-50");

    const stale = await row(/#37 megnyitása, elavult/);
    // the warning is the words in the status cell, NOT a tint on the whole row: when most of a list is stale (the test data: 107 of 120) a tinted row warns nobody
    expect(stale.className).not.toContain("amber");
    expect(within(stale).getByText("12 órája · elavult")).toBeTruthy();

    const counters = screen.getByRole("group", {
      name: "Feldolgozási számlálók",
    });
    expect(
      within(counters).getByRole("button", { name: /Számlára vár\s*5/ }),
    ).toBeTruthy();
  });

  // T1.5: an order total is the amount charged; a discount can leave fillér in it, and that
  // fillér shows ("999,50 Ft"), while a whole total stays whole ("24 900 Ft" above).
  it("an order total with fillér reads with two decimals, not rounded", async () => {
    api.list.mockResolvedValue(response([order({ total: 999.5 })]));
    render(createElement(WebshopOrdersListPage));
    const only = await row(/#38 megnyitása$/);
    expect(within(only).getByText("999,50 Ft")).toBeTruthy();
  });

  it("a received transfer says Kifizetve instead of an expired proforma (bb3a6bd5)", async () => {
    api.list.mockResolvedValue(
      response([order({ transferReceived: true, proformaExpired: false })]),
    );
    render(createElement(WebshopOrdersListPage));
    expect(await screen.findByText("Kifizetve")).toBeTruthy();
    expect(screen.queryByText("Lejárt díjbekérő")).toBeNull();
  });

  // card 3aa69811: which canceled order still owes a transfer back, and a filter so none is forgotten
  it("says Visszautalandó or Visszautaltuk on a canceled transfer row instead of Kifizetve, and the tile filters the due ones", async () => {
    api.list.mockResolvedValue(
      response(
        [
          order({
            id: "due",
            transferRefund: "due",
            transferRefundAmount: 11199,
            transferReceived: true,
          }),
          order({ id: "sent", transferRefund: "sent", transferReceived: true }),
        ],
        { transferRefundDue: 1 },
      ),
    );
    const { rerender } = render(createElement(WebshopOrdersListPage));
    const counters = await screen.findByRole("group", {
      name: "Feldolgozási számlálók",
    });
    const tile = await within(counters).findByRole("button", {
      name: /Visszautalandó\s*1/,
    });
    const table = screen.getByRole("table");
    // the amount stands with the mark (the order's own total reads 0 once canceled); an older shop sends none
    expect(
      within(table).getByText(/^Visszautalandó: 11\s199\sFt$/),
    ).toBeTruthy();
    expect(within(table).getByText("Visszautaltuk")).toBeTruthy();
    expect(within(table).queryByText("Kifizetve")).toBeNull();
    fireEvent.click(tile);
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?transferRefund=due",
    );
    nav.params = new URLSearchParams("transferRefund=due");
    rerender(createElement(WebshopOrdersListPage));
    const active = await screen.findByRole("button", {
      name: /Visszautalandó\s*1/,
    });
    expect(active.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(active);
    expect(nav.replace).toHaveBeenLastCalledWith("/webshop/rendelesek");
  });

  it("below the table's width the cards say the same about the money as the rows (card 3aa69811)", async () => {
    viewport(false);
    api.list.mockResolvedValue(
      response([
        order({ id: "due", transferRefund: "due" }),
        order({ id: "paid", transferReceived: true }),
        order({ id: "late", proformaExpired: true }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    const cards = (await screen.findAllByRole("listitem")).map(
      (card) => card.textContent ?? "",
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(cards.some((text) => text.includes("Visszautalandó"))).toBe(true);
    expect(cards.some((text) => text.includes("Kifizetve"))).toBe(true);
    expect(cards.some((text) => text.includes("Lejárt díjbekérő"))).toBe(true);
  });

  it("the refund tile drops a stage filter, which no canceled order can match (card 3aa69811)", async () => {
    nav.params = new URLSearchParams("stage=invoice&view=all");
    api.list.mockResolvedValue(response([order()], { transferRefundDue: 1 }));
    render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: /Visszautalandó\s*1/ }),
    );
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?view=all&transferRefund=due",
    );
  });

  it("a stage tile drops the refund filter, which its orders cannot match (card 33b57a00)", async () => {
    nav.params = new URLSearchParams("transferRefund=due&view=all");
    api.list.mockResolvedValue(response([order()], { transferRefundDue: 1 }));
    render(createElement(WebshopOrdersListPage));
    const tiles = await screen.findByRole("group", {
      name: "Feldolgozási számlálók",
    });
    fireEvent.click(within(tiles).getAllByRole("button")[0]!);
    expect(nav.replace).toHaveBeenLastCalledWith(
      expect.stringMatching(/^\/webshop\/rendelesek\?view=all&stage=[a-z_]+$/),
    );
  });

  // card 5f3248f4: a closed order without an invoice was shown nowhere
  it("the tile filters the orders handed over without an invoice, and drops the filters none of them can match", async () => {
    nav.params = new URLSearchParams("stage=invoice&transferRefund=due");
    api.list.mockResolvedValue(response([order()], { invoiceOwed: 2 }));
    const { rerender } = render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: /Számla hiányzik\s*2/ }),
    );
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?invoiceOwed=due",
    );
    nav.params = new URLSearchParams("invoiceOwed=due");
    rerender(createElement(WebshopOrdersListPage));
    const active = await screen.findByRole("button", {
      name: /Számla hiányzik\s*2/,
    });
    await waitFor(() =>
      expect(active.getAttribute("aria-pressed")).toBe("true"),
    );
    expect(String(api.list.mock.lastCall?.[1])).toContain("invoiceOwed=due");
    // it counts as a filter: there is a way out of it beside the tile
    fireEvent.click(screen.getByText("Szűrők törlése"));
    expect(nav.replace).toHaveBeenLastCalledWith("/webshop/rendelesek");
    // the other tiles leave it in turn
    fireEvent.click(screen.getByRole("button", { name: /Számlára vár\s*5/ }));
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?stage=invoice",
    );
    fireEvent.click(screen.getByRole("button", { name: /Visszautalandó/ }));
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?transferRefund=due",
    );
    fireEvent.click(active);
    expect(nav.replace).toHaveBeenLastCalledWith("/webshop/rendelesek");
  });

  it("the row says it, in the table, on the card and to a screen reader; an invoiced one shows its number", async () => {
    api.list.mockResolvedValue(
      response([
        order({ id: "owed", invoiceOwed: true, stage: null }),
        order({
          id: "done",
          displayId: 39,
          invoiceNumber: "AC-39",
          stage: null,
        }),
      ]),
    );
    for (const wide of [true, false]) {
      viewport(wide);
      const view = render(createElement(WebshopOrdersListPage));
      expect(await screen.findAllByTestId("szamla-hianyzik")).toHaveLength(1);
      expect(screen.getByText("AC-39")).toBeTruthy();
      expect(
        screen.getByLabelText("#38 megnyitása, számla hiányzik"),
      ).toBeTruthy();
      view.unmount();
    }
  });

  it("when the shop did not tell, the tile shows a dash, not a zero, and cannot be pressed", async () => {
    api.list.mockResolvedValue(response([order()], { invoiceOwed: null }));
    render(createElement(WebshopOrdersListPage));
    await screen.findByText("Nagy Emese");
    const tile = screen.getByRole("button", { name: /Számla hiányzik\s*–/ });
    expect((tile as HTMLButtonElement).disabled).toBe(true);
    expect(tile.title).toContain("nem tudjuk");
  });

  it("a chosen shipping method stays among the choices when none of the orders shown has it", async () => {
    nav.params = new URLSearchParams("shippingMethod=GLS");
    api.list.mockResolvedValue(response([]));
    render(createElement(WebshopOrdersListPage));
    await screen.findByText("Nincs találat");
    const select = screen.getByLabelText("Szállítási mód");
    expect((select as HTMLSelectElement).value).toBe("GLS");
  });

  it("an expired proforma is named in the payment column, and only there (bb3a6bd5)", async () => {
    api.list.mockResolvedValue(
      response([
        order({ proformaExpired: true }),
        order({ id: "order_39", displayId: 39 }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    expect(await screen.findAllByText("Lejárt díjbekérő")).toHaveLength(1);
  });

  it("a transfer order whose proforma was never issued is named in the payment column, and only there (P1/6)", async () => {
    api.list.mockResolvedValue(
      response([
        order({ proformaMissing: true }),
        order({ id: "order_39", displayId: 39 }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    expect(await screen.findAllByText("Nincs díjbekérő")).toHaveLength(1);
    // a lejárt díjbekérő jelzése nem keveredik vele
    expect(screen.queryByText("Lejárt díjbekérő")).toBeNull();
  });

  it("a paid or expired order does not also say the proforma is missing", async () => {
    api.list.mockResolvedValue(
      response([
        order({ transferReceived: true, proformaMissing: true }),
        order({
          id: "order_39",
          displayId: 39,
          proformaExpired: true,
          proformaMissing: true,
        }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    await screen.findAllByRole("row");
    expect(screen.queryByText("Nincs díjbekérő")).toBeNull();
  });

  it("an expiring card hold is named in the payment column (lejáró zárolás)", async () => {
    api.list.mockResolvedValue(
      response([
        order({
          payment: {
            method: "Stripe",
            state: "AUTHORIZED",
            holdExpiresAt: "2026-10-07T10:00:00.000Z",
            holdWarning: "soon",
          },
        }),
        order({
          id: "order_39",
          displayId: 39,
          payment: {
            method: "Stripe",
            state: "AUTHORIZED",
            holdExpiresAt: "2026-10-04T10:00:00.000Z",
            holdWarning: "expired",
          },
        }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    expect(
      await screen.findByText("A zárolás 2 napon belül lejár"),
    ).toBeTruthy();
    expect(screen.getByText("A zárolás lejárt")).toBeTruthy();
  });

  it("a GLS order names its kind: ParcelShop, automata, házhoz (GLS prompt, point 11)", async () => {
    api.list.mockResolvedValue(
      response([
        order({
          shipping: {
            method: "GLS csomagpont",
            pickupPoint: "Mammut",
            pointKind: "parcel-shop",
            storePickup: false,
          },
        }),
        order({
          id: "order_39",
          displayId: 39,
          shipping: {
            method: "GLS csomagpont",
            pickupPoint: "Allee automata",
            pointKind: "parcel-locker",
            storePickup: false,
          },
        }),
        order({
          id: "order_40",
          displayId: 40,
          shipping: {
            method: "GLS házhozszállítás",
            pickupPoint: null,
            pointKind: null,
            storePickup: false,
          },
        }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    expect(await screen.findByText("GLS ParcelShop · Mammut")).toBeTruthy();
    expect(screen.getByText("GLS automata · Allee automata")).toBeTruthy();
    expect(screen.getByText("GLS házhoz")).toBeTruthy();
  });

  /*
    A KÉT DÁTUMSZŰRŐNEK LÁTHATÓ FELIRATA VAN (hibak-ac P2): az előző kép két egyforma "ÉÉÉÉ. HH. NN." mezőt mutatott egymás
    alatt, nem derült ki, melyik a "-tól" és melyik az "-ig". Most "Tól" és "Ig" áll mellettük, a mező aria-címkéje marad. A
    szélességük 150 px (a PilotInput szélesség-javítása után). MI PIROSÍT: ha a látható felirat eltűnik, vagy a felirat nem a
    saját mezőjét fogja közre.
  */
  it("the two date filters carry a visible Tól and Ig label around their own field", async () => {
    api.list.mockResolvedValue(response([order()]));
    render(createElement(WebshopOrdersListPage));
    await screen.findByText(/Számlára vár/);

    for (const [text, aria] of [
      ["Tól", "Dátum -tól"],
      ["Ig", "Dátum -ig"],
    ] as const) {
      const label = screen.getByText(text).closest("label")!;
      expect(label.querySelector(`input[aria-label="${aria}"]`)).not.toBeNull();
    }
  });

  describe("the active stock shortage (card ac167fc2, third slice)", () => {
    /*
      WHAT TURNS IT RED: the flag missing on an order with an active shortage, or on every order; the open and agreed counts swapped or a zero
      count printed; the shortage tile without the count of the response, or a click that does not set (and a second click does not clear) the
      shortage filter; "Szűrők törlése" that keeps the shortage filter.
    */
    it("flags only the order that has an active shortage, with its open and agreed counts", async () => {
      api.list.mockResolvedValue(
        response([
          order({ stockShortage: { open: 1, agreed: 2 } }),
          order({ id: "order_39", displayId: 39 }),
        ]),
      );
      render(createElement(WebshopOrdersListPage));
      const flags = await screen.findAllByTestId("keszlethiany-jelzes");
      expect(flags).toHaveLength(1);
      expect(flags[0]!.textContent).toBe(
        "Készlethiány: 1 nyitott · 2 megállapodott",
      );
    });

    it("prints only the count that is not zero", async () => {
      api.list.mockResolvedValue(
        response([
          order({ stockShortage: { open: 0, agreed: 1 } }),
          order({
            id: "order_39",
            displayId: 39,
            stockShortage: { open: 3, agreed: 0 },
          }),
        ]),
      );
      render(createElement(WebshopOrdersListPage));
      const flags = await screen.findAllByTestId("keszlethiany-jelzes");
      expect(flags.map((f) => f.textContent).sort()).toEqual([
        "Készlethiány: 1 megállapodott",
        "Készlethiány: 3 nyitott",
      ]);
    });

    it("the shortage tile shows the response's count, filters on a click, and clears on the second click", async () => {
      api.list.mockResolvedValue(response([order()], { shortageOrders: 3 }));
      const { rerender } = render(createElement(WebshopOrdersListPage));
      const counters = await screen.findByRole("group", {
        name: "Feldolgozási számlálók",
      });
      fireEvent.click(
        await within(counters).findByRole("button", {
          name: /Készlethiány\s*3/,
        }),
      );
      expect(nav.replace).toHaveBeenLastCalledWith(
        "/webshop/rendelesek?shortage=active",
      );
      nav.params = new URLSearchParams("shortage=active");
      rerender(createElement(WebshopOrdersListPage));
      const active = await screen.findByRole("button", {
        name: /Készlethiány\s*3/,
      });
      expect(active.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(active);
      expect(nav.replace).toHaveBeenLastCalledWith("/webshop/rendelesek");
    });

    it('"Szűrők törlése" clears the shortage filter too', async () => {
      nav.params = new URLSearchParams("shortage=active");
      api.list.mockResolvedValue(response([order()], { shortageOrders: 1 }));
      render(createElement(WebshopOrdersListPage));
      fireEvent.click(await screen.findByText("Szűrők törlése"));
      expect(nav.replace).toHaveBeenLastCalledWith("/webshop/rendelesek");
    });
  });

  it("a counter filters, and the same counter clicked again clears it", async () => {
    api.list.mockResolvedValue(response([order()]));
    const { rerender } = render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: /Számlára vár\s*5/ }),
    );
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?stage=invoice",
    );

    nav.params = new URLSearchParams("stage=invoice");
    rerender(createElement(WebshopOrdersListPage));
    const active = await screen.findByRole("button", {
      name: /Számlára vár\s*5/,
    });
    expect(active.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(active);
    expect(nav.replace).toHaveBeenLastCalledWith("/webshop/rendelesek");
  });

  it("the checkbox selects without opening the order; the row opens it", async () => {
    api.list.mockResolvedValue(response([order()]));
    render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Kijelölés: #38" }),
    );
    expect(nav.push).not.toHaveBeenCalled();
    expect(screen.getByText("1 rendelés · 1 kijelölve")).toBeTruthy();
    fireEvent.click(await row(/#38 megnyitása$/));
    expect(nav.push).toHaveBeenCalledWith("/webshop/rendelesek/order_38");
  });

  it("a sortable header sorts, and a second click turns the direction", async () => {
    api.list.mockResolvedValue(response([order()]));
    const { rerender } = render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: "Rendezés: Összeg" }),
    );
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?sort=total&direction=desc",
    );
    nav.params = new URLSearchParams("sort=total&direction=desc");
    rerender(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: "Rendezés: Összeg" }),
    );
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?sort=total&direction=asc",
    );
  });

  it("a load error offers Újra, and Újra loads again", async () => {
    api.list.mockRejectedValueOnce(
      new Error("A webshop nem adta ki a rendeléseket (HTTP 502)."),
    );
    api.list.mockResolvedValue(response([order()]));
    render(createElement(WebshopOrdersListPage));
    expect(
      await screen.findByText(
        "A webshop nem adta ki a rendeléseket (HTTP 502).",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Újra" }));
    expect(await row(/#38 megnyitása$/)).toBeTruthy();
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it("no match under a filter offers to clear it; no order at all says so", async () => {
    nav.params = new URLSearchParams("status=closed&q=xyz&view=all");
    api.list.mockResolvedValue(response([]));
    const { unmount } = render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: "Szűrés törlése" }),
    );
    expect(nav.replace).toHaveBeenLastCalledWith(
      "/webshop/rendelesek?view=all",
    );
    unmount();

    nav.params = new URLSearchParams("view=all");
    render(createElement(WebshopOrdersListPage));
    expect(await screen.findByText("Még nincs webshop rendelés")).toBeTruthy();
  });

  it("without orders.view it loads nothing and says why", async () => {
    auth.session = session("SERVICE");
    render(createElement(WebshopOrdersListPage));
    expect(
      await screen.findByText("Nincs hozzáférésed a rendelésekhez"),
    ).toBeTruthy();
    expect(api.list).not.toHaveBeenCalled();
  });

  it("a card shows a long customer name on two lines with the full text as a tooltip, not cut to one line (Picasso 3.11)", async () => {
    viewport(false);
    const name = "Átállítás Mérés Kereskedelmi és Szolgáltató Betéti Társaság";
    api.list.mockResolvedValue(
      response([order({ customer: { ...order().customer, name } })]),
    );
    render(createElement(WebshopOrdersListPage));
    const cards = await screen.findByRole("list", { name: "Rendelések" });
    const nameEl = within(cards).getByTitle(name);
    expect(nameEl.className).toContain("line-clamp-2");
    expect(nameEl.className).not.toContain("truncate");
  });

  it("on a tablet the orders are cards, and a card opens its order (Figma 493:232)", async () => {
    viewport(false);
    api.list.mockResolvedValue(
      response([
        order(),
        order({
          id: "order_37",
          displayId: 37,
          status: {
            code: "stocking",
            label: "Készletezés alatt",
            changedAt: new Date(Date.now() - 12 * 3_600_000).toISOString(),
            stale: true,
          },
        }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    const cards = await screen.findByRole("list", { name: "Rendelések" });
    expect(screen.queryByRole("table")).toBeNull();
    const card = within(cards).getByRole("button", { name: "#38 megnyitása" });
    expect(within(card).getByText("Nagy Emese")).toBeTruthy();
    expect(within(card).getByText("Számlára vár")).toBeTruthy();
    const staleCard = within(cards).getByRole("button", {
      name: "#37 megnyitása, elavult",
    });
    expect(staleCard.className).not.toContain("amber");
    expect(within(staleCard).getByText(/· elavult/)).toBeTruthy();
    fireEvent.click(card);
    expect(nav.push).toHaveBeenCalledWith("/webshop/rendelesek/order_38");
  });

  it("a mixed cart's pair is a link to it, and does not open the row's own order", async () => {
    api.list.mockResolvedValue(
      response([order({ relatedOrder: { id: "order_39", role: "pickup" } })]),
    );
    render(createElement(WebshopOrdersListPage));
    const link = await screen.findByRole("link", {
      name: "Van bolti átvételes része",
    });
    expect(link.getAttribute("href")).toBe("/webshop/rendelesek/order_39");
    fireEvent.click(link);
    expect(nav.push).not.toHaveBeenCalled();
  });
});

/*
  THE MPL DAY'S CLOSE (card 0588e52b, d2; Balázs: "mi megnyomjuk"). MI PIROSÍT: a zárás megerősítés nélkül indul; jog nélkül is
  látszik a gomb; a feladójegyzék nem PDF-ként nyílik meg, vagy letiltott felugró ablaknál elvész; a Posta vagy a kapcsolat hibája nem látszik.
*/
describe("the MPL day's close", () => {
  const listed = () => api.list.mockResolvedValue(response([order()]));

  it("asks before it closes, then opens every handover list as a PDF and says how many", async () => {
    listed();
    api.closeMplDay.mockResolvedValue({
      manifests: [btoa("%PDF-1.4 a"), btoa("%PDF-1.4 b")],
      parcels: [{ trackingNumber: "PB1", price: 1250 }],
      closedAt: "x",
    });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const blobs: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn((blob: Blob) => `blob:jegyzek-${blobs.push(blob)}`),
      configurable: true,
    });
    render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: "MPL napi zárás" }),
    );
    expect(api.closeMplDay).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/feladójegyzéket/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Lezárás" }));
    expect(
      await screen.findByText("MPL-zárás kész: 1 csomag, 2 feladójegyzék."),
    ).toBeTruthy();
    expect(api.closeMplDay).toHaveBeenCalledWith("token");
    expect(open).toHaveBeenCalledTimes(2);
    expect(blobs.map((b) => b.type)).toEqual([
      "application/pdf",
      "application/pdf",
    ]);
    // the browser blocked the popups (open gave null): both lists are still on the page
    expect(
      screen
        .getAllByRole("link", { name: /^Feladójegyzék \d \(PDF\)$/ })
        .map((a) => a.getAttribute("href")),
    ).toEqual(["blob:jegyzek-1", "blob:jegyzek-2"]);
    // it was saved: the page says where it can be found again, and does not press for printing it now
    expect(screen.getByText(/Korábbi MPL-zárások között/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    open.mockRestore();
  });

  it("a close in part is not said to be done, and its handover list still opens", async () => {
    listed();
    api.closeMplDay.mockResolvedValue({
      manifests: [btoa("%PDF-1.4 a")],
      parcels: [{ trackingNumber: "PB1", price: 1250 }],
      refused: 2,
      closedAt: "x",
    });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:jegyzek"),
      configurable: true,
    });
    render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: "MPL napi zárás" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Lezárás",
      }),
    );
    expect(
      await screen.findByText(/csak részben ment át.*a Posta 2 hibát jelzett/),
    ).toBeTruthy();
    expect(screen.queryByText(/MPL-zárás kész/)).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it("a close whose saving failed still gives its list, and says that this is the only copy", async () => {
    listed();
    api.closeMplDay.mockResolvedValue({
      manifests: [btoa("%PDF-1.4 a")],
      parcels: [{ trackingNumber: "PB1", price: 1250 }],
      closedAt: "x",
      saveError: "1 feladójegyzék mentése nem sikerült.",
    });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:jegyzek"),
      configurable: true,
    });
    render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: "MPL napi zárás" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Lezárás",
      }),
    );
    const alert = (await screen.findByRole("alert")).textContent;
    expect(alert).toMatch(/A zárás megtörtént, de a mentése nem sikerült/);
    expect(alert).toMatch(/1 feladójegyzék mentése nem sikerült\..*mentsd el/);
    expect(
      screen.getByRole("link", { name: "Feladójegyzék 1 (PDF): mentsd el" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Később a Korábbi MPL-zárások/)).toBeNull();
    open.mockRestore();
  });

  it.each([
    ["refused", new Error("A Posta nem zárta le a napot.")],
    ["clean", { manifests: [btoa("%PDF-1.4 b")], parcels: [], closedAt: "y" }],
  ])(
    "an unsaved list's warning outlives the next close (%s): its link is still the only copy",
    async (_, second) => {
      listed();
      api.closeMplDay.mockResolvedValueOnce({
        manifests: [btoa("%PDF-1.4 a")],
        parcels: [{ trackingNumber: "PB1", price: 1250 }],
        closedAt: "x",
        saveError: "1 feladójegyzék mentése nem sikerült.",
      });
      if (second instanceof Error)
        api.closeMplDay.mockRejectedValueOnce(second);
      else api.closeMplDay.mockResolvedValueOnce(second);
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      let n = 0;
      Object.defineProperty(URL, "createObjectURL", {
        value: vi.fn(() => `blob:jegyzek-${(n += 1)}`),
        configurable: true,
      });
      render(createElement(WebshopOrdersListPage));
      const press = async () => {
        fireEvent.click(
          await screen.findByRole("button", { name: "MPL napi zárás" }),
        );
        fireEvent.click(
          within(await screen.findByRole("dialog")).getByRole("button", {
            name: "Lezárás",
          }),
        );
      };
      await press();
      await screen.findByText(/a mentése nem sikerült/);
      await press();
      await screen.findByText(
        second instanceof Error
          ? "A Posta nem zárta le a napot."
          : "Feladójegyzék 2 (PDF)",
      );
      expect(
        screen.getByRole("link", { name: "Feladójegyzék 1 (PDF): mentsd el" }),
      ).toBeTruthy();
      expect(screen.getByText(/a mentése nem sikerült/)).toBeTruthy();
      expect(screen.queryByText(/Később a Korábbi MPL-zárások/)).toBeNull();
      open.mockRestore();
    },
  );

  it("the earlier closes are read only when asked for", async () => {
    listed();
    api.mplDayCloses.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 10,
    });
    render(createElement(WebshopOrdersListPage));
    const button = await screen.findByRole("button", {
      name: "Korábbi MPL-zárások",
    });
    expect(api.mplDayCloses).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(
      await screen.findByText("Még nem volt elmentett MPL-zárás."),
    ).toBeTruthy();
  });

  it("a refusal shows its reason", async () => {
    listed();
    api.closeMplDay.mockRejectedValue(
      new Error("Az MPL napi zárása csak a Posta-kapcsolattal működik."),
    );
    render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: "MPL napi zárás" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Lezárás",
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /csak a Posta-kapcsolattal/,
    );
  });

  // the nearest miss: a viewer sees the list (orders.view) but may not close the day (no orders.manage)
  it("without orders.manage there is no button", async () => {
    auth.session = session("VIEWER");
    listed();
    render(createElement(WebshopOrdersListPage));
    // the page is loaded (its row is there), and still no button
    await screen.findAllByText("Nagy Emese");
    expect(screen.queryByRole("button", { name: "MPL napi zárás" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Telefonos rendelés" }),
    ).toBeNull();
  });

  it("the telephone order opens from the header", async () => {
    render(createElement(WebshopOrdersListPage));
    fireEvent.click(
      await screen.findByRole("button", { name: "Telefonos rendelés" }),
    );
    expect(nav.push).toHaveBeenCalledWith("/webshop/telefonos-rendeles");
  });
});

// kártya cc4a8ccb. MI PIROSÍT: a lemondott sor a tárolt státusza jelét kapja, vagy „ismeretlen idejű” státuszváltást ír
describe("an order canceled in the shop", () => {
  it("shows Lemondva with the unsuccessful tile and no status age", async () => {
    api.list.mockResolvedValue(
      response([
        order({
          cancelled: true,
          status: {
            code: "confirmed",
            label: "Lemondva",
            changedAt: null,
            stale: false,
          },
        }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    const line = await row(/#38 megnyitása$/);
    expect(line.textContent).toContain("Lemondva");
    expect(line.textContent).toContain("✕");
    expect(line.textContent).not.toContain("Státuszváltás ideje ismeretlen");
  });

  it("without a business status it still reads Lemondva", async () => {
    api.list.mockResolvedValue(
      response([
        order({
          cancelled: true,
          status: {
            code: null,
            label: "Lemondva",
            changedAt: null,
            stale: false,
          },
        }),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    const line = await row(/#38 megnyitása$/);
    expect(line.textContent).toContain("Lemondva");
    expect(line.textContent).not.toContain("Nincs státusz");
  });

  // card 20ee0dde. WHAT TURNS IT RED: a search or a status stays inside the open orders, or the default hides that it is a filter.
  it("reads the open orders by default and says so; a status, a search or the saved all link reaches every order", async () => {
    api.list.mockResolvedValue(response([order()]));
    for (const [link, view, chosen] of [
      ["", "open", "open"],
      ["view=all", "all", "all"],
      ["status=closed", "all", "closed"],
      ["status=closed&view=open", "all", "closed"],
      ["q=Kov%C3%A1cs", "all", "all"],
      ["q=Kov%C3%A1cs&view=open", "open", "open"],
      ["stage=invoice", "open", "open"],
    ]) {
      nav.params = new URLSearchParams(link);
      api.list.mockClear();
      const page = render(createElement(WebshopOrdersListPage));
      await row(/#38 megnyitása$/);
      expect(api.list.mock.calls[0]![1].get("view")).toBe(view);
      expect(
        (screen.getByRole("combobox", { name: "Státusz" }) as HTMLSelectElement)
          .value,
      ).toBe(chosen);
      expect(!!screen.queryByText(/Csak a nyitott rendelések látszanak/)).toBe(
        view === "open",
      );
      page.unmount();
    }
    // the two tiles that list closed and cancelled orders too
    for (const link of ["invoiceOwed=due", "transferRefund=due"]) {
      nav.params = new URLSearchParams(link);
      const page = render(createElement(WebshopOrdersListPage));
      await screen.findByRole("combobox", { name: "Státusz" });
      await waitFor(() => expect(api.list).toHaveBeenCalled());
      expect(
        screen.queryByText(/Csak a nyitott rendelések látszanak/),
        link,
      ).toBeNull();
      page.unmount();
    }
  });

  it("„Nyitottak” and „Minden státusz” are choices of the status filter, and the open list leads to every order", async () => {
    api.list.mockResolvedValue(response([order()]));
    const pick = async (link: string, act: () => void) => {
      nav.params = new URLSearchParams(link);
      const page = render(createElement(WebshopOrdersListPage));
      await row(/#38 megnyitása$/);
      act();
      page.unmount();
      return String(nav.replace.mock.calls.at(-1)?.[0]);
    };
    const choose = (value: string) => () =>
      fireEvent.change(screen.getByRole("combobox", { name: "Státusz" }), {
        target: { value },
      });
    const at = "/webshop/rendelesek";
    expect(await pick("status=closed&view=all", choose("open"))).toBe(at);
    expect(await pick("status=closed&view=all", choose("all"))).toBe(
      `${at}?view=all`,
    );
    expect(await pick("", choose("closed"))).toBe(
      `${at}?status=closed&view=all`,
    );
    expect(await pick("q=anna", choose("open"))).toBe(`${at}?q=anna&view=open`);
    expect(
      await pick("", () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Minden rendelés mutatása" }),
        ),
      ),
    ).toBe(`${at}?view=all`);
    expect(screen.queryByRole("button", { name: "Összes" })).toBeNull();
  });

  it("a new search leaves the open orders it was narrowed to", async () => {
    nav.params = new URLSearchParams("q=anna&view=open");
    api.list.mockResolvedValue(response([order()]));
    render(createElement(WebshopOrdersListPage));
    await row(/#38 megnyitása$/);
    fireEvent.change(screen.getByRole("textbox", { name: "Keresés" }), {
      target: { value: "béla" },
    });
    await vi.waitFor(() =>
      expect(nav.replace).toHaveBeenLastCalledWith(
        `/webshop/rendelesek?${new URLSearchParams({ q: "béla" })}`,
      ),
    );
  });

  it("an order paid on receipt reads so, once (40b2df5e)", async () => {
    viewport(false);
    const paid = (id: string, method: string) =>
      order({
        id,
        payment: { ...order().payment, method, state: "ON_RECEIPT" },
      });
    api.list.mockResolvedValue(
      response([
        paid("order_a", "Utánvét"),
        paid("order_b", "Fizetés átvételkor"),
      ]),
    );
    render(createElement(WebshopOrdersListPage));
    expect(await screen.findByText("Utánvét · Átvételkor fizet")).toBeTruthy();
    expect(screen.getByText("Átvételkor fizet")).toBeTruthy();
  });

  it("the status filter offers Lemondva, which opens the all view with it", async () => {
    api.list.mockResolvedValue(response([order()]));
    render(createElement(WebshopOrdersListPage));
    await row(/#38 megnyitása$/);
    const select = screen.getByRole("combobox", { name: "Státusz" });
    fireEvent.change(select, { target: { value: "cancelled" } });
    const url = String(nav.replace.mock.calls.at(-1)?.[0]);
    expect(url).toContain("status=cancelled");
    expect(url).toContain("view=all");
  });
});
