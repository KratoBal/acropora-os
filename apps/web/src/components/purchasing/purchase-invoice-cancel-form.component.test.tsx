import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PurchaseInvoiceDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { PurchaseInvoiceCancelForm } from "./purchase-invoice-cancel-form";

const api = vi.hoisted(() => ({ cancel: vi.fn() }));
vi.mock("@/lib/api/purchasing", () => ({ purchasingApi: api }));

const detail = {
  id: "pi-1",
  documentNumber: "BE-1",
  supplierInvoiceNumber: "SK-17",
  source: "HU_MANUAL",
  status: "POSTED",
  supplierId: "s",
  supplierName: "Beszállító",
  currency: "HUF",
  invoiceDate: "2026-10-08T00:00:00.000Z",
  isPaid: false,
  totalNet: "2000",
  createdAt: "2026-10-08T00:00:00.000Z",
  updatedAt: "2026-10-08T00:00:00.000Z",
  warehouseId: "w",
  lines: [],
} as PurchaseInvoiceDetail;

describe("A rögzített számla sztornója (acrobot 28092)", () => {
  beforeEach(() => {
    api.cancel.mockReset();
  });

  it("ok nélkül nem küldhető, az okot levágva küldi", async () => {
    const cancelled = { ...detail, status: "CANCELLED" as const };
    api.cancel.mockResolvedValue(cancelled);
    const onCancelled = vi.fn();
    render(
      <PurchaseInvoiceCancelForm
        token="t"
        detail={detail}
        onCancelled={onCancelled}
        onClose={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", { name: "Sztornózás" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("A sztornó oka"), {
      target: { value: "  Rossz szállítóra rögzítve  " },
    });
    fireEvent.click(button);
    await waitFor(() => expect(onCancelled).toHaveBeenCalledWith(cancelled));
    expect(api.cancel).toHaveBeenCalledWith("t", "pi-1", {
      reason: "Rossz szállítóra rögzítve",
    });
  });

  it("a szerver elutasítását kiírja, és nem zárja be az űrlapot", async () => {
    api.cancel.mockRejectedValue(
      new Error("Kifizetett számla nem sztornózható."),
    );
    const onCancelled = vi.fn();
    render(
      <PurchaseInvoiceCancelForm
        token="t"
        detail={detail}
        onCancelled={onCancelled}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("A sztornó oka"), {
      target: { value: "Fizetve" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sztornózás" }));
    expect(
      await screen.findByText("Kifizetett számla nem sztornózható."),
    ).toBeTruthy();
    expect(onCancelled).not.toHaveBeenCalled();
  });

  const SENTENCE =
    "A sztornó után a készlet nulla alá menne: Sea Veggies (TLF-SVG-30): készlete már kevesebb, mint amennyi ezzel a számlával érkezett (15), most 6, a sztornó után -9 lenne.";
  const needsYes = () =>
    new ApiError(SENTENCE, 409, "NEGATIVE_STOCK_CONFIRMATION_REQUIRED");

  it("negatív készletnél a szerver mondatát kiírja, és a megerősítéssel újraküldi ugyanazt az okot", async () => {
    const cancelled = { ...detail, status: "CANCELLED" as const };
    api.cancel
      .mockRejectedValueOnce(needsYes())
      .mockResolvedValueOnce(cancelled);
    const onCancelled = vi.fn();
    render(
      <PurchaseInvoiceCancelForm
        token="t"
        detail={detail}
        onCancelled={onCancelled}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("A sztornó oka"), {
      target: { value: "Fél számla" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sztornózás" }));
    // the sentence names the product and the numbers; nothing is closed, nothing is sent yet with the yes
    expect(await screen.findByText(SENTENCE)).toBeTruthy();
    expect(onCancelled).not.toHaveBeenCalled();
    expect(api.cancel).toHaveBeenLastCalledWith("t", "pi-1", {
      reason: "Fél számla",
    });
    // the plain button is replaced by the confirming one
    expect(screen.queryByRole("button", { name: "Sztornózás" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Sztornózás megerősítéssel" }),
    );
    await waitFor(() => expect(onCancelled).toHaveBeenCalledWith(cancelled));
    expect(api.cancel).toHaveBeenLastCalledWith("t", "pi-1", {
      reason: "Fél számla",
      confirmNegativeStock: true,
    });
  });

  it("az ok módosítása új kérdés: a megerősítés elveszik, a sima gomb visszajön", async () => {
    api.cancel.mockRejectedValue(needsYes());
    render(
      <PurchaseInvoiceCancelForm
        token="t"
        detail={detail}
        onCancelled={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("A sztornó oka"), {
      target: { value: "Fél számla" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sztornózás" }));
    await screen.findByText(SENTENCE);
    fireEvent.change(screen.getByLabelText("A sztornó oka"), {
      target: { value: "Fél számla, újra" },
    });
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.getByRole("button", { name: "Sztornózás" })).toBeTruthy();
  });

  it("más 409 (például más projekt foglalása) nem kap megerősítő gombot", async () => {
    api.cancel.mockRejectedValue(
      new ApiError("A(z) X készletéből 7 darabot más foglalás köt le.", 409),
    );
    render(
      <PurchaseInvoiceCancelForm
        token="t"
        detail={detail}
        onCancelled={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("A sztornó oka"), {
      target: { value: "Más projekt" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sztornózás" }));
    await screen.findByText(/más foglalás köt le/);
    expect(
      screen.queryByRole("button", { name: "Sztornózás megerősítéssel" }),
    ).toBeNull();
  });
});
