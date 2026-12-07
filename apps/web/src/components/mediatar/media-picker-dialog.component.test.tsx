import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  MediaLibraryAsset,
  MediaLibrarySearchResult,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaPickerDialog } from "./media-picker-dialog";

/** Egy kép választása a könyvtárból (os-mediatar-szerviz-foto): keresés, találatok, egy kattintás, a már kapcsoltak jelölve. */
const api = vi.hoisted(() => ({
  search: vi.fn(),
  thumbnail: vi.fn(),
  albums: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const asset = (n: number): MediaLibraryAsset => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  type: n === 3 ? "VIDEO" : "IMAGE",
  fileName: `Foto_${n}.jpg`,
  mimeType: "image/jpeg",
  takenAt: "2026-06-12T10:15:00.000Z",
  width: null,
  height: null,
  durationMs: null,
  fileSizeBytes: null,
  city: null,
  country: null,
  description: null,
  isFavorite: false,
  isOffline: false,
});
const result = (
  items: MediaLibraryAsset[],
  nextPage: number | null = null,
): MediaLibrarySearchResult => ({
  items,
  total: items.length,
  totalIsExact: nextPage === null,
  page: 1,
  nextPage,
});

beforeEach(() => {
  api.albums.mockResolvedValue([]);
  api.search.mockResolvedValue(result([asset(1), asset(2)]));
  api.thumbnail.mockResolvedValue(new Blob(["x"], { type: "image/webp" }));
  URL.createObjectURL = vi.fn(() => "blob:thumb");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderPicker = (
  over: Partial<Parameters<typeof MediaPickerDialog>[0]> = {},
) => {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <MediaPickerDialog
      token="t"
      title="Kép kapcsolása a Mediatárból"
      taken={new Set()}
      onPick={onPick}
      onClose={onClose}
      {...over}
    />,
  );
  return { onPick, onClose };
};

const ALBUMS = [
  {
    id: "00000000-0000-4000-9000-000000000001",
    name: "Mediatár próba",
    description: null,
    assetCount: 93,
    updatedAt: null,
  },
  {
    id: "00000000-0000-4000-9000-000000000002",
    name: "Eszközök",
    description: null,
    assetCount: 7,
    updatedAt: null,
  },
];

describe("MediaPickerDialog: the album", () => {
  it("waits for the albums, then searches the first one (a shared album is invisible to a search without an album), and choosing another or the own pictures searches that", async () => {
    let resolve!: (value: typeof ALBUMS) => void;
    api.albums.mockReturnValue(new Promise((r) => (resolve = r)));
    renderPicker();
    await Promise.resolve();
    expect(api.search).not.toHaveBeenCalled();
    resolve(ALBUMS);
    await screen.findByRole("button", { name: "Foto_1.jpg, kiválasztás" });
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "24",
      albumId: ALBUMS[0]!.id,
    });
    const select = screen.getByLabelText("Album") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Mediatár próba (93)",
      "Eszközök (7)",
      "Saját képek (albumon kívül)",
    ]);
    fireEvent.change(select, { target: { value: ALBUMS[1]!.id } });
    await waitFor(() =>
      expect(Object.fromEntries(api.search.mock.calls.at(-1)![1])).toEqual({
        page: "1",
        size: "24",
        albumId: ALBUMS[1]!.id,
      }),
    );
    fireEvent.change(select, { target: { value: "own" } });
    await waitFor(() =>
      expect(Object.fromEntries(api.search.mock.calls.at(-1)![1])).toEqual({
        page: "1",
        size: "24",
      }),
    );
  });

  it("when the albums cannot be loaded there is no album select and the search runs on the own pictures, as before", async () => {
    api.albums.mockRejectedValue(new ApiError("x", 502));
    renderPicker();
    await screen.findByRole("button", { name: "Foto_1.jpg, kiválasztás" });
    expect(screen.queryByLabelText("Album")).toBeNull();
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "24",
    });
  });
});

describe("MediaPickerDialog", () => {
  it("a találatokat bélyegképpel mutatja, az első kérés 24-es oldal szűrők nélkül, és egy kattintás választ (a választás nem kapcsol: a hívó dönt)", async () => {
    const { onPick } = renderPicker();
    fireEvent.click(
      await screen.findByRole("button", { name: "Foto_2.jpg, kiválasztás" }),
    );
    expect(onPick).toHaveBeenCalledWith(asset(2));
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "24",
    });
  });

  it("a keresés a fájlnévre megy, késleltetve (nem minden betű kérés), és az első oldalra áll vissza", async () => {
    renderPicker();
    await screen.findByRole("button", { name: "Foto_1.jpg, kiválasztás" });
    fireEvent.change(screen.getByLabelText("Keresés a fájlnévben"), {
      target: { value: " lehabzo " },
    });
    await waitFor(() =>
      expect(Object.fromEntries(api.search.mock.calls.at(-1)![1])).toEqual({
        page: "1",
        size: "24",
        text: "lehabzo",
      }),
    );
  });

  it("a már kapcsolt kép jelölve van és nem választható; a videó jelvényt kap", async () => {
    api.search.mockResolvedValue(result([asset(1), asset(3)]));
    const { onPick } = renderPicker({ taken: new Set([asset(1).id]) });
    const taken = await screen.findByRole("button", {
      name: "Foto_1.jpg, már kapcsolva",
    });
    expect((taken as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(taken);
    expect(onPick).not.toHaveBeenCalled();
    expect(await screen.findByText("Már kapcsolva")).toBeTruthy();
    expect(await screen.findByText("Videó")).toBeTruthy();
  });

  it("a Több kép a következő oldalt fűzi hozzá, és eltűnik az utolsó oldalon; találat nélkül ezt mondja", async () => {
    api.search
      .mockResolvedValueOnce(result([asset(1)], 2))
      .mockResolvedValueOnce(result([asset(2)]));
    renderPicker();
    await screen.findByRole("button", { name: "Foto_1.jpg, kiválasztás" });
    fireEvent.click(screen.getByRole("button", { name: "Több kép" }));
    await screen.findByRole("button", { name: "Foto_2.jpg, kiválasztás" });
    expect(
      screen.getByRole("button", { name: "Foto_1.jpg, kiválasztás" }),
    ).toBeTruthy();
    expect(Object.fromEntries(api.search.mock.calls.at(-1)![1]).page).toBe("2");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Több kép" })).toBeNull(),
    );
    cleanup();
    api.search.mockResolvedValue(result([]));
    renderPicker();
    expect(await screen.findByText("Nincs találat.")).toBeTruthy();
  });

  it("a hiba mondatban jelenik meg a kódhoz, és az Escape és a Bezárás zár", async () => {
    api.search.mockRejectedValue(new ApiError("raw", 502, "unreachable"));
    const { onClose } = renderPicker();
    expect(
      await screen.findByText(/A fotótár most nem érhető el/),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Bezárás" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
