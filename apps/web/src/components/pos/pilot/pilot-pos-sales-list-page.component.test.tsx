import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  PosSaleListItem,
  PosSaleListResponse,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotPosSalesListPage } from "./pilot-pos-sales-list-page";

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
const api = vi.hoisted(() => ({ listSales: vi.fn() }));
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

const sale = (over: Partial<PosSaleListItem> = {}): PosSaleListItem => ({
  id: "s1",
  orderNumber: "POS-0001",
  status: "COMPLETED",
  paymentMethod: "CARD",
  customerName: null,
  soldByName: "Eladó",
  totalGross: "12500.00",
  returnedGross: null,
  returnedPoints: 0,
  lineCount: 2,
  createdAt: "2026-12-15T10:20:00.000Z",
  ...over,
});

const answer = (
  items: PosSaleListItem[],
  pagination = {
    page: 1,
    pageSize: 25,
    totalItems: items.length,
    totalPages: 1,
  },
): PosSaleListResponse => ({ items, pagination });

beforeEach(() => {
  auth.session = ownerSession;
  api.listSales.mockReset();
  navigation.push.mockReset();
});

/*
  A POS ELADASLISTA (Balazs, 2026-12-16). MI PIROSIT: ha a lista nem a BUDAPESTI napok hataraval kerdez (a zaro nap eladasai kiesnek, vagy a napok
  elcsusznak az Osszesitohoz kepest); ha a sor nem az eladas lapjara visz; ha a fizetesi mod, a vevo vagy az idopont nem latszik; ha a lapozas nem a
  kovetkezo oldalt kerdezi; ha egy datumvaltas nem az elso oldalra ugrik; ha a jog nelkuli felhasznalo listat lat; ha egy ures idoszak ures lapot mutat
  magyarazat nelkul; ha az Osszesito atadott napja nem erkezik meg.
*/
describe("PilotPosSalesListPage", () => {
  it("marks the sale something came back from, next to its unchanged total; the others carry no mark", async () => {
    api.listSales.mockResolvedValue(
      answer([
        sale({ returnedGross: "4500" }),
        sale({ id: "s2", orderNumber: "POS-0002" }),
        sale({ id: "s3", returnedGross: "0", returnedPoints: 900 }),
        sale({ id: "s4", returnedGross: "667", returnedPoints: 333 }),
      ]),
    );
    render(
      <PilotPosSalesListPage initialFrom="2026-12-14" initialTo="2026-12-15" />,
    );
    await screen.findByText("POS-0002");
    const rows = screen.getByTestId("pos-sales-list").querySelectorAll("a");
    expect(rows[0]!).toHaveTextContent("Visszavétel: 4500 Ft");
    expect(rows[0]!).toHaveTextContent("12 500 Ft");
    expect(rows[1]!).not.toHaveTextContent("Visszavétel");
    // a return wholly in points names the points, not "0 Ft"
    expect(rows[2]!).toHaveTextContent("Visszavétel: 900 pont");
    expect(rows[3]!).toHaveTextContent("Visszavétel: 667 Ft és 333 pont");
  });

  it("lists the sales of the range with the Budapest day bounds, time, method, customer and total, each row linking to its sale", async () => {
    api.listSales.mockResolvedValue(
      answer([
        sale(),
        sale({
          id: "s2",
          orderNumber: "POS-0002",
          paymentMethod: "CASH_DESK",
          customerName: "Kiss Anna",
          totalGross: "3000.00",
          lineCount: 1,
        }),
      ]),
    );
    render(
      <PilotPosSalesListPage initialFrom="2026-12-14" initialTo="2026-12-15" />,
    );
    expect(await screen.findByText("POS-0001")).toBeInTheDocument();
    // a 12-14 00:00 és a 12-16 00:00 (budapesti, téli idő): a záró nap egésze benne van
    expect(api.listSales).toHaveBeenCalledWith("token-owner", {
      page: 1,
      pageSize: 25,
      createdFrom: "2026-12-13T23:00:00.000Z",
      createdTo: "2026-12-15T23:00:00.000Z",
    });
    const rows = screen.getByTestId("pos-sales-list").querySelectorAll("a");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute("href")).toBe("/pos/s1");
    expect(rows[1]!.getAttribute("href")).toBe("/pos/s2");
    expect(rows[0]!.textContent).toContain("2026. 12. 15. 11:20");
    expect(rows[0]!.textContent).toContain("Kártya");
    expect(rows[0]!.textContent).toContain("2 tétel");
    expect(rows[1]!.textContent).toContain("Kassza");
    expect(rows[1]!.textContent).toContain("Kiss Anna");
    expect(screen.getByText("2 eladás")).toBeInTheDocument();
  });

  it("pages forward and back, and a date change goes back to the first page", async () => {
    const user = userEvent.setup();
    api.listSales.mockImplementation(async (_t: string, q: { page: number }) =>
      answer([sale({ id: `p${q.page}`, orderNumber: `POS-P${q.page}` })], {
        page: q.page,
        pageSize: 25,
        totalItems: 60,
        totalPages: 3,
      }),
    );
    render(
      <PilotPosSalesListPage initialFrom="2026-12-14" initialTo="2026-12-15" />,
    );
    expect(await screen.findByText("POS-P1")).toBeInTheDocument();
    expect(screen.getByText("1. oldal / 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Előző" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Következő" }));
    expect(await screen.findByText("POS-P2")).toBeInTheDocument();
    expect(api.listSales.mock.calls.at(-1)![1].page).toBe(2);
    await user.click(screen.getByRole("button", { name: "Következő" }));
    expect(await screen.findByText("POS-P3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Következő" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Előző" }));
    expect(await screen.findByText("POS-P2")).toBeInTheDocument();
    // a preset (a tartomány változik) az első oldalra ugrik
    await user.click(screen.getByRole("button", { name: "Utolsó 7 nap" }));
    await waitFor(() =>
      expect(api.listSales.mock.calls.at(-1)![1].page).toBe(1),
    );
  });

  it("says so when the period has no sale", async () => {
    api.listSales.mockResolvedValue(answer([]));
    render(
      <PilotPosSalesListPage initialFrom="2026-12-14" initialTo="2026-12-14" />,
    );
    expect(
      await screen.findByText("Ebben az időszakban nem történt eladás."),
    ).toBeInTheDocument();
  });

  it("shows the error, not an empty list, when the load fails", async () => {
    api.listSales.mockRejectedValue(new Error("Átmeneti hiba"));
    render(
      <PilotPosSalesListPage initialFrom="2026-12-14" initialTo="2026-12-14" />,
    );
    expect(await screen.findByText("Átmeneti hiba")).toBeInTheDocument();
    expect(
      screen.queryByText("Ebben az időszakban nem történt eladás."),
    ).not.toBeInTheDocument();
  });

  it("takes today for a range that is not calendar days, or whose end is before its start", async () => {
    api.listSales.mockResolvedValue(answer([]));
    render(
      <PilotPosSalesListPage initialFrom="holnap" initialTo="2026-02-30" />,
    );
    await waitFor(() => expect(api.listSales).toHaveBeenCalled());
    const q = api.listSales.mock.calls[0]![1];
    // egy nap: a határok 24 (vagy az átállás napján 23/25) órára vannak egymástól
    const hours =
      (Date.parse(q.createdTo) - Date.parse(q.createdFrom)) / 3_600_000;
    expect([23, 24, 25]).toContain(hours);
  });

  it("says so, without asking the server, when the start day is after the end day", async () => {
    api.listSales.mockResolvedValue(answer([sale()]));
    render(
      <PilotPosSalesListPage initialFrom="2026-12-14" initialTo="2026-12-15" />,
    );
    expect(await screen.findByText("POS-0001")).toBeInTheDocument();
    const calls = api.listSales.mock.calls.length;
    // a nap-mező a tartományon kívüli, teljes napot is kiadja (a hívó írja rá az üzenetét): a KEZDŐ mező az első szöveges
    fireEvent.change(screen.getAllByPlaceholderText("ÉÉÉÉ. HH. NN.")[0]!, {
      target: { value: "2026. 12. 20." },
    });
    expect(
      await screen.findByText("A kezdő nap a záró nap után van"),
    ).toBeInTheDocument();
    // sem a régi lista, sem új lekérdezés
    expect(screen.queryByText("POS-0001")).not.toBeInTheDocument();
    expect(api.listSales.mock.calls.length).toBe(calls);
  });

  it("shows no list without the orders.view permission", () => {
    auth.session = {
      ...ownerSession,
      user: { ...ownerSession.user, role: "VIEWER", permissions: [] },
    };
    render(<PilotPosSalesListPage />);
    expect(api.listSales).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nincs hozzáférésed az eladásokhoz"),
    ).toBeInTheDocument();
  });
});
