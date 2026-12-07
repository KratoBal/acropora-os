import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MediaLinkView } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { ProductMediaCard } from "./product-media-card";

/** A termék képei a Mediatárból (os-mediatar-menu, 3. szelet). */
const api = vi.hoisted(() => ({
  links: vi.fn(),
  removeLink: vi.fn(),
  thumbnail: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const view = (over: Partial<MediaLinkView> = {}): MediaLinkView => ({
  id: "l1",
  assetId: "00000000-0000-4000-8000-000000000001",
  subjectType: "PRODUCT",
  subjectId: "p1",
  subjectLabel: "Acropora tenuis",
  note: null,
  createdAt: "2026-12-07T09:00:00.000Z",
  createdByName: null,
  assetState: "ok",
  asset: {
    id: "00000000-0000-4000-8000-000000000001",
    type: "IMAGE",
    fileName: "Acropora_001.jpg",
    mimeType: "image/jpeg",
    takenAt: "2026-06-12T10:15:00.000Z",
    width: 100,
    height: 100,
    durationMs: null,
    fileSizeBytes: 1,
    city: null,
    country: null,
    description: null,
    isFavorite: false,
    isOffline: false,
  },
  ...over,
});

/** Every observed element counts as on screen (the thumbnails load at once); next/link needs the constructor too. */
class FakeObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {
    queueMicrotask(() =>
      this.callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      ),
    );
  }
  observe() {}
  disconnect() {}
  unobserve() {}
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  api.links.mockResolvedValue([view()]);
  api.removeLink.mockResolvedValue({ ok: true });
  api.thumbnail.mockResolvedValue(new Blob(["x"], { type: "image/jpeg" }));
  URL.createObjectURL = vi.fn(() => "blob:thumb");
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  cleanup();
  await Promise.resolve();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const renderCard = (canManage = true) =>
  render(<ProductMediaCard token="t" productId="p1" canManage={canManage} />);

describe("ProductMediaCard", () => {
  it("asks for the product's links and shows each picture with its file name", async () => {
    renderCard();
    expect(await screen.findByText("Acropora_001.jpg")).toBeTruthy();
    expect(api.links).toHaveBeenCalledWith(
      "t",
      "PRODUCT",
      "p1",
      expect.anything(),
    );
    await waitFor(() => expect(api.thumbnail).toHaveBeenCalled());
  });

  it("says so when the product has no pictures yet", async () => {
    api.links.mockResolvedValue([]);
    renderCard();
    expect(
      await screen.findByText(/Ehhez a termékhez még nincs kép kapcsolva/),
    ).toBeTruthy();
  });

  it("a picture gone from the library, and one the library cannot show now, stay in the list with their own message", async () => {
    api.links.mockResolvedValue([
      view({ id: "l1", asset: null, assetState: "missing" }),
      view({ id: "l2", asset: null, assetState: "unavailable" }),
    ]);
    renderCard();
    expect(
      await screen.findByText("A kép már nincs a fotótárban."),
    ).toBeTruthy();
    expect(
      screen.getByText("A fotótár most nem érhető el, a kép nem látszik."),
    ).toBeTruthy();
    expect(api.thumbnail).not.toHaveBeenCalled();
  });

  it("detaches a picture only for someone who may manage the product, then reads the list again", async () => {
    renderCard(false);
    await screen.findByText("Acropora_001.jpg");
    expect(screen.queryByRole("button", { name: /Leválasztás/ })).toBeNull();
    cleanup();
    renderCard(true);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Leválasztás: Acropora_001.jpg",
      }),
    );
    // the question comes first: nothing is removed until it is answered
    const question = await screen.findByRole("dialog", {
      name: "Leválasztod a képet a termékről?",
    });
    expect(api.removeLink).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Mégsem" }));
    expect(api.removeLink).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Leválasztás: Acropora_001.jpg" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Leválasztás",
      }),
    );
    await waitFor(() => expect(api.removeLink).toHaveBeenCalledWith("t", "l1"));
    await waitFor(() => expect(api.links).toHaveBeenCalledTimes(3));
  });

  it("a failed load shows the Hungarian message for the code", async () => {
    api.links.mockRejectedValue(new ApiError("x", 503, "not_configured"));
    renderCard();
    expect(
      await screen.findByText(/A fotótár kapcsolata még nincs beállítva/),
    ).toBeTruthy();
  });
});
