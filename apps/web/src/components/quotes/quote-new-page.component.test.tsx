import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { CustomerSummary, Permission, Session } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { QuoteNewPage } from "./quote-new-page";

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  usePathname: () => "/ajanlatok/uj",
  useSearchParams: () => new URLSearchParams(),
}));

// per-user permissions (undefined: the role's own set, ADMIN has it all)
const auth = vi.hoisted(() => ({
  permissions: undefined as Permission[] | undefined,
}));
const api = vi.hoisted(() => ({
  customersList: vi.fn(),
  customersCreate: vi.fn(),
  customersDetail: vi.fn(),
  navLookup: vi.fn(),
  templates: vi.fn(),
  create: vi.fn(),
}));
vi.mock("@/lib/api/customers", () => ({
  customersApi: {
    list: api.customersList,
    create: api.customersCreate,
    detail: api.customersDetail,
  },
}));
vi.mock("@/lib/api/nav-taxpayer", () => ({
  navTaxpayerApi: { lookup: api.navLookup },
}));
vi.mock("@/lib/api/vies-vat", () => ({
  viesVatApi: { check: vi.fn() },
}));
vi.mock("@/lib/api/quotes", () => ({
  quotesApi: { templates: api.templates, create: api.create },
}));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      id: "s",
      token: "token-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "u",
        email: "u@acropora.local",
        displayName: "Luca",
        role: "ADMIN",
        customerId: null,
        supplierId: null,
        ...(auth.permissions ? { permissions: auth.permissions } : {}),
      },
    } satisfies Session,
  }),
}));

const ZOO = {
  id: "c-zoo",
  displayName: "Fővárosi Állat- és Növénykert",
  partnerMirror: true,
} as unknown as CustomerSummary;
const BUYER = {
  id: "c-buyer",
  displayName: "Fővárosi Víz Kft.",
  partnerMirror: false,
} as unknown as CustomerSummary;

const list = (items: CustomerSummary[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 10,
  pagination: {
    page: 1,
    pageSize: 10,
    totalItems: items.length,
    totalPages: 1,
  },
});

const createButton = () =>
  screen.getByRole("button", { name: "Ajánlat létrehozása" });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  auth.permissions = undefined;
  api.templates.mockResolvedValue([]);
  api.customersList.mockResolvedValue(list([ZOO, BUYER]));
});

/*
  AZ UJ ARAJANLAT PARTNER-VALASZTOJA (Luca, 2026-11-05, elo OS). MI PIROSIT: ha a kereses nem kéri a partner-
  tukroket (az egyesites utan a megmarado sor a partner-torzs kotesét viseli, és a kereso soha nem ajanlja fel);
  ha a partner-sor nincs megjelolve; ha a szurke gomb mellett nem all, MIERT szurke; ha egy üres találat
  ugyanugy nez ki, mint egy meg nem erkezett valasz; ha a hibas kereses "nincs ilyen partner"-t mond.
*/
describe("a partner-választó az új árajánlatnál", () => {
  it("asks for the partners' customer rows too, marks a partner, and lets the chosen one create the quote", async () => {
    api.create.mockResolvedValue({ id: "q-new" });
    render(<QuoteNewPage />);
    type("Partner keresése", "Fővárosi Állat");
    const zoo = await screen.findByRole("button", {
      name: /Fővárosi Állat- és Növénykert/,
    });
    const query = api.customersList.mock.calls.at(-1)![1] as URLSearchParams;
    expect(query.get("includePartnerMirrors")).toBe("true");
    expect(query.get("search")).toBe("Fővárosi Állat");
    expect(zoo.textContent).toContain("partner");
    expect(
      screen.getByRole("button", { name: /Fővárosi Víz Kft\./ }).textContent,
    ).not.toContain("partner");

    fireEvent.click(zoo);
    type("Ajánlat címe", "Cápasuli lámpák beszerzése");
    expect(createButton()).toBeEnabled();
    fireEvent.click(createButton());
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith(
        "token-1",
        expect.objectContaining({ customerId: "c-zoo" }),
      ),
    );
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/ajanlatok/q-new/szerkesztes",
      ),
    );
  });

  // Picasso R11 (acrobot 62575): the shared form row at the end, the missing fields beside the pale button
  it("says why the create button is pale beside it, at the form's end, and drops the sentence when everything is there", async () => {
    render(<QuoteNewPage />);
    expect(createButton()).toHaveAttribute("aria-disabled", "true");
    // the button follows the form (it stood in the page header): after its last card
    expect(
      screen
        .getByRole("heading", { name: "Kiinduló sablon" })
        .compareDocumentPosition(createButton()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Hiányzik: Partner (válaszd ki a találatok közül), Ajánlat címe",
      ),
    ).toBeInTheDocument();
    type("Ajánlat címe", "Cápasuli lámpák beszerzése");
    expect(
      screen.getByText("Hiányzik: Partner (válaszd ki a találatok közül)"),
    ).toBeInTheDocument();
    type("Partner keresése", "Fővárosi");
    fireEvent.click(
      await screen.findByRole("button", {
        name: /Fővárosi Állat- és Növénykert/,
      }),
    );
    expect(screen.queryByText(/Hiányzik:/)).not.toBeInTheDocument();
    expect(createButton()).toHaveAttribute("aria-disabled", "false");
  });

  /*
    ON THE SHARED FORM SCAFFOLD (Picasso 3.7, card f0b70dbd). What turns this red: the form not in the scaffold's column with
    "Mi történik ezután" beside it; a field without its required or optional mark; the validity's last day gone with the old
    summary column; the old summary column back.
  */
  it("stands on the shared form scaffold: marks, the validity's last day under it, what happens next", async () => {
    render(<QuoteNewPage />);
    // what happens next: inline under the form, and in the side card from 1100 px
    expect(screen.getByText("Mi történik ezután")).toBeInTheDocument();
    expect(
      screen.getAllByText(/A létrehozás nem küld semmit az ügyfélnek\./),
    ).toHaveLength(2);
    // two required (Partner, Ajánlat címe), three optional (Érvényesség, Pénznem, Sablon)
    expect(screen.getAllByText("(kötelező)")).toHaveLength(2);
    expect(screen.getAllByText("(nem kötelező)")).toHaveLength(3);
    expect(screen.getByText(/^Lejár: /)).toBeInTheDocument();
    expect(screen.queryByText("Indítási összefoglaló")).not.toBeInTheDocument();
  });

  it("says there is no such partner only after a search has answered empty", async () => {
    api.customersList.mockResolvedValue(list([]));
    render(<QuoteNewPage />);
    type("Partner keresése", "Nincsilyen");
    expect(
      await screen.findByText(/Nincs ilyen partner\./),
    ).toBeInTheDocument();
    // a new text: the old answer says nothing about it until the new one comes
    api.customersList.mockReturnValue(new Promise(() => {}));
    type("Partner keresése", "Nincsilyen2");
    expect(screen.queryByText(/Nincs ilyen partner\./)).not.toBeInTheDocument();
  });

  it("a failed search says so, and never says there is no such partner", async () => {
    api.customersList.mockRejectedValue(new Error("A kérés nem sikerült."));
    render(<QuoteNewPage />);
    type("Partner keresése", "Fővárosi");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A kérés nem sikerült.",
    );
    expect(screen.queryByText(/Nincs ilyen partner\./)).not.toBeInTheDocument();
  });
});

/*
  AZ UJ MAGANSZEMELY GOMB (Luca, 2026-11-12, kartya 7dd76d60). MI PIROSIT: ha nem a meglevo vevo-vegpontot hivja PERSON
  tipussal; ha az e-mail kotelezove valik; ha egy meglevo e-mail mellett masodik vevot hoz letre; ha a duplikatum-
  ellenorzes hibaja engedi a letrehozast; ha a gomb a jog nelkulinek is megjelenik.
*/
describe("az új magánszemély az új árajánlatnál", () => {
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Új magánszemély" }));
  const submitPerson = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Magánszemély felvétele" }),
    );
  const PERSON = {
    id: "c-new",
    displayName: "Kiss Anna",
    type: "PERSON",
  } as unknown as CustomerSummary;

  it("creates a PERSON customer from the name alone and makes it the quote's customer", async () => {
    api.customersCreate.mockResolvedValue(PERSON);
    render(<QuoteNewPage />);
    open();
    expect(
      screen.getByRole("button", { name: "Magánszemély felvétele" }),
    ).toBeDisabled();
    type("Név", "Kiss Anna");
    submitPerson();
    await waitFor(() =>
      expect(api.customersCreate).toHaveBeenCalledWith("token-1", {
        type: "PERSON",
        displayName: "Kiss Anna",
        addresses: [],
      }),
    );
    // no e-mail, so nothing to look up
    expect(api.customersList).not.toHaveBeenCalled();
    // the chosen customer shows in the Partner field (the summary column that repeated it is gone, Picasso 3.7)
    expect((await screen.findAllByText("Kiss Anna")).length).toBe(1);
    expect(screen.queryByLabelText("Partner keresése")).not.toBeInTheDocument();
  });

  it("looks the e-mail up first and offers the existing customer instead of creating a second", async () => {
    api.customersList.mockResolvedValue(
      list([
        {
          id: "c-old",
          displayName: "Kiss Anna",
          email: "Anna@Example.hu",
        } as unknown as CustomerSummary,
      ]),
    );
    render(<QuoteNewPage />);
    open();
    type("Név", "Kiss Anna");
    type("E-mail cím", "anna@example.hu");
    submitPerson();
    expect(
      await screen.findByText(/Már van ilyen e-mail című vevő:/),
    ).toBeInTheDocument();
    const query = api.customersList.mock.calls.at(-1)![1] as URLSearchParams;
    expect(query.get("status")).toBe("ALL");
    expect(query.get("search")).toBe("anna@example.hu");
    expect(api.customersCreate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Ezt választom" }));
    expect(screen.queryByLabelText("Partner keresése")).not.toBeInTheDocument();
    expect(screen.getAllByText("Kiss Anna").length).toBeGreaterThan(0);
    expect(api.customersCreate).not.toHaveBeenCalled();
  });

  it("matches the billing e-mail too, and creates when the e-mail is new", async () => {
    api.customersList.mockResolvedValueOnce(
      list([
        {
          id: "c-bill",
          displayName: "Számlázós Bt.",
          email: "x@example.hu",
          billingEmail: "anna@example.hu",
        } as unknown as CustomerSummary,
      ]),
    );
    render(<QuoteNewPage />);
    open();
    type("Név", "Kiss Anna");
    type("E-mail cím", "anna@example.hu");
    submitPerson();
    expect(await screen.findByText("Számlázós Bt.")).toBeInTheDocument();

    // a different e-mail: the list answers with someone else's row, so it is a new person
    api.customersCreate.mockResolvedValue(PERSON);
    type("E-mail cím", "masik@example.hu");
    submitPerson();
    await waitFor(() =>
      expect(api.customersCreate).toHaveBeenCalledWith(
        "token-1",
        expect.objectContaining({ email: "masik@example.hu" }),
      ),
    );
  });

  it("asks for the widest page, and creates nothing when the page is truncated without the exact match", async () => {
    api.customersList.mockResolvedValue({
      ...list([
        {
          id: "c-joanna",
          displayName: "Joanna",
          email: "joanna@example.hu",
        } as unknown as CustomerSummary,
      ]),
      pagination: { page: 1, pageSize: 100, totalItems: 11, totalPages: 1 },
    });
    render(<QuoteNewPage />);
    open();
    type("Név", "Kiss Anna");
    type("E-mail cím", "anna@example.hu");
    submitPerson();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Túl sok hasonló e-mail című vevő van",
    );
    const query = api.customersList.mock.calls.at(-1)![1] as URLSearchParams;
    expect(query.get("pageSize")).toBe("100");
    expect(api.customersCreate).not.toHaveBeenCalled();
  });

  it("an exact match on a truncated page is still offered, with the inactive state said", async () => {
    api.customersList.mockResolvedValue({
      ...list([
        {
          id: "c-old",
          displayName: "Kiss Anna",
          email: "anna@example.hu",
          isActive: false,
        } as unknown as CustomerSummary,
      ]),
      pagination: { page: 1, pageSize: 100, totalItems: 11, totalPages: 1 },
    });
    render(<QuoteNewPage />);
    open();
    type("Név", "Kiss Anna");
    type("E-mail cím", "anna@example.hu");
    submitPerson();
    expect(await screen.findByText(/\(inaktív\)/)).toBeInTheDocument();
    expect(api.customersCreate).not.toHaveBeenCalled();
  });

  it("creates nothing when the duplicate check fails, and says so", async () => {
    api.customersList.mockRejectedValue(new Error("A kérés nem sikerült."));
    render(<QuoteNewPage />);
    open();
    type("Név", "Kiss Anna");
    type("E-mail cím", "anna@example.hu");
    submitPerson();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A kérés nem sikerült.",
    );
    expect(api.customersCreate).not.toHaveBeenCalled();
  });

  it("offers the button only to someone who may manage customers", () => {
    auth.permissions = ["quotes.manage"];
    render(<QuoteNewPage />);
    expect(screen.getByLabelText("Partner keresése")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Új magánszemély" }),
    ).not.toBeInTheDocument();
  });

  it("refuses a malformed e-mail before any call", () => {
    render(<QuoteNewPage />);
    open();
    type("Név", "Kiss Anna");
    type("E-mail cím", "nem-email");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Az e-mail cím formátuma nem megfelelő.",
    );
    expect(
      screen.getByRole("button", { name: "Magánszemély felvétele" }),
    ).toBeDisabled();
    expect(api.customersList).not.toHaveBeenCalled();
  });
});

/*
  AZ UJ CEG GOMB (Balazs, 2026-12-16, kartya 059ea701): az ajanlatnal is fel lehessen venni uj ceget, UGYANAZZAL az urlappal, mint a szamlanal
  (Kitoltes a NAV-bol, azonos adoszamu vevo felajanlasa). MI PIROSIT: ha a gomb a jog nelkulinek is megjelenik; ha nem a szamla urlapja nyilik
  (nincs NAV-kitoltes); ha a mentett ceg nem lesz az ajanlat vevoje; ha egy azonos adoszamu meglevo vevo mellett masodik is letrejon; ha a
  megse utan a kereso nem all vissza.
*/
describe("az új cég az új árajánlatnál", () => {
  const openCompany = () =>
    fireEvent.click(screen.getByRole("button", { name: "Új cég" }));
  const NAV_ANSWER = {
    valid: true,
    data: {
      name: "Aqua Kft.",
      taxNumber: "23916229-2-13",
      address: {
        postalCode: "1138",
        city: "Budapest",
        line1: "Váci út 117.",
        country: "HU",
      },
    },
  };
  const COMPANY = {
    id: "c-company",
    displayName: "Aqua Kft.",
    type: "COMPANY",
  } as unknown as CustomerSummary;

  it("opens the invoice's customer form, fills it from the NAV, and the saved company becomes the quote's customer", async () => {
    api.navLookup.mockResolvedValue(NAV_ANSWER);
    api.customersList.mockResolvedValue(list([]));
    api.customersCreate.mockResolvedValue(COMPANY);
    render(<QuoteNewPage />);
    openCompany();
    type("Adószám", "23916229");
    fireEvent.click(screen.getByRole("button", { name: "Kitöltés a NAV-ból" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Cégnév") as HTMLInputElement).value).toBe(
        "Aqua Kft.",
      ),
    );
    expect(api.navLookup).toHaveBeenCalledWith("token-1", "23916229");
    expect((screen.getByLabelText("Város") as HTMLInputElement).value).toBe(
      "Budapest",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Vevő mentése és kiválasztása" }),
    );
    await waitFor(() =>
      expect(api.customersCreate).toHaveBeenCalledWith(
        "token-1",
        expect.objectContaining({
          type: "COMPANY",
          displayName: "Aqua Kft.",
          taxNumber: "23916229-2-13",
        }),
      ),
    );
    // the chosen company shows in the Partner field and the search is gone
    expect((await screen.findAllByText("Aqua Kft.")).length).toBe(1);
    expect(screen.queryByLabelText("Partner keresése")).not.toBeInTheDocument();
  });

  it("offers the customer already on that tax number instead of creating a second, and quotes for it", async () => {
    api.navLookup.mockResolvedValue(NAV_ANSWER);
    api.customersList.mockResolvedValue(
      list([
        {
          id: "c-old",
          displayName: "Aqua Kft.",
          companyName: "Aqua Kft.",
          customerNumber: "V-1",
        } as unknown as CustomerSummary,
      ]),
    );
    api.customersDetail.mockResolvedValue({
      id: "c-old",
      taxNumber: "23916229-2-13",
    });
    render(<QuoteNewPage />);
    openCompany();
    type("Adószám", "23916229");
    fireEvent.click(screen.getByRole("button", { name: "Kitöltés a NAV-ból" }));
    await waitFor(() =>
      expect((screen.getByLabelText("Cégnév") as HTMLInputElement).value).toBe(
        "Aqua Kft.",
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Vevő mentése és kiválasztása" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Aqua Kft\./ }));
    expect(api.customersCreate).not.toHaveBeenCalled();
    expect((await screen.findAllByText("Aqua Kft.")).length).toBe(1);
    expect(screen.queryByLabelText("Partner keresése")).not.toBeInTheDocument();
  });

  it("brings the search back when the form is cancelled", () => {
    render(<QuoteNewPage />);
    openCompany();
    expect(screen.queryByLabelText("Partner keresése")).not.toBeInTheDocument();
    // the page has its own "Mégse" (back to the list): this is the form's
    const form = screen.getByText("Új vevő felvétele").closest(".space-y-3");
    fireEvent.click(
      within(form as HTMLElement).getByRole("button", { name: "Mégse" }),
    );
    expect(screen.getByLabelText("Partner keresése")).toBeInTheDocument();
    expect(api.customersCreate).not.toHaveBeenCalled();
  });

  it("offers the button only to someone who may manage customers", () => {
    auth.permissions = ["quotes.manage"];
    render(<QuoteNewPage />);
    expect(screen.getByLabelText("Partner keresése")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Új cég" }),
    ).not.toBeInTheDocument();
  });
});
