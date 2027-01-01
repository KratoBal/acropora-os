import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PosPaymentSummaryResponse, Session } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotPosSummaryPage } from "./pilot-pos-summary-page";

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
const api = vi.hoisted(() => ({
  paymentSummary: vi.fn(),
  returnLoyaltyIssues: vi.fn(),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: auth.session,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));
vi.mock("@/lib/api/pos", () => ({ posApi: api }));

const ownerSession: Session = {
  id: "session-owner",
  token: "token-owner",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "owner",
    email: "owner@acropora.local",
    displayName: "Acropora Tulajdonos",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};

const zero = { count: 0, totalGross: "0.00" };
const returned = { byMethod: {}, total: zero };

function summary(from: string, to: string): PosPaymentSummaryResponse {
  return {
    from,
    to,
    methods: ["CARD", "CASH", "CASH_DESK"],
    days: [
      {
        date: to,
        byMethod: {
          CARD: { count: 2, totalGross: "30000.00" },
          CASH: zero,
          CASH_DESK: { count: 3, totalGross: "12500.00" },
        },
        total: { count: 5, totalGross: "42500.00" },
        returned,
      },
    ],
    totals: {
      byMethod: {
        CARD: { count: 2, totalGross: "30000.00" },
        CASH: zero,
        CASH_DESK: { count: 3, totalGross: "12500.00" },
      },
      total: { count: 5, totalGross: "42500.00" },
      returned,
    },
  };
}

const budapestToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

beforeEach(() => {
  auth.session = ownerSession;
  api.returnLoyaltyIssues.mockReset();
  api.returnLoyaltyIssues.mockResolvedValue([]);
  api.paymentSummary.mockReset();
  api.paymentSummary.mockImplementation(
    async (_token: string, query: { from: string; to: string }) =>
      summary(query.from, query.to),
  );
});

/*
  What turns this red: the default range not being today, the "Utolsó 7 nap"
  button asking for a different span, the Kassza column folded into another
  column or missing, or the table showing no total row.
*/
describe("PilotPosSummaryPage", () => {
  it("steps back to the till with the shared arrow link", async () => {
    render(createElement(PilotPosSummaryPage));
    const back = await screen.findByRole("link", { name: "Pénztár" });
    expect(back).toHaveAttribute("href", "/pos");
  });

  // WHAT TURNS IT RED: points we owe a customer are nowhere on the page, or an unreadable list looks like an empty one (3b24c63d)
  it("says which returns' points have not got back, with the way to the sale; and when it cannot tell", async () => {
    const quiet = render(createElement(PilotPosSummaryPage));
    await screen.findByRole("link", { name: "Pénztár" });
    await waitFor(() =>
      expect(api.returnLoyaltyIssues).toHaveBeenCalledWith("token-owner"),
    );
    expect(screen.queryByText(/nincs kész|nem ment vissza/)).toBeNull();
    quiet.unmount();

    const issue = {
      returnId: "r1",
      number: "VISSZ-1",
      saleId: "sale-1",
      orderNumber: "POS-0001",
      occurredAt: "2026-12-23T10:00:00.000Z",
      points: 333,
      state: "DIVERGED",
      reason: "GAVE_UP",
    };
    api.returnLoyaltyIssues.mockResolvedValue([
      issue,
      { ...issue, returnId: "r2", orderNumber: "POS-0002", state: "PENDING" },
    ]);
    const owed = render(createElement(PilotPosSummaryPage));
    expect(
      await screen.findByText("2 visszavétel pontjának visszaírása nincs kész"),
    ).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "POS-0001" });
    expect(link).toHaveAttribute("href", "/pos/sale-1");
    expect(link.closest("li")).toHaveTextContent("VISSZ-1, 333 pont, elakadt");
    expect(
      screen.getByRole("link", { name: "POS-0002" }).closest("li"),
    ).toHaveTextContent("több mint egy órája vár");
    owed.unmount();

    api.returnLoyaltyIssues.mockRejectedValue(new Error("Nincs kapcsolat."));
    render(createElement(PilotPosSummaryPage));
    expect(await screen.findByText(/^Nem tudni, van-e/)).toBeInTheDocument();
  });

  it("links to the sales list of the SAME range (the days travel in the address)", async () => {
    render(createElement(PilotPosSummaryPage));
    const today = budapestToday();
    const link = await screen.findByRole("link", {
      name: "Eladások listája ebben az időszakban",
    });
    expect(link).toHaveAttribute(
      "href",
      `/pos/eladasok?tol=${today}&ig=${today}`,
    );
  });

  it("opens on today and shows Kassza as its own column with the total row", async () => {
    render(createElement(PilotPosSummaryPage));

    const today = budapestToday();
    await waitFor(() =>
      expect(api.paymentSummary).toHaveBeenCalledWith("token-owner", {
        from: today,
        to: today,
      }),
    );
    const table = await screen.findByRole("table");
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent);
    expect(headers).toEqual([
      "Nap",
      "Kártya",
      "Pénztárgép",
      "Kassza",
      "Összesen",
      "Visszavétel",
    ]);
    const totalRow = within(table).getByRole("row", { name: /^Összesen/ });
    expect(totalRow).toHaveTextContent("12 500 Ft");
    expect(totalRow).toHaveTextContent("3 db");
    expect(totalRow).toHaveTextContent("42 500 Ft");
  });

  it("shows the money given back in its own column, by how it went back, and leaves the sales as they are", async () => {
    const back = {
      byMethod: {
        CASH: { count: 1, totalGross: "3000" },
        TRANSFER: { count: 1, totalGross: "1500" },
      },
      total: { count: 2, totalGross: "4500" },
    };
    api.paymentSummary.mockImplementation(
      async (_token: string, query: { from: string; to: string }) => {
        const base = summary(query.from, query.to);
        return {
          ...base,
          days: base.days.map((day) => ({ ...day, returned: back })),
          totals: { ...base.totals, returned: back },
        };
      },
    );
    render(createElement(PilotPosSummaryPage));
    const table = await screen.findByRole("table");
    for (const row of within(table).getAllByRole("row").slice(1)) {
      const cells = row.querySelectorAll("td, th");
      expect(cells[4]!).toHaveTextContent("42 500 Ft");
      expect(cells[5]!).toHaveTextContent("4500 Ft");
      // nothing was sold for a transfer, so the table has no such column
      expect(cells[5]!).toHaveTextContent("Utalás: 1500 Ft");
    }
  });

  /*
    A KERESZTTÁBLA TELEFONON GÖRGETHETŐ MARAD, A NAP OSZLOP A HELYÉN (UI-áttekintés, 2026-11-03). A
    happy-dom nem számol CSS-t: az állítás az osztályokra szól. MI PIROSÍT: ha a "Nap" oszlop (fejléc,
    napi sor, összesítő sor) elveszti a rögzítést, vagy ha a görgetés-jelzés eltűnik / asztalon is látszana.
  */
  it("keeps the Nap column in place while scrolling and says that the table scrolls", async () => {
    render(createElement(PilotPosSummaryPage));
    const table = await screen.findByRole("table");

    const dayHeader = within(table).getByRole("columnheader", { name: "Nap" });
    expect(dayHeader.className).toContain("sticky");
    const bodyRows = within(table)
      .getAllByRole("row")
      .filter((row) => !/^Összesen/.test(row.textContent ?? ""));
    const firstDayCell = bodyRows[1]!.querySelector("td")!;
    expect(firstDayCell.className).toContain("sticky");
    const totalLabel = within(table).getByRole("rowheader", {
      name: "Összesen",
    });
    expect(totalLabel.className).toContain("sticky");

    const hint = screen.getByText(/Görgess oldalra/);
    expect(hint.className).toContain("md:hidden");
  });

  it("the 7-day button asks for the last seven days ending today", async () => {
    const user = userEvent.setup();
    render(createElement(PilotPosSummaryPage));
    await screen.findByRole("table");

    await user.click(screen.getByRole("button", { name: "Utolsó 7 nap" }));

    const end = budapestToday();
    const start = new Date(Date.parse(`${end}T00:00:00Z`) - 6 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await waitFor(() =>
      expect(api.paymentSummary).toHaveBeenLastCalledWith("token-owner", {
        from: start,
        to: end,
      }),
    );
  });

  it("shows the API error instead of an empty table", async () => {
    api.paymentSummary.mockRejectedValue(
      new Error("Legfeljebb 93 nap kérdezhető le egyszerre."),
    );
    render(createElement(PilotPosSummaryPage));

    expect(
      await screen.findByText("Legfeljebb 93 nap kérdezhető le egyszerre."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("refuses without orders.view and makes no API call", () => {
    auth.session = null;
    render(createElement(PilotPosSummaryPage));

    expect(
      screen.getByText("Nincs hozzáférésed az összesítőhöz"),
    ).toBeInTheDocument();
    expect(api.paymentSummary).not.toHaveBeenCalled();
  });
});
