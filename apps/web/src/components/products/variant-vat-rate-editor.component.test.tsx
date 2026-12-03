import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VariantVatRateEditor, vatRateLabel } from "./variant-vat-rate-editor";

const api = vi.hoisted(() => ({ setVariantVatRate: vi.fn() }));

vi.mock("@/lib/api/products", () => ({ productApi: api }));

afterEach(() => cleanup());
beforeEach(() => {
  api.setVariantVatRate.mockReset().mockResolvedValue({});
});

/*
  A VÁLTOZAT ÁFA-KULCSÁNAK SZERKESZTŐJE (kártya f95615b5, acrobot 64432). MI PIROSÍT: ha az üres kulcs nem látszik
  hiánynak; ha a választó szabad számot vagy a pénztár kulcsain kívüli értéket kínál; ha a „Nincs megadva” nem null-t
  küld; ha jog nélkül is van szerkesztő gomb; ha a mentés után nem kér újratöltést.
*/
function renderEditor({
  vatRate = null as string | null,
  canManage = true,
} = {}) {
  const onSaved = vi.fn();
  render(
    <VariantVatRateEditor
      productId="product-1"
      variantId="variant-1"
      vatRate={vatRate}
      canManage={canManage}
      token="token-1"
      onSaved={onSaved}
    />,
  );
  return { onSaved };
}

describe("VariantVatRateEditor", () => {
  it("shows a missing rate as missing, and offers only the till's rates", () => {
    renderEditor();
    expect(screen.getByText("Nincs megadva")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "ÁFA-kulcs megadása" }));
    const options = Array.from(
      (screen.getByRole("combobox", { name: "ÁFA-kulcs" }) as HTMLSelectElement)
        .options,
    ).map((option) => option.textContent);
    expect(options).toEqual(["Nincs megadva", "27%", "18%", "5%"]);
  });

  it("saves the chosen rate as a number and asks for a reload", async () => {
    const { onSaved } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "ÁFA-kulcs megadása" }));
    fireEvent.change(screen.getByRole("combobox", { name: "ÁFA-kulcs" }), {
      target: { value: "18" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ÁFA-kulcs mentése" }));
    await waitFor(() =>
      expect(api.setVariantVatRate).toHaveBeenCalledWith(
        "token-1",
        "product-1",
        "variant-1",
        18,
      ),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("starts from the stored rate, and clearing it sends null", async () => {
    renderEditor({ vatRate: "27.00" });
    expect(screen.getByText("27%")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "ÁFA-kulcs módosítása" }),
    );
    const select = screen.getByRole("combobox", {
      name: "ÁFA-kulcs",
    }) as HTMLSelectElement;
    expect(select.value).toBe("27");
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "ÁFA-kulcs mentése" }));
    await waitFor(() =>
      expect(api.setVariantVatRate).toHaveBeenCalledWith(
        "token-1",
        "product-1",
        "variant-1",
        null,
      ),
    );
  });

  it("CONTROL: without the right there is no edit button", () => {
    renderEditor({ canManage: false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Nincs megadva")).toBeInTheDocument();
  });

  it("formats a stored rate in Hungarian", () => {
    expect(vatRateLabel("18.50")).toBe("18,5%");
    expect(vatRateLabel("10")).toBe("10%");
    expect(vatRateLabel(null)).toBeNull();
  });
});
