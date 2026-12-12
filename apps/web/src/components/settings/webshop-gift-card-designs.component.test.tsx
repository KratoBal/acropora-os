import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WebshopGiftCardDesign } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WebshopGiftCardDesigns } from "./webshop-gift-card-designs";

/*
  AZ AJÁNDÉKKÁRTYA DIZÁJNJAINAK SZERKESZTŐJE (fc2b3d19, S3). MI PIROSÍT: a mentés nem a lap sorrendjében, vagy nem az aktív
  listát küldi; a kivett dizájn a mentésben marad; egy hibás sor az API-ig jut, vagy a hiba nem a mezőnél áll; egy meglévő
  dizájn azonosítója átírható; a hetedik hozzáadható; a kivont dizájn nem vehető vissza; a webshop hibája nem látszik.
*/
const api = vi.hoisted(() => ({ designs: vi.fn(), saveDesigns: vi.fn() }));
vi.mock("@/lib/api/webshop-gift-cards", () => ({ webshopGiftCardsApi: api }));

const design = (
  slug: string,
  over: Partial<WebshopGiftCardDesign> = {},
): WebshopGiftCardDesign => ({
  slug,
  nameHu: `${slug} hu`,
  nameEn: `${slug} en`,
  imageUrl: `https://cdn.example/${slug}.png`,
  sort: 0,
  active: true,
  ...over,
});

beforeEach(() => {
  api.designs.mockReset().mockResolvedValue({
    designs: [
      design("korall"),
      design("zatony"),
      design("regi", { active: false }),
    ],
  });
  api.saveDesigns
    .mockReset()
    .mockImplementation(async (_t: string, list: { slug: string }[]) => ({
      designs: list.map((d, sort) => design(d.slug, { sort })),
    }));
});

const open = async () => {
  render(createElement(WebshopGiftCardDesigns, { token: "token" }));
  await screen.findByTestId("dizajn-sor-0");
};
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Dizájnok mentése" }));

describe("the gift card designs editor", () => {
  it("shows the active ones in order, with their picture; an existing id is not editable", async () => {
    await open();
    expect(
      (screen.getByLabelText("1. dizájn azonosítója") as HTMLInputElement)
        .value,
    ).toBe("korall");
    expect(
      (screen.getByLabelText("2. dizájn azonosítója") as HTMLInputElement)
        .value,
    ).toBe("zatony");
    expect(screen.getByLabelText("1. dizájn azonosítója")).toBeDisabled();
    expect(
      screen
        .getByTestId("dizajn-sor-0")
        .querySelector("img")
        ?.getAttribute("src"),
    ).toBe("https://cdn.example/korall.png");
    expect(screen.getByText("regi hu (regi)")).toBeTruthy();
  });

  it("saves the list in the page's order, without the one taken out", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "2. dizájn feljebb" }));
    save();
    await waitFor(() => expect(api.saveDesigns).toHaveBeenCalledTimes(1));
    expect(
      api.saveDesigns.mock.calls[0]![1].map((d: { slug: string }) => d.slug),
    ).toEqual(["zatony", "korall"]);
    fireEvent.click(screen.getByRole("button", { name: "1. dizájn kivétele" }));
    save();
    await waitFor(() => expect(api.saveDesigns).toHaveBeenCalledTimes(2));
    expect(
      api.saveDesigns.mock.calls[1]![1].map((d: { slug: string }) => d.slug),
    ).toEqual(["korall"]);
    expect(await screen.findByRole("status")).toHaveTextContent("Mentve");
  });

  it("a new design: a bad id stops before the API, and the error stands at the field", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Új dizájn" }));
    fireEvent.change(screen.getByLabelText("3. dizájn azonosítója"), {
      target: { value: "Karacsony" },
    });
    save();
    expect(api.saveDesigns).not.toHaveBeenCalled();
    expect(screen.getByTestId("dizajn-sor-2").textContent).toMatch(
      /Kisbetű, szám és kötőjel/,
    );
    expect(screen.getByTestId("dizajn-sor-2").textContent).toMatch(
      /1-40 karakter/,
    );
  });

  it("a retired design comes back; the seventh cannot be added", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "regi visszavétele" }));
    expect(
      (screen.getByLabelText("3. dizájn azonosítója") as HTMLInputElement)
        .value,
    ).toBe("regi");
    for (let i = 0; i < 3; i++)
      fireEvent.click(screen.getByRole("button", { name: "Új dizájn" }));
    expect(screen.getByRole("button", { name: "Új dizájn" })).toBeDisabled();
  });

  it("the shop's refusal is shown", async () => {
    api.saveDesigns.mockRejectedValue(
      new Error("A webshop elutasította: slug"),
    );
    await open();
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A webshop elutasította",
    );
  });
});
