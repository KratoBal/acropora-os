import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Session } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { SourcingDetailPage } from "./sourcing-detail-page";
import { sourcingDetail, sourcingItem } from "./sourcing-fixtures.testing";

/*
  EGY MEGKERESÉS, THE DETAIL PAGE (beszerzes-s2; Picasso's plan, Balázs 22:24 UTC). WHAT TURNS THIS RED: the main button
  not being the next step, or a step sent without the status the screen showed; a step to "Árat adtam" that goes without
  asking the price; a closing that goes without one of the three reasons, or offers another; a 409 that is not said and
  not reloaded.
*/

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);
const api = vi.hoisted(() => ({
  detail: vi.fn(),
  changeStatus: vi.fn(),
  addNote: vi.fn(),
  updateItem: vi.fn(),
  addItem: vi.fn(),
  updateHeader: vi.fn(),
  ownerOptions: vi.fn(),
  photos: vi.fn(),
  uploadItemPhotos: vi.fn(),
  deleteItemPhoto: vi.fn(),
  itemPhoto: vi.fn(),
  itemPhotoThumbnail: vi.fn(),
  mergeItems: vi.fn(),
}));
vi.mock("@/lib/api/sourcing-requests", () => ({ sourcingRequestsApi: api }));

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

const arrived = sourcingDetail({
  items: [sourcingItem({ status: "ARRIVED", quotedPrice: 24000 })],
});

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.detail.mockResolvedValue(arrived);
  api.changeStatus.mockResolvedValue(arrived);
  api.photos.mockResolvedValue({ items: [] });
  api.uploadItemPhotos.mockResolvedValue([]);
});

describe("the sourcing detail page", () => {
  // Luca, 2026-12-15 ("nem szorozza fel", "egyesével kell végignyomni"). WHAT TURNS THIS RED: no offer to merge the pieces
  // of the same thing, a merge sent for the wrong items, or a price shown without the count it multiplies.
  it("the pieces of the same thing: one merge offer, and the merged item shows its price per piece and its amount", async () => {
    const piece = (id: string, description = "Kitalált sókeverő") =>
      sourcingItem({
        id,
        description,
        status: "PRICE_GIVEN",
        quotedPrice: 12000,
      });
    api.detail.mockResolvedValue(
      sourcingDetail({
        items: [piece("item-1"), piece("item-2"), piece("item-3", "Más")],
      }),
    );
    api.mergeItems.mockResolvedValue(
      sourcingDetail({
        items: [
          sourcingItem({
            id: "item-1",
            description: "Kitalált sókeverő",
            status: "PRICE_GIVEN",
            quotedPrice: 12000,
            quantity: 2,
          }),
          piece("item-3", "Más"),
        ],
      }),
    );
    render(<SourcingDetailPage id="sr-1" />);
    expect(
      await screen.findByText(/2 külön tétel ugyanarra: Kitalált sókeverő/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Összevonás" }));
    await waitFor(() =>
      expect(api.mergeItems).toHaveBeenCalledWith("token-1", "sr-1", "item-1", {
        itemIds: ["item-2"],
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Összevonás" })).toBeNull(),
    );
    const amount = (text: string) =>
      text.replace(/\s/g, " ").includes("/db · 2 db: 24 000 Ft");
    expect(
      screen.getAllByText((_, element) =>
        element?.tagName === "DD" ? amount(element.textContent ?? "") : false,
      ).length,
    ).toBe(1);
  });

  it("the main button is the next step, sent with the status the screen showed", async () => {
    render(<SourcingDetailPage id="sr-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Szóltam a vevőnek" }),
    );
    await waitFor(() =>
      expect(api.changeStatus).toHaveBeenCalledWith(
        "token-1",
        "sr-1",
        "item-1",
        {
          status: "CUSTOMER_NOTIFIED",
          fromStatus: "ARRIVED",
        },
      ),
    );
  });

  it("giving a price asks for it first", async () => {
    api.detail.mockResolvedValue(
      sourcingDetail({ items: [sourcingItem({ status: "RESEARCHING" })] }),
    );
    render(<SourcingDetailPage id="sr-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Árat adtam…" }));
    const dialog = await screen.findByRole("dialog");
    const save = screen.getByRole("button", { name: "Mentés" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Vevőnek mondott egységár"), {
      target: { value: "24 000" },
    });
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.changeStatus).toHaveBeenCalledWith(
        "token-1",
        "sr-1",
        "item-1",
        {
          status: "PRICE_GIVEN",
          fromStatus: "RESEARCHING",
          quotedPrice: 24000,
        },
      ),
    );
    expect(dialog).toBeTruthy();
  });

  it("closing as Nem valósult meg needs one of the three reasons", async () => {
    render(<SourcingDetailPage id="sr-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Nem valósult meg" }),
    );
    await screen.findByRole("dialog", { name: "Nem valósult meg" });
    const choices = ["Vevő elállt", "Nem beszerezhető", "Máshol vette"];
    for (const label of choices)
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Túl drága" })).toBe(null);
    const close = screen.getByRole("button", { name: "Lezárom" });
    expect((close as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Máshol vette" }));
    fireEvent.change(
      screen.getByLabelText("Jegyzet a naplóhoz (nem kötelező)"),
      {
        target: { value: "A szomszéd boltban." },
      },
    );
    fireEvent.click(close);
    await waitFor(() =>
      expect(api.changeStatus).toHaveBeenCalledWith(
        "token-1",
        "sr-1",
        "item-1",
        {
          status: "LOST",
          fromStatus: "ARRIVED",
          lostReason: "BOUGHT_ELSEWHERE",
          text: "A szomszéd boltban.",
        },
      ),
    );
  });

  it("the closing modal holds the page still and keeps the focus inside", async () => {
    render(<SourcingDetailPage id="sr-1" />);
    const opener = await screen.findByRole("button", {
      name: "Nem valósult meg",
    });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", {
      name: "Nem valósult meg",
    });
    expect(document.body.style.overflow).toBe("hidden");
    const first = screen.getByRole("button", { name: "Vevő elállt" });
    expect(document.activeElement).toBe(first);
    // Lezárom is disabled without a reason: Mégsem is the last control, and Tab from it wraps to the first
    const cancel = screen.getByRole("button", { name: "Mégsem" });
    cancel.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cancel);
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(opener);
  });

  it("a 409 says so and reloads the request", async () => {
    api.changeStatus.mockRejectedValue(
      new ApiError(
        "A tétel közben „Értesítettük” állapotba került: frissítsd az oldalt.",
        409,
      ),
    );
    render(<SourcingDetailPage id="sr-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Szóltam a vevőnek" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "közben „Értesítettük” állapotba került",
    );
    await waitFor(() => expect(api.detail).toHaveBeenCalledTimes(2));
  });
  it("a photo goes to its own item, and the list is read again after it (beszerzes-kep)", async () => {
    api.detail.mockResolvedValue(
      sourcingDetail({
        items: [
          sourcingItem({ id: "item-1", description: "Zoanthus" }),
          sourcingItem({ id: "item-2", position: 1, description: "Só" }),
        ],
      }),
    );
    const { container } = render(<SourcingDetailPage id="sr-1" />);
    await screen.findByRole("region", { name: "Só" });
    await waitFor(() => expect(api.photos).toHaveBeenCalledTimes(1));
    const inputs =
      container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    expect(inputs).toHaveLength(2);
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], "so.jpg", {
      type: "image/jpeg",
    });
    fireEvent.change(inputs[1]!, { target: { files: [file] } });
    await waitFor(() =>
      expect(api.uploadItemPhotos).toHaveBeenCalledWith(
        "token-1",
        "sr-1",
        "item-2",
        [file],
      ),
    );
    await waitFor(() => expect(api.photos).toHaveBeenCalledTimes(2));
  });
});
