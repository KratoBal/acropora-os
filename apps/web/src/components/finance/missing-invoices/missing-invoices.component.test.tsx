import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  MissingInvoicesDrawer,
  type ChargeDetailExtras,
} from "./missing-invoices-drawer";
import { MISSING_INVOICE_CATEGORY_LABELS } from "@acropora/types";

import {
  TAB_STATES,
  chargeAmountText,
  formatMonth,
  whatToDo,
  type ChargeRow,
  type MonthRow,
} from "./missing-invoices-model";
import { MissingInvoicesMonthDetail } from "./missing-invoices-month-detail";
import { toExtras } from "./missing-invoices-wire";
import { MissingInvoicesMonthList } from "./missing-invoices-month-list";

/**
 * HIÁNYZÓ SZÁMLÁK, A FELÜLET (Balázs briefje, 2026-09-30; Figma 343:2; a
 * kulcsnevek nautilus szerződéséből).
 *
 * MI PIROSÍT: ha egy kivonat nélküli hónap nullákat mutatna "—" helyett; ha a
 * részleges kivonat nem mondaná meg, melyik számlához hiányzik; ha a Hiányzik
 * fül nem a négy problémás állapotot fogná; ha a cég neve vagy adószáma a
 * komponensbe égne; ha a partner-oszlop fix szélességet kapna, vagy a
 * számoszlopok elveszítenék a sajátjukat (az 1280-as mérce); ha a drawer
 * magától párosítana, a szabály szerinti párosítást is visszavonhatóvá tenné,
 * fiktív Drive-linket mutatna, vagy nem PDF-et engedne.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const COMPANY = { name: "Próba Kft.", taxNumber: "11111111" };

const charge = (overrides: Partial<ChargeRow> = {}): ChargeRow => ({
  id: "c-1",
  date: "2026-08-03",
  account: { id: "acc-card", name: "Kártyás számla" },
  partner: "OPENAI *CHATGPT SUBSCR",
  narrative: "OPENAI *CHATGPT SUBSCR / CARD 4821 / DUBLIN IE",
  amount: "21990",
  currency: "HUF",
  original: { amount: "55.38", currency: "EUR" },
  category: "CARD_SUBSCRIPTION",
  categoryRule: "Kártyás terhelés, ismert előfizetés-kereskedő.",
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

describe("the model", () => {
  it("Hiányzik is every state that still needs work, and nothing else", () => {
    expect([...TAB_STATES.MISSING].sort()).toEqual(
      [
        "NO_INVOICE",
        "NOT_COMPANY",
        "NOT_MATCHED",
        "ORIGINAL_MISSING",
        "PROFORMA_ONLY",
        // a kétszer fizetett számla is teendő (acrobot 25636)
        "DOUBLE_PAID",
        // az elmaradt visszatérítés is (acrobot 25933)
        "REFUND_MISSING",
        // a megvan, de PDF nélküli számla is (Balázs, 2026-12-01)
        "PDF_MISSING",
      ].sort(),
    );
    expect(TAB_STATES.MISSING).not.toContain("FOUND");
    expect(TAB_STATES.MISSING).not.toContain("NO_INVOICE_NEEDED");
    // a várt visszatérítés nem teendő: a Nem kell számla mellé számít
    expect(TAB_STATES.MISSING).not.toContain("REFUND_EXPECTED");
    expect(TAB_STATES.NO_INVOICE_NEEDED).toContain("REFUND_EXPECTED");
    // a PDF hiányzik állapot a Mind fülön is áll, a Megvan fülön nem, és van teendő-mondata
    expect(TAB_STATES.ALL).toContain("PDF_MISSING");
    expect(TAB_STATES.FOUND).not.toContain("PDF_MISSING");
    expect(whatToDo("ATTACH_PDF", null)).toMatch(/PDF-je hiányzik.*csatold/);
    expect(whatToDo("CHASE_REFUND", null)).toMatch(
      /a visszatérítés a határidőig nem jött meg/,
    );
  });

  it("months, and the company name in the what-to-do text", () => {
    expect(formatMonth("2026-08")).toBe("2026. augusztus");
    expect(whatToDo("REQUEST_REISSUE_TO_COMPANY", "Próba Kft.")).toBe(
      "A számla a magánszemély nevére szól: kérd újra az Próba Kft. nevére.",
    );
    expect(whatToDo("NONE", "Próba Kft.")).toBeNull();
    // biztosításnál díjértesítő kell, nem számla-kérés (barracuda, 2. csoport)
    expect(whatToDo("PROVIDE_PREMIUM_NOTICE", "Próba Kft.")).toMatch(
      /díjértesítőt/,
    );
    // an exact-amount candidate exists: look at it before asking the partner (acrobot 58107 a)
    expect(whatToDo("CHECK_AMOUNT_CANDIDATES", null)).toMatch(
      /összege pontosan egyezik.*párosítsd/,
    );
    expect(whatToDo("CHECK_AMOUNT_CANDIDATES", null)).not.toBe(
      whatToDo("REQUEST_INVOICE", null),
    );
  });
});

describe("the amount's sign (a116ec70: a customer refund is money going back)", () => {
  const plain = (text: string) => text.replace(/\s/g, " ");

  it("a customer refund shows a negative amount, every other charge stays unsigned", () => {
    expect(
      plain(
        chargeAmountText({
          amount: "11287062",
          currency: "HUF",
          category: "CUSTOMER_REFUND",
        }),
      ),
    ).toMatch(/^[-\u2212]11 287 062 Ft$/);
    const others = Object.keys(MISSING_INVOICE_CATEGORY_LABELS).filter(
      (category) => category !== "CUSTOMER_REFUND",
    ) as (keyof typeof MISSING_INVOICE_CATEGORY_LABELS)[];
    // the guard must see the whole set: eleven other categories, not an empty list
    expect(others).toHaveLength(11);
    for (const category of others) {
      const text = plain(
        chargeAmountText({ amount: "11287062", currency: "HUF", category }),
      );
      expect(text, category).toBe("11 287 062 Ft");
    }
  });

  it("a refund in another currency is negative too, and a zero refund carries no sign", () => {
    expect(
      plain(
        chargeAmountText({
          amount: "468.00",
          currency: "EUR",
          category: "CUSTOMER_REFUND",
        }),
      ),
    ).toMatch(/^[-\u2212]468,00 EUR$/);
    expect(
      plain(
        chargeAmountText({
          amount: "0",
          currency: "HUF",
          category: "CUSTOMER_REFUND",
        }),
      ),
    ).toBe("0 Ft");
  });

  it("an amount that is already signed does not flip back to positive, and a bad one shows as it is", () => {
    expect(
      plain(
        chargeAmountText({
          amount: "-500",
          currency: "HUF",
          category: "CUSTOMER_REFUND",
        }),
      ),
    ).toMatch(/^[-\u2212]500 Ft$/);
    expect(
      chargeAmountText({
        amount: "n/a",
        currency: "HUF",
        category: "CUSTOMER_REFUND",
      }),
    ).toBe("n/a");
  });
});

describe("the item detail on the wire", () => {
  // MI PIROSÍT: ha egy a payeeDocuments mezőt még nem küldő API (a web előbb
  // települ, mint az API) eldöntené a drawert.
  it("an API without payeeDocuments gives an empty list, not a crash", () => {
    const detail = {
      candidates: [],
      action: "NONE",
      driveFolderUrl: null,
    } as unknown as Parameters<typeof toExtras>[0];
    expect(toExtras(detail).payeeDocuments).toEqual([]);
  });

  // MI PIROSÍT: ha egy a doublePaidWith mezőt még nem küldő API (a web előbb
  // települ) eldöntené a drawert.
  it("an API without doublePaidWith gives an empty list", () => {
    const detail = {
      candidates: [],
      action: "NONE",
      driveFolderUrl: null,
    } as unknown as Parameters<typeof toExtras>[0];
    expect(toExtras(detail).doublePaidWith).toEqual([]);
  });
});

describe("MissingInvoicesMonthList", () => {
  const months: MonthRow[] = [
    {
      month: "2026-10",
      state: "STATEMENT_PARTIAL",
      counts: {
        charges: 12,
        found: 10,
        notMatched: 1,
        noInvoice: 1,
        originalMissing: 0,
      },
      missingAmountHuf: "15000",
      missingStatementAccounts: ["EUR számla"],
    },
    {
      month: "2026-09",
      state: "STATEMENT_MISSING",
      counts: {
        charges: 0,
        found: 0,
        notMatched: 0,
        noInvoice: 0,
        originalMissing: 0,
      },
      missingAmountHuf: "0",
      missingStatementAccounts: ["Fő számla", "Kártyás számla", "EUR számla"],
    },
    {
      month: "2026-08",
      state: "INCOMPLETE",
      counts: {
        charges: 70,
        found: 27,
        notMatched: 15,
        noInvoice: 25,
        originalMissing: 3,
      },
      missingAmountHuf: "693967",
      missingStatementAccounts: [],
    },
  ];
  const renderList = (
    props: Partial<Parameters<typeof MissingInvoicesMonthList>[0]> = {},
  ) => {
    const onOpen = vi.fn();
    render(
      <MissingInvoicesMonthList
        months={months}
        error={null}
        onRetry={vi.fn()}
        onOpen={onOpen}
        company={COMPANY}
        {...props}
      />,
    );
    return { onOpen };
  };

  it("a month without a statement shows dashes, not zeros, and its own state", () => {
    renderList();
    const september = screen.getByRole("row", {
      name: "2026. szeptember megnyitása",
    });
    expect(within(september).queryByText("0")).toBeNull();
    expect(within(september).queryByText("0 Ft")).toBeNull();
    expect(within(september).getAllByText("—")).toHaveLength(6);
    expect(within(september).getByText("Kivonat hiányzik")).toBeInTheDocument();
    const august = screen.getByRole("row", {
      name: "2026. augusztus megnyitása",
    });
    expect(within(august).getByText("693 967 Ft")).toBeInTheDocument();
    expect(within(august).getByText("Hiányos")).toBeInTheDocument();
  });

  it("a partial statement keeps its numbers and names the account without one", () => {
    renderList();
    const october = screen.getByRole("row", {
      name: "2026. október megnyitása",
    });
    expect(within(october).getByText("Részleges kivonat")).toBeInTheDocument();
    expect(
      within(october).getByText("Nincs kivonat: EUR számla"),
    ).toBeInTheDocument();
    expect(within(october).getByText("15 000 Ft")).toBeInTheDocument();
  });

  /*
    AZ EREDETI HIÁNYZIK A HÓNAP SORÁBAN (acrobot 25328; a Figmában nincs), és
    az 1280-as mérce a hónaplistán: az Állapot oszlop az egyetlen szélesség
    nélküli, és a fix oszlopok mellett 1280-on is elfér a leghosszabb jelvény.
  */
  it("the month row counts the missing originals, and the state column keeps room at 1280", () => {
    renderList();
    const august = screen.getByRole("row", {
      name: "2026. augusztus megnyitása",
    });
    const table = august.closest("table")!;
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((th) => th.textContent);
    const cells = within(august).getAllByRole("cell");
    expect(cells[headers.indexOf("Eredeti hiányzik")]).toHaveTextContent("3");
    const cols = [...table.querySelectorAll("col")] as HTMLElement[];
    expect(cols[headers.indexOf("Állapot")]!.style.width).toBe("");
    const fixed = cols.reduce(
      (sum, col) => sum + (parseInt(col.style.width, 10) || 0),
      0,
    );
    // az 1280-as tartalomszélesség ~968 px; a "Kész a könyvelőnek" ~150 px
    expect(968 - fixed).toBeGreaterThanOrEqual(150);
  });

  /*
    A HÓNAP OSZLOP EGY SORBAN (acrobot, 2026-11-03: az "2026. augusztus" 1440-en két sorra tört). MI PIROSÍT: ha a Hónap
    cella újra törhet (`nowrap`), vagy az oszlop a leghosszabb hónapnévnél keskenyebb lesz; a fix oszlopok összege
    a 1280-as mércén (968 px) továbbra is hagy helyet az állapotnak (a fenti teszt).
  */
  it("keeps the month on one line, in a column wide enough for the longest month name", () => {
    renderList();
    const august = screen.getByRole("row", {
      name: "2026. augusztus megnyitása",
    });
    const table = august.closest("table")!;
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((th) => th.textContent);
    const monthCell =
      within(august).getAllByRole("cell")[headers.indexOf("Hónap")]!;
    expect(monthCell.className).toContain("whitespace-nowrap");
    const cols = [...table.querySelectorAll("col")] as HTMLElement[];
    expect(
      parseInt(cols[headers.indexOf("Hónap")]!.style.width, 10),
    ).toBeGreaterThanOrEqual(170);
  });

  /*
    A HIÁNYZÓ ÖSSZEG EGY SORBAN (acrobot stage-fotó, a82c6ad0, 1440 px): a "2 561 732 Ft" a 112 px-es oszlopban a
    "Ft"-nál két sorra tört. Az összeg nem törhet (`nowrap`), az oszlop pedig elég széles a hétjegyű összeghez
    (kb. 8,2 px/karakter félkövéren, 12 karakter + 20 px padding). MI PIROSÍT: ha az összeg-cella újra törhet,
    vagy az oszlop 130 px alá szűkül.
  */
  it("keeps the missing amount on one line, in a column wide enough for a seven-digit sum", () => {
    renderList();
    const august = screen.getByRole("row", {
      name: "2026. augusztus megnyitása",
    });
    const table = august.closest("table")!;
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((th) => th.textContent ?? "");
    const index = headers.indexOf("Hiányzó összeg");
    const cell = within(august).getAllByRole("cell")[index]!;
    expect(cell.className).toContain("whitespace-nowrap");
    const cols = [...table.querySelectorAll("col")] as HTMLElement[];
    expect(parseInt(cols[index]!.style.width, 10)).toBeGreaterThanOrEqual(130);
  });

  /*
    A FEJLÉC LEGHOSSZABB SZAVA ELFÉR AZ OSZLOPÁBAN (acrobot stage-fotó, eba08e90, 1440 px): a 2055 a "Terhelések"
    oszlopot 76 px-re szűkítette, a nagybetűs, egy szavas fejléc (kb. 72 px) nem tört, és egybefolyt a "Megvan"-nal
    ("TERHELÉSEKMEGVAN"). Egy szó nem törhet sort, ezért az oszlopnak legalább a szó szélessége + a cella
    paddingja kell. A nagybetűs 11 px-es fejléc betűnként kb. 7,4 px, a padding 20 px (a fotóból mérve).
    MI PIROSÍT: ha egy oszlop keskenyebb, mint a fejléce leghosszabb szava.
  */
  it("every month column is at least as wide as the longest word of its header", () => {
    renderList();
    const august = screen.getByRole("row", {
      name: "2026. augusztus megnyitása",
    });
    const table = august.closest("table")!;
    const headerCells = within(table).getAllByRole("columnheader");
    // The open-arrow column's header is screen-reader only: it has no visible word to fit.
    const headers = headerCells.map((th) =>
      th.querySelector(".sr-only") ? "" : (th.textContent ?? ""),
    );
    const cols = [...table.querySelectorAll("col")] as HTMLElement[];
    const narrow = headers
      .map((text, index) => {
        const width = parseInt(cols[index]!.style.width, 10);
        const longest = Math.max(...text.split(/\s+/).map((w) => w.length));
        return { text, width, needed: Math.ceil(longest * 7.4) + 20 };
      })
      .filter((c) => Number.isFinite(c.width) && c.text !== "")
      .filter((c) => c.width < c.needed);
    expect(narrow).toEqual([]);
  });

  it("the whole row opens the month", () => {
    const { onOpen } = renderList();
    fireEvent.click(
      screen.getByRole("row", { name: "2026. augusztus megnyitása" }),
    );
    expect(onOpen).toHaveBeenCalledWith("2026-08");
  });

  it("the company rule names the configured company, not a hardcoded one", () => {
    renderList();
    expect(
      screen.getByText(
        "Csak az Próba Kft. (adószám: 11111111) nevére szóló számla számít meglévőnek.",
      ),
    ).toBeInTheDocument();
  });

  it("loading, empty and error are three different pages", () => {
    const { unmount } = render(
      <MissingInvoicesMonthList
        months={null}
        error={null}
        onRetry={vi.fn()}
        onOpen={vi.fn()}
        company={null}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("betöltése");
    unmount();
    const onRetry = vi.fn();
    render(
      <MissingInvoicesMonthList
        months={null}
        error="A hónapok nem tölthetők be."
        onRetry={onRetry}
        onOpen={vi.fn()}
        company={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Újrapróbálás" }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe("MissingInvoicesMonthDetail", () => {
  type Props = Parameters<typeof MissingInvoicesMonthDetail>[0];
  const accounts = [
    { id: "acc-main", name: "Fő számla", hasStatement: true },
    { id: "acc-card", name: "Kártyás számla", hasStatement: true },
    { id: "acc-eur", name: "EUR számla", hasStatement: true },
  ];
  const base = (): Props => ({
    month: "2026-08",
    accounts,
    state: "INCOMPLETE",
    summary: {
      found: 27,
      notMatched: 15,
      noInvoice: 25,
      originalMissing: 3,
      noInvoiceNeeded: 24,
      awaitingCollector: 0,
      pdfMissing: 0,
      awaitingPartners: [],
    },
    tab: "MISSING",
    onTab: vi.fn(),
    filters: { search: "", category: "", accountId: "" },
    onFilters: vi.fn(),
    rows: [
      charge(),
      charge({
        id: "c-2",
        partner:
          "von Wussow Importe GmbH Handelsgesellschaft für Aquaristik und Zubehör",
        original: null,
        amount: "468",
        currency: "EUR",
        account: { id: "acc-eur", name: "EUR számla" },
        category: "FOREIGN_SUPPLIER",
        state: "NO_INVOICE",
        document: { number: "AC-2026-881", source: "NAV" },
      }),
    ],
    totalItems: 40,
    page: 1,
    pageSize: 7,
    totalPages: 6,
    onPage: vi.fn(),
    onOpenRow: vi.fn(),
    error: null,
    onRetry: vi.fn(),
    canManage: true,
    onUploadStatement: vi.fn(),
    onDownloadMissing: vi.fn(),
    exporting: false,
  });

  it("the header, the accounts, the four tiles and the export pair", () => {
    render(<MissingInvoicesMonthDetail {...base()} />);
    expect(
      screen.getByRole("heading", { level: 1, name: "2026. augusztus" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Fő számla · Kártyás számla · EUR számla"),
    ).toBeInTheDocument();
    const tiles: [string, string][] = [
      ["Megvan", "27"],
      ["Nem párosodott", "15"],
      ["Nincs számla", "25"],
      ["Nem kell számla", "24"],
    ];
    for (const [label, value] of tiles) {
      const tile = screen
        .getAllByText(label)
        .find((node) => node.closest("article"))!
        .closest("article")!;
      expect(tile).toHaveTextContent(value);
    }
    const exports = screen.getByRole("group", { name: "Exportok" });
    expect(
      within(exports).getByRole("button", { name: "Hiánylista letöltése" }),
    ).toBeInTheDocument();
    // a könyvelői csomag és a kimenő számlák az Elszámolásokban állnak (kártya 26596047): itt hivatkozás, a hónappal
    expect(
      within(exports).getByRole("link", { name: "Könyvelői csomag" }),
    ).toHaveAttribute("href", "/penzugy/konyveloi-csomag?honap=2026-08");
    expect(
      within(exports).getByRole("link", { name: "Kimenő számlák" }),
    ).toHaveAttribute("href", "/penzugy/kimeno-szamlak?honap=2026-08");
    expect(
      within(exports).queryByRole("button", { name: "Könyvelői csomag" }),
    ).toBeNull();
  });

  /*
    AZ 1280-AS MÉRCE SZERKEZETBEN (brief 10. pont). A happy-dom nem számol
    elrendezést, ezért a GARANCIÁT mérjük: a partner az egyetlen szélesség
    nélküli oszlop (a maradékot kapja és levágódik), az összeg, a számla, a
    forrás és az állapot fix szélességű, a tábla alsó határa belefér az 1280-as
    tartalomba.
  */
  it("1280: the partner column alone flexes and truncates; amount, invoice, source and state keep their width", () => {
    render(<MissingInvoicesMonthDetail {...base()} />);
    const table = screen.getByRole("table");
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((th) => th.textContent);
    const cols = [...table.querySelectorAll("col")];
    const widthOf = (header: string) =>
      (cols[headers.indexOf(header)] as HTMLElement).style.width;
    expect(widthOf("Partner")).toBe("");
    for (const header of ["Összeg", "Számla", "Forrás", "Állapot", "Dátum"])
      expect(widthOf(header)).not.toBe("");
    // The table's minimum width is the CSS variable the shared table sets (`md:min-w-[...]`).
    expect(
      parseInt(table.style.getPropertyValue("--pilot-table-min"), 10),
    ).toBeLessThanOrEqual(968);
    const longName = screen.getByText(/^von Wussow Importe GmbH/);
    expect(longName).toHaveClass("truncate");
    expect(longName).toHaveAttribute("title", longName.textContent!);
  });

  it("the fifth tile counts the missing originals, and such a row says so", () => {
    render(
      <MissingInvoicesMonthDetail
        {...base()}
        rows={[charge({ state: "ORIGINAL_MISSING" })]}
      />,
    );
    const tile = screen
      .getAllByText("Eredeti hiányzik")
      .find((node) => node.closest("article"))!
      .closest("article")!;
    expect(tile).toHaveTextContent("3");
    const row = screen.getByRole("row", {
      name: "OPENAI *CHATGPT SUBSCR, 2026. 08. 03.",
    });
    expect(within(row).getByText("Eredeti hiányzik")).toBeInTheDocument();
  });

  it("the PDF hiányzik tile counts the Megvan rows without their PDF, and such a row carries the state", () => {
    const props = base();
    render(
      <MissingInvoicesMonthDetail
        {...props}
        summary={{ ...props.summary!, pdfMissing: 4 }}
        rows={[charge({ state: "PDF_MISSING" })]}
      />,
    );
    const tile = screen
      .getAllByText("PDF hiányzik")
      .find((node) => node.closest("article"))!
      .closest("article")!;
    expect(tile).toHaveTextContent("4");
    const row = screen.getByRole("row", {
      name: "OPENAI *CHATGPT SUBSCR, 2026. 08. 03.",
    });
    expect(within(row).getByText("PDF hiányzik")).toBeInTheDocument();
  });

  it("amounts: forint with the card's original under it; a EUR account in EUR", () => {
    render(<MissingInvoicesMonthDetail {...base()} />);
    const card = screen.getByRole("row", {
      name: "OPENAI *CHATGPT SUBSCR, 2026. 08. 03.",
    });
    expect(within(card).getByText("21 990 Ft")).toBeInTheDocument();
    expect(within(card).getByText("55,38 EUR")).toBeInTheDocument();
    expect(within(card).getByText("Nem a cégre szól")).toBeInTheDocument();
    expect(within(card).getByText("Kártyás előfizetés")).toBeInTheDocument();
    const eur = screen.getByRole("row", { name: /^von Wussow/ });
    expect(within(eur).getByText("468,00 EUR")).toBeInTheDocument();
    expect(within(eur).getByText("AC-2026-881")).toBeInTheDocument();
    expect(within(eur).getByText("NAV")).toBeInTheDocument();
  });

  it("a customer refund row shows its amount NEGATIVE; a charge beside it stays unsigned (a116ec70)", () => {
    const refund = charge({
      id: "c-refund",
      partner: "Fővárosi Állat- és Növénykert",
      narrative: "E-CRPR-2026-1 utalás vissza",
      amount: "11287062",
      original: null,
      category: "CUSTOMER_REFUND",
      state: "NO_INVOICE_NEEDED",
    });
    const props = base();
    render(<MissingInvoicesMonthDetail {...props} rows={[charge(), refund]} />);
    const row = screen.getByRole("row", { name: /^Fővárosi Állat/ });
    expect(
      within(row).getByText((t) => /^[-\u2212]11\s287\s062\sFt$/.test(t)),
    ).toBeInTheDocument();
    const card = screen.getByRole("row", { name: /^OPENAI/ });
    expect(within(card).getByText("21 990 Ft")).toBeInTheDocument();
    expect(within(card).queryByText(/^[-\u2212]/)).toBeNull();
  });

  // WHAT TURNS THIS RED (a116ec70, acrobot 44678): the second line of the Összeg cell (the amount in the card's own currency)
  // staying unsigned while the first line shows the refund negative: one cell, two signs.
  it("a customer refund's original-currency line is negative too, a charge's stays unsigned", () => {
    const refund = charge({
      id: "c-refund-eur",
      partner: "von Wussow",
      narrative: "Rückerstattung",
      amount: "21990",
      original: { amount: "55.38", currency: "EUR" },
      category: "CUSTOMER_REFUND",
      state: "NO_INVOICE_NEEDED",
    });
    render(
      <MissingInvoicesMonthDetail
        {...base()}
        rows={[charge({ id: "c-plain" }), refund]}
      />,
    );
    const row = screen.getByRole("row", { name: /^von Wussow/ });
    expect(
      within(row).getByText((t) => /^[-\u2212]21\s990\sFt$/.test(t)),
    ).toBeInTheDocument();
    expect(
      within(row).getByText((t) => /^[-\u2212]55,38\sEUR$/.test(t)),
    ).toBeInTheDocument();
    const card = screen.getByRole("row", { name: /^OPENAI/ });
    expect(within(card).getByText("55,38 EUR")).toBeInTheDocument();
    expect(within(card).queryByText(/^[-\u2212]/)).toBeNull();
  });

  it("tabs, filters, a row and paging report back to the caller", () => {
    const props = base();
    render(<MissingInvoicesMonthDetail {...props} />);
    fireEvent.click(screen.getByRole("tab", { name: "Megvan" }));
    expect(props.onTab).toHaveBeenCalledWith("FOUND");
    fireEvent.change(screen.getByLabelText("Keresés a terhelések között"), {
      target: { value: "Telekom" },
    });
    expect(props.onFilters).toHaveBeenCalledWith({ search: "Telekom" });
    fireEvent.change(screen.getByLabelText("Bankszámla"), {
      target: { value: "acc-eur" },
    });
    expect(props.onFilters).toHaveBeenCalledWith({ accountId: "acc-eur" });
    fireEvent.change(screen.getByLabelText("Kategória"), {
      target: { value: "INSURANCE" },
    });
    expect(props.onFilters).toHaveBeenCalledWith({ category: "INSURANCE" });
    fireEvent.click(
      screen.getByRole("row", {
        name: "OPENAI *CHATGPT SUBSCR, 2026. 08. 03.",
      }),
    );
    expect(props.onOpenRow).toHaveBeenCalledWith(
      expect.objectContaining({ id: "c-1" }),
    );
    expect(screen.getByText(/1–2 \/ 40 hiányzó terhelés/)).toBeInTheDocument();
  });

  it("the second page counts from the page size, not from the rows it got", () => {
    render(<MissingInvoicesMonthDetail {...base()} page={2} />);
    expect(screen.getByText(/8–9 \/ 40 hiányzó terhelés/)).toBeInTheDocument();
  });

  it("no statement: its own page, with the upload for who may manage", () => {
    const props = {
      ...base(),
      state: "STATEMENT_MISSING" as const,
      accounts: accounts.map((account) => ({
        ...account,
        hasStatement: false,
      })),
      rows: [],
    };
    const { unmount } = render(<MissingInvoicesMonthDetail {...props} />);
    expect(
      screen.getByRole("heading", {
        name: "Ehhez a hónaphoz nincs bankkivonat",
      }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Kivonat feltöltése" }));
    expect(props.onUploadStatement).toHaveBeenCalled();
    expect(screen.queryByRole("table")).toBeNull();
    // kivonat nélkül csak a kimenő számlák hivatkozása áll (az nem kér kivonatot); a hiánylista és a könyvelői csomag nem
    const exports = screen.getByRole("group", { name: "Exportok" });
    expect(
      within(exports)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Kimenő számlák"]);
    expect(within(exports).queryAllByRole("button")).toEqual([]);
    unmount();
    render(<MissingInvoicesMonthDetail {...props} canManage={false} />);
    expect(
      screen.queryByRole("button", { name: "Kivonat feltöltése" }),
    ).toBeNull();
    expect(screen.queryByRole("group", { name: "Exportok" })).toBeNull();
  });

  it("a partial statement: the page stands, and a strip names the account without one", () => {
    const props = {
      ...base(),
      state: "STATEMENT_PARTIAL" as const,
      accounts: accounts.map((account) =>
        account.id === "acc-eur"
          ? { ...account, hasStatement: false }
          : account,
      ),
    };
    render(<MissingInvoicesMonthDetail {...props} />);
    const strip = screen
      .getByText(/^Részleges kivonat:/)
      .closest("[role=status]")! as HTMLElement;
    expect(strip).toHaveTextContent("EUR számla");
    expect(strip).not.toHaveTextContent("Fő számla");
    fireEvent.click(
      within(strip).getByRole("button", { name: "Kivonat feltöltése" }),
    );
    expect(props.onUploadStatement).toHaveBeenCalled();
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  it("a partial statement with nothing missing yet is still not all found", () => {
    render(
      <MissingInvoicesMonthDetail
        {...base()}
        state="STATEMENT_PARTIAL"
        accounts={accounts.map((account) =>
          account.id === "acc-eur"
            ? { ...account, hasStatement: false }
            : account,
        )}
        summary={{
          found: 20,
          notMatched: 0,
          noInvoice: 0,
          originalMissing: 0,
          noInvoiceNeeded: 2,
          awaitingCollector: 0,
          pdfMissing: 0,
          awaitingPartners: [],
        }}
      />,
    );
    expect(
      screen.queryByRole("heading", {
        name: "Minden terheléshez megvan a számla",
      }),
    ).toBeNull();
    expect(screen.getByText(/^Részleges kivonat:/)).toBeInTheDocument();
  });

  it("says how many items wait for a summary invoice and from whom, only when some do (Balázs, 2026-11-15)", () => {
    const { rerender } = render(
      <MissingInvoicesMonthDetail
        {...base()}
        month="2026-11"
        state="INCOMPLETE"
        summary={{
          found: 3,
          notMatched: 0,
          noInvoice: 0,
          originalMissing: 0,
          noInvoiceNeeded: 1,
          awaitingCollector: 18,
          pdfMissing: 0,
          awaitingPartners: [
            { partner: "SIMPLEP*PARKL.NET", count: 18, amountHuf: "14570" },
          ],
        }}
      />,
    );
    expect(
      screen.getByText(
        /Gyűjtőszámlára vár: 18 tétel \(SIMPLEP\*PARKL\.NET: 18, 14\s570\sFt\)/,
      ),
    ).toBeInTheDocument();
    rerender(
      <MissingInvoicesMonthDetail
        {...base()}
        month="2026-11"
        state="INCOMPLETE"
        summary={{
          found: 3,
          notMatched: 1,
          noInvoice: 0,
          originalMissing: 0,
          noInvoiceNeeded: 1,
          awaitingCollector: 0,
          pdfMissing: 0,
          awaitingPartners: [],
        }}
      />,
    );
    expect(screen.queryByText(/Gyűjtőszámlára vár/)).toBeNull();
  });

  it("all found: the green page and only the accountant package", () => {
    render(
      <MissingInvoicesMonthDetail
        {...base()}
        month="2026-07"
        state="READY"
        summary={{
          found: 58,
          notMatched: 0,
          noInvoice: 0,
          originalMissing: 0,
          noInvoiceNeeded: 3,
          awaitingCollector: 0,
          pdfMissing: 0,
          awaitingPartners: [],
        }}
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: "Minden terheléshez megvan a számla",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText(/A júliusi hónap készen áll/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    const exports = screen.getByRole("group", { name: "Exportok" });
    expect(
      within(exports).queryByRole("button", { name: "Hiánylista letöltése" }),
    ).toBeNull();
    expect(
      within(exports).getByRole("link", { name: "Könyvelői csomag" }),
    ).toBeInTheDocument();
  });

  it("the outgoing package link stands without a statement, and only it", () => {
    const props = {
      ...base(),
      state: "STATEMENT_MISSING" as const,
      accounts: accounts.map((account) => ({
        ...account,
        hasStatement: false,
      })),
      rows: [],
    };
    const { unmount } = render(<MissingInvoicesMonthDetail {...props} />);
    const exports = screen.getByRole("group", { name: "Exportok" });
    expect(within(exports).queryAllByRole("button")).toEqual([]);
    expect(
      within(exports)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Kimenő számlák"]);
    unmount();
    render(<MissingInvoicesMonthDetail {...props} canManage={false} />);
    expect(screen.queryByRole("group", { name: "Exportok" })).toBeNull();
  });

  it("loading says so, and a viewer gets no export buttons", () => {
    const { unmount } = render(
      <MissingInvoicesMonthDetail
        {...base()}
        state={null}
        summary={null}
        rows={null}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("betöltése");
    unmount();
    render(<MissingInvoicesMonthDetail {...base()} canManage={false} />);
    expect(screen.queryByRole("group", { name: "Exportok" })).toBeNull();
  });
});

describe("MissingInvoicesDrawer", () => {
  type Props = Parameters<typeof MissingInvoicesDrawer>[0];
  const extras = (
    overrides: Partial<ChargeDetailExtras> = {},
  ): ChargeDetailExtras => ({
    candidates: [
      {
        documentId: "inv-1",
        number: "INV-2026-08341",
        date: "2026-08-02",
        gross: "21990",
        currency: "HUF",
        source: "MAILBOX",
        payee: "NOT_COMPANY",
        hasOriginal: true,
      },
      {
        documentId: "inv-2",
        number: "INV-2026-08177",
        date: "2026-07-04",
        gross: "20880",
        currency: "HUF",
        source: "DRIVE",
        payee: "COMPANY",
        hasOriginal: true,
      },
    ],
    payeeDocuments: [],
    doublePaidWith: [],
    action: "REQUEST_REISSUE_TO_COMPANY",
    driveFolderUrl: null,
    manualDocuments: [],
    pendingSuggestions: [],
    ...overrides,
  });
  const base = (): Props => ({
    row: charge(),
    onClose: vi.fn(),
    companyName: COMPANY.name,
    extras: extras(),
    onPair: vi.fn(),
    onUnpair: vi.fn(),
    onCategory: vi.fn(),
    busy: null,
    onUpload: vi.fn(),
    note: "",
    onNote: vi.fn(),
    onSave: vi.fn(),
    saving: false,
    error: null,
    canManage: true,
  });

  /*
    JÓVÁHAGYÁSRA VÁR (kártya 3e166786, J1; Aquarioom FA00009368): a Javasolt számlák között váró, ide illő dokumentum megjelenik a fájlnévvel,
    az összeggel, a feladóval, az egyezés okával és a javaslat-lap linkjével; párosító gombja NINCS (nem jelölt). Üres listánál a szakasz sincs.
  */
  it("a document waiting for approval among the suggestions is shown with where to approve it, and it has no pair button", () => {
    const { unmount } = render(<MissingInvoicesDrawer {...base()} />);
    expect(screen.queryByTestId("pending-suggestions")).toBeNull();
    unmount();
    render(
      <MissingInvoicesDrawer
        {...base()}
        extras={extras({
          pendingSuggestions: [
            {
              documentId: "cmx2ytzb528t8qt079xa91d1f",
              state: "UNASSIGNED",
              fileName: "FA00009368.pdf",
              sender: "contact@aquarioom.com",
              receivedAt: "2026-11-30T07:46:00.000Z",
              gross: "1010.96",
              currency: "EUR",
              match: "AMOUNT",
            },
          ],
        })}
      />,
    );
    const box = screen.getByTestId("pending-suggestions");
    expect(box).toHaveTextContent("Jóváhagyásra vár");
    expect(box).toHaveTextContent("FA00009368.pdf");
    expect(box).toHaveTextContent("az összeg egyezik");
    expect(
      within(box).getByRole("link", {
        name: "Megnyitás a Javasolt számlák között",
      }),
    ).toHaveAttribute(
      "href",
      "/penzugy/hianyzo-szamlak/javaslatok?dokumentum=cmx2ytzb528t8qt079xa91d1f",
    );
    expect(within(box).queryByRole("button")).toBeNull();
  });

  it("the charge, with partner and narrative apart, and the what-to-do from the server's action", () => {
    render(<MissingInvoicesDrawer {...base()} />);
    const dialog = screen.getByRole("dialog", {
      name: "OPENAI *CHATGPT SUBSCR",
    });
    const partner = within(dialog).getByText("Partner").nextElementSibling;
    const narrative = within(dialog).getByText("Közlemény").nextElementSibling;
    expect(partner).toHaveTextContent(/^OPENAI \*CHATGPT SUBSCR$/);
    expect(narrative).toHaveTextContent(
      "OPENAI *CHATGPT SUBSCR / CARD 4821 / DUBLIN IE",
    );
    expect(
      within(dialog).getByRole("region", { name: "Mit kell tenni" }),
    ).toHaveTextContent(
      "A számla a magánszemély nevére szól: kérd újra az Próba Kft. nevére.",
    );
  });

  it("the drawer's amount line signs the original-currency part of a refund too (a116ec70)", () => {
    const refund = charge({
      partner: "von Wussow",
      amount: "21990",
      original: { amount: "55.38", currency: "EUR" },
      category: "CUSTOMER_REFUND",
      state: "NO_INVOICE_NEEDED",
    });
    render(<MissingInvoicesDrawer {...base()} row={refund} />);
    const dialog = screen.getByRole("dialog", { name: "von Wussow" });
    const text = (dialog.textContent ?? "").replace(/\s/g, " ");
    expect(text).toMatch(/[-\u2212]21 990 Ft · [-\u2212]55,38 EUR/);
  });

  it("the drawer shows a customer refund's amount negative too, and a plain charge's unsigned (a116ec70)", () => {
    const refund = charge({
      partner: "Fővárosi Állat- és Növénykert",
      amount: "11287062",
      original: null,
      category: "CUSTOMER_REFUND",
      state: "NO_INVOICE_NEEDED",
    });
    const { unmount } = render(
      <MissingInvoicesDrawer {...base()} row={refund} />,
    );
    const dialog = screen.getByRole("dialog", {
      name: "Fővárosi Állat- és Növénykert",
    });
    const text = (dialog.textContent ?? "").replace(/\s/g, " ");
    expect(text).toMatch(/[-\u2212]11 287 062 Ft/);
    expect(text).not.toMatch(/[^-\u2212 ]11 287 062 Ft/);
    unmount();
    render(<MissingInvoicesDrawer {...base()} />);
    const plain = (screen.getByRole("dialog").textContent ?? "").replace(
      /\s/g,
      " ",
    );
    expect(plain).toMatch(/21 990 Ft/);
    expect(plain).not.toMatch(/[-\u2212]21 990 Ft/);
  });

  it("pairing is an explicit click, never automatic, and a private-person candidate says so", () => {
    const props = base();
    render(<MissingInvoicesDrawer {...props} />);
    expect(props.onPair).not.toHaveBeenCalled();
    const first = screen.getByText("INV-2026-08341").closest("li")!;
    expect(within(first).getByText("Nem a cégre szól")).toBeInTheDocument();
    const second = screen.getByText("INV-2026-08177").closest("li")!;
    expect(within(second).queryByText("Nem a cégre szól")).toBeNull();
    fireEvent.click(within(second).getByRole("button", { name: "Párosítás" }));
    expect(props.onPair).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "inv-2" }),
    );
  });

  it("only a manual pairing can be undone", () => {
    const props = base();
    const { unmount } = render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "FOUND",
          document: { number: "INV-2026-08177", source: "DRIVE" },
          matchedBy: "RULE",
        })}
      />,
    );
    expect(screen.getByText(/Párosított számla/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Párosítás visszavonása" }),
    ).toBeNull();
    unmount();
    render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "FOUND",
          document: { number: "INV-2026-08177", source: "DRIVE" },
          matchedBy: "MANUAL",
        })}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Párosítás visszavonása" }),
    );
    expect(props.onUnpair).toHaveBeenCalled();
  });

  it("the category can be moved by hand, and back to the rule", () => {
    const props = base();
    const { unmount } = render(<MissingInvoicesDrawer {...props} />);
    const select = screen.getByLabelText("Kategória");
    expect(select).toHaveDisplayValue("Automatikus: Kártyás előfizetés");
    expect(
      screen.getByText("Kártyás terhelés, ismert előfizetés-kereskedő."),
    ).toBeInTheDocument();
    fireEvent.change(select, { target: { value: "BANK_FEE" } });
    expect(props.onCategory).toHaveBeenCalledWith("BANK_FEE");
    unmount();
    render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({ category: "BANK_FEE", categoryOverridden: true })}
      />,
    );
    expect(screen.getByText("Kézzel átsorolva")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Kategória"), {
      target: { value: "" },
    });
    expect(props.onCategory).toHaveBeenCalledWith(null);
  });

  /*
    A 4A SZELET (nautilus #1303). MI PIROSÍT: ha a "papíron megvan" jelölő
    nem a szerver felé menne, vagy olyan tételnél is látszana, ahol nem
    kérdés; ha a bruttó nélküli jelölt 0-t mutatna; ha a csak NAV-adatos
    jelölt nem mondaná meg, hogy eredeti nincs; ha a feltöltés része kezelő
    nélkül is látszana (a végpont a 4b-vel jön).
  */
  it("an original-missing pairing can be marked as on paper, and back", () => {
    const props = { ...base(), onPaperOriginal: vi.fn() };
    const { unmount } = render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "ORIGINAL_MISSING",
          document: { number: "NAV-2026-1", source: "NAV" },
          matchedBy: "RULE",
        })}
        extras={extras({ action: "PROVIDE_ORIGINAL" })}
      />,
    );
    const box = screen.getByRole("checkbox", {
      name: "Az eredeti papíron megvan",
    });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(props.onPaperOriginal).toHaveBeenCalledWith(true);
    expect(
      screen.getByRole("region", { name: "Mit kell tenni" }),
    ).toHaveTextContent(
      "A számla megvan a NAV-ban; az eredeti (PDF vagy papír) kell a könyvelőnek.",
    );
    unmount();
    render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "FOUND",
          document: { number: "NAV-2026-1", source: "NAV" },
          matchedBy: "RULE",
          paperOriginal: true,
          paperOriginalMarkedHere: true,
        })}
      />,
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Az eredeti papíron megvan" }),
    );
    expect(props.onPaperOriginal).toHaveBeenLastCalledWith(false);
  });

  // a PDF hiányzik soron is (Balázs, 2026-12-02): a papíron megvan számla nem hiányzik
  it("a PDF hiányzik row can be marked as on paper too", () => {
    const props = { ...base(), onPaperOriginal: vi.fn() };
    render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "PDF_MISSING",
          document: { number: "MB-2", source: "NAV" },
          matchedBy: "RULE",
        })}
        extras={extras({ action: "ATTACH_PDF" })}
      />,
    );
    const box = screen.getByRole("checkbox", {
      name: "Az eredeti papíron megvan",
    });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(props.onPaperOriginal).toHaveBeenCalledWith(true);
  });

  /*
    A VEVŐ KÉZI JELÖLÉSE (acrobot 25633: a beszkennelt Sopro-számlánál csak
    felirat volt, gomb nem). MI PIROSÍT: ha a nem olvasható vevőjű párosított
    számlánál nincs két gomb; ha a gomb nem a számla azonosítójával hív; ha a
    kézi jelölés nem látszik, és nem fordítható vissza; ha a néző is jelölhet.
  */
  /*
    EGY FÁJL LEVÉTELE A SORRÓL (niceshops, acrobot 48739). MI PIROSÍT: ha a
    lista egyetlen kézi fájlnál is megjelenik (ott a teljes visszavonás
    ugyanaz); ha a gomb nem a fájl azonosítójával hív; ha a néző is levehet.
  */
  it("each manually paired file can come off the row alone, but only when there is more than one", () => {
    const props = { ...base(), onUnpairOne: vi.fn() };
    const paired = charge({
      state: "FOUND",
      document: { number: "R49010000026241578", source: "UPLOAD" },
      matchedBy: "MANUAL",
    });
    const file = (documentId: string, fileName: string, number: string) => ({
      documentId,
      documentSource: "UPLOAD",
      number,
      fileName,
      pairedAt: "2026-11-11T09:00:00.000Z",
    });
    const right = file("doc-right", "3djake-szamla.pdf", "R49010000026241578");
    const wrong = file(
      "doc-wrong",
      "niceshops-szamla.pdf",
      "R49010000026240667",
    );
    const { unmount } = render(
      <MissingInvoicesDrawer
        {...props}
        row={paired}
        extras={extras({ candidates: [], manualDocuments: [right] })}
      />,
    );
    expect(
      screen.queryByRole("list", { name: "Kézzel párosított fájlok" }),
    ).toBeNull();
    unmount();
    const { unmount: two } = render(
      <MissingInvoicesDrawer
        {...props}
        row={paired}
        extras={extras({ candidates: [], manualDocuments: [right, wrong] })}
      />,
    );
    const files = screen.getByRole("list", {
      name: "Kézzel párosított fájlok",
    });
    const row = within(files)
      .getByText(/niceshops-szamla\.pdf/)
      .closest("li") as HTMLElement;
    expect(row).toHaveTextContent("R49010000026240667");
    fireEvent.click(
      within(row).getByRole("button", { name: "Levétel a sorról" }),
    );
    expect(props.onUnpairOne).toHaveBeenCalledWith({
      documentId: "doc-wrong",
      label: "niceshops-szamla.pdf",
    });
    two();
    render(
      <MissingInvoicesDrawer
        {...props}
        canManage={false}
        row={paired}
        extras={extras({ candidates: [], manualDocuments: [right, wrong] })}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Levétel a sorról" }),
    ).toBeNull();
  });

  it("an unreadable payee is marked by hand, either way, and a mark shows and turns", () => {
    const props = { ...base(), onPayee: vi.fn() };
    const paired = charge({
      state: "NOT_MATCHED",
      document: { number: "KB-2855/2026", source: "UPLOAD" },
      matchedBy: "MANUAL",
    });
    const unknown = {
      documentId: "up-1",
      number: "KB-2855/2026",
      payee: "UNKNOWN" as const,
      marked: false,
    };
    const { unmount } = render(
      <MissingInvoicesDrawer
        {...props}
        row={paired}
        extras={extras({ candidates: [], payeeDocuments: [unknown] })}
      />,
    );
    expect(
      screen.getByText(/a vevő a számlából nem olvasható/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "A cégre szól" }));
    expect(props.onPayee).toHaveBeenCalledWith("up-1", "COMPANY");
    fireEvent.click(screen.getByRole("button", { name: "Nem a cégre szól" }));
    expect(props.onPayee).toHaveBeenLastCalledWith("up-1", "NOT_COMPANY");
    unmount();
    const { unmount: again } = render(
      <MissingInvoicesDrawer
        {...props}
        row={{ ...paired, state: "FOUND" }}
        extras={extras({
          candidates: [],
          payeeDocuments: [{ ...unknown, payee: "COMPANY", marked: true }],
        })}
      />,
    );
    expect(screen.getByText(/kézzel jelölve/)).toHaveTextContent(
      "a cégre szól",
    );
    expect(screen.queryByRole("button", { name: "A cégre szól" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Nem a cégre szól" }));
    expect(props.onPayee).toHaveBeenLastCalledWith("up-1", "NOT_COMPANY");
    again();
    render(
      <MissingInvoicesDrawer
        {...props}
        canManage={false}
        row={paired}
        extras={extras({ candidates: [], payeeDocuments: [unknown] })}
      />,
    );
    expect(screen.queryByRole("button", { name: "A cégre szól" })).toBeNull();
  });

  /*
    KÉTSZER FIZETETT SZÁMLA (acrobot 25636). MI PIROSÍT: ha a drawer nem nevezné
    meg a másik terhelést; ha a teendő nem mondaná, mit kell tenni.
  */
  it("a double-paid invoice names the other debit and what to do", () => {
    render(
      <MissingInvoicesDrawer
        {...base()}
        row={charge({
          state: "DOUBLE_PAID",
          document: { number: "KB-2855/2026", source: "UPLOAD" },
          matchedBy: "MANUAL",
        })}
        extras={extras({
          candidates: [],
          action: "CHECK_DOUBLE_PAYMENT",
          doublePaidWith: [
            {
              id: "pay-29",
              bookingDate: "2026-09-29",
              amount: "172006",
              currency: "HUF",
            },
          ],
        })}
      />,
    );
    expect(
      screen.getByText(/Ugyanez a számla ehhez is párosítva/),
    ).toHaveTextContent("2026. 09. 29.");
    expect(
      screen.getByRole("region", { name: "Mit kell tenni" }),
    ).toHaveTextContent("Ha kétszer fizettük, kérd vissza az egyiket");
  });

  it("the paper-original question without any digital invoice too, but not on a wrong document (acrobot 25745)", () => {
    // Aqua-Light: külföldi számla csak papíron, NAV-sor nincs, tehát nincs párosítás
    for (const state of ["NO_INVOICE", "NOT_MATCHED"] as const) {
      const { unmount } = render(
        <MissingInvoicesDrawer
          {...base()}
          onPaperOriginal={vi.fn()}
          row={charge({ state })}
        />,
      );
      expect(
        screen.getByRole("checkbox", { name: "Az eredeti papíron megvan" }),
      ).toBeTruthy();
      unmount();
    }
    // a hibás dokumentum (díjbekérő, nem a cégre szóló) és a számla nélküli
    // tétel gondja nem az, hogy az eredeti hol van
    for (const state of [
      "NOT_COMPANY",
      "PROFORMA_ONLY",
      "NO_INVOICE_NEEDED",
    ] as const) {
      const { unmount } = render(
        <MissingInvoicesDrawer
          {...base()}
          onPaperOriginal={vi.fn()}
          row={charge({ state })}
        />,
      );
      expect(
        screen.queryByRole("checkbox", { name: "Az eredeti papíron megvan" }),
      ).toBeNull();
      unmount();
    }
  });

  /*
    A MEGVAN SOROKON IS (Balázs, 2026-11-02 11:21 UTC): a számlát emailben is,
    papíron is megkapjuk. Ez a korábbi „nincs papíros kérdés a Megvan soron”
    teszt megfordítása, szándékosan. MI PIROSÍT: ha a Megvan soron nem jelenne
    meg a jelölő; ha a jelölés nem a szerver felé menne; ha a jelölt sornál a
    csomagba nem kerülésről nem szólna a felirat, vagy a jelöletlennél szólna.
  */
  it("a Megvan row has the paper-original box, unmarked and marked, and says what the mark does", () => {
    const props = { ...base(), onPaperOriginal: vi.fn() };
    const { unmount } = render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "FOUND",
          document: { number: "INV-2026-08177", source: "MAILBOX" },
          matchedBy: "RULE",
          paperOriginal: false,
        })}
      />,
    );
    const box = screen.getByRole("checkbox", {
      name: "Az eredeti papíron megvan",
    });
    expect(box).not.toBeChecked();
    expect(screen.queryByText(/nem kerül a könyvelői csomagba/)).toBeNull();
    fireEvent.click(box);
    expect(props.onPaperOriginal).toHaveBeenCalledWith(true);
    unmount();
    render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "FOUND",
          document: { number: "INV-2026-08177", source: "MAILBOX" },
          matchedBy: "RULE",
          paperOriginal: true,
          paperOriginalMarkedHere: true,
        })}
      />,
    );
    expect(
      screen.getByRole("checkbox", { name: "Az eredeti papíron megvan" }),
    ).toBeChecked();
    expect(
      screen.getByText("A számla PDF-je nem kerül a könyvelői csomagba."),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Az eredeti papíron megvan" }),
    );
    expect(props.onPaperOriginal).toHaveBeenLastCalledWith(false);
  });

  /*
    A SZÁMLÁN ÁLLÓ JELÖLÉS A TERHELÉSEN CSAK LÁTSZIK (barracuda, #2008). MI
    PIROSÍT: ha az örökölt jelölésnél kivehető négyzet állna (a négyzet
    visszaugrana, mert a terhelés jelölése amúgy is üres); ha a szöveg nem
    mondaná meg, hol vonható vissza; ha a saját jelölés négyzete nem működne
    tovább; ha az örökölt jelölés a csomagba nem kerülésről nem szólna.
  */
  it("a mark that stands on the invoice shows as text with where to take it back, and offers no box", () => {
    const props = { ...base(), onPaperOriginal: vi.fn() };
    render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "FOUND",
          document: { number: "KS26/12407", source: "SZAMLAZZ" },
          matchedBy: "RULE",
          paperOriginal: true,
          paperOriginalMarkedHere: false,
        })}
      />,
    );
    expect(
      screen.queryByRole("checkbox", { name: "Az eredeti papíron megvan" }),
    ).toBeNull();
    expect(screen.getByTestId("paper-on-invoice")).toHaveTextContent(
      /a jelölés a számlán áll.*Bejövő számlák oldalon vonható vissza/,
    );
    expect(
      screen.getByText("A számla PDF-je nem kerül a könyvelői csomagba."),
    ).toBeTruthy();
    expect(props.onPaperOriginal).not.toHaveBeenCalled();
  });

  it("a mark on the debit itself keeps its box and works, even when the invoice is marked too", () => {
    const props = { ...base(), onPaperOriginal: vi.fn() };
    render(
      <MissingInvoicesDrawer
        {...props}
        row={charge({
          state: "FOUND",
          document: { number: "KS26/12407", source: "SZAMLAZZ" },
          matchedBy: "RULE",
          paperOriginal: true,
          paperOriginalMarkedHere: true,
        })}
      />,
    );
    const box = screen.getByRole("checkbox", {
      name: "Az eredeti papíron megvan",
    });
    expect(box).toBeChecked();
    expect(screen.queryByTestId("paper-on-invoice")).toBeNull();
    fireEvent.click(box);
    expect(props.onPaperOriginal).toHaveBeenCalledWith(false);
  });

  it("several invoices in one payment: all numbers, the missing ones BY NAME, and the difference", () => {
    // Fluidra, 2026-09-25 (acrobot 25610): a kozlemeny ot szamlat nevez meg
    render(
      <MissingInvoicesDrawer
        {...base()}
        row={charge({
          state: "ORIGINAL_MISSING",
          document: { number: "KS26/08132", source: "NAV" },
          matchedBy: "RULE",
          documentNumbers: [
            "KS26/08132",
            "KS26/08382",
            "KS26/08450",
            "KS26/08541",
            "KS26/08638",
          ],
          missingNumbers: ["KS26/08132", "KS26/08382"],
          amountDifference: { amount: "-76096", currency: "HUF" },
        })}
      />,
    );
    expect(
      screen.getByText(
        /Mind a 5 számla: KS26\/08132, KS26\/08382, KS26\/08450/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Hiányzik: KS26/08132, KS26/08382")).toBeTruthy();
    expect(screen.getByText(/Összeg-eltérés a számlákhoz képest/)).toBeTruthy();
  });

  it("a cancelled purchase: the expected refund, the missed one, and the one that came (acrobot 25933)", () => {
    const tesla = (overrides: Partial<ChargeRow>) =>
      charge({
        partner: "Tesla Inc",
        amount: "85000",
        original: null,
        document: { number: "CR4042A0000012507", source: "SZAMLAZZ" },
        matchedBy: "RULE",
        documentNumbers: ["CR4042A0000012507"],
        ...overrides,
      });
    const refund = {
      amount: "85000",
      currency: "HUF",
      creditNoteNumber: "CR4042A0000012507",
      due: "2026-10-25",
      receivedOn: null,
    };
    const { unmount } = render(
      <MissingInvoicesDrawer
        {...base()}
        row={tesla({ state: "REFUND_EXPECTED", refund })}
      />,
    );
    expect(screen.getByText("Sztornózva: CR4042A0000012507")).toBeTruthy();
    expect(screen.getByText(/Várt visszatérítés:/).textContent).toMatch(
      /\+85\s000\sFt.*határidő/,
    );
    unmount();
    const missed = render(
      <MissingInvoicesDrawer
        {...base()}
        row={tesla({ state: "REFUND_MISSING", refund })}
      />,
    );
    expect(screen.getByText(/A visszatérítés elmaradt/)).toBeTruthy();
    expect(screen.queryByText(/Várt visszatérítés/)).toBeNull();
    missed.unmount();
    render(
      <MissingInvoicesDrawer
        {...base()}
        row={tesla({
          state: "NO_INVOICE_NEEDED",
          refund: { ...refund, receivedOn: "2026-10-03" },
        })}
      />,
    );
    expect(screen.getByText(/A visszatérítés megjött/)).toBeTruthy();
    expect(screen.queryByText(/elmaradt/)).toBeNull();
  });

  it("one invoice and nothing missing: no list, no missing line, no difference", () => {
    render(
      <MissingInvoicesDrawer
        {...base()}
        row={charge({
          state: "FOUND",
          document: { number: "INV-2026-08177", source: "MAILBOX" },
          matchedBy: "RULE",
          documentNumbers: ["INV-2026-08177"],
        })}
      />,
    );
    expect(screen.queryByText(/Mind a/)).toBeNull();
    expect(screen.queryByText(/Hiányzik:/)).toBeNull();
    expect(screen.queryByText(/Összeg-eltérés/)).toBeNull();
  });

  it("a candidate without a gross shows a dash, and one with only NAV data says so", () => {
    render(
      <MissingInvoicesDrawer
        {...base()}
        extras={extras({
          candidates: [
            {
              documentId: "nav-1",
              number: "NAV-2026-7",
              date: "2026-08-01",
              gross: null,
              currency: "HUF",
              source: "NAV",
              payee: "COMPANY",
              hasOriginal: false,
            },
          ],
        })}
      />,
    );
    const candidate = screen.getByText("NAV-2026-7").closest("li")!;
    expect(within(candidate).getByText("—")).toBeInTheDocument();
    expect(within(candidate).queryByText(/0 Ft/)).toBeNull();
    expect(
      within(candidate).getByText("Csak NAV-adat, eredeti nincs a rendszerben"),
    ).toBeInTheDocument();
  });

  /*
    AZ ÖSSZEG SZERINTI JELÖLT FELIRATA (#2436 barracuda-megjegyzés). MI PIROSÍT: ha a név nélküli, csak
    összeg szerinti jelölt ugyanúgy látszik, mint a név szerinti (a választó azt hiheti, a kiállító is
    egyezik); ha a név szerinti jelölt is megkapja a feliratot.
  */
  it("an amount-only candidate says so; a name-matched one does not", () => {
    render(
      <MissingInvoicesDrawer
        {...base()}
        extras={extras({
          candidates: [
            {
              documentId: "amt-1",
              number: "ARBA26000028402",
              date: "2026-10-22",
              gross: "24990",
              currency: "HUF",
              source: "MAILBOX",
              payee: "COMPANY",
              hasOriginal: true,
              amountOnly: true,
            },
            {
              documentId: "name-1",
              number: "KS26/12407",
              date: "2026-10-22",
              gross: "56420",
              currency: "HUF",
              source: "MAILBOX",
              payee: "COMPANY",
              hasOriginal: true,
            },
          ],
        })}
      />,
    );
    const label = /Csak az összeg egyezik, a kiállító neve nem/;
    expect(
      within(screen.getByText("ARBA26000028402").closest("li")!).getByText(
        label,
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByText("KS26/12407").closest("li")!).queryByText(label),
    ).toBeNull();
  });

  it("without an upload handler there is no upload section", () => {
    render(<MissingInvoicesDrawer {...base()} onUpload={undefined} />);
    expect(screen.queryByLabelText("Számla PDF")).toBeNull();
    expect(screen.queryByText("Számla feltöltése")).toBeNull();
  });

  it("the Drive link only with a real address", () => {
    const { unmount } = render(<MissingInvoicesDrawer {...base()} />);
    expect(
      screen.queryByRole("link", { name: /Drive mappa megnyitása/ }),
    ).toBeNull();
    unmount();
    render(
      <MissingInvoicesDrawer
        {...base()}
        extras={extras({
          driveFolderUrl: "https://drive.google.com/drive/folders/abc",
        })}
      />,
    );
    expect(
      screen.getByRole("link", { name: /Drive mappa megnyitása/ }),
    ).toHaveAttribute("href", "https://drive.google.com/drive/folders/abc");
  });

  it("only a PDF is uploaded, as an invoice or a premium notice", () => {
    const props = base();
    render(<MissingInvoicesDrawer {...props} />);
    const input = screen.getByLabelText("Számla PDF");
    fireEvent.change(input, {
      target: { files: [new File(["x"], "szamla.png", { type: "image/png" })] },
    });
    expect(props.onUpload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Csak PDF");
    const pdf = new File(["%PDF"], "szamla.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [pdf] } });
    expect(props.onUpload).toHaveBeenLastCalledWith(pdf, "INVOICE");
    fireEvent.click(screen.getByRole("radio", { name: "Díjértesítő" }));
    fireEvent.change(input, { target: { files: [pdf] } });
    expect(props.onUpload).toHaveBeenLastCalledWith(pdf, "PREMIUM_NOTICE");
  });

  it("a viewer reads it, but cannot pair, move, upload or save", () => {
    render(<MissingInvoicesDrawer {...base()} canManage={false} />);
    expect(screen.queryByRole("button", { name: "Párosítás" })).toBeNull();
    expect(screen.queryByLabelText("Számla PDF")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mentés" })).toBeNull();
    expect(screen.getByLabelText("Kategória")).toBeDisabled();
    expect(screen.getByLabelText("Megjegyzés")).toHaveAttribute("readonly");
  });
});
