import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PosSaleDetail, PosSaleLoyaltyReversals } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotPosSaleLoyaltyReversal } from "./pilot-pos-sale-loyalty-reversal";

/*
  THE POINT REVERSAL CARD (d21d0594). WHAT TURNS RED: the card shown without an accrued point; the form shown to someone without
  orders.manage; the request sent without the chosen lines or with more than is left; a retry after a lost answer sent with a NEW
  key (the server would take it as a second reversal), or the next reversal sent with the OLD one; the "only the points" sentence
  missing.
*/

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({
  saleLoyaltyReversals: vi.fn(),
  reverseSaleLoyalty: vi.fn(),
}));
vi.mock("@/lib/api/pos", () => ({ posApi: api }));

const sale = {
  id: "sale-1",
  orderNumber: "POS-0001",
  lines: [
    { id: "l1", productName: "ReefMat 500", unit: "db" },
    { id: "l2", productName: "Só 20 kg", unit: "db" },
  ],
} as unknown as PosSaleDetail;

const summary = (
  over: Partial<PosSaleLoyaltyReversals> = {},
): PosSaleLoyaltyReversals => ({
  mode: "LOCAL",
  accruedPoints: 300,
  dryRun: false,
  reversedPoints: 0,
  lines: [
    { lineId: "l1", quantity: "2", reversedQuantity: "1" },
    { lineId: "l2", quantity: "1", reversedQuantity: "0" },
  ],
  reversals: [],
  ...over,
});

const mount = (canManage = true) =>
  render(
    createElement(PilotPosSaleLoyaltyReversal, {
      sale,
      token: "t",
      canManage,
    }),
  );

beforeEach(() => {
  api.saleLoyaltyReversals.mockReset();
  api.reverseSaleLoyalty.mockReset();
});

describe("PilotPosSaleLoyaltyReversal", () => {
  it("stays away when the sale has no accrued point", async () => {
    api.saleLoyaltyReversals.mockResolvedValue(summary({ mode: null }));
    const { container } = mount();
    await waitFor(() => expect(api.saleLoyaltyReversals).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("says it takes only the points, and shows no form without orders.manage", async () => {
    api.saleLoyaltyReversals.mockResolvedValue(
      summary({
        reversedPoints: 90,
        reversals: [
          {
            id: "r1",
            mode: "LOCAL",
            state: "SKIPPED",
            points: 90,
            reason: "INSUFFICIENT_BALANCE",
            lines: [{ lineId: "l1", quantity: "1" }],
            createdAt: "2026-12-02T10:00:00.000Z",
          },
        ],
      }),
    );
    mount(false);
    expect(
      await screen.findByText(/A pénz, a készlet és a bizonylat nem változik/),
    ).toBeInTheDocument();
    expect(screen.getByText(/300 pont jóváírva · 90/)).toBeInTheDocument();
    expect(screen.getByText(/kevesebb, mint a levonandó/)).toBeInTheDocument();
    expect(
      screen.queryByRole("form", { name: "Pont visszavonása" }),
    ).toBeNull();
  });

  it("fills what is left, sends it with one key, keeps the key for a retry after a lost answer, and a new one after success", async () => {
    api.saleLoyaltyReversals.mockResolvedValue(summary());
    api.reverseSaleLoyalty
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ id: "r1" })
      .mockResolvedValueOnce({ id: "r2" });
    mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Minden tétel" }),
    );
    const submit = screen.getByRole("button", { name: "Pont visszavonása" });

    fireEvent.click(submit);
    await screen.findByText("Failed to fetch");
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.saleLoyaltyReversals).toHaveBeenCalledTimes(2),
    );

    const [first, second] = api.reverseSaleLoyalty.mock.calls;
    expect(first![2]).toEqual({
      key: expect.stringMatching(/^storno-/),
      lines: [
        { lineId: "l1", quantity: 1 },
        { lineId: "l2", quantity: 1 },
      ],
    });
    expect(second![2].key).toBe(first![2].key);

    fireEvent.change(screen.getByLabelText("Visszavont darab: Só 20 kg"), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Pont visszavonása" }));
    await waitFor(() =>
      expect(api.reverseSaleLoyalty).toHaveBeenCalledTimes(3),
    );
    expect(api.reverseSaleLoyalty.mock.calls[2]![2].key).not.toBe(
      first![2].key,
    );
  });

  it("does not send more than is left", async () => {
    api.saleLoyaltyReversals.mockResolvedValue(summary());
    mount();
    fireEvent.change(
      await screen.findByLabelText("Visszavont darab: ReefMat 500"),
      {
        target: { value: "2" },
      },
    );
    expect(screen.getByText(/több van megadva/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Pont visszavonása" }),
    ).toBeDisabled();
  });

  it("tells a dry run apart", async () => {
    api.saleLoyaltyReversals.mockResolvedValue(
      summary({ mode: "UNAS", dryRun: true }),
    );
    mount();
    expect(await screen.findByText("Próbafuttatás")).toBeInTheDocument();
    expect(screen.getByText(/UNAS-egyenlegről/)).toBeInTheDocument();
  });
});
