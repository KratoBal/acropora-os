import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MediaShareLinkView } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaSharePanel } from "./media-share-panel";

/** Egy kép megosztása linkkel (os-mediatar-menu; acrobot 68170): a szabályok a felületen is látszanak, a szerver a végső őr. */
const api = vi.hoisted(() => ({
  shares: vi.fn(),
  createShare: vi.fn(),
  revokeShare: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const ASSET = "00000000-0000-4000-8000-000000000001";
const link = (over: Partial<MediaShareLinkView> = {}): MediaShareLinkView => ({
  id: "s1",
  url: "https://fotok.example.hu/share/abcDEF123_-xyz",
  assetIds: [ASSET],
  albumId: null,
  albumName: null,
  collectionId: null,
  collectionName: null,
  expiresAt: "2026-12-14T10:00:00.000Z",
  allowDownload: false,
  hasPassword: false,
  description: null,
  state: "ACTIVE",
  createdAt: "2026-12-07T10:00:00.000Z",
  createdByName: "Teszt Elek",
  revokedAt: null,
  revokedByName: null,
  ...over,
});

beforeEach(() => {
  api.shares.mockResolvedValue([]);
  api.createShare.mockResolvedValue(link());
  api.revokeShare.mockResolvedValue(link({ state: "REVOKED" }));
  // jsdom's clipboard has only a getter: it is replaced as a property, and the same double is looked at by the tests
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderPanel = () => render(<MediaSharePanel token="t" assetId={ASSET} />);

describe("MediaSharePanel: a link készítése", () => {
  it("az alapérték 7 nap, jelszó nincs, nincs letöltés-kapcsoló: a kérés pontosan ezt viszi, és a kész link címe látszik, másolható", async () => {
    renderPanel();
    await screen.findByText("Ezt a képet még nem osztotta meg senki linkkel.");
    expect(
      (screen.getByLabelText("Meddig él a link") as HTMLSelectElement).value,
    ).toBe("7");
    // THERE IS NO DOWNLOAD SWITCH (card ebb63729): a link never lets the receiver take the original, and the request never carries the field
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/le is töltheti/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Link készítése" }));
    await waitFor(() =>
      expect(api.createShare).toHaveBeenCalledWith("t", {
        assetIds: [ASSET],
        expiresInDays: 7,
      }),
    );
    expect(api.createShare.mock.calls[0]![1]).not.toHaveProperty(
      "allowDownload",
    );
    const status = await screen.findByRole("status");
    expect(
      within(status).getByText(/2026\. 12\. 14\. 11:00-ig él/),
    ).toBeTruthy();
    expect(
      (within(status).getByLabelText("A link címe") as HTMLInputElement).value,
    ).toBe("https://fotok.example.hu/share/abcDEF123_-xyz");
    fireEvent.click(within(status).getByRole("button", { name: "Másolás" }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "https://fotok.example.hu/share/abcDEF123_-xyz",
      ),
    );
    expect(await within(status).findByText("Átmásolva.")).toBeTruthy();
    // a lista újra olvasódik
    await waitFor(() => expect(api.shares).toHaveBeenCalledTimes(2));
  });

  it("a választott lejárat, a jelszó, a letöltés és a megjegyzés mennek a kérésbe; az üres jelszó és megjegyzés nem", async () => {
    renderPanel();
    await screen.findByText("Ezt a képet még nem osztotta meg senki linkkel.");
    fireEvent.change(screen.getByLabelText("Meddig él a link"), {
      target: { value: "30" },
    });
    fireEvent.change(screen.getByLabelText("Jelszó (nem kötelező)"), {
      target: { value: "titok-szo" },
    });
    fireEvent.change(
      screen.getByLabelText("Megjegyzés a linkhez (nem kötelező)"),
      {
        target: { value: "  Lehabzó fotók  " },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Link készítése" }));
    await waitFor(() =>
      expect(api.createShare).toHaveBeenCalledWith("t", {
        assetIds: [ASSET],
        expiresInDays: 30,
        password: "titok-szo",
        description: "Lehabzó fotók",
      }),
    );
  });

  it("a túl rövid jelszóval a gomb nem él, és a mondat megmondja miért (a szerver is 4 karaktert kér)", async () => {
    renderPanel();
    await screen.findByText("Ezt a képet még nem osztotta meg senki linkkel.");
    fireEvent.change(screen.getByLabelText("Jelszó (nem kötelező)"), {
      target: { value: "abc" },
    });
    expect(
      (
        screen.getByRole("button", {
          name: "Link készítése",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByText("A jelszó legalább 4 karakter.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Jelszó (nem kötelező)"), {
      target: { value: "abcd" },
    });
    expect(
      (
        screen.getByRole("button", {
          name: "Link készítése",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("a hiba mondatban jelenik meg a kódhoz (a cím nincs beállítva), és nem lesz kész-link", async () => {
    api.createShare.mockRejectedValue(
      new ApiError("raw english", 503, "not_configured"),
    );
    renderPanel();
    await screen.findByText("Ezt a képet még nem osztotta meg senki linkkel.");
    fireEvent.click(screen.getByRole("button", { name: "Link készítése" }));
    expect(await screen.findByText(/nyilvános https címe/)).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/raw english/)).toBeNull();
  });
});

describe("MediaSharePanel: a linkek és a visszavonás", () => {
  it("az állapotot, a lejáratot, a készítőt és a beállításokat mutatja; a lejárt és a visszavont linknek nincs gombja", async () => {
    api.shares.mockResolvedValue([
      link({
        id: "a",
        hasPassword: true,
        allowDownload: true,
        description: "Hírlevél",
      }),
      link({ id: "b", state: "EXPIRED" }),
      link({
        id: "c",
        state: "REVOKED",
        revokedAt: "2026-12-08T09:00:00.000Z",
        revokedByName: "Revoker",
      }),
    ]);
    renderPanel();
    expect(await screen.findByText("Aktív")).toBeTruthy();
    expect(screen.getByText("Lejárt")).toBeTruthy();
    expect(screen.getByText("Visszavonva")).toBeTruthy();
    expect(
      screen.getByText(
        /Készítette: Teszt Elek, 2026\. 12\. 07\. 11:00, jelszóval, letölthető, Hírlevél/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/visszavonta: Revoker, 2026\. 12\. 08\. 10:00/),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: /^Visszavonás: / }),
    ).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Másolás: / })).toHaveLength(
      1,
    );
  });

  it("a visszavonás előbb kérdez: a Mégsem semmit nem változtat, a Visszavonás a link azonosítójával hív, és újraolvassa a listát", async () => {
    api.shares.mockResolvedValue([link()]);
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Visszavonás: / }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Visszavonod a linket?",
    });
    expect(api.revokeShare).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Mégsem" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.revokeShare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Visszavonás: / }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Visszavonás",
      }),
    );
    await waitFor(() =>
      expect(api.revokeShare).toHaveBeenCalledWith("t", "s1"),
    );
    await waitFor(() => expect(api.shares).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a lista betöltési hibája is mondat", async () => {
    api.shares.mockRejectedValue(new ApiError("x", 403));
    renderPanel();
    expect(
      await screen.findByText("A képek megosztásához nincs jogod."),
    ).toBeTruthy();
  });
});
