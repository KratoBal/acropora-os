import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  ProductStoreCategories,
  StoreCategoryOption,
} from "@acropora/types";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProductStoreCategoriesCard } from "./product-store-categories-card";

const api = vi.hoisted(() => ({
  storeCategoryOptions: vi.fn(),
  storeCategories: vi.fn(),
  setStoreCategories: vi.fn(),
}));
vi.mock("@/lib/api/products", () => ({ productApi: api }));

const option = (
  id: string,
  label: string,
  isActive = true,
): StoreCategoryOption => ({
  id,
  parentId: null,
  name: label,
  slug: id,
  label,
  isActive,
});
const TREE = [
  option("a", "Akvarisztika › Vízkezelés"),
  option("b", "Haltáp"),
  option("c", "Dísztárgy"),
  option("off", "Kivezetett", false),
];
const current = (rows: Array<[string, boolean]>): ProductStoreCategories => ({
  productId: "p1",
  editable: true,
  assignments: rows.map(([storeCategoryId, isPrimary]) => ({
    storeCategoryId,
    isPrimary,
    label: storeCategoryId,
  })),
});

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.storeCategoryOptions.mockResolvedValue(TREE);
});
afterEach(cleanup);

const rajzol = (canManage = true) =>
  render(
    createElement(ProductStoreCategoriesCard, {
      token: "t",
      productId: "p1",
      canManage,
    }),
  );

/*
  A WEBSHOP-KATEGÓRIÁK KÁRTYÁJA (kártya 94f8e5d0, S2b). MI PIROSÍT: ha a választó inaktív vagy már felvett kategóriát kínálna; ha az első felvett kategória nem lenne elsődleges; ha az elsődleges eltávolítása
  elsődleges nélkül hagyná a listát (a szerver elutasítaná); ha a Mentés változtatás nélkül is aktív lenne; ha a mentés nem a kiválasztott listát küldené; ha a szerver hibaüzenete nem látszana; ha jog nélkül
  szerkeszthető lenne.
*/
describe("ProductStoreCategoriesCard", () => {
  it("offers only active, not yet chosen categories, and the first one added is the primary", async () => {
    api.storeCategories.mockResolvedValue(current([]));
    rajzol();
    const select = await screen.findByLabelText("Kategória hozzáadása");
    const offered = Array.from(
      (select as HTMLSelectElement).querySelectorAll("option"),
    ).map((o) => o.textContent);
    expect(offered).toEqual([
      "Válassz kategóriát",
      "Akvarisztika › Vízkezelés",
      "Haltáp",
      "Dísztárgy",
    ]);
    fireEvent.change(select, { target: { value: "b" } });
    fireEvent.click(screen.getByRole("button", { name: "Hozzáadás" }));
    expect(
      (screen.getByLabelText("Haltáp: elsődleges") as HTMLInputElement).checked,
    ).toBe(true);
    const next = Array.from(
      (
        screen.getByLabelText("Kategória hozzáadása") as HTMLSelectElement
      ).querySelectorAll("option"),
    ).map((o) => o.textContent);
    expect(next).not.toContain("Haltáp");
  });

  it("the save is off until something changes, then sends exactly the chosen list", async () => {
    api.storeCategories.mockResolvedValue(current([["a", true]]));
    api.setStoreCategories.mockResolvedValue(
      current([
        ["a", true],
        ["c", false],
      ]),
    );
    rajzol();
    const save = await screen.findByRole("button", { name: "Mentés" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Kategória hozzáadása"), {
      target: { value: "c" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Hozzáadás" }));
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.setStoreCategories).toHaveBeenCalledWith("t", "p1", [
        { storeCategoryId: "a", isPrimary: true },
        { storeCategoryId: "c", isPrimary: false },
      ]),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Mentés" })).toBeDisabled(),
    );
  });

  it("removing the primary hands the primary to the next one", async () => {
    api.storeCategories.mockResolvedValue(
      current([
        ["a", true],
        ["b", false],
      ]),
    );
    rajzol();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Akvarisztika › Vízkezelés eltávolítása",
      }),
    );
    expect(
      (screen.getByLabelText("Haltáp: elsődleges") as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("shows the server's refusal word for word", async () => {
    api.storeCategories.mockResolvedValue(current([["a", true]]));
    api.setStoreCategories.mockRejectedValue(
      new Error(
        "Az inaktív webshop-kategóriához nem rendelhető termék: a vevő nem látná.",
      ),
    );
    rajzol();
    fireEvent.change(await screen.findByLabelText("Kategória hozzáadása"), {
      target: { value: "b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Hozzáadás" }));
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    expect(
      await screen.findByText(/Az inaktív webshop-kategóriához nem rendelhető/),
    ).toBeInTheDocument();
  });

  it("without the manage right nothing is editable", async () => {
    api.storeCategories.mockResolvedValue(current([["a", true]]));
    rajzol(false);
    await screen.findByTestId("store-category-list");
    expect(screen.queryByRole("button", { name: "Mentés" })).toBeNull();
    expect(screen.queryByLabelText("Kategória hozzáadása")).toBeNull();
    expect(
      (
        screen.getByLabelText(
          "Akvarisztika › Vízkezelés: elsődleges",
        ) as HTMLInputElement
      ).disabled,
    ).toBe(true);
  });
});
