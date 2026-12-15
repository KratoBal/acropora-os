import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Session } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SourcingCreatePage } from "./sourcing-create-page";
import { sourcingDetail, sourcingItem } from "./sourcing-fixtures.testing";

/*
  ÚJ MEGKERESÉS WITH SEVERAL ITEMS (beszerzes-kep, Luca 2026-12-15). WHAT TURNS THIS RED: a second row that does not reach
  the create, or reaches it without its own count; a photo uploaded to another row's item; a failed photo upload that
  leaves the form full (a second "Mentés" would make the request twice) or does not say which row to fix.
*/

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));
const api = vi.hoisted(() => ({
  create: vi.fn(),
  uploadItemPhotos: vi.fn(),
}));
vi.mock("@/lib/api/sourcing-requests", () => ({ sourcingRequestsApi: api }));
vi.mock("@/lib/api/customers", () => ({
  customersApi: { list: vi.fn().mockResolvedValue({ items: [] }) },
}));

const session: Session = {
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "luca",
    email: "luca@acropora.local",
    displayName: "Luca",
    nickname: null,
    role: "SALES",
    customerId: null,
    supplierId: null,
  },
};
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session }),
}));

const created = sourcingDetail({
  id: "sr-9",
  items: [
    sourcingItem({ id: "item-a", position: 0, description: "Zoanthus" }),
    sourcingItem({ id: "item-b", position: 1, description: "Só" }),
  ],
});

const photo = new File([new Uint8Array([0xff, 0xd8, 0xff])], "so.jpg", {
  type: "image/jpeg",
});

function fillTwoRows(container: HTMLElement) {
  fireEvent.change(screen.getByLabelText("Vevő"), {
    target: { value: "Kitalált Péter" },
  });
  fireEvent.click(screen.getByRole("button", { name: "+ Tétel hozzáadása" }));
  const what = screen.getAllByLabelText("Mit keres?");
  const count = screen.getAllByLabelText("Mennyiség");
  expect(what).toHaveLength(2);
  fireEvent.change(what[0]!, { target: { value: "Zoanthus" } });
  fireEvent.change(count[0]!, { target: { value: "3" } });
  fireEvent.change(what[1]!, { target: { value: "Só" } });
  // the second row's photo: the file input inside its group
  const second = screen.getByRole("group", { name: "2. tétel képei" });
  const input = second.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  fireEvent.change(input!, { target: { files: [photo] } });
  return container;
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  push.mockReset();
  api.create.mockResolvedValue(created);
  api.uploadItemPhotos.mockResolvedValue([]);
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});

describe("the quick entry with several items", () => {
  it("sends every row with its count, and the photo to the created item of its own row", async () => {
    const { container } = render(<SourcingCreatePage />);
    fillTwoRows(container);
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/beszerzes/vevoi-megkeresesek/sr-9"),
    );
    expect(api.create).toHaveBeenCalledWith(
      "token-1",
      expect.objectContaining({
        contactName: "Kitalált Péter",
        items: [
          expect.objectContaining({ description: "Zoanthus", quantity: 3 }),
          expect.objectContaining({ description: "Só", quantity: 1 }),
        ],
      }),
    );
    expect(api.uploadItemPhotos).toHaveBeenCalledTimes(1);
    expect(api.uploadItemPhotos).toHaveBeenCalledWith(
      "token-1",
      "sr-9",
      "item-b",
      [photo],
    );
  });

  it("a failed photo says which row, empties the form, and does not leave the page", async () => {
    api.uploadItemPhotos.mockRejectedValue(new Error("A tároló nem válaszol."));
    const { container } = render(<SourcingCreatePage />);
    fillTwoRows(container);
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    expect(
      await screen.findByText("2. tétel (Só): A tároló nem válaszol."),
    ).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    expect(
      screen.getByRole("link", {
        name: "A képeket a megkeresés lapján pótolhatod",
      }),
    ).toHaveAttribute("href", "/beszerzes/vevoi-megkeresesek/sr-9");
    // the request is saved: one row, empty, so a second "Mentés" cannot make it twice
    expect(screen.getAllByLabelText("Mit keres?")).toHaveLength(1);
    expect(screen.getByLabelText("Mit keres?")).toHaveValue("");
  });

  it("a count that is not a whole number from 1 stops the save", async () => {
    render(<SourcingCreatePage />);
    fireEvent.change(screen.getByLabelText("Vevő"), {
      target: { value: "Kitalált Péter" },
    });
    fireEvent.change(screen.getByLabelText("Mit keres?"), {
      target: { value: "Zoanthus" },
    });
    fireEvent.change(screen.getByLabelText("Mennyiség"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    expect(await screen.findByText("Egész szám, legalább 1.")).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
  });
});
