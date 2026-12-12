import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { VariantUnitEditor } from "./variant-unit-editor";

const api = vi.hoisted(() => ({ setVariantUnit: vi.fn() }));
vi.mock("@/lib/api/products", () => ({ productApi: api }));

const renderEditor = (canManage = true) => {
  const onSaved = vi.fn();
  render(
    <VariantUnitEditor
      productId="product-1"
      variantId="variant-1"
      unit="db"
      canManage={canManage}
      token="token-1"
      onSaved={onSaved}
    />,
  );
  return onSaved;
};

const edit = (value: string) => {
  fireEvent.click(
    screen.getByRole("button", { name: "Mértékegység módosítása" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Mértékegység" }), {
    target: { value },
  });
  fireEvent.click(screen.getByRole("button", { name: "Mértékegység mentése" }));
};

/*
  A MÉRTÉKEGYSÉG SZERKESZTŐJE (kártya 94f8e5d0, acrobot 71040). MI PIROSÍT: ha a szóközös érték nem vágva menne; ha az üres vagy a 16 karakternél hosszabb a szerverig jutna; ha a szerver tiltásának oka
  nem látszana; ha a siker után nem frissülne az oldal; ha jog nélkül lenne gomb.
*/
describe("VariantUnitEditor", () => {
  beforeEach(() => {
    api.setVariantUnit.mockReset();
  });

  it("saves the trimmed unit and refreshes the page", async () => {
    api.setVariantUnit.mockResolvedValue({ id: "product-1" });
    const onSaved = renderEditor();
    edit("  l ");
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(api.setVariantUnit).toHaveBeenCalledWith(
      "token-1",
      "product-1",
      "variant-1",
      "l",
    );
  });

  it("refuses a blank or too long unit before any request", () => {
    renderEditor();
    edit("   ");
    expect(screen.getByRole("alert")).toHaveTextContent("nem lehet üres");
    fireEvent.change(screen.getByRole("textbox", { name: "Mértékegység" }), {
      target: { value: "0123456789abcdefg" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Mértékegység mentése" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("legfeljebb 16");
    expect(api.setVariantUnit).not.toHaveBeenCalled();
  });

  it("shows the server's reason and does not refresh", async () => {
    api.setVariantUnit.mockImplementation(() =>
      Promise.reject(new Error("A mennyiség a régi mértékegységben van.")),
    );
    const onSaved = renderEditor();
    edit("l");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "régi mértékegységben",
    );
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("offers no button without the management right", () => {
    renderEditor(false);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("db")).toBeTruthy();
  });
});
