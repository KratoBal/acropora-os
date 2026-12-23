import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ProductDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProductPackageCard } from "./product-package-card";

const api = vi.hoisted(() => ({
  setPackageComponents: vi.fn(),
  packageCandidates: vi.fn(),
}));
vi.mock("@/lib/api/products", () => ({ productApi: api }));

const stored = [
  { variantId: "v-a", sku: "COMP-A", name: "A összetevő", qty: "2" },
];

const product = (over: Partial<ProductDetail> = {}): ProductDetail =>
  ({
    id: "product-1",
    name: "Indulócsomag",
    catalogAuthority: "ACROPORA",
    isPackage: true,
    packageComponents: stored,
    ...over,
  }) as unknown as ProductDetail;

const renderCard = (
  over: Partial<ProductDetail> = {},
  { canManage = true, unasOrderImportOn = false } = {},
) => {
  const onChanged = vi.fn();
  render(
    <ProductPackageCard
      token="token-1"
      product={product(over)}
      canManage={canManage}
      unasOrderImportOn={unasOrderImportOn}
      onChanged={onChanged}
    />,
  );
  return onChanged;
};

const saveButton = () =>
  screen.getByRole("button", { name: "Összetétel mentése" });
const quantity = () => screen.getByLabelText("COMP-A darabszáma");

/*
  A CSOMAG ÖSSZETÉTELÉNEK KÁRTYÁJA (kártya 808dbbbe). MI PIROSÍT: ha változtatás nélkül lehetne menteni; ha a mentés nem a teljes listát küldené, a sorrendjében; ha nem egész vagy nulla darabszám
  elmenne; ha a szerver tiltása (409 üzenet) nem látszana szó szerint; ha a keresőből választott elem nem 1 darabbal kerülne a listára; ha az import-figyelmeztetés változtatás nélkül vagy kikapcsolt
  importnál látszana; ha jog nélkül lenne szerkesztő; ha az ismeretlen összetételű csomagot nem lehetne "nem csomag"-ra tenni.
*/
describe("ProductPackageCard", () => {
  beforeEach(() => {
    api.setPackageComponents.mockReset();
    api.packageCandidates.mockReset();
  });

  it("saves nothing until something changes, then sends the whole list in order", async () => {
    api.packageCandidates.mockResolvedValue([
      { variantId: "v-b", sku: "COMP-B", name: "B összetevő" },
    ]);
    api.setPackageComponents.mockResolvedValue({ id: "product-1" });
    const onChanged = renderCard();
    expect(saveButton()).toBeDisabled();

    fireEvent.change(quantity(), { target: { value: "3" } });
    const field = screen.getByRole("textbox", { name: "Új összetevő" });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "comp" } });
    fireEvent.click(await screen.findByRole("button", { name: /B összetevő/ }));
    fireEvent.click(saveButton());

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(api.setPackageComponents).toHaveBeenCalledWith(
      "token-1",
      "product-1",
      [
        { variantId: "v-a", quantity: 3 },
        { variantId: "v-b", quantity: 1 },
      ],
    );
  });

  it("does not send a quantity that is not a whole, positive number", () => {
    renderCard();
    for (const value of ["0", "1.5", "", "-1"]) {
      fireEvent.change(quantity(), { target: { value } });
      expect(saveButton()).toBeDisabled();
    }
    expect(
      screen.getByText("A darabszám egész szám, legalább 1."),
    ).toBeInTheDocument();
  });

  it("shows the server's refusal word for word", async () => {
    api.setPackageComponents.mockRejectedValue(
      new Error("A(z) COMP-A maga is csomag, ezért nem lehet összetevő."),
    );
    const onChanged = renderCard();
    fireEvent.change(quantity(), { target: { value: "5" } });
    fireEvent.click(saveButton());
    expect(
      await screen.findByText(
        "A(z) COMP-A maga is csomag, ezért nem lehet összetevő.",
      ),
    ).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("warns about the running UNAS order import only when there is something to save", () => {
    renderCard({}, { unasOrderImportOn: true });
    expect(screen.queryByText("A UNAS rendelés-import még fut")).toBeNull();
    fireEvent.change(quantity(), { target: { value: "4" } });
    expect(
      screen.getByText("A UNAS rendelés-import még fut"),
    ).toBeInTheDocument();
  });

  it("removing the last component says the product stops being a package", () => {
    renderCard();
    fireEvent.click(
      screen.getByRole("button", { name: "COMP-A eltávolítása" }),
    );
    expect(
      screen.getByText("Mentés után a termék nem csomag."),
    ).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });

  it("lets a package of unknown composition be declared no package", async () => {
    api.setPackageComponents.mockResolvedValue({ id: "product-1" });
    renderCard({ packageComponents: [] });
    expect(screen.getByText("Az összetétel ismeretlen")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Nem csomag" }));
    await waitFor(() =>
      expect(api.setPackageComponents).toHaveBeenCalledWith(
        "token-1",
        "product-1",
        [],
      ),
    );
  });

  it("only lists the composition without the right to manage", () => {
    renderCard({}, { canManage: false });
    expect(screen.getByText("2 db")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
