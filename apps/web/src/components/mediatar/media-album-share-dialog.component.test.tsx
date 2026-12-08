import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MediaLibraryAlbum, MediaShareLinkView } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaAlbumShareDialog } from "./media-album-share-dialog";

/** Egy album megosztása linkkel (os-mediatar-menu; acrobot 68222): az album-választó, a szabályok és a visszavonás. */
const api = vi.hoisted(() => ({
  albums: vi.fn(),
  albumShares: vi.fn(),
  createShare: vi.fn(),
  revokeShare: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const ALBUMS: MediaLibraryAlbum[] = [
  {
    id: "00000000-0000-4000-9000-000000000001",
    name: "Korallok",
    description: null,
    assetCount: 12,
    updatedAt: "2026-12-01T10:00:00.000Z",
  },
  {
    id: "00000000-0000-4000-9000-000000000002",
    name: "Üres album",
    description: null,
    assetCount: 0,
    updatedAt: null,
  },
];
const link = (over: Partial<MediaShareLinkView> = {}): MediaShareLinkView => ({
  id: "s1",
  url: "https://fotok.example.hu/share/abcDEF123_-xyz",
  assetIds: [],
  albumId: ALBUMS[0]!.id,
  albumName: "Korallok",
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
  api.albums.mockResolvedValue(ALBUMS);
  api.albumShares.mockResolvedValue([]);
  api.createShare.mockResolvedValue(link());
  api.revokeShare.mockResolvedValue(link({ state: "REVOKED" }));
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderDialog = (onClose = vi.fn()) => {
  render(<MediaAlbumShareDialog token="t" onClose={onClose} />);
  return onClose;
};

describe("MediaAlbumShareDialog: az album-választó", () => {
  it("felsorolja az albumokat a nevükkel és a képszámukkal, az üres album nem választható, és kimondja, hogy az album linkje az albumot úgy mutatja, ahogy éppen van", async () => {
    renderDialog();
    const select = (await screen.findByLabelText("Album")) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3));
    const options = [...select.options];
    expect(options.map((o) => o.textContent)).toEqual([
      "Válassz albumot",
      "Korallok (12 kép)",
      "Üres album (0 kép)",
    ]);
    expect(options[2]!.disabled).toBe(true);
    expect(
      screen.getByText(/ami a link lejártáig az albumba kerül, azt is látja/),
    ).toBeTruthy();
    // az űrlap addig nincs, amíg nincs album
    expect(screen.queryByRole("button", { name: "Link készítése" })).toBeNull();
  });

  it("a fotótárban album nélkül ezt mondja", async () => {
    api.albums.mockResolvedValue([]);
    renderDialog();
    expect(
      await screen.findByText("A fotótárban még nincs album."),
    ).toBeTruthy();
  });

  it("az albumok betöltési hibája mondat, és nem a szerver szövege", async () => {
    api.albums.mockRejectedValue(
      new ApiError("raw english", 502, "unreachable"),
    );
    renderDialog();
    expect(
      await screen.findByText(/A fotótár most nem érhető el/),
    ).toBeTruthy();
    expect(screen.queryByText(/raw english/)).toBeNull();
  });
});

const ACK = /Tudom, hogy amit a lejáratig az albumba tesznek/;

/** Az első albumot választja, és megvárja az űrlapot. */
async function chooseAlbum() {
  const select = await screen.findByLabelText("Album");
  await waitFor(() =>
    expect((select as HTMLSelectElement).options.length).toBe(3),
  );
  fireEvent.change(select, { target: { value: ALBUMS[0]!.id } });
  await screen.findByRole("button", { name: "Link készítése" });
}

describe("MediaAlbumShareDialog: a link készítése", () => {
  it("az alapérték 3 nap, és a gomb nem él a tudomásulvétel jelölőnégyzete nélkül; kipipálva a kérés az albumId-t és a tudomásulvételt viszi (képek nélkül), tiltott letöltéssel, és a kész link címe látszik", async () => {
    renderDialog();
    await chooseAlbum();
    expect(
      (screen.getByLabelText("Meddig él a link") as HTMLSelectElement).value,
    ).toBe("3");
    const button = screen.getByRole("button", {
      name: "Link készítése",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(api.createShare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(ACK));
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.createShare).toHaveBeenCalledWith("t", {
        albumId: ALBUMS[0]!.id,
        acknowledgeLiveAlbum: true,
        expiresInDays: 3,
      }),
    );
    expect(api.createShare.mock.calls[0]![1]).not.toHaveProperty("assetIds");
    expect(api.createShare.mock.calls[0]![1]).not.toHaveProperty(
      "allowDownload",
    );
    expect(screen.queryByLabelText(/le is töltheti/)).toBeNull();
    const status = await screen.findByRole("status");
    expect(
      (within(status).getByLabelText("A link címe") as HTMLInputElement).value,
    ).toBe("https://fotok.example.hu/share/abcDEF123_-xyz");
    await waitFor(() => expect(api.albumShares).toHaveBeenCalledTimes(2));
  });

  it("egy másik album választása új űrlapot ad: a jelölőnégyzet újra üres (a tudomásulvétel albumonként kell)", async () => {
    api.albums.mockResolvedValue([
      ...ALBUMS,
      {
        ...ALBUMS[0]!,
        id: "00000000-0000-4000-9000-000000000009",
        name: "Eszközök",
      },
    ]);
    renderDialog();
    const select = (await screen.findByLabelText("Album")) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(4));
    fireEvent.change(select, { target: { value: ALBUMS[0]!.id } });
    fireEvent.click(await screen.findByLabelText(ACK));
    expect((screen.getByLabelText(ACK) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(select, {
      target: { value: "00000000-0000-4000-9000-000000000009" },
    });
    expect((screen.getByLabelText(ACK) as HTMLInputElement).checked).toBe(
      false,
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Link készítése",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("a választott lejárat, jelszó, letöltés és megjegyzés ugyanúgy mennek a kérésbe, mint a kép linkjénél", async () => {
    renderDialog();
    await chooseAlbum();
    fireEvent.change(screen.getByLabelText("Meddig él a link"), {
      target: { value: "30" },
    });
    fireEvent.change(screen.getByLabelText("Jelszó (nem kötelező)"), {
      target: { value: "titok-szo" },
    });
    fireEvent.change(
      screen.getByLabelText("Megjegyzés a linkhez (nem kötelező)"),
      {
        target: { value: "Hírlevél" },
      },
    );
    fireEvent.click(screen.getByLabelText(ACK));
    fireEvent.click(screen.getByRole("button", { name: "Link készítése" }));
    await waitFor(() =>
      expect(api.createShare).toHaveBeenCalledWith("t", {
        albumId: ALBUMS[0]!.id,
        acknowledgeLiveAlbum: true,
        expiresInDays: 30,
        password: "titok-szo",
        description: "Hírlevél",
      }),
    );
  });

  it("a hiba mondatban jelenik meg (az album közben eltűnt a fotótárból), és nem lesz kész-link", async () => {
    api.createShare.mockRejectedValue(new ApiError("raw", 404, "not_found"));
    renderDialog();
    await chooseAlbum();
    fireEvent.click(screen.getByLabelText(ACK));
    fireEvent.click(screen.getByRole("button", { name: "Link készítése" }));
    expect(
      await screen.findByText("Ez a kép vagy link már nincs meg."),
    ).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a szerver tudomásulvétel-hibája (a felület mellett kérő hívó) mondatként jelenik meg", async () => {
    api.createShare.mockRejectedValue(
      new ApiError("raw", 400, "acknowledgement_required"),
    );
    renderDialog();
    await chooseAlbum();
    fireEvent.click(screen.getByLabelText(ACK));
    fireEvent.click(screen.getByRole("button", { name: "Link készítése" }));
    expect(
      await screen.findByText(/a tudomásulvételt ki kell pipálni/),
    ).toBeTruthy();
  });
});

describe("MediaAlbumShareDialog: az album-linkek és a visszavonás", () => {
  it("a linkeket az album nevével mutatja, és csak az album-linkeket kéri", async () => {
    api.albumShares.mockResolvedValue([link()]);
    renderDialog();
    expect(await screen.findByText("Album: Korallok")).toBeTruthy();
    expect(screen.getByText("Aktív")).toBeTruthy();
    expect(api.albumShares).toHaveBeenCalledWith("t", expect.anything());
  });

  it("a visszavonás előbb kérdez: a Mégsem semmit nem változtat, a Visszavonás a link azonosítójával hív, és újraolvassa a listát", async () => {
    api.albumShares.mockResolvedValue([link()]);
    renderDialog();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Visszavonás: / }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Visszavonod a linket?",
    });
    expect(api.revokeShare).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Mégsem" }));
    expect(api.revokeShare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Visszavonás: / }));
    fireEvent.click(
      within(
        await screen.findByRole("dialog", { name: "Visszavonod a linket?" }),
      ).getByRole("button", {
        name: "Visszavonás",
      }),
    );
    await waitFor(() =>
      expect(api.revokeShare).toHaveBeenCalledWith("t", "s1"),
    );
    await waitFor(() => expect(api.albumShares).toHaveBeenCalledTimes(2));
  });
});

describe("MediaAlbumShareDialog: zárás", () => {
  it("az Escape és a Bezárás zár; a visszavonás kérdése fölött az Escape csak a kérdést zárja", async () => {
    api.albumShares.mockResolvedValue([link()]);
    const onClose = renderDialog();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Visszavonás: / }),
    );
    await screen.findByRole("dialog", { name: "Visszavonod a linket?" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Visszavonod a linket?" }),
      ).toBeNull(),
    );
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Bezárás" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
