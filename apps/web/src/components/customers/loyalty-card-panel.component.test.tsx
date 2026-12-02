import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoyaltyCardPanel } from "./loyalty-card-panel";

const api = vi.hoisted(() => ({ requestLoyaltyCard: vi.fn() }));
vi.mock("@/lib/api/customers", () => ({ customersApi: api }));

/*
  WHAT TURNS THIS RED (card e295215d, slice 2): the card sent without the colleague stating that the customer asked; a
  customer without a saved address offered a send button; the request not going to this customer with the session's
  token; the result (address, customer number) or the server's refusal not shown.
*/
const RESULT = {
  requestId: "r1",
  requestedAt: "2026-12-02T16:00:00.000Z",
  sentAt: "2026-12-02T16:00:05.000Z",
  email: "anna@example.test",
  customerNumber: "VEVO-00042",
  medusaCustomerId: "cus_a",
  source: "created" as const,
};

describe("LoyaltyCardPanel", () => {
  // braces: a function RETURNED from beforeEach is run by vitest as the test's teardown, and `mockReset` returns the mock
  beforeEach(() => {
    api.requestLoyaltyCard.mockReset();
  });
  afterEach(cleanup);

  it("sends only after the colleague ticks that the customer asked, then shows where it went", async () => {
    api.requestLoyaltyCard.mockResolvedValue(RESULT);
    render(
      <LoyaltyCardPanel
        token="token-1"
        customerId="c1"
        savedEmail="anna@example.test"
      />,
    );
    const button = screen.getByRole("button", {
      name: "Kártya küldése: anna@example.test",
    });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(api.requestLoyaltyCard).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("A vevő kérte a törzskártyát"));
    expect(button).toHaveProperty("disabled", false);
    fireEvent.click(button);
    expect(await screen.findByText("A törzskártya elküldve")).toBeTruthy();
    expect(
      screen.getByText("Címzett: anna@example.test, vevőszám: VEVO-00042."),
    ).toBeTruthy();
    expect(api.requestLoyaltyCard).toHaveBeenCalledWith("token-1", "c1");
  });

  it("offers no button without a saved address", () => {
    render(<LoyaltyCardPanel token="t" customerId="c1" savedEmail="  " />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Nincs mentett e-mail-cím")).toBeTruthy();
  });

  it("shows the server's refusal", async () => {
    api.requestLoyaltyCard.mockRejectedValue(
      new Error("Ez a webshop-vevő már egy másik OS-vevőhöz tartozik."),
    );
    render(
      <LoyaltyCardPanel token="t" customerId="c1" savedEmail="a@b.test" />,
    );
    fireEvent.click(screen.getByLabelText("A vevő kérte a törzskártyát"));
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("A törzskártya nem ment ki")).toBeTruthy();
    expect(
      screen.getByText("Ez a webshop-vevő már egy másik OS-vevőhöz tartozik."),
    ).toBeTruthy();
  });
});
