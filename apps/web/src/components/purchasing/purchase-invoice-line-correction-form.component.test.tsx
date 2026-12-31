import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PurchaseInvoiceDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import {
  PurchaseInvoiceLineCorrectionForm,
  lineCorrectionOf,
} from "./purchase-invoice-line-correction-form";

const api = vi.hoisted(() => ({
  correctLines: vi.fn(),
  searchProducts: vi.fn(),
}));
vi.mock("@/lib/api/purchasing", () => ({ purchasingApi: api }));

const base = {
  orderedQuantity: "15",
  actualQuantity: "15",
  unit: "db",
  unitNet: "1000",
  lineNet: "15000",
  reservedQuantity: "0",
  warehouseQuantity: "15",
};
const detail = (): PurchaseInvoiceDetail =>
  ({
    id: "pi-1",
    documentNumber: "BE-1",
    supplierInvoiceNumber: "SK-17",
    status: "POSTED",
    currency: "HUF",
    updatedAt: "2026-12-10T10:00:00.000Z",
    lines: [
      {
        ...base,
        id: "l1",
        sourceDescription: "Nem kötött tétel",
        syncStatus: "NOT_LINKED",
        projectAllocations: [],
      },
      {
        ...base,
        id: "l2",
        variantId: "v2",
        sku: "SKU-2",
        productName: "Kötött termék",
        syncStatus: "OK",
        projectAllocations: [],
      },
      {
        ...base,
        id: "l3",
        variantId: "v3",
        sku: "SKU-3",
        productName: "Foglalt termék",
        syncStatus: "OK",
        projectAllocations: [
          { id: "a", projectNumber: "P-1", projectName: "X", quantity: "2" },
        ],
      },
    ],
  }) as unknown as PurchaseInvoiceDetail;

describe("lineCorrectionOf", () => {
  const line = detail().lines[0]!;
  it("nothing changed: no correction", () => {
    expect(lineCorrectionOf(line, null, "15")).toBeNull();
    expect(lineCorrectionOf(line, null, "")).toBeNull();
  });
  it("a comma decimal is a number; a changed quantity and a link travel together", () => {
    expect(lineCorrectionOf(line, null, "12,5")).toEqual({
      lineId: "l1",
      actualQuantity: 12.5,
    });
    expect(lineCorrectionOf(line, { variantId: "v9" } as never, "15")).toEqual({
      lineId: "l1",
      variantId: "v9",
    });
  });
});

const draftDetail = (): PurchaseInvoiceDetail =>
  ({ ...detail(), status: "DRAFT" }) as PurchaseInvoiceDetail;

describe("A piszkozat tételeinek szerkesztése", () => {
  beforeEach(() => {
    api.correctLines.mockReset();
    api.searchProducts.mockReset();
  });

  it("a kötött tételnél is van termékcsere, a foglalt tétel mennyisége szerkeszthető, a fejléc piszkozatot mond", () => {
    render(
      <PurchaseInvoiceLineCorrectionForm
        token="t"
        detail={draftDetail()}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("Piszkozat tételeinek szerkesztése")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Termék cseréje" }),
    ).toHaveLength(2);
    expect(
      (
        screen.getByLabelText(
          "3. tétel beérkezett mennyisége",
        ) as HTMLInputElement
      ).disabled,
    ).toBe(false);
  });

  it("a feladott kérés a cserélt terméket és az új mennyiséget viszi, ugyanazon a végponton", async () => {
    api.searchProducts.mockResolvedValue([
      {
        variantId: "v9",
        sku: "NEW-9",
        productName: "Új termék",
        unit: "db",
        currentStock: "0",
        origin: null,
      },
    ]);
    api.correctLines.mockResolvedValue(draftDetail());
    render(
      <PurchaseInvoiceLineCorrectionForm
        token="t"
        detail={draftDetail()}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getAllByRole("button", { name: "Termék cseréje" })[0]!,
    );
    fireEvent.change(screen.getByLabelText("2. tétel termékkeresése"), {
      target: { value: "NEW" },
    });
    fireEvent.click(await screen.findByText(/NEW-9 Új termék/));
    fireEvent.change(screen.getByLabelText("3. tétel beérkezett mennyisége"), {
      target: { value: "5" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Javítás mentése \(2 tétel\)/ }),
    );
    await waitFor(() => expect(api.correctLines).toHaveBeenCalled());
    expect(api.correctLines.mock.calls[0]![2]).toEqual({
      expectedUpdatedAt: "2026-12-10T10:00:00.000Z",
      lines: [
        { lineId: "l2", variantId: "v9" },
        { lineId: "l3", actualQuantity: 5 },
      ],
    });
  });

  it("a beolvasztott számlán a kötött tételnél nincs termékcsere, a foglalt mennyiség tiltott", () => {
    render(
      <PurchaseInvoiceLineCorrectionForm
        token="t"
        detail={detail()}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Termék cseréje" })).toBeNull();
    expect(
      (
        screen.getByLabelText(
          "3. tétel beérkezett mennyisége",
        ) as HTMLInputElement
      ).disabled,
    ).toBe(true);
  });
});

describe("A rögzített számla tételeinek utólagos javítása", () => {
  beforeEach(() => {
    api.correctLines.mockReset();
    api.searchProducts.mockReset();
  });

  it("a mentés gomb addig tiltott, amíg semmi nem változott", () => {
    render(
      <PurchaseInvoiceLineCorrectionForm
        token="t"
        detail={detail()}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(
      (
        screen.getByRole("button", {
          name: /Javítás mentése/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("a foglalt tétel mennyisége nem szerkeszthető, a többi igen", () => {
    render(
      <PurchaseInvoiceLineCorrectionForm
        token="t"
        detail={detail()}
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(
      (
        screen.getByLabelText(
          "3. tétel beérkezett mennyisége",
        ) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByLabelText(
          "2. tétel beérkezett mennyisége",
        ) as HTMLInputElement
      ).disabled,
    ).toBe(false);
  });

  it("a kötést és a mennyiséget a betöltött állapottal együtt küldi", async () => {
    api.searchProducts.mockResolvedValue([
      {
        variantId: "v9",
        sku: "NEW-9",
        productName: "Új termék",
        unit: "db",
        currentStock: "0",
        origin: null,
      },
    ]);
    api.correctLines.mockResolvedValue(detail());
    const onSaved = vi.fn();
    render(
      <PurchaseInvoiceLineCorrectionForm
        token="t"
        detail={detail()}
        onSaved={onSaved}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Termék kiválasztása" }),
    );
    fireEvent.change(screen.getByLabelText("1. tétel termékkeresése"), {
      target: { value: "NEW" },
    });
    fireEvent.click(await screen.findByText(/NEW-9 Új termék/));
    fireEvent.change(screen.getByLabelText("2. tétel beérkezett mennyisége"), {
      target: { value: "20" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Javítás mentése (2 tétel)" }),
    );
    await waitFor(() => expect(api.correctLines).toHaveBeenCalled());
    expect(api.correctLines.mock.calls[0]![2]).toEqual({
      expectedUpdatedAt: "2026-12-10T10:00:00.000Z",
      lines: [
        { lineId: "l1", variantId: "v9" },
        { lineId: "l2", actualQuantity: 20 },
      ],
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("a szerver hibáját kiírja, és nem zárja be az űrlapot", async () => {
    api.correctLines.mockRejectedValue(
      new Error("A számla közben megváltozott."),
    );
    const onSaved = vi.fn();
    render(
      <PurchaseInvoiceLineCorrectionForm
        token="t"
        detail={detail()}
        onSaved={onSaved}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("2. tétel beérkezett mennyisége"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Javítás mentése/ }));
    expect(
      await screen.findByText("A számla közben megváltozott."),
    ).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe("A leltár utáni kérdés a tételek javításánál", () => {
  it("a javítás csak a „leltár után” válasszal mentődik", async () => {
    api.correctLines.mockReset();
    const question = "Ez az áru a leltár előtt vagy után érkezett?";
    api.correctLines
      .mockRejectedValueOnce(
        new ApiError(question, 409, "ARRIVAL_AFTER_COUNT_REQUIRED"),
      )
      .mockResolvedValue(detail());
    const onSaved = vi.fn();
    render(
      <PurchaseInvoiceLineCorrectionForm
        token="t"
        detail={detail()}
        onSaved={onSaved}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("1. tétel beérkezett mennyisége"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Javítás mentése/ }));
    expect(await screen.findByText(question)).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "A leltár után" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.correctLines.mock.calls.at(-1)![2]).toMatchObject({
      arrivedAfterCount: true,
      lines: [{ actualQuantity: 12 }],
    });
  });
});
