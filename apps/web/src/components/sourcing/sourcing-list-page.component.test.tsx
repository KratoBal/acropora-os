import { render, screen, waitFor, within } from "@testing-library/react";
import type { Session, SourcingTurnCounts } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { urlNavigation } from "@/test/url-navigation";

import { sourcingItem, sourcingSummary } from "./sourcing-fixtures.testing";
import { SourcingListPage } from "./sourcing-list-page";

/*
  VEVŐI MEGKERESÉSEK, THE LIST (beszerzes-s2; Picasso's plan). WHAT TURNS THIS RED: "Rám vár" not the default, or not
  reading the late and still ones first and then the rest; a count taken from the rows instead of the server; a failed
  load that looks like an empty list (the counts must say "?", the page must say it failed, and no "Nincs teendőd");
  the empty "Rám vár" without its sentence; a late row without its red line.
*/

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);
const api = vi.hoisted(() => ({ list: vi.fn(), turnCounts: vi.fn() }));
vi.mock("@/lib/api/sourcing-requests", () => ({ sourcingRequestsApi: api }));

const session: Session = {
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "luca",
    email: "luca@acropora.local",
    displayName: "Luca",
    nickname: null,
    role: "SALES",
    customerId: null,
    supplierId: null,
  },
};
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session }),
}));

// larger than the rows on purpose: a count from the page would say 2
const counts: SourcingTurnCounts = {
  MINE: 7,
  CUSTOMER: 4,
  IN_TRANSIT: 2,
  CLOSED: 9,
  ALL: 22,
  ATTENTION: 1,
};

const late = sourcingSummary({
  id: "late",
  contactName: "Kitalált Késő",
  attention: true,
  items: [
    sourcingItem({
      status: "ORDERED",
      expectedArrivalOn: "2026-12-01",
      overdue: true,
    }),
  ],
});
const fresh = sourcingSummary({ id: "fresh", contactName: "Kitalált Friss" });

beforeEach(() => {
  api.list.mockReset();
  api.turnCounts.mockReset();
  api.turnCounts.mockResolvedValue(counts);
  api.list.mockImplementation(
    async (_token: string, query: { attention?: boolean }) => ({
      items: query.attention ? [late] : [fresh],
      nextCursor: null,
    }),
  );
});

describe("the sourcing list", () => {
  it("opens on Rám vár: the late ones first, then the rest, and the server's counts", async () => {
    urlNavigation.reset("/beszerzes/vevoi-megkeresesek");
    render(<SourcingListPage />);
    await screen.findByText("Kitalált Friss");
    expect(api.list.mock.calls.map((call) => call[1])).toEqual([
      {
        turn: "MINE",
        attention: true,
        channel: undefined,
        q: undefined,
        cursor: undefined,
      },
      {
        turn: "MINE",
        attention: false,
        channel: undefined,
        q: undefined,
        cursor: undefined,
      },
    ]);
    const rows = screen.getAllByTestId("sourcing-request-row");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Kitalált Késő"),
      expect.stringContaining("Kitalált Friss"),
    ]);
    // the desktop cell and the phone card's line both say it (one of them hidden by the breakpoint)
    expect(within(rows[0]!).getAllByText(/napja késik/).length).toBe(2);
    // the phone card (Picasso on #3497): the next step with the channel, and the late line with what to do, in the first cell
    const card = rows[0]!.querySelector("td")!;
    expect(card.textContent).toContain("Megérkezésre vár · E-mail");
    expect(card.textContent).toContain("napja késik: kérdezz rá a szállítónál");
    expect(screen.getByRole("tab", { name: /Rám vár/ }).textContent).toContain(
      "7",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "1 megkeresés áll vagy késik",
    );
  });

  it("a failed load is not an empty list", async () => {
    api.list.mockRejectedValue(new Error("A szerver nem válaszolt."));
    api.turnCounts.mockRejectedValue(new Error("A szerver nem válaszolt."));
    urlNavigation.reset("/beszerzes/vevoi-megkeresesek");
    render(<SourcingListPage />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("A megkeresések nem töltődtek be.");
    expect(alert.textContent).toContain(
      "Ez nem azt jelenti, hogy nincs teendőd.",
    );
    expect(screen.getByRole("tab", { name: /Rám vár/ }).textContent).toContain(
      "?",
    );
    expect(screen.queryByText("Nincs teendőd.")).toBe(null);
  });

  it("an empty Rám vár says there is nothing to do, and how to add one", async () => {
    api.list.mockResolvedValue({ items: [], nextCursor: null });
    api.turnCounts.mockResolvedValue({ ...counts, MINE: 0, ATTENTION: 0 });
    urlNavigation.reset("/beszerzes/vevoi-megkeresesek");
    render(<SourcingListPage />);
    await screen.findByText("Nincs teendőd.");
    expect(
      screen.getByText(/Új megkeresést a \+ gombbal veszel fel/),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("status")).toBe(null));
  });

  it("another tab reads that turn only", async () => {
    urlNavigation.reset("/beszerzes/vevoi-megkeresesek", "turn=CUSTOMER");
    render(<SourcingListPage />);
    await screen.findByText("Kitalált Friss");
    expect(api.list.mock.calls.map((call) => call[1])).toEqual([
      { turn: "CUSTOMER", channel: undefined, q: undefined, cursor: undefined },
    ]);
  });
});
