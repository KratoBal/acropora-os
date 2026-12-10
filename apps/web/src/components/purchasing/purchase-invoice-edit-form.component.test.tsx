import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PurchaseInvoiceDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PurchaseInvoiceEditForm } from "./purchase-invoice-edit-form";

const api = vi.hoisted(() => ({ update: vi.fn() }));
const suppliers = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("@/lib/api/purchasing", () => ({ purchasingApi: api }));
vi.mock("@/lib/api/suppliers", () => ({ suppliersApi: suppliers }));

const line = (id: string, name: string) => ({
  id,
  sourceDescription: name,
  orderedQuantity: "1",
  actualQuantity: "1",
  unit: "db",
  unitNet: "1000",
  lineNet: "1000",
  syncStatus: "NOT_LINKED" as const,
  projectAllocations: [],
  reservedQuantity: "0",
  warehouseQuantity: "1",
});

const detail = (currency = "HUF"): PurchaseInvoiceDetail =>
  ({
    id: "pi-1",
    documentNumber: "BE-1",
    supplierInvoiceNumber: "SK-17",
    source: currency === "HUF" ? "HU_MANUAL" : "EU",
    status: "POSTED",
    supplierId: "s",
    supplierName: "Szlovák beszállító",
    currency,
    invoiceDate: "2026-10-08T00:00:00.000Z",
    isPaid: false,
    totalNet: "2000",
    createdAt: "2026-10-08T00:00:00.000Z",
    updatedAt: "2026-10-08T00:00:00.000Z",
    warehouseId: "w",
    lines: [line("l1", "Első"), line("l2", "Második")],
  }) as PurchaseInvoiceDetail;

describe("A piszkozat fejadatának javítása: a beszállító is cserélhető", () => {
  const draft = (): PurchaseInvoiceDetail =>
    ({ ...detail(), status: "DRAFT" }) as PurchaseInvoiceDetail;
  beforeEach(() => {
    api.update.mockReset().mockResolvedValue(draft());
    suppliers.search.mockReset().mockResolvedValue({
      items: [
        { id: "s2", name: "Másik magyar kft", country: "HU" },
        { id: "s3", name: "Német GmbH", country: "DE" },
      ],
    });
  });

  it("a rögzített számlán nincs beszállító-csere, a piszkozaton van", () => {
    const { unmount } = render(
      <PurchaseInvoiceEditForm
        token="t"
        detail={detail()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Beszállító cseréje" }),
    ).toBeNull();
    unmount();
    render(
      <PurchaseInvoiceEditForm
        token="t"
        detail={draft()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Beszállító cseréje" }),
    ).toBeTruthy();
  });

  it("a belföldi piszkozatnál csak magyar beszállító kínálkozik, és a kiválasztott az új számlaszámmal együtt megy", async () => {
    render(
      <PurchaseInvoiceEditForm
        token="t"
        detail={draft()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Beszállító cseréje" }));
    fireEvent.change(screen.getByLabelText("Új beszállító keresése"), {
      target: { value: "ma" },
    });
    expect(await screen.findByText("Másik magyar kft")).toBeTruthy();
    expect(screen.queryByText("Német GmbH")).toBeNull();
    fireEvent.click(screen.getByText("Másik magyar kft"));
    fireEvent.change(screen.getByLabelText("Szállítói számlaszám"), {
      target: { value: "SK-18" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Javítás mentése" }));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![2]).toMatchObject({
      supplierId: "s2",
      supplierInvoiceNumber: "SK-18",
      expectedUpdatedAt: "2026-10-08T00:00:00.000Z",
    });
  });

  it("ha nem cserélt beszállítót, nem küld supplierId-t", async () => {
    render(
      <PurchaseInvoiceEditForm
        token="t"
        detail={draft()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Javítás mentése" }));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![2]).not.toHaveProperty("supplierId");
  });
});

describe("A rögzített számla javítása (Luca, 2026-10-08)", () => {
  beforeEach(() => {
    api.update.mockReset();
  });

  it("csak a változott sor nevét küldi, a többi mezővel együtt", async () => {
    api.update.mockResolvedValue(detail());
    const onSaved = vi.fn();
    render(
      <PurchaseInvoiceEditForm
        token="t"
        detail={detail()}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByText(/könyvelői csomag hónapját/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Kelte" }), {
      target: { value: "2026-10-07" },
    });
    // the date's two side effects, said where it is changed
    expect(screen.getByText(/könyvelői csomag hónapját/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Kelte" }), {
      target: { value: "2026-10-08" },
    });
    fireEvent.change(screen.getByLabelText("2. tétel neve a számlán"), {
      target: { value: "Második, pontosan" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Javítás mentése" }));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![2]).toEqual({
      // a betöltött állapot: erre a verzióra ír, különben a szerver 409-et ad
      expectedUpdatedAt: "2026-10-08T00:00:00.000Z",
      supplierInvoiceNumber: "SK-17",
      invoiceDate: "2026-10-08",
      dueDate: null,
      isPaid: false,
      note: null,
      lines: [{ id: "l2", sourceDescription: "Második, pontosan" }],
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("devizás számlán a kelte zárt, és nem is küldi", async () => {
    api.update.mockResolvedValue(detail("EUR"));
    render(
      <PurchaseInvoiceEditForm
        token="t"
        detail={detail("EUR")}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      (screen.getByRole("textbox", { name: "Kelte" }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Javítás mentése" }));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![2]).not.toHaveProperty("invoiceDate");
  });

  /*
    AZ ELAVULT ÁLLAPOT (kártya 0d73f1b8): ha közben más mentett, a szerver 409-et ad a közös
    üzenettel, és az űrlap kiírja; nem mutat sikert, és nem hívja az onSaved-et. MI PIROSÍT: ha a
    form nem küldené az expectedUpdatedAt-et (a szerver 400-at adna, vagy védtelen lenne); ha a
    409 üzenetét elnyelné; ha sikerként kezelné.
  */
  it("ha közben más mentett (409), kiírja a közös üzenetet, és nem jelez sikert", async () => {
    api.update.mockImplementation(() =>
      Promise.reject(
        new Error(
          "A számla közben megváltozott. Töltsd újra, és próbáld újra.",
        ),
      ),
    );
    const onSaved = vi.fn();
    render(
      <PurchaseInvoiceEditForm
        token="t"
        detail={detail()}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Javítás mentése" }));
    expect(await screen.findByText(/közben megváltozott/)).toBeTruthy();
    expect(api.update.mock.calls[0]![2]).toMatchObject({
      expectedUpdatedAt: "2026-10-08T00:00:00.000Z",
    });
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("a szerver elutasítását kiírja", async () => {
    api.update.mockImplementation(() =>
      Promise.reject(
        new Error(
          "Ennél a beszállítónál már van ilyen számlaszámú rögzített számla.",
        ),
      ),
    );
    render(
      <PurchaseInvoiceEditForm
        token="t"
        detail={detail()}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Javítás mentése" }));
    expect(await screen.findByText(/már van ilyen számlaszámú/)).toBeTruthy();
  });
});
