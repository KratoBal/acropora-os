import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Session, UserRole } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { urlNavigation } from "@/test/url-navigation";

import { MissingInvoicesMonthPage } from "./missing-invoices-month-page";
import { MissingInvoicesPage } from "./missing-invoices-page";
import type {
  MissingInvoiceItem,
  MissingInvoiceItemDetail,
  MissingInvoiceMonthDetail,
} from "./missing-invoices-wire";

/**
 * A HIÁNYZÓ SZÁMLÁK BEKÖTÉSE (nautilus szerződése, a végpontok a mockban).
 *
 * MI PIROSÍT: ha a szűrők nem az URL-ből mennének a szervernek; ha egy
 * párosítás után a hónap nem töltődne újra (a csempék a szerver számai); ha a
 * cég neve nem a szerverről jönne; ha egy csak néző szerep módosíthatna; ha a
 * kivonat-feltöltés vagy egy export nem a saját végpontját hívná.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({
  months: vi.fn(),
  month: vi.fn(),
  uploadStatement: vi.fn(),
  item: vi.fn(),
  jevSuggestion: vi.fn(),
  match: vi.fn(),
  unmatch: vi.fn(),
  unmatchOne: vi.fn(),
  comment: vi.fn(),
  category: vi.fn(),
  paperOriginal: vi.fn(),
  markDuplicate: vi.fn(),
  duplicates: vi.fn(),
  uploadDocument: vi.fn(),
  missingXlsx: vi.fn(),
  accountantPackage: vi.fn(),
  outgoingPackage: vi.fn(),
  packageCheck: vi.fn(),
}));
vi.mock("@/lib/api/missing-invoices", () => ({ missingInvoicesApi: api }));
const billingApi = vi.hoisted(() => ({ attachIncomingPdf: vi.fn() }));
vi.mock("@/lib/api/billing-documents", () => ({
  billingDocumentsApi: billingApi,
}));

const auth = vi.hoisted(() => ({ role: "OWNER" as UserRole }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      id: "s",
      token: "token-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "u",
        email: "u@acropora.local",
        displayName: "U",
        role: auth.role,
        customerId: null,
        supplierId: null,
      },
    } satisfies Session,
  }),
}));

const COMPANY = { name: "Szerver Kft.", taxNumber: "99999999" };

const item = (
  overrides: Partial<MissingInvoiceItem> = {},
): MissingInvoiceItem => ({
  id: "debit-1",
  bookingDate: "2026-08-03",
  account: { id: "acc-card", name: "Kártyás számla" },
  partner: "OPENAI *CHATGPT SUBSCR",
  narrative: "OPENAI *CHATGPT SUBSCR / CARD 4821",
  amount: "21990",
  currency: "HUF",
  original: { amount: "55.38", currency: "EUR" },
  category: "CARD_SUBSCRIPTION",
  categoryRule: "Kártyás terhelés.",
  categoryOverridden: false,
  state: "NOT_COMPANY",
  document: null,
  matchedBy: null,
  comment: null,
  documentNumbers: [],
  missingNumbers: [],
  amountDifference: null,
  refund: null,
  paperOriginal: false,
  paperOriginalMarkedHere: false,
  ...overrides,
});

const monthDetail = (
  overrides: Partial<MissingInvoiceMonthDetail> = {},
): MissingInvoiceMonthDetail => ({
  month: "2026-08",
  status: "INCOMPLETE",
  accounts: [
    {
      id: "acc-main",
      name: "Fő számla",
      accountNumber: "11773",
      currency: "HUF",
      hasStatement: true,
    },
    {
      id: "acc-card",
      name: "Kártyás számla",
      accountNumber: "11774",
      currency: "HUF",
      hasStatement: true,
    },
  ],
  tiles: {
    found: 27,
    notMatched: 15,
    noInvoice: 25,
    originalMissing: 0,
    noInvoiceNeeded: 24,
    awaitingCollector: 0,
    pdfMissing: 0,
  },
  awaitingCollector: [],
  items: [item()],
  pagination: { page: 1, pageSize: 25, totalItems: 1, totalPages: 1 },
  ...overrides,
});

const itemDetail = (
  overrides: Partial<MissingInvoiceItemDetail> = {},
): MissingInvoiceItemDetail => ({
  ...item(),
  payeeDocuments: [],
  doublePaidWith: [],
  manualDocuments: [],
  pendingSuggestions: [],
  candidates: [
    {
      documentId: "inv-2",
      number: "INV-2026-08177",
      date: "2026-07-04",
      gross: "21990",
      currency: "HUF",
      source: "DRIVE",
      payee: "COMPANY",
      hasOriginal: true,
    },
  ],
  action: "REQUEST_REISSUE_TO_COMPANY",
  driveFolderUrl: null,
  ...overrides,
});

const IMPORT_RESULT = {
  importId: "imp-1",
  fileName: "export-24.csv",
  rowCount: 40,
  createdCount: 25,
  skippedCount: 3,
  rejected: Array.from({ length: 10 }, (_, index) => ({
    line: index + 7,
    reason:
      index === 0 ? "A dátum nem olvasható: 2026.13.01" : "Az összeg nem szám.",
  })),
  rejectedCount: 12,
  pending: [],
  pendingCount: 0,
  reexportedCount: 0,
  accounts: [{ accountNumber: "11773016-11111111", currency: "HUF" }],
  months: ["2026-08", "2026-09"],
};

beforeEach(() => {
  auth.role = "OWNER";
  for (const fn of [...Object.values(api), ...Object.values(billingApi)])
    fn.mockReset();
  api.months.mockResolvedValue({
    company: COMPANY,
    months: [
      {
        month: "2026-08",
        debitCount: 67,
        found: 27,
        notMatched: 15,
        noInvoice: 25,
        originalMissing: 0,
        noInvoiceNeeded: 24,
        missingAmountHuf: "693967",
        status: "INCOMPLETE",
        missingStatementAccounts: [],
      },
    ],
  });
  api.month.mockResolvedValue(monthDetail());
  api.item.mockResolvedValue(itemDetail());
  api.jevSuggestion.mockResolvedValue({
    enabled: false,
    documentId: null,
    confidence: null,
  });
});

describe("MissingInvoicesPage", () => {
  beforeEach(() => urlNavigation.reset("/penzugy/hianyzo-szamlak"));

  it("the months from the server, the company from the server, a row opens the month", async () => {
    render(<MissingInvoicesPage />);
    const row = await screen.findByRole("row", {
      name: "2026. augusztus megnyitása",
    });
    expect(
      screen.getByText(
        "Csak az Szerver Kft. (adószám: 99999999) nevére szóló számla számít meglévőnek.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(row);
    expect(urlNavigation.push).toHaveBeenCalledWith(
      "/penzugy/hianyzo-szamlak/2026-08",
    );
  });

  it("the first statement can be uploaded from the month list, and its result shows", async () => {
    api.uploadStatement.mockResolvedValue({
      ...IMPORT_RESULT,
      rejected: [],
      rejectedCount: 0,
    });
    render(<MissingInvoicesPage />);
    await screen.findByRole("row", { name: "2026. augusztus megnyitása" });
    expect(
      screen.getByRole("button", { name: "Kivonat feltöltése" }),
    ).toBeInTheDocument();
    // Picasso 3.18 (acrobot 62633): the upload is the page's one primary action, Javasolt számlák stays secondary
    expect(
      screen.getByRole("button", { name: "Kivonat feltöltése" }).className,
    ).toContain("bg-pilot-aqua-600");
    expect(
      screen.getByRole("button", { name: "Javasolt számlák" }).className,
    ).not.toContain("bg-pilot-aqua-600");
    const csv = new File(["a;b"], "export-24.csv", { type: "text/csv" });
    fireEvent.change(screen.getByLabelText("Bankkivonat CSV"), {
      target: { files: [csv] },
    });
    const result = await screen.findByRole("region", {
      name: "A kivonat-feltöltés eredménye",
    });
    expect(result).toHaveTextContent("A kivonat feltöltve");
    expect(result).not.toHaveTextContent("elutasítva");
    await waitFor(() => expect(api.months).toHaveBeenCalledTimes(2));
  });

  it("a viewer gets no upload button", async () => {
    auth.role = "VIEWER";
    render(<MissingInvoicesPage />);
    await screen.findByRole("row", { name: "2026. augusztus megnyitása" });
    expect(
      screen.queryByRole("button", { name: "Kivonat feltöltése" }),
    ).toBeNull();
  });

  it("a role without finance.view gets no data call", () => {
    auth.role = "WAREHOUSE";
    render(<MissingInvoicesPage />);
    expect(api.months).not.toHaveBeenCalled();
    expect(screen.getByText(/finance.view jog kell/)).toBeInTheDocument();
  });
});

describe("MissingInvoicesMonthPage", () => {
  it("steps back to the Hiányzó számlák list with the shared arrow link", async () => {
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const back = await screen.findByRole("link", { name: "Hiányzó számlák" });
    expect(back).toHaveAttribute("href", "/penzugy/hianyzo-szamlak");
  });

  it("asks with the URL's tab, filters and page; a tab change goes to the URL and back to page one", async () => {
    urlNavigation.reset(
      "/penzugy/hianyzo-szamlak/2026-08",
      "tab=FOUND&category=INSURANCE&accountId=acc-card&page=2&q=Allianz",
    );
    render(<MissingInvoicesMonthPage month="2026-08" />);
    await waitFor(() => expect(api.month).toHaveBeenCalled());
    const [, month, query] = api.month.mock.calls[0]!;
    expect(month).toBe("2026-08");
    expect(query).toEqual({
      tab: "FOUND",
      q: "Allianz",
      category: "INSURANCE",
      accountId: "acc-card",
      page: 2,
      pageSize: 25,
    });
    // Balázs 2026-10-01: a Figma szerint az aktív fül zöld kitöltést kap,
    // különben nem látszik, melyik fülön áll a kezelő; 2026-11-02 (msg
    // 1566917720782667828): a halványzöld sem látszott, teli zöld és fehér felirat
    const found = await screen.findByRole("tab", { name: "Megvan" });
    expect(found).toHaveAttribute("aria-selected", "true");
    expect(found.className).toContain("bg-pilot-aqua-600");
    expect(found.className).toContain("text-white");
    // az aktív fül a nem aktív színeit NEM kapja meg (két hover-háttér a CSS sorrendjén múlna; barracuda a #2005-ön)
    for (const idle of [
      "hover:bg-pilot-grey-100",
      "text-pilot-grey-600",
      "hover:text-pilot-grey-900",
      "font-medium",
    ])
      expect(found.className).not.toContain(idle);
    const other = screen.getByRole("tab", { name: "Nem párosodott" }).className;
    expect(other).not.toContain("bg-pilot-aqua-600");
    expect(other).toContain("hover:bg-pilot-grey-100");
    fireEvent.click(await screen.findByRole("tab", { name: "Nem párosodott" }));
    const tabHref = urlNavigation.replace.mock.calls
      .map(([href]) => href as string)
      .find((href) => href.includes("tab=NOT_MATCHED"));
    expect(tabHref).toBeDefined();
    expect(tabHref).not.toContain("page=");
    expect(tabHref).toContain("category=INSURANCE");
  });

  /*
    A CSOMAG SZEME A LAPON (Balázs, 2026-11-02 22:37 UTC). MI PIROSÍT: ha a
    „csak a PDF nélküliek” szűrő nem az URL-ből és a szervernek menne (a szerver
    szűr, a lapozás előtt); ha a gomb nem a Megvan fülre és az első oldalra
    állítana; ha a csomag-ellenőrzés nem a hónap egészére kérdezne; ha a
    csatolás nem a bejövő számla sorára menne, vagy utána a lista és az
    ellenőrzés nem töltődne újra; ha egy csatolási hiba a 409 mondata nélkül
    jelenne meg.
  */
  describe("the accountant package check", () => {
    const check = (lacking = 1) => ({
      month: "2026-08",
      lackingCount: lacking,
      items: [
        {
          id: "debit-1",
          pdf: "PDF_MISSING" as const,
          attach: { kind: "ROW" as const, id: "row-9" },
        },
      ],
      unpaid: [],
      settledLacking: [],
    });

    it("asks for the whole month, and the filter goes to the URL and to the server", async () => {
      api.packageCheck.mockResolvedValue(check());
      urlNavigation.reset(
        "/penzugy/hianyzo-szamlak/2026-08",
        "tab=FOUND&packagePdf=MISSING&page=2",
      );
      render(<MissingInvoicesMonthPage month="2026-08" />);
      await waitFor(() => expect(api.packageCheck).toHaveBeenCalled());
      expect(api.packageCheck.mock.calls[0]!.slice(0, 2)).toEqual([
        "token-1",
        "2026-08",
      ]);
      await waitFor(() => expect(api.month).toHaveBeenCalled());
      expect(api.month.mock.calls[0]![2]).toMatchObject({
        tab: "FOUND",
        packagePdf: "MISSING",
        page: 2,
      });
      fireEvent.click(
        await screen.findByRole("button", { name: "Minden Megvan tétel" }),
      );
      const href = urlNavigation.replace.mock.calls
        .map(([h]) => h as string)
        .find((h) => !h.includes("packagePdf"));
      expect(href).toBeDefined();
      expect(href).not.toContain("page=");
    });

    it("the filter button sets packagePdf and the Megvan tab, from page one", async () => {
      api.packageCheck.mockResolvedValue(check());
      urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08", "page=3");
      render(<MissingInvoicesMonthPage month="2026-08" />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Csak a PDF nélküliek" }),
      );
      const href = urlNavigation.replace.mock.calls
        .map(([h]) => h as string)
        .find((h) => h.includes("packagePdf=MISSING"));
      expect(href).toContain("tab=FOUND");
      expect(href).not.toContain("page=");
    });

    it("a PDF attached from a row goes to the invoice row, then the list and the check reload", async () => {
      api.packageCheck.mockResolvedValue(check());
      billingApi.attachIncomingPdf.mockResolvedValue({});
      urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08", "tab=ALL");
      api.month.mockResolvedValue(
        monthDetail({ items: [item({ state: "FOUND" })] }),
      );
      render(<MissingInvoicesMonthPage month="2026-08" />);
      const input = await screen.findByLabelText(/PDF-je/);
      const file = new File(["%PDF-1.4"], "szamla.pdf", {
        type: "application/pdf",
      });
      fireEvent.change(input, { target: { files: [file] } });
      await waitFor(() =>
        expect(billingApi.attachIncomingPdf).toHaveBeenCalledWith(
          "token-1",
          "row-9",
          file,
          false,
        ),
      );
      await waitFor(() => expect(api.packageCheck).toHaveBeenCalledTimes(2));
      expect(api.month.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it("a refused attach shows the server's sentence", async () => {
      api.packageCheck.mockResolvedValue(check());
      billingApi.attachIncomingPdf.mockRejectedValue(
        new Error("Ennek a számlának már van PDF-je."),
      );
      urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08", "tab=ALL");
      api.month.mockResolvedValue(
        monthDetail({ items: [item({ state: "FOUND" })] }),
      );
      render(<MissingInvoicesMonthPage month="2026-08" />);
      const input = await screen.findByLabelText(/PDF-je/);
      fireEvent.change(input, {
        target: {
          files: [new File(["%PDF-1.4"], "a.pdf", { type: "application/pdf" })],
        },
      });
      expect(
        await screen.findByText("Ennek a számlának már van PDF-je."),
      ).toBeInTheDocument();
    });

    it("a check that cannot be had leaves the page as it was (no promise either way)", async () => {
      api.packageCheck.mockRejectedValue(new Error("502"));
      urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08", "");
      render(<MissingInvoicesMonthPage month="2026-08" />);
      await waitFor(() => expect(api.packageCheck).toHaveBeenCalled());
      expect(
        await screen.findByRole("tab", { name: "Hiányzik" }),
      ).toBeInTheDocument();
      expect(screen.queryByText(/könyvelői csomagból hiányzik/)).toBeNull();
    });
  });

  /*
    A RENDEZÉS (Balázs, 2026-11-02 12:49 UTC: „akármelyik szűrésben az oszlopok
    nevére kattintva lehessen rendezni”). MI PIROSÍT: ha egy adat-oszlop fejléce nem
    kattintható, vagy a Művelet oszlopé az; ha az első kattintás nem növekvő, a
    második nem csökkenő; ha a rendezés nem az URL-ből menne a szervernek (a
    szerver rendez, a lapozás előtt); ha rendezéskor az oldal nem állna vissza az
    elsőre; ha a jelölés (aria-sort) nem követné az állapotot; ha a rendezés egy
    szűrést (fül, kategória) elveszítene.
  */
  describe("sorting by the column headers", () => {
    const sortHrefs = () =>
      urlNavigation.replace.mock.calls
        .map(([href]) => href as string)
        .filter((href) => href.includes("sort="));

    it("every data column sorts, the action column does not", async () => {
      urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08", "");
      render(<MissingInvoicesMonthPage month="2026-08" />);
      for (const name of [
        "Dátum",
        "Partner",
        "Kategória",
        "Összeg",
        "Számla",
        "Forrás",
        "Állapot",
      ]) {
        const header = await screen.findByRole("columnheader", { name });
        expect(within(header).getByRole("button")).toBeTruthy();
        expect(header).toHaveAttribute("aria-sort", "none");
      }
      const action = screen.getByRole("columnheader", { name: "Művelet" });
      expect(within(action).queryByRole("button")).toBeNull();
      expect(action).not.toHaveAttribute("aria-sort");
    });

    it("the first click sorts ascending from page one, keeping the tab and the filters", async () => {
      urlNavigation.reset(
        "/penzugy/hianyzo-szamlak/2026-08",
        "tab=FOUND&category=INSURANCE&page=3",
      );
      render(<MissingInvoicesMonthPage month="2026-08" />);
      fireEvent.click(
        within(
          await screen.findByRole("columnheader", { name: "Összeg" }),
        ).getByRole("button"),
      );
      const href = sortHrefs().at(-1)!;
      expect(href).toContain("sort=amount");
      expect(href).toContain("direction=asc");
      expect(href).toContain("tab=FOUND");
      expect(href).toContain("category=INSURANCE");
      expect(href).not.toContain("page=");
    });

    it("the second click on the same column turns it descending, another column starts ascending", async () => {
      urlNavigation.reset(
        "/penzugy/hianyzo-szamlak/2026-08",
        "sort=amount&direction=asc",
      );
      render(<MissingInvoicesMonthPage month="2026-08" />);
      const amount = await screen.findByRole("columnheader", {
        name: "Összeg",
      });
      expect(amount).toHaveAttribute("aria-sort", "ascending");
      fireEvent.click(within(amount).getByRole("button"));
      expect(sortHrefs().at(-1)).toContain("direction=desc");
      expect(sortHrefs().at(-1)).toContain("sort=amount");
      fireEvent.click(
        within(screen.getByRole("columnheader", { name: "Dátum" })).getByRole(
          "button",
        ),
      );
      expect(sortHrefs().at(-1)).toContain("sort=date");
      expect(sortHrefs().at(-1)).toContain("direction=asc");
    });

    it("asks the server with the URL's sort and direction, and marks the column", async () => {
      urlNavigation.reset(
        "/penzugy/hianyzo-szamlak/2026-08",
        "tab=FOUND&sort=partner&direction=desc&page=2",
      );
      render(<MissingInvoicesMonthPage month="2026-08" />);
      await waitFor(() => expect(api.month).toHaveBeenCalled());
      const [, , query] = api.month.mock.calls[0]!;
      expect(query).toMatchObject({
        tab: "FOUND",
        page: 2,
        sort: "partner",
        direction: "desc",
      });
      expect(
        await screen.findByRole("columnheader", { name: "Partner" }),
      ).toHaveAttribute("aria-sort", "descending");
    });

    it("without a sort in the URL the server is not asked to sort", async () => {
      urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08", "");
      render(<MissingInvoicesMonthPage month="2026-08" />);
      await waitFor(() => expect(api.month).toHaveBeenCalled());
      const [, , query] = api.month.mock.calls[0]!;
      expect(query).not.toHaveProperty("sort");
      expect(query).not.toHaveProperty("direction");
    });

    it("a value the server does not know in the URL is ignored", async () => {
      urlNavigation.reset(
        "/penzugy/hianyzo-szamlak/2026-08",
        "sort=password&direction=sideways",
      );
      render(<MissingInvoicesMonthPage month="2026-08" />);
      await waitFor(() => expect(api.month).toHaveBeenCalled());
      expect(api.month.mock.calls[0]![2]).not.toHaveProperty("sort");
    });
  });

  it("the statement upload calls its endpoint, shows the result, and there is no export yet", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.uploadStatement.mockResolvedValue(IMPORT_RESULT);
    render(<MissingInvoicesMonthPage month="2026-08" />);
    await screen.findByRole("heading", { level: 1, name: "2026. augusztus" });

    const csv = new File(["a;b"], "export-24.csv", { type: "text/csv" });
    fireEvent.change(screen.getByLabelText("Bankkivonat CSV"), {
      target: { files: [csv] },
    });
    await waitFor(() =>
      expect(api.uploadStatement).toHaveBeenCalledWith("token-1", csv),
    );
    await waitFor(() => expect(api.month).toHaveBeenCalledTimes(2));
    // AZ ELUTASÍTOTT SOR NEM TŰNIK EL CSENDBEN (acrobot 25333)
    const result = await screen.findByRole("region", {
      name: "A kivonat-feltöltés eredménye",
    });
    expect(result).toHaveTextContent(
      "export-24.csv: 40 sor olvasva, 25 új, 3 már megvolt, 12 elutasítva.",
    );
    expect(result).toHaveTextContent(
      "7. sor: A dátum nem olvasható: 2026.13.01",
    );
    expect(result).toHaveTextContent(
      "És további 2 elutasított sor, ami itt nem látszik.",
    );
    expect(
      within(result).getByRole("link", { name: "2026. augusztus" }),
    ).toHaveAttribute("href", "/penzugy/hianyzo-szamlak/2026-08");
  });

  const openFirstRow = async () => {
    fireEvent.click(
      await screen.findByRole("row", {
        name: "OPENAI *CHATGPT SUBSCR, 2026. 08. 03.",
      }),
    );
    return screen.findByRole("dialog");
  };

  /*
    A 4A SZELET BEKÖTÉSE (nautilus #1303). MI PIROSÍT: ha a drawer nem kérné
    le a tétel részleteit; ha a párosítás mást küldene, mint a dokumentumot;
    ha utána a hónap nem töltődne újra (a csempék a szerver számai); ha egy
    409 mondata elveszne; ha a cég neve nem a szerverről jönne.
  */
  it("pairing: the item's candidates, the explicit match, then the month reloads with the server's counts", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.match.mockResolvedValue(
      itemDetail({
        state: "FOUND",
        document: { id: "inv-2", number: "INV-2026-08177", source: "DRIVE" },
        matchedBy: "MANUAL",
        action: "NONE",
      }),
    );
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    expect(api.item).toHaveBeenCalledWith("token-1", "debit-1");
    await waitFor(() =>
      expect(
        within(dialog).getByRole("region", { name: "Mit kell tenni" }),
      ).toHaveTextContent("kérd újra az Szerver Kft. nevére"),
    );
    api.month.mockResolvedValue(
      monthDetail({
        tiles: {
          found: 28,
          notMatched: 15,
          noInvoice: 24,
          originalMissing: 0,
          noInvoiceNeeded: 24,
          awaitingCollector: 0,
          pdfMissing: 0,
        },
      }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Párosítás" }));
    await waitFor(() =>
      expect(api.match).toHaveBeenCalledWith("token-1", "debit-1", "inv-2"),
    );
    await waitFor(() => expect(api.month).toHaveBeenCalledTimes(2));
    const tile = screen
      .getAllByText("Megvan")
      .find((node) => node.closest("article"))!
      .closest("article")!;
    await waitFor(() => expect(tile).toHaveTextContent("28"));
    expect(
      await within(dialog).findByRole("button", {
        name: "Párosítás visszavonása",
      }),
    ).toBeInTheDocument();
  });

  /*
    A JEV JAVASLATA A DRAWERBEN (acrobot 25871; a #1324 végpontjának eddig nem
    volt hívója). MI PIROSÍT: ha a drawer nem kérdezné meg (Nem párosodott
    tételnél); ha megkérdezné egy lezárt tételnél; ha árnyék-módban, hibánál vagy
    egy el nem jövő válasznál a drawer bármiben eltérne; ha a jelöltek a Jevre
    várnának; ha élő módban a javasolt jelölt nem kapná meg a jelzést.
  */
  const openOpenRow = async (suggestion: () => Promise<unknown>) => {
    api.month.mockResolvedValue(
      monthDetail({ items: [item({ state: "NOT_MATCHED" })] }),
    );
    api.item.mockResolvedValue(itemDetail({ state: "NOT_MATCHED" }));
    api.jevSuggestion.mockImplementation(suggestion);
    const view = render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    await within(dialog).findByText("INV-2026-08177");
    await waitFor(() => expect(api.jevSuggestion).toHaveBeenCalled());
    // a válasz (vagy a hibája) feldolgozása
    await new Promise((resolve) => setTimeout(resolve, 0));
    // a React useId-ja renderelésenként más (_r_3_, _r_4_); a felület nem
    const html = dialog.innerHTML.replace(/_r_\w+_/g, "_r_");
    view.unmount();
    return html;
  };

  it("asks Jev for an open item in its own request, and in shadow mode the drawer is the same, byte for byte", async () => {
    const off = await openOpenRow(async () => ({
      enabled: false,
      documentId: null,
      confidence: null,
    }));
    expect(api.jevSuggestion).toHaveBeenCalledWith(
      "token-1",
      "debit-1",
      expect.any(AbortSignal),
    );
    const shadow = await openOpenRow(async () => ({
      enabled: true,
      documentId: null,
      confidence: null,
    }));
    const failed = await openOpenRow(async () => {
      throw new Error("504 Gateway Timeout");
    });
    // a soha meg nem jövő válasz: a jelöltek ettől még megjelennek
    const pending = await openOpenRow(() => new Promise(() => {}));
    expect(shadow).toBe(off);
    expect(failed).toBe(off);
    expect(pending).toBe(off);
    expect(off).not.toMatch(/Jev/);
  });

  it("in live mode the suggested candidate is marked, and nothing is paired by itself", async () => {
    api.month.mockResolvedValue(
      monthDetail({ items: [item({ state: "NOT_MATCHED" })] }),
    );
    api.item.mockResolvedValue(itemDetail({ state: "NOT_MATCHED" }));
    api.jevSuggestion.mockResolvedValue({
      enabled: true,
      documentId: "inv-2",
      confidence: 0.93,
    });
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    const mark = await within(dialog).findByText("A Jev ezt javasolja (93%)");
    expect(mark.closest("li")).toHaveTextContent("INV-2026-08177");
    expect(api.match).not.toHaveBeenCalled();
  });

  it("does not ask Jev for an item that is not open", async () => {
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    await within(dialog).findByText("INV-2026-08177");
    expect(api.jevSuggestion).not.toHaveBeenCalled();
  });

  it("undoing a manual pairing asks first, and only the confirmation calls the server", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.item.mockResolvedValue(
      itemDetail({
        state: "FOUND",
        document: { id: "inv-2", number: "INV-2026-08177", source: "DRIVE" },
        matchedBy: "MANUAL",
        action: "NONE",
      }),
    );
    api.unmatch.mockResolvedValue(itemDetail());
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const drawer = await openFirstRow();
    fireEvent.click(
      await within(drawer).findByRole("button", {
        name: "Párosítás visszavonása",
      }),
    );
    expect(api.unmatch).not.toHaveBeenCalled();
    const question = await screen.findByRole("dialog", {
      name: "A kézi párosítás visszavonása",
    });
    expect(question).toHaveTextContent("INV-2026-08177");
    fireEvent.click(
      within(question).getByRole("button", { name: "Visszavonás" }),
    );
    await waitFor(() =>
      expect(api.unmatch).toHaveBeenCalledWith("token-1", "debit-1"),
    );
  });

  it("one wrongly uploaded file comes off the row alone, after a question that names it (niceshops)", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.item.mockResolvedValue(
      itemDetail({
        state: "FOUND",
        document: {
          id: "doc-right",
          number: "R49010000026241578",
          source: "UPLOAD",
        },
        matchedBy: "MANUAL",
        action: "NONE",
        manualDocuments: [
          {
            documentId: "doc-right",
            documentSource: "UPLOAD",
            number: "R49010000026241578",
            fileName: "3djake-szamla.pdf",
            pairedAt: "2026-11-11T09:00:00.000Z",
          },
          {
            documentId: "doc-wrong",
            documentSource: "UPLOAD",
            number: "R49010000026240667",
            fileName: "niceshops-szamla.pdf",
            pairedAt: "2026-11-11T09:05:00.000Z",
          },
        ],
      }),
    );
    api.unmatchOne.mockResolvedValue(itemDetail());
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const drawer = await openFirstRow();
    const files = await within(drawer).findByRole("list", {
      name: "Kézzel párosított fájlok",
    });
    const wrong = within(files)
      .getByText(/niceshops-szamla\.pdf/)
      .closest("li") as HTMLElement;
    fireEvent.click(
      within(wrong).getByRole("button", { name: "Levétel a sorról" }),
    );
    expect(api.unmatchOne).not.toHaveBeenCalled();
    const question = await screen.findByRole("dialog", {
      name: "Leveszed ezt a fájlt a sorról?",
    });
    expect(question).toHaveTextContent("niceshops-szamla.pdf");
    fireEvent.click(within(question).getByRole("button", { name: "Levétel" }));
    await waitFor(() =>
      expect(api.unmatchOne).toHaveBeenCalledWith(
        "token-1",
        "debit-1",
        "doc-wrong",
      ),
    );
    expect(api.unmatch).not.toHaveBeenCalled();
  });

  it("a pairing the server refuses (409) says why, and nothing changes", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.match.mockRejectedValue(
      new Error("Ezt a számlát már egy másik terheléshez párosították."),
    );
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    // "nothing changes" is measured from the click: how many reads the page made before it is not this test's question
    const reads = api.month.mock.calls.length;
    fireEvent.click(
      await within(dialog).findByRole("button", { name: "Párosítás" }),
    );
    expect(
      await within(dialog).findByText(
        "Ezt a számlát már egy másik terheléshez párosították.",
      ),
    ).toBeInTheDocument();
    expect(api.month).toHaveBeenCalledTimes(reads);
  });

  it("offers the paper original without any digital invoice, and not on a wrong document (Aqua-Light)", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-09");
    // a drawer a hónap-lista soráról nyílik: annak is ez az állapota
    api.month.mockResolvedValue(
      monthDetail({ items: [item({ state: "NO_INVOICE" })] }),
    );
    api.item.mockResolvedValue(itemDetail({ state: "NO_INVOICE" }));
    api.paperOriginal.mockResolvedValue(
      itemDetail({
        state: "FOUND",
        paperOriginal: true,
        paperOriginalMarkedHere: true,
      }),
    );
    render(<MissingInvoicesMonthPage month="2026-09" />);
    const dialog = await openFirstRow();
    fireEvent.click(
      await within(dialog).findByRole("checkbox", {
        name: "Az eredeti papíron megvan",
      }),
    );
    await waitFor(() =>
      expect(api.paperOriginal).toHaveBeenCalledWith(
        "token-1",
        "debit-1",
        true,
      ),
    );
  });

  /*
    DUPLIKÁTUM-JELÖLÉS (task bank-dupla-import). MI PIROSÍT: ha a gomb számlához párosított tételen is állna; ha a
    kérdés nélkül hívná a szervert; ha a jelölés után a drawer nyitva maradna vagy a hónap nem töltődne újra; ha a
    jelölt tételek listája nem látszana, vagy a visszavonás nem a saját hívását használná.
  */
  it("a duplicate mark asks first, then calls the server, closes the drawer and reloads the month and the list", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-09");
    api.duplicates.mockResolvedValue({ items: [] });
    api.markDuplicate.mockResolvedValue({ id: "debit-1", duplicate: true });
    render(<MissingInvoicesMonthPage month="2026-09" />);
    const dialog = await openFirstRow();
    const monthCalls = api.month.mock.calls.length;
    fireEvent.click(
      await within(dialog).findByRole("button", { name: "Duplikátum" }),
    );
    // a kérdés előbb: a szerver még nem hívódott
    expect(api.markDuplicate).not.toHaveBeenCalled();
    // a kérdés megerősítő gombja ugyanezt a szót viseli: az újonnan megnyílt az utolsó
    await screen.findByText("Duplikátumnak jelölöd ezt a tételt?");
    fireEvent.click(
      screen.getAllByRole("button", { name: "Duplikátum" }).at(-1)!,
    );
    await waitFor(() =>
      expect(api.markDuplicate).toHaveBeenCalledWith(
        "token-1",
        "debit-1",
        true,
      ),
    );
    await waitFor(() =>
      expect(api.month.mock.calls.length).toBeGreaterThan(monthCalls),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /OPENAI/ }),
      ).not.toBeInTheDocument(),
    );
  });

  it("the duplicate button is not offered on a line paired to an invoice, nor to a viewer", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-09");
    api.duplicates.mockResolvedValue({ items: [] });
    api.month.mockResolvedValue(
      monthDetail({ items: [item({ state: "FOUND" })] }),
    );
    api.item.mockResolvedValue(
      itemDetail({
        state: "FOUND",
        document: { id: "doc-1", number: "INV-1", source: "NAV" },
        matchedBy: "RULE",
      }),
    );
    render(<MissingInvoicesMonthPage month="2026-09" />);
    const dialog = await openFirstRow();
    await within(dialog).findByText(/Párosított számla/);
    expect(
      within(dialog).queryByRole("button", { name: "Duplikátum" }),
    ).not.toBeInTheDocument();
  });

  it("the marked lines are listed with a restore button that calls its own endpoint", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-09");
    api.duplicates.mockResolvedValue({
      items: [
        {
          id: "t9",
          bookingDate: "2026-09-12",
          amount: "1186.80",
          currency: "EUR",
          partner: "Aquarioom",
          narrative: "CM9266 0,0 CMCIFR2A",
          markedAt: "2026-10-30T09:00:00.000Z",
          duplicateOfId: null,
        },
      ],
    });
    api.markDuplicate.mockResolvedValue({ id: "t9", duplicate: false });
    render(<MissingInvoicesMonthPage month="2026-09" />);
    const card = await screen.findByTestId("missing-duplicates");
    expect(within(card).getByText(/Aquarioom/)).toBeInTheDocument();
    fireEvent.click(
      within(card).getByRole("button", { name: "Jelölés visszavonása" }),
    );
    await waitFor(() =>
      expect(api.markDuplicate).toHaveBeenCalledWith("token-1", "t9", false),
    );
  });

  it("does not offer the paper original on a document that is not the company's", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-09");
    api.month.mockResolvedValue(
      monthDetail({ items: [item({ state: "NOT_COMPANY" })] }),
    );
    api.item.mockResolvedValue(itemDetail({ state: "NOT_COMPANY" }));
    render(<MissingInvoicesMonthPage month="2026-09" />);
    const dialog = await openFirstRow();
    await within(dialog).findByText(/Kártyás terhelés/);
    expect(
      within(dialog).queryByRole("checkbox", {
        name: "Az eredeti papíron megvan",
      }),
    ).toBeNull();
  });

  it("the note, the category and the paper original each go to their own endpoint", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.item.mockResolvedValue(
      itemDetail({
        state: "ORIGINAL_MISSING",
        document: { id: "nav-1", number: "NAV-2026-1", source: "NAV" },
        matchedBy: "RULE",
        action: "PROVIDE_ORIGINAL",
      }),
    );
    api.comment.mockResolvedValue(itemDetail({ comment: "Kérve e-mailben" }));
    api.category.mockResolvedValue(
      itemDetail({ category: "BANK_FEE", categoryOverridden: true }),
    );
    api.paperOriginal.mockResolvedValue(
      itemDetail({
        state: "FOUND",
        paperOriginal: true,
        paperOriginalMarkedHere: true,
        document: { id: "nav-1", number: "NAV-2026-1", source: "NAV" },
        matchedBy: "RULE",
      }),
    );
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    fireEvent.click(
      await within(dialog).findByRole("checkbox", {
        name: "Az eredeti papíron megvan",
      }),
    );
    await waitFor(() =>
      expect(api.paperOriginal).toHaveBeenCalledWith(
        "token-1",
        "debit-1",
        true,
      ),
    );
    fireEvent.change(within(dialog).getByLabelText("Kategória"), {
      target: { value: "BANK_FEE" },
    });
    await waitFor(() =>
      expect(api.category).toHaveBeenCalledWith(
        "token-1",
        "debit-1",
        "BANK_FEE",
      ),
    );
    fireEvent.change(within(dialog).getByLabelText("Megjegyzés"), {
      target: { value: "  Kérve e-mailben " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mentés" }));
    await waitFor(() =>
      expect(api.comment).toHaveBeenCalledWith(
        "token-1",
        "debit-1",
        "Kérve e-mailben",
      ),
    );
  });

  /*
    MENTÉS UTÁN VISSZA A LISTÁRA (Balázs 2026-11-02 20:52 UTC, msg 1566918058386137230; task
    os-hianyzo-szuro-gomb-kiemeles). MI PIROSÍT: ha a drawer a sikeres mentés után nyitva maradna; ha a lista a mentés
    után más füllel, kereséssel, kategóriával, bankszámlával vagy lappal töltene újra (az URL-ben állnak); ha egy
    elutasított mentés is bezárná a drawert, és a hibaüzenet elveszne.
  */
  it("the note's Mentés closes the drawer; the list reloads with its own tab, search, category, account and page", async () => {
    const query =
      "tab=ALL&q=openai&category=CARD_SUBSCRIPTION&accountId=acc-1&page=2";
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08", query);
    api.comment.mockResolvedValue(itemDetail({ comment: "Kérve e-mailben" }));
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    const monthCalls = api.month.mock.calls.length;
    fireEvent.change(within(dialog).getByLabelText("Megjegyzés"), {
      target: { value: "Kérve e-mailben" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mentés" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(api.comment).toHaveBeenCalledWith(
      "token-1",
      "debit-1",
      "Kérve e-mailben",
    );
    expect(api.month.mock.calls.length).toBeGreaterThan(monthCalls);
    expect(api.month.mock.calls.at(-1)?.[2]).toMatchObject({
      tab: "ALL",
      q: "openai",
      category: "CARD_SUBSCRIPTION",
      accountId: "acc-1",
      page: 2,
    });
    expect(urlNavigation.search).toBe(query);
  });

  it("a note the server refuses keeps the drawer open with its message", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.comment.mockRejectedValue(new Error("A megjegyzés túl hosszú."));
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    fireEvent.change(within(dialog).getByLabelText("Megjegyzés"), {
      target: { value: "x" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mentés" }));
    expect(
      await within(dialog).findByText("A megjegyzés túl hosszú."),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  /*
    A 4B SZELET (nautilus #1305): a számla feltöltése a drawerből. MI
    PIROSÍT: ha a fájl vagy a fajtája nem jutna el a végpontig; ha a feltöltés
    után a hónap nem töltődne újra; ha a szerver elutasítása (nem PDF)
    elveszne.
  */
  it("an invoice uploaded from the drawer goes with its kind, pairs, and the month reloads", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.uploadDocument.mockResolvedValue(
      itemDetail({
        state: "FOUND",
        document: { id: "up-1", number: "szamla.pdf", source: "UPLOAD" },
        matchedBy: "MANUAL",
        action: "NONE",
      }),
    );
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const drawer = await openFirstRow();
    fireEvent.click(
      await within(drawer).findByRole("radio", { name: "Díjértesítő" }),
    );
    const pdf = new File(["%PDF-1.7"], "szamla.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(within(drawer).getByLabelText("Számla PDF"), {
      target: { files: [pdf] },
    });
    await waitFor(() =>
      expect(api.uploadDocument).toHaveBeenCalledWith(
        "token-1",
        "debit-1",
        pdf,
        "PREMIUM_NOTICE",
      ),
    );
    await waitFor(() => expect(api.month).toHaveBeenCalledTimes(2));
    expect(
      await within(drawer).findByText(/Párosított számla/),
    ).toBeInTheDocument();
  });

  it("an upload the server refuses says why", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.uploadDocument.mockRejectedValue(
      new Error("A fájl nem PDF, ezért nem tárolható."),
    );
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const drawer = await openFirstRow();
    fireEvent.change(await within(drawer).findByLabelText("Számla PDF"), {
      target: {
        files: [new File(["%PDF"], "szamla.pdf", { type: "application/pdf" })],
      },
    });
    expect(
      await within(drawer).findByText("A fájl nem PDF, ezért nem tárolható."),
    ).toBeInTheDocument();
  });

  /*
    A KÉT EXPORT (nautilus #1308). MI PIROSÍT: ha a gomb nem a saját
    végpontját hívná; ha a fájl nem a szerver adta néven töltődne le; ha egy
    elutasítás mondata elveszne.
  */
  it("the missing list downloads under the server's name", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.missingXlsx.mockResolvedValue({
      blob: new Blob(["PK"]),
      fileName: "hianyzo-szamlak-2026-08.xlsx",
    });
    // a valódi URL objektumot nem írjuk át tartósan: a végén visszaáll
    const original = {
      createObjectURL: URL.createObjectURL,
      revokeObjectURL: URL.revokeObjectURL,
    };
    const createObjectURL = vi.fn(() => "blob:lista");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const downloads: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(`${this.download} ${this.href}`);
      });
    try {
      render(<MissingInvoicesMonthPage month="2026-08" />);
      const exports = await screen.findByRole("group", { name: "Exportok" });
      fireEvent.click(
        within(exports).getByRole("button", { name: "Hiánylista letöltése" }),
      );
      await waitFor(() =>
        expect(downloads).toEqual(["hianyzo-szamlak-2026-08.xlsx blob:lista"]),
      );
      expect(api.missingXlsx).toHaveBeenCalledWith("token-1", "2026-08");
      expect(api.accountantPackage).not.toHaveBeenCalled();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:lista");
    } finally {
      click.mockRestore();
      Object.assign(URL, original);
    }
  });

  it("a refused package says why", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.accountantPackage.mockRejectedValue(
      new Error("A könyvelői csomaghoz finance.manage jog kell."),
    );
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const exports = await screen.findByRole("group", { name: "Exportok" });
    fireEvent.click(
      within(exports).getByRole("button", { name: "Könyvelői csomag" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A könyvelői csomaghoz finance.manage jog kell.",
    );
    expect(api.accountantPackage).toHaveBeenCalledWith("token-1", "2026-08");
  });

  it("the outgoing package asks for the month's outgoing invoices", async () => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    api.outgoingPackage.mockRejectedValue(new Error("nem sikerült"));
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const exports = await screen.findByRole("group", { name: "Exportok" });
    fireEvent.click(
      within(exports).getByRole("button", { name: "Kimenő számlák" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("nem sikerült");
    expect(api.outgoingPackage).toHaveBeenCalledWith("token-1", "2026-08");
    expect(api.accountantPackage).not.toHaveBeenCalled();
  });

  it("a viewer (finance.view only) reads the drawer, but cannot pair, move or save", async () => {
    auth.role = "VIEWER";
    urlNavigation.reset("/penzugy/hianyzo-szamlak/2026-08");
    render(<MissingInvoicesMonthPage month="2026-08" />);
    const dialog = await openFirstRow();
    expect(
      await within(dialog).findByText("INV-2026-08177"),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Párosítás" }),
    ).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Mentés" })).toBeNull();
    expect(within(dialog).getByLabelText("Kategória")).toBeDisabled();
    expect(within(dialog).queryByLabelText("Számla PDF")).toBeNull();
  });
});

/*
  A HÓNAP-LISTA RENDEZÉSE AZ OSZLOPFEJEN (Balázs kérése, kártya 2f6369a4). A lista minden hónapot betölt, ezért a böngészőben rendez.
  MI PIROSÍT: ha a hiányzó összeg szövegként rendeződne (a "10.25" a "10.5" elé kerülne a tizedesek miatt: pénzösszeg csak Number()-rel
  mehet be); ha a kivonat nélküli hónap (a számai ismeretlenek, a cella "—") 0-ként elöl állna, vagy bármelyik irányban nem a végén; ha a
  ciklus (növekvő, csökkenő, alap) elakad; ha az alap sorrend nem a szerveré; ha az "Állapot" oszlop rendezhetőnek látszik.
*/
describe("MissingInvoicesPage: a hónapok rendezése", () => {
  beforeEach(() => {
    urlNavigation.reset("/penzugy/hianyzo-szamlak");
    api.months.mockResolvedValue({
      company: COMPANY,
      months: [
        {
          month: "2026-08",
          debitCount: 67,
          found: 5,
          notMatched: 15,
          noInvoice: 25,
          originalMissing: 1,
          noInvoiceNeeded: 24,
          missingAmountHuf: "693967",
          status: "INCOMPLETE",
          missingStatementAccounts: [],
        },
        {
          month: "2026-09",
          debitCount: 9,
          found: 27,
          notMatched: 40,
          noInvoice: 5,
          originalMissing: 0,
          noInvoiceNeeded: 0,
          missingAmountHuf: "10.5",
          status: "INCOMPLETE",
          missingStatementAccounts: [],
        },
        {
          month: "2026-10",
          debitCount: 30,
          found: 20,
          notMatched: 2,
          noInvoice: 2,
          originalMissing: 2,
          noInvoiceNeeded: 0,
          missingAmountHuf: "10.25",
          status: "INCOMPLETE",
          missingStatementAccounts: [],
        },
        {
          month: "2026-07",
          debitCount: 0,
          found: 0,
          notMatched: 0,
          noInvoice: 0,
          originalMissing: 0,
          noInvoiceNeeded: 0,
          missingAmountHuf: "0",
          status: "STATEMENT_MISSING",
          missingStatementAccounts: ["Fő számla"],
        },
      ],
    });
  });

  const order = () =>
    screen
      .getAllByRole("row")
      .map((row) => row.getAttribute("aria-label"))
      .filter(Boolean)
      .map((label) => label!.replace(" megnyitása", ""));
  const header = async (name: string) =>
    within(await screen.findByRole("table")).getByRole("button", { name });
  const SERVER = [
    "2026. augusztus",
    "2026. szeptember",
    "2026. október",
    "2026. július",
  ];

  it("a hiányzó összeg számként rendez, a kivonat nélküli hónap mindkét irányban a végén", async () => {
    render(<MissingInvoicesPage />);
    await screen.findAllByRole("row", { name: /megnyitása/ });
    expect(order()).toEqual(SERVER);

    fireEvent.click(await header("Hiányzó összeg"));
    await waitFor(() =>
      expect(order()).toEqual([
        "2026. október", // 10.25
        "2026. szeptember", // 10.5
        "2026. augusztus", // 693967
        "2026. július", // ismeretlen: a végén
      ]),
    );
    fireEvent.click(await header("Hiányzó összeg"));
    await waitFor(() =>
      expect(order()).toEqual([
        "2026. augusztus",
        "2026. szeptember",
        "2026. október",
        "2026. július",
      ]),
    );
    fireEvent.click(await header("Hiányzó összeg"));
    await waitFor(() => expect(order()).toEqual(SERVER));
  });

  it("a terhelések száma szerint rendez, és a hónap oszlopa az évhónap szerint", async () => {
    render(<MissingInvoicesPage />);
    await screen.findAllByRole("row", { name: /megnyitása/ });
    fireEvent.click(await header("Terhelések"));
    await waitFor(() =>
      expect(order()).toEqual([
        "2026. szeptember", // 9
        "2026. október", // 30
        "2026. augusztus", // 67
        "2026. július", // ismeretlen: a végén
      ]),
    );
    fireEvent.click(await header("Hónap"));
    await waitFor(() =>
      expect(order()).toEqual([
        "2026. július",
        "2026. augusztus",
        "2026. szeptember",
        "2026. október",
      ]),
    );
  });

  it("mindegyik számoszlop a SAJÁT mezője szerint rendez (öt különböző sorrend), a kivonat nélküli hónap a végén", async () => {
    const cases: [string, string[]][] = [
      ["Terhelések", ["2026. szeptember", "2026. október", "2026. augusztus"]],
      ["Megvan", ["2026. augusztus", "2026. október", "2026. szeptember"]],
      [
        "Nem párosodott",
        ["2026. október", "2026. augusztus", "2026. szeptember"],
      ],
      [
        "Nincs számla",
        ["2026. október", "2026. szeptember", "2026. augusztus"],
      ],
      [
        "Eredeti hiányzik",
        ["2026. szeptember", "2026. augusztus", "2026. október"],
      ],
    ];
    for (const [name, expected] of cases) {
      urlNavigation.reset("/penzugy/hianyzo-szamlak");
      const { unmount } = render(<MissingInvoicesPage />);
      await screen.findAllByRole("row", { name: /megnyitása/ });
      fireEvent.click(await header(name));
      await waitFor(() =>
        expect(order(), name).toEqual([...expected, "2026. július"]),
      );
      unmount();
    }
  });

  it("csak a hónap és a számoszlopoknak van rendezés-gombja, az állapotnak nincs", async () => {
    render(<MissingInvoicesPage />);
    const table = await screen.findByRole("table");
    const sortable = within(table)
      .getAllByRole("columnheader")
      .filter((cell) => within(cell).queryByRole("button"))
      .map((cell) => cell.textContent?.replace(/[⇅↑↓]/g, ""));
    expect(sortable).toEqual([
      "Hónap",
      "Terhelések",
      "Megvan",
      "Nem párosodott",
      "Nincs számla",
      "Eredeti hiányzik",
      "Hiányzó összeg",
    ]);
  });
});
