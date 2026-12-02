import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { LoyaltyCardImageInfo } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LoyaltyCardImages } from "./loyalty-card-images";

/*
  A TÖRZSKÁRTYA WALLET-KÉPEI A LAPON (55864e4c). MI PIROSÍT: a szekció kép nélkül nem mondja ki, hogy a kártya a mai kinézettel megy ki;
  a feltöltés rossz helyre (másik hely azonosítójával) megy; a törlés gomb kép nélkül is látszik; a feltöltési hiba a szerver szavával
  nem jut el a lapig; a lista hibája eltünteti a lap többi részét (a szekció csak kimarad); az előnézet nem a saját hitelesítéssel tölt.
*/
const api = vi.hoisted(() => ({
  images: vi.fn(),
  uploadImage: vi.fn(),
  removeImage: vi.fn(),
  imageContent: vi.fn(),
}));
vi.mock("@/lib/api/webshop-customer-texts", () => ({
  webshopCustomerTextsApi: api,
}));

const none = (): LoyaltyCardImageInfo[] => [
  { slot: "apple-strip", present: false, sha256: null, updatedAt: null },
  { slot: "google-hero", present: false, sha256: null, updatedAt: null },
];
const hero = (): LoyaltyCardImageInfo => ({
  slot: "google-hero",
  present: true,
  sha256: "ab".repeat(32),
  updatedAt: "2026-12-02T20:00:00.000Z",
});

beforeEach(() => {
  api.images.mockReset().mockResolvedValue(none());
  api.uploadImage.mockReset();
  api.removeImage.mockReset();
  api.imageContent
    .mockReset()
    .mockResolvedValue(new Blob(["x"], { type: "image/png" }));
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});

const mount = () => {
  const onError = vi.fn();
  const onSaved = vi.fn();
  render(<LoyaltyCardImages token="tok" onError={onError} onSaved={onSaved} />);
  return { onError, onSaved };
};

describe("LoyaltyCardImages", () => {
  it("shows both places; with no picture it says the card goes out as today, and offers no delete", async () => {
    mount();
    const apple = await screen.findByTestId("kep-apple-strip");
    const google = screen.getByTestId("kep-google-hero");
    for (const place of [apple, google]) {
      expect(
        within(place).getByText(
          "Nincs kép: a kártya a mai kinézettel megy ki.",
        ),
      ).toBeInTheDocument();
      expect(
        within(place).queryByRole("button", { name: "Kép törlése" }),
      ).toBeNull();
    }
    expect(within(apple).getByText(/1125 × 369 képpont/)).toBeInTheDocument();
    expect(within(google).getByText(/1032 × 812 képpont/)).toBeInTheDocument();
    expect(api.imageContent).not.toHaveBeenCalled();
  });

  it("a stored picture is previewed with the page's own authentication, and can be deleted: the delete goes to that place only", async () => {
    api.images.mockResolvedValue([none()[0], hero()]);
    api.removeImage.mockResolvedValue(none()[1]);
    const { onSaved } = mount();
    const google = await screen.findByTestId("kep-google-hero");
    await waitFor(() =>
      expect(within(google).getByRole("img")).toHaveAttribute(
        "src",
        "blob:preview",
      ),
    );
    expect(api.imageContent).toHaveBeenCalledWith("tok", "google-hero");
    expect(
      within(screen.getByTestId("kep-apple-strip")).queryByRole("button", {
        name: "Kép törlése",
      }),
    ).toBeNull();
    fireEvent.click(
      within(google).getByRole("button", { name: "Kép törlése" }),
    );
    // the delete asks first: nothing is sent until the question is confirmed, and "Mégsem" sends nothing
    const dialog = await screen.findByRole("dialog", {
      name: "Törlöd a képet: Google Wallet főkép?",
    });
    expect(api.removeImage).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Mégsem" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.removeImage).not.toHaveBeenCalled();
    fireEvent.click(
      within(google).getByRole("button", { name: "Kép törlése" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Törlés",
      }),
    );
    await waitFor(() =>
      expect(api.removeImage).toHaveBeenCalledWith("tok", "google-hero"),
    );
    expect(api.removeImage).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        "Kép törölve: a kártya a mai kinézettel megy ki.",
      ),
    );
    expect(
      await within(google).findByText(
        "Nincs kép: a kártya a mai kinézettel megy ki.",
      ),
    ).toBeInTheDocument();
  });

  it("a chosen file goes to its own place, and the place then shows a picture with a delete button", async () => {
    api.uploadImage.mockResolvedValue({ ...hero(), slot: "apple-strip" });
    const { onSaved } = mount();
    const apple = await screen.findByTestId("kep-apple-strip");
    const file = new File(["png"], "strip.png", { type: "image/png" });
    fireEvent.change(
      within(apple).getByLabelText("Apple Wallet sávkép: kép választása"),
      { target: { files: [file] } },
    );
    await waitFor(() =>
      expect(api.uploadImage).toHaveBeenCalledWith("tok", "apple-strip", file),
    );
    expect(api.uploadImage).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("Kép mentve."));
    expect(
      await within(apple).findByRole("button", { name: "Kép törlése" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("kep-google-hero")).queryByRole("button", {
        name: "Kép törlése",
      }),
    ).toBeNull();
  });

  it("an upload the server refuses reaches the page with the server's own words, and the place stays as it was", async () => {
    api.uploadImage.mockRejectedValue(
      new Error("Csak PNG, JPG vagy WebP kép tölthető fel."),
    );
    const { onError, onSaved } = mount();
    const google = await screen.findByTestId("kep-google-hero");
    const svg = new File(["x"], "a.svg", { type: "image/svg+xml" });
    fireEvent.change(
      within(google).getByLabelText("Google Wallet főkép: kép választása"),
      { target: { files: [svg] } },
    );
    await waitFor(() =>
      expect(api.uploadImage).toHaveBeenCalledWith("tok", "google-hero", svg),
    );
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        "Csak PNG, JPG vagy WebP kép tölthető fel.",
      ),
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect(
      within(google).queryByRole("button", { name: "Kép törlése" }),
    ).toBeNull();
  });

  it("a failed list leaves the section out (an older API has no images), nothing else breaks", async () => {
    api.images.mockRejectedValue(new Error("404"));
    mount();
    await waitFor(() => expect(api.images).toHaveBeenCalled());
    expect(screen.queryByTestId("torzskartya-kepek")).toBeNull();
  });
});
