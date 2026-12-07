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
import { MediaAssetLinks } from "./media-asset-links";

/** Egy kép kapcsolatai (os-mediatar-menu, 3. szelet): a lista, a termékkeresés, a kapcsolás és a leválasztás. */
const api = vi.hoisted(() => ({
  assetLinks: vi.fn(),
  createLink: vi.fn(),
  removeLink: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));
const products = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/lib/api/products", () => ({ productApi: products }));

const ASSET = "00000000-0000-4000-8000-000000000001";
const link = (over: Partial<MediaLinkView> = {}): MediaLinkView => ({
  id: "l1",
  assetId: ASSET,
  subjectType: "PRODUCT",
  subjectId: "p1",
  subjectLabel: "Acropora tenuis",
  note: null,
  createdAt: "2026-12-07T09:00:00.000Z",
  createdByName: "Teszt Elek",
  asset: null,
  assetState: "ok",
  ...over,
});
const product = (id: string, name: string) => ({ id, name });

beforeEach(() => {
  api.assetLinks.mockResolvedValue([]);
  api.createLink.mockResolvedValue({ link: link(), created: true });
  api.removeLink.mockResolvedValue({ ok: true });
  products.list.mockResolvedValue({ items: [] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderLinks = (canManage = true) =>
  render(<MediaAssetLinks token="t" assetId={ASSET} canManage={canManage} />);

describe("MediaAssetLinks: where the picture is attached", () => {
  it("says so when it is attached nowhere, and lists the products it is on with a link to each", async () => {
    renderLinks();
    expect(
      await screen.findByText("Ez a kép még egy termékhez sincs kapcsolva."),
    ).toBeTruthy();
    cleanup();
    api.assetLinks.mockResolvedValue([link()]);
    renderLinks();
    const anchor = await screen.findByRole("link", { name: "Acropora tenuis" });
    expect(anchor.getAttribute("href")).toBe("/products/p1");
  });

  it("a link to a product that is gone still shows, as a deleted product", async () => {
    api.assetLinks.mockResolvedValue([link({ subjectLabel: null })]);
    renderLinks();
    expect(await screen.findByText("Törölt termék")).toBeTruthy();
  });

  it("a service ticket and a worksheet show as such, with a link to their own page; a deleted one says what it was; the detach button stays on the product link only (a service photo is detached from its record's page)", async () => {
    api.assetLinks.mockResolvedValue([
      link(),
      link({
        id: "l2",
        subjectType: "SERVICE_JOB",
        subjectId: "job-9",
        subjectLabel: "SZ-2026-0009",
      }),
      link({
        id: "l3",
        subjectType: "WORKSHEET",
        subjectId: "ws-4",
        subjectLabel: "MK-2026-0004",
      }),
      link({
        id: "l4",
        subjectType: "WORKSHEET",
        subjectId: "ws-5",
        subjectLabel: null,
      }),
    ]);
    renderLinks();
    expect(
      (
        await screen.findByRole("link", { name: "Hibajegy: SZ-2026-0009" })
      ).getAttribute("href"),
    ).toBe("/szerviz/hibajegyek/job-9");
    expect(
      screen
        .getByRole("link", { name: "Munkalap: MK-2026-0004" })
        .getAttribute("href"),
    ).toBe("/szerviz/munkalapok/ws-4");
    expect(screen.getByRole("link", { name: "Törölt munkalap" })).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: /^Leválasztás/ }),
    ).toHaveLength(1);
  });

  it("a failed load shows the Hungarian message for the code, not the raw error", async () => {
    api.assetLinks.mockRejectedValue(new ApiError("x", 502, "unreachable"));
    renderLinks();
    expect(
      await screen.findByText(/A fotótár most nem érhető el/),
    ).toBeTruthy();
  });
});

describe("MediaAssetLinks: attaching and detaching", () => {
  it("without the right to manage products there is no search and no detach button", async () => {
    api.assetLinks.mockResolvedValue([link()]);
    renderLinks(false);
    await screen.findByRole("link", { name: "Acropora tenuis" });
    expect(
      screen.queryByLabelText("Termék keresése a kapcsoláshoz"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Leválasztás/ })).toBeNull();
  });

  it("searches products by name after two letters, hides the products it is already on, and attaches the chosen one", async () => {
    api.assetLinks.mockResolvedValue([link()]);
    products.list.mockResolvedValue({
      items: [
        product("p1", "Acropora tenuis"),
        product("p2", "Acropora millepora"),
      ],
    });
    renderLinks();
    await screen.findByRole("link", { name: "Acropora tenuis" });
    fireEvent.change(screen.getByLabelText("Termék keresése a kapcsoláshoz"), {
      target: { value: "acro" },
    });
    const attach = await screen.findByRole("button", {
      name: "Kapcsolás: Acropora millepora",
    });
    expect(
      screen.queryByRole("button", { name: "Kapcsolás: Acropora tenuis" }),
    ).toBeNull();
    expect(products.list).toHaveBeenCalledWith("t", {
      search: "acro",
      pageSize: 6,
      page: 1,
    });
    fireEvent.click(attach);
    await waitFor(() =>
      expect(api.createLink).toHaveBeenCalledWith("t", {
        assetId: ASSET,
        subjectType: "PRODUCT",
        subjectId: "p2",
      }),
    );
    // the list is read again after the write
    await waitFor(() => expect(api.assetLinks).toHaveBeenCalledTimes(2));
  });

  it("one letter does not search", async () => {
    renderLinks();
    await screen.findByText("Ez a kép még egy termékhez sincs kapcsolva.");
    fireEvent.change(screen.getByLabelText("Termék keresése a kapcsoláshoz"), {
      target: { value: "a" },
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(products.list).not.toHaveBeenCalled();
  });

  it("asks before detaching: Cancel changes nothing, Confirm removes the link by its id and reads the list again", async () => {
    api.assetLinks.mockResolvedValue([link()]);
    renderLinks();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Leválasztás: Acropora tenuis",
      }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Leválasztod a képet a termékről?",
    });
    expect(within(question).getByText(/Acropora tenuis/)).toBeTruthy();
    fireEvent.click(within(question).getByRole("button", { name: "Mégsem" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.removeLink).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Leválasztás: Acropora tenuis" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Leválasztás",
      }),
    );
    await waitFor(() => expect(api.removeLink).toHaveBeenCalledWith("t", "l1"));
    await waitFor(() => expect(api.assetLinks).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a refused attach shows the reason and does not claim success", async () => {
    products.list.mockResolvedValue({ items: [product("p2", "Zoanthus")] });
    api.createLink.mockRejectedValue(
      new ApiError("x", 404, "subject_not_found"),
    );
    renderLinks();
    await screen.findByText("Ez a kép még egy termékhez sincs kapcsolva.");
    fireEvent.change(screen.getByLabelText("Termék keresése a kapcsoláshoz"), {
      target: { value: "zoa" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Kapcsolás: Zoanthus" }),
    );
    expect(
      await screen.findByText("Ez a termék már nincs az OS-ben."),
    ).toBeTruthy();
  });
});
