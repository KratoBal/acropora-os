import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  EMPTY_PHONE_CART_ADDRESS,
  type Session,
  type WebshopPhoneCart,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PhoneCartNewPage } from "./phone-cart-new-page";
import { PhoneCartPage } from "./phone-cart-page";

/*
  TELEPHONE ORDERS (card 551c792e, part 3). WHAT TURNS RED: a change with no answer leaves the old cart on the page (the colleague would
  press again); a link goes out while typed data is not saved; an account's cart can be given another e-mail; a second press makes a
  second cart; a cart that is an order can still be changed.
*/
const api = vi.hoisted(() => ({
  list: vi.fn(),
  searchCustomers: vi.fn(),
  searchVariants: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  addLine: vi.fn(),
  setLine: vi.fn(),
  changeContact: vi.fn(),
  sendLink: vi.fn(),
}));
const push = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ session: null as Session | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session, isLoading: false }),
}));
vi.mock("@/lib/api/webshop-phone-carts", () => ({ webshopPhoneCartsApi: api }));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "font-pilot" }),
}));

const session = (role: "OWNER" | "VIEWER") =>
  ({
    id: "s",
    token: "token",
    expiresAt: "2099-01-01T00:00:00.000Z",
    user: {
      id: "u",
      email: "u@acropora.local",
      displayName: "Felhasználó",
      role,
    },
  }) as unknown as Session;

const line = {
  id: "li_1",
  title: "Só",
  quantity: 2,
  unitPrice: 15000,
  total: 30000,
};
const cart = (over: Partial<WebshopPhoneCart> = {}): WebshopPhoneCart => ({
  id: "cart_1",
  email: "vevo@pelda.hu",
  accountBound: false,
  ordered: false,
  paying: false,
  lines: [line],
  itemTotal: 30000,
  address: {
    ...EMPTY_PHONE_CART_ADDRESS,
    lastName: "Minta",
    postalCode: "2600",
  },
  link: null,
  ...over,
});
const link = {
  state: "live",
  sentAt: "2027-01-10T09:00:00.000Z",
  sentByName: "Luca",
  expiresAt: "2027-01-16T09:00:00.000Z",
} as const;

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.resetAllMocks();
  auth.session = session("OWNER");
  api.list.mockResolvedValue([]);
  api.searchVariants.mockResolvedValue([
    { variantId: "v1", title: "Só 20 kg", sku: "SO-20" },
  ]);
});

const openCart = async (value: WebshopPhoneCart) => {
  api.get.mockResolvedValue(value);
  render(<PhoneCartPage id="cart_1" />);
  await screen.findByText("A vevő adatai");
};

describe("a new telephone cart", () => {
  const addProduct = async () => {
    type("Termék keresése", "só");
    press("Keresés");
    fireEvent.click(
      await screen.findByRole("button", { name: "Hozzáadás: Só 20 kg" }),
    );
    await screen.findByText("1 db");
  };

  it("a guest: the typed data go to the API once, and the cart's own page opens", async () => {
    api.create.mockResolvedValue(cart());
    render(<PhoneCartNewPage />);
    expect(button("Kosár összerakása")).toBeDisabled();
    type("E-mail cím", "vevo@pelda.hu");
    type("Irányítószám", "2600");
    await addProduct();
    press("Kosár összerakása");
    press("Kosár összerakása");
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/webshop/telefonos-rendeles/cart_1"),
    );
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.create).toHaveBeenCalledWith("token", {
      email: "vevo@pelda.hu",
      customerId: null,
      address: { ...EMPTY_PHONE_CART_ADDRESS, postalCode: "2600" },
      items: [{ variantId: "v1", quantity: 1 }],
    });
    // on its way to the next page: a second press would make a second cart
    expect(button("Kosár összerakása")).toBeDisabled();
  });

  it("without an e-mail or anything to open the link with, nothing is sent and both are named", async () => {
    render(<PhoneCartNewPage />);
    await addProduct();
    press("Kosár összerakása");
    expect(
      await screen.findByText("Írj be egy érvényes e-mail címet."),
    ).toBeVisible();
    expect(
      screen.getByText(/^Az irányítószám vagy a telefonszám kell/),
    ).toBeVisible();
    expect(api.create).not.toHaveBeenCalled();
  });

  it("an account picked from the list: its own address fills the fields, and no e-mail can be typed", async () => {
    api.searchCustomers.mockResolvedValue([
      {
        id: "cus_1",
        email: "eva@pelda.hu",
        name: "Minta Éva",
        address: {
          ...EMPTY_PHONE_CART_ADDRESS,
          city: "Vác",
          postalCode: "2600",
        },
      },
    ]);
    api.create.mockResolvedValue(cart());
    render(<PhoneCartNewPage />);
    type("E-mail cím", "mas@pelda.hu");
    type("Vevő keresése", "eva");
    press("Vevő keresése");
    fireEvent.click(
      await screen.findByRole("button", { name: "Kiválasztás: eva@pelda.hu" }),
    );
    expect(screen.queryByLabelText("E-mail cím")).toBeNull();
    expect(screen.getByLabelText("Város")).toHaveValue("Vác");
    await addProduct();
    press("Kosár összerakása");
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    expect(api.create.mock.calls[0]![1]).toMatchObject({
      email: null,
      customerId: "cus_1",
    });
  });

  it("the same product twice adds up in one row", async () => {
    render(<PhoneCartNewPage />);
    await addProduct();
    type("Darab", "3");
    press("Hozzáadás: Só 20 kg");
    await screen.findByText("4 db");
    expect(
      within(
        screen.getByRole("list", { name: "A kosár tételei" }),
      ).getAllByRole("listitem"),
    ).toHaveLength(1);
  });

  it("a refused cart says why, and can be tried again", async () => {
    api.create.mockRejectedValue(new Error("Ennek a terméknek nincs ára."));
    render(<PhoneCartNewPage />);
    type("E-mail cím", "vevo@pelda.hu");
    type("Irányítószám", "2600");
    await addProduct();
    press("Kosár összerakása");
    expect(await screen.findByRole("alert")).toHaveTextContent("nincs ára");
    expect(button("Kosár összerakása")).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });

  it("the last carts: where each stands, and one the shop did not give back", async () => {
    const row = {
      createdAt: "2027-01-10T09:00:00.000Z",
      createdByName: "Luca",
    };
    api.list.mockResolvedValue([
      { ...row, id: "cart_1", cart: cart({ link: { ...link } }) },
      { ...row, id: "cart_2", cart: null },
    ]);
    render(<PhoneCartNewPage />);
    expect(await screen.findByText(/A link kint van a vevőnél/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Minta" })).toHaveAttribute(
      "href",
      "/webshop/telefonos-rendeles/cart_1",
    );
    expect(screen.getByText("Most nem olvasható")).toBeVisible();
  });

  it("without the right to manage orders nothing is asked from the API", () => {
    auth.session = session("VIEWER");
    render(<PhoneCartNewPage />);
    expect(screen.getByText(/Nincs hozzáférésed/)).toBeVisible();
    expect(api.list).not.toHaveBeenCalled();
  });
});

describe("one telephone cart", () => {
  it("a change that got no answer: the sentence stays, and the cart under it is read again", async () => {
    await openCart(cart());
    api.setLine.mockRejectedValue(new Error("Nem tudjuk, megtörtént-e."));
    api.get.mockResolvedValue(
      cart({ lines: [{ ...line, quantity: 5, total: 75000 }] }),
    );
    type("Darab: Só", "5");
    press("Darab mentése: Só");
    expect(await screen.findByRole("alert")).toHaveTextContent("Nem tudjuk");
    expect(api.setLine).toHaveBeenCalledWith("token", "cart_1", "li_1", 5);
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Darab: Só")).toHaveValue(5);
    expect(
      screen.queryByRole("button", { name: "Darab mentése: Só" }),
    ).toBeNull();
  });

  it("when it cannot be read again either, the old cart is not left there", async () => {
    await openCart(cart());
    api.setLine.mockRejectedValue(new Error("Nem tudjuk, megtörtént-e."));
    api.get.mockRejectedValue(new Error("A webshop most nem érhető el."));
    press("Levétel: Só");
    expect(await screen.findByRole("alert")).toHaveTextContent("Nem tudjuk");
    expect(screen.queryByText("A vevő adatai")).toBeNull();
    api.get.mockResolvedValue(cart());
    press("A kosár újratöltése");
    expect(await screen.findByText("A vevő adatai")).toBeVisible();
  });

  it("the link waits for what is typed and not saved, then goes to the named address after a question", async () => {
    await openCart(cart());
    type("E-mail cím", "uj@pelda.hu");
    expect(button("Link küldése")).toBeDisabled();
    expect(screen.getByText(/^Előbb mentsd el/)).toBeVisible();
    api.changeContact.mockResolvedValue(cart({ email: "uj@pelda.hu" }));
    press("Adatok mentése");
    await waitFor(() => expect(button("Link küldése")).toBeEnabled());
    type("Darab: Só", "3");
    expect(button("Link küldése")).toBeDisabled();
    type("Darab: Só", "2");

    press("Link küldése");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("uj@pelda.hu");
    expect(api.sendLink).not.toHaveBeenCalled();
    api.sendLink.mockResolvedValue({
      cart: cart({ link: { ...link } }),
      sent: true,
      message: null,
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Küldés" }));
    expect(await screen.findByText("A link elment a vevőnek.")).toBeVisible();
    expect(button("Új link küldése")).toBeEnabled();
  });

  it("a mail that did not go out is an error, never a success", async () => {
    await openCart(cart());
    api.sendLink.mockResolvedValue({
      cart: cart(),
      sent: false,
      message: "A levél nem ment el, a korábbi link sem érvényes, küldd újra.",
    });
    press("Link küldése");
    press("Küldés");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "a korábbi link sem érvényes",
    );
    expect(screen.queryByText("A link elment a vevőnek.")).toBeNull();
  });

  it("an account's cart: no e-mail field, and a correction does not send one", async () => {
    await openCart(cart({ accountBound: true }));
    expect(screen.queryByLabelText("E-mail cím")).toBeNull();
    api.changeContact.mockResolvedValue(cart({ accountBound: true }));
    type("Város", "Vác");
    press("Adatok mentése");
    await waitFor(() => expect(api.changeContact).toHaveBeenCalled());
    expect(api.changeContact.mock.calls[0]![2]).toMatchObject({
      email: null,
      address: { city: "Vác", postalCode: "2600" },
    });
  });

  it("nothing to open the link with: it cannot be sent", async () => {
    await openCart(cart({ address: EMPTY_PHONE_CART_ADDRESS }));
    expect(button("Link küldése")).toBeDisabled();
  });

  it("a cart that is an order already only shows", async () => {
    await openCart(cart({ ordered: true, link: { ...link } }));
    expect(screen.getByText("A vevő megrendelte")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Link|Levétel/ })).toBeNull();
    expect(screen.queryByLabelText("Termék keresése")).toBeNull();
    expect(screen.getByLabelText("E-mail cím")).toBeDisabled();
  });

  it("each link that does not open says what to do", async () => {
    await openCart(cart({ link: { ...link, state: "stopped" } }));
    expect(screen.getByText("Új linket kell küldeni")).toBeVisible();
    expect(screen.getByText(/ez a link már nem nyílik meg/)).toBeVisible();
  });
});
