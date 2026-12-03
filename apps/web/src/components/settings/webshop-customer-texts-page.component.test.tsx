import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { WebshopCustomerText } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WebshopCustomerTextsPage } from "./webshop-customer-texts-page";

/*
  A VEVŐI SZÖVEGEK LAPJA (kártya 7bfca4eb; acrobot 60632). MI PIROSÍT: a csoportok nem a vevő útja szerint állnak, vagy a Levelek
  nem a Levélsablonokba visz; a kereső nem szűr a csoportokon át; egy elhagyott {hely} az API-ig jut; a mentés a változatlan
  nyelvet is írja; az alapértékre visszaírt szöveg tárolt másolat lesz törlés helyett; egy ismeretlen csoport szövege eltűnik; a
  beállítások joga nélkül a lap betölt.
*/
const api = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  images: vi.fn(),
  imageContent: vi.fn(),
}));
// the old-Apple-cards panel (ec749b25) counts on opening; here it answers like a card that is off (no panel), the panel's own spec measures it
const refresh = vi.hoisted(() => ({ preview: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/api/loyalty-card-refresh", () => ({
  loyaltyCardRefreshApi: refresh,
}));
const auth = vi.hoisted(() => ({ role: "OWNER" as "OWNER" | "WAREHOUSE" }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      token: "token",
      user: {
        id: "u",
        email: "u@acropora.local",
        role: auth.role,
        customerId: null,
        supplierId: null,
      },
    },
    isLoading: false,
  }),
}));
vi.mock("@/lib/api/webshop-customer-texts", () => ({
  webshopCustomerTextsApi: api,
}));

const text = (
  key: string,
  group: string,
  hu: string,
  en: string,
  overrides: Partial<WebshopCustomerText["overrides"]> = {},
): WebshopCustomerText => ({
  key,
  group,
  defaults: { hu, en },
  overrides: { hu: null, en: null, ...overrides },
});

const TEXTS = [
  text("cart.add", "penztar", "Kosárba", "Add to cart"),
  text(
    "guestOrder.problem.done",
    "hibabejelentes",
    "Megkaptuk, ügyszám: {id}",
    "Received, case {id}",
  ),
  text("account.title", "fiok", "Fiók", "Account", { en: "My account" }),
  text("future.text", "uj-csoport", "Új szöveg", "New text"),
  // the loyalty card's texts are the OS's own and Hungarian only (e295215d)
  {
    ...text("loyaltyCard.mail.greeting", "torzskartya", "Szia!", "Szia!"),
    locales: ["hu"],
  },
];

beforeEach(() => {
  auth.role = "OWNER";
  api.get.mockReset().mockResolvedValue({ texts: TEXTS });
  refresh.preview.mockReset().mockRejectedValue(new Error("off"));
  refresh.send.mockReset();
  api.images.mockReset().mockResolvedValue([
    { slot: "apple-strip", present: false, sha256: null, updatedAt: null },
    { slot: "google-hero", present: false, sha256: null, updatedAt: null },
  ]);
  api.imageContent.mockReset();
  api.save.mockReset().mockImplementation(async (_token, input) => {
    const found = TEXTS.find((t) => t.key === input.key)!;
    return {
      ...found,
      overrides: { ...found.overrides, [input.locale]: input.value },
    };
  });
});

describe("WebshopCustomerTextsPage", () => {
  it("a csoportok a vevő útja szerint, a Levelek a Levélsablonok webshop füléhez visz, az ismeretlen csoport sem vész el", async () => {
    render(<WebshopCustomerTextsPage />);
    await screen.findByLabelText("Keresés a vevői szövegekben");
    const groupButtons = screen
      .getAllByRole("button", { expanded: false })
      .map((b) => b.querySelector("span span")?.textContent);
    expect(groupButtons).toEqual([
      "Pénztár",
      "Rendelés leadva",
      "Rendelés állapota",
      "Elállás és visszatérítés",
      "Hibabejelentés",
      "Fiók",
      "Törzskártya",
      "Hírlevél és készletfigyelő",
      "Süti-hozzájárulás",
    ]);
    expect(
      screen.getByRole("link", { name: "A webshop levelei" }),
    ).toHaveAttribute("href", "/beallitasok/levelsablonok?csoport=webshop");
    expect(screen.getByText("Egyéb")).toBeInTheDocument();
    expect(screen.getByTestId("vevoi-szoveg-future.text")).toBeInTheDocument();
  });

  it("a kereső a csoportokon át szűr, ékezet nélkül is, és a felülírásban is keres", async () => {
    render(<WebshopCustomerTextsPage />);
    const search = await screen.findByLabelText("Keresés a vevői szövegekben");
    fireEvent.change(search, { target: { value: "kosarba" } });
    expect(screen.getByText("1 találat")).toBeInTheDocument();
    expect(screen.getByTestId("vevoi-szoveg-cart.add")).toBeInTheDocument();
    expect(screen.queryByTestId("vevoi-szoveg-account.title")).toBeNull();
    fireEvent.change(search, { target: { value: "my account" } });
    expect(
      screen.getByTestId("vevoi-szoveg-account.title"),
    ).toBeInTheDocument();
    expect(screen.queryByText("A webshop levelei")).toBeNull();
  });

  it("csak a változott nyelvet menti; egy elhagyott {hely} nem jut az API-ig", async () => {
    render(<WebshopCustomerTextsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Hibabejelentés/ }),
    );
    const row = screen.getByTestId("vevoi-szoveg-guestOrder.problem.done");
    fireEvent.click(within(row).getByRole("button", { name: "Szerkesztés" }));
    fireEvent.change(within(row).getByLabelText("Magyar szöveg"), {
      target: { value: "Megkaptuk a bejelentést" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Mentés" }));
    expect(
      await within(row).findByText(/\{id\}/, {
        selector: "p.text-xs.text-pilot-red-700",
      }),
    ).toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();

    fireEvent.change(within(row).getByLabelText("Magyar szöveg"), {
      target: { value: "Megkaptuk, az ügyszámod: {id}" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.save).toHaveBeenCalledWith("token", {
      key: "guestOrder.problem.done",
      locale: "hu",
      value: "Megkaptuk, az ügyszámod: {id}",
    });
  });

  it("a „Vissza az alapra” a felülírást törli (null), nem az alapérték másolatát tárolja", async () => {
    render(<WebshopCustomerTextsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Fiók/ }));
    const row = screen.getByTestId("vevoi-szoveg-account.title");
    expect(within(row).getByText("Átírva")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Szerkesztés" }));
    fireEvent.click(
      within(row).getByRole("button", { name: "Vissza az alapra" }),
    );
    fireEvent.click(within(row).getByRole("button", { name: "Mentés" }));
    await waitFor(() =>
      expect(api.save).toHaveBeenCalledWith("token", {
        key: "account.title",
        locale: "en",
        value: null,
      }),
    );
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText("Visszaállítva az alapértékre."),
    ).toBeInTheDocument();
  });

  it("a {hely}-ek előre látszanak, és gépelés közben megmondja, melyik hiányzik; hely nélküli szövegnél nincs sor", async () => {
    render(<WebshopCustomerTextsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Hibabejelentés/ }),
    );
    const row = screen.getByTestId("vevoi-szoveg-guestOrder.problem.done");
    fireEvent.click(within(row).getByRole("button", { name: "Szerkesztés" }));
    const helyek = within(row).getByTestId("helyek-hu");
    expect(helyek.textContent).toContain(
      "Ezeknek a helyeknek a szövegben kell maradniuk: {id}",
    );
    expect(helyek.textContent).not.toContain("hiányzik");
    fireEvent.change(within(row).getByLabelText("Magyar szöveg"), {
      target: { value: "Megkaptuk a bejelentést" },
    });
    expect(within(row).getByTestId("helyek-hu").textContent).toContain(
      "most hiányzik: {id}",
    );
    expect(api.save).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole("button", { name: /Pénztár/ }));
    const kosar = screen.getByTestId("vevoi-szoveg-cart.add");
    fireEvent.click(within(kosar).getByRole("button", { name: "Szerkesztés" }));
    expect(within(kosar).queryByTestId("helyek-hu")).toBeNull();
  });

  it("a törzskártya csoport szövege csak magyarul szerkeszthető: nincs angol sor, nincs angol mező, és egy mentés egy hívás", async () => {
    render(<WebshopCustomerTextsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Törzskártya/ }));
    const row = screen.getByTestId("vevoi-szoveg-loyaltyCard.mail.greeting");
    expect(within(row).getAllByText("Szia!")).toHaveLength(1);
    fireEvent.click(within(row).getByRole("button", { name: "Szerkesztés" }));
    expect(within(row).queryByLabelText("Angol szöveg")).toBeNull();
    fireEvent.change(within(row).getByLabelText("Magyar szöveg"), {
      target: { value: "Üdv!" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.save).toHaveBeenCalledWith("token", {
      key: "loyaltyCard.mail.greeting",
      locale: "hu",
      value: "Üdv!",
    });
  });

  it("the old Apple cards panel stands in the Törzskártya group only, not in another group and not while searching", async () => {
    refresh.preview.mockResolvedValue({
      from: null,
      before: "2026-12-03T15:45:18.000Z",
      mailsInWindow: 0,
      customersInWindow: 0,
      withRegisteredDevice: 0,
      mailedAfter: 0,
      alreadyResent: 0,
      candidates: 0,
      list: [],
      limit: 200,
    });
    render(<WebshopCustomerTextsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Pénztár/ }));
    expect(screen.queryByTestId("torzskartya-ujrakuldes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Törzskártya/ }));
    expect(
      await screen.findByTestId("torzskartya-ujrakuldes"),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Keresés a vevői szövegekben"), {
      target: { value: "szia" },
    });
    expect(screen.queryByTestId("torzskartya-ujrakuldes")).toBeNull();
  });

  it("a Törzskártya csoportban a képek a szövegek előtt állnak; más csoportban és kereséskor nincsenek", async () => {
    render(<WebshopCustomerTextsPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Pénztár/ }));
    expect(screen.queryByTestId("torzskartya-kepek")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Törzskártya/ }));
    expect(await screen.findByTestId("torzskartya-kepek")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Keresés a vevői szövegekben"), {
      target: { value: "szia" },
    });
    expect(screen.queryByTestId("torzskartya-kepek")).toBeNull();
    expect(
      screen.getByTestId("vevoi-szoveg-loyaltyCard.mail.greeting"),
    ).toBeInTheDocument();
  });

  // t-20261203-torzskartya-szoveg-eles (acrobot 65406): production has the card on and the webshop texts off: the page is the card's group alone
  it("ahol csak a kártya van bekapcsolva (a webshop szövegei nincsenek), a lap csak a Törzskártya csoportot mutatja: nincsenek üres csoportok, nincs Levelek-link, a leírás a kártyáról szól", async () => {
    api.get.mockResolvedValue({
      texts: TEXTS.filter((t) => t.group === "torzskartya"),
      shopTexts: false,
    });
    render(<WebshopCustomerTextsPage />);
    await screen.findByLabelText("Keresés a vevői szövegekben");
    expect(
      screen
        .getAllByRole("button", { expanded: false })
        .map((b) => b.querySelector("span span")?.textContent),
    ).toEqual(["Törzskártya"]);
    expect(
      screen.queryByRole("link", { name: "A webshop levelei" }),
    ).toBeNull();
    expect(screen.queryByText("Egyéb")).toBeNull();
    expect(
      screen.getByText(/A törzskártya levelének és telefonos kártyájának/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Törzskártya/ }));
    expect(await screen.findByTestId("torzskartya-kepek")).toBeTruthy();
    expect(
      screen.getByTestId("vevoi-szoveg-loyaltyCard.mail.greeting"),
    ).toBeTruthy();
  });

  it("a beállítások joga nélkül nem tölt", async () => {
    auth.role = "WAREHOUSE";
    render(<WebshopCustomerTextsPage />);
    expect(
      screen.getByText("Nincs hozzáférésed a webshop vevői szövegeihez"),
    ).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
  });
});
