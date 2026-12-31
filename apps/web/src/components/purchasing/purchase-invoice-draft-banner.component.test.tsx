import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PurchaseInvoiceDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PurchaseInvoiceDraftBanner } from "./purchase-invoice-draft-banner";

const api = vi.hoisted(() => ({ closeReceiving: vi.fn() }));
vi.mock("@/lib/api/purchasing", () => ({ purchasingApi: api }));

const detail = (): PurchaseInvoiceDetail =>
  ({
    id: "pi-1",
    status: "DRAFT",
    updatedAt: "2026-12-10T10:00:00.000Z",
    lines: [{ id: "l1", variantId: "v1" }, { id: "l2" }, { id: "l3" }],
  }) as unknown as PurchaseInvoiceDetail;

describe("A piszkozat számla sávja és a Bevételezés lezárása", () => {
  beforeEach(() => {
    api.closeReceiving.mockReset();
  });

  it("kimondja, hogy a készlet nem mozdult, és hány tétel nincs kötve", () => {
    render(
      <PurchaseInvoiceDraftBanner
        token="t"
        detail={detail()}
        canManage
        onClosed={vi.fn()}
      />,
    );
    expect(
      screen.getByText("Piszkozat: a készlet még nem mozdult"),
    ).toBeTruthy();
    expect(screen.getByText(/2 tétel nincs termékhez kötve/)).toBeTruthy();
  });

  it("a lezárás a betöltött állapotra megy, és a választ továbbadja", async () => {
    const closed = { ...detail(), status: "POSTED" } as PurchaseInvoiceDetail;
    api.closeReceiving.mockResolvedValue(closed);
    const onClosed = vi.fn();
    render(
      <PurchaseInvoiceDraftBanner
        token="t"
        detail={detail()}
        canManage
        onClosed={onClosed}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Bevételezés lezárása" }),
    );
    await waitFor(() => expect(onClosed).toHaveBeenCalledWith(closed));
    expect(api.closeReceiving).toHaveBeenCalledWith("t", "pi-1", {
      expectedUpdatedAt: "2026-12-10T10:00:00.000Z",
    });
  });

  it("a szerver hibáját kiírja, és újra próbálható", async () => {
    api.closeReceiving.mockRejectedValue(
      new Error("A számla közben megváltozott."),
    );
    const onClosed = vi.fn();
    render(
      <PurchaseInvoiceDraftBanner
        token="t"
        detail={detail()}
        canManage
        onClosed={onClosed}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Bevételezés lezárása" }),
    );
    expect(
      await screen.findByText("A számla közben megváltozott."),
    ).toBeTruthy();
    expect(onClosed).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole("button", {
          name: "Bevételezés lezárása",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("jogosultság nélkül nincs gomb", () => {
    render(
      <PurchaseInvoiceDraftBanner
        token="t"
        detail={detail()}
        canManage={false}
        onClosed={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Bevételezés lezárása" }),
    ).toBeNull();
  });
});
