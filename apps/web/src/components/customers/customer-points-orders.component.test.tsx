import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { CustomerOrderListItem } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CustomerOrdersPanel,
  customerOrderState,
} from "./customer-orders-panel";
import { CustomerPointsPanel } from "./customer-points-panel";

/*
  THE CUSTOMER'S POINTS AND ORDERS (card 5cb844bf; acrobot 65361). WHAT TURNS RED: the saved balance shown without the time it was
  read, or a missing one shown as 0; the page asking the UNAS on load (only the button does); the button shown without
  customers.manage; a refreshed balance not shown, or a failed refresh hiding the reason; an order number that is not a link to
  its channel's page, or a link where the channel has no page; more orders than shown, said nowhere; a fractional balance (the UNAS
  keeps them, acrobot 65561) shown with its fraction or rounded up instead of down.
*/

const api = vi.hoisted(() => ({
  refreshUnasPoints: vi.fn(),
  orders: vi.fn(),
}));
vi.mock("@/lib/api/customers", () => ({ customersApi: api }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("CustomerPointsPanel", () => {
  it("shows the saved balance and when it was read, without asking the UNAS; no balance is not 0", () => {
    render(
      <CustomerPointsPanel
        token="t"
        customerId="c1"
        initial={{ balance: 12345, readAt: "2026-12-03T08:00:00.000Z" }}
        canRefresh={false}
      />,
    );
    expect(screen.getByText("12 345 pont")).toBeInTheDocument();
    expect(
      screen.getByText(/A UNAS-ból olvasva: 2026\. dec\. 3\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Frissítés" })).toBeNull();
    expect(api.refreshUnasPoints).not.toHaveBeenCalled();
    cleanup();
    render(
      <CustomerPointsPanel
        token="t"
        customerId="c1"
        initial={null}
        canRefresh={false}
      />,
    );
    expect(
      screen.getByText("Még nem olvastuk a UNAS-ból."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/0 pont/)).toBeNull();
  });

  it("shows a fractional balance rounded DOWN, as a whole number: 1574.7 is 1 574, not 1 575 (acrobot 65561)", () => {
    render(
      <CustomerPointsPanel
        token="t"
        customerId="c1"
        initial={{ balance: 1574.7, readAt: "2026-12-03T08:00:00.000Z" }}
        canRefresh={false}
      />,
    );
    expect(screen.getByText("1574 pont")).toBeInTheDocument();
    expect(screen.queryByText(/1575|1574[,.]7/)).toBeNull();
  });

  it("refreshes one customer on the button, and a failure says why", async () => {
    api.refreshUnasPoints
      .mockResolvedValueOnce({
        balance: 350,
        readAt: "2026-12-03T09:00:00.000Z",
      })
      .mockRejectedValueOnce(
        new Error("A UNAS most nem válaszol, próbáld újra később."),
      );
    render(
      <CustomerPointsPanel
        token="t"
        customerId="c1"
        initial={null}
        canRefresh
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Frissítés" }));
    expect(await screen.findByText("350 pont")).toBeInTheDocument();
    expect(api.refreshUnasPoints).toHaveBeenCalledWith("t", "c1");
    fireEvent.click(screen.getByRole("button", { name: "Frissítés" }));
    expect(
      await screen.findByText(/A UNAS most nem válaszol/),
    ).toBeInTheDocument();
    expect(screen.getByText("350 pont")).toBeInTheDocument();
  });
});

const order = (
  over: Partial<CustomerOrderListItem>,
): CustomerOrderListItem => ({
  id: "so_1",
  orderNumber: "AC-1001",
  channel: "UNAS",
  status: "COMPLETED",
  businessStatus: "CLOSED",
  totalGross: "12500",
  returnedGross: null,
  returnedPoints: 0,
  currency: "HUF",
  orderedAt: "2026-11-20T10:00:00.000Z",
  href: "/webshop/so_1",
  ...over,
});

describe("CustomerOrdersPanel", () => {
  it("says what was given back for a till sale", () => {
    const till = order({ channel: "POS" });
    expect(customerOrderState(till)).toBe("Eladva");
    expect(customerOrderState({ ...till, returnedGross: "4500" })).toBe(
      "Eladva, visszavétel: 4500 Ft",
    );
    expect(
      customerOrderState({ ...till, returnedGross: "0", returnedPoints: 900 }),
    ).toBe("Eladva, visszavétel: 900 pont");
  });

  it("lists the orders, newest first as served, each number a link to its own page; a channel without a page has none", async () => {
    api.orders.mockResolvedValue({
      total: 3,
      items: [
        order({}),
        order({
          id: "so_2",
          orderNumber: "POS-7",
          channel: "POS",
          businessStatus: "PENDING_FULFILLMENT",
          href: "/pos/so_2",
        }),
        order({
          id: "so_3",
          orderNumber: "M-1",
          channel: "MANUAL",
          status: "CONFIRMED",
          href: null,
        }),
      ],
    });
    render(<CustomerOrdersPanel token="t" customerId="c1" />);
    expect(
      await screen.findByRole("link", { name: "AC-1001" }),
    ).toHaveAttribute("href", "/webshop/so_1");
    expect(screen.getByRole("link", { name: "POS-7" })).toHaveAttribute(
      "href",
      "/pos/so_2",
    );
    expect(screen.queryByRole("link", { name: "M-1" })).toBeNull();
    expect(screen.getByText("M-1")).toBeInTheDocument();
    expect(screen.getByText("Lezárva")).toBeInTheDocument();
    expect(screen.getByText("Eladva")).toBeInTheDocument();
    expect(screen.queryByText(/Összesen/)).toBeNull();
  });

  it("says when there are more orders than shown, and when there are none", async () => {
    api.orders.mockResolvedValueOnce({ total: 250, items: [order({})] });
    render(<CustomerOrdersPanel token="t" customerId="c1" />);
    expect(
      await screen.findByText(/Összesen 250 rendelés; a legújabb 1 látszik/),
    ).toBeInTheDocument();
    cleanup();
    api.orders.mockResolvedValueOnce({ total: 0, items: [] });
    render(<CustomerOrdersPanel token="t" customerId="c1" />);
    await waitFor(() =>
      expect(screen.getByText("Még nincs rendelése.")).toBeInTheDocument(),
    );
  });
});
