import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { MediaTagView } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import {
  BLOB_URL_LIFETIME_MS,
  MediaDownloadPanel,
  saveBlob,
} from "./media-download-panel";

/** Egy kép letöltése eredeti méretben (39bb3232; barracuda felmérése, 4. szakasz): a tisztított másolat mindenkinek, az eredeti csak a szűk jognak. */
const api = vi.hoisted(() => ({
  download: vi.fn(),
  assetTags: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const ASSET = "00000000-0000-4000-8000-000000000001";
const tag = (over: Partial<MediaTagView> = {}): MediaTagView => ({
  id: "t1",
  kind: "PERSON",
  key: "NONE",
  level: null,
  confidence: null,
  source: "AI",
  rejected: false,
  ...over,
});

/** Lets the pending answer be applied before a test asserts that NOTHING appeared (a "not there" read too early is true whatever the code does). */
const settle = () =>
  act(async () => {
    // long enough for React's own scheduling of the answer's state update (a bare timer tick is not)
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

const created = vi.fn(() => "blob:letoltes");
const revoked = vi.fn();
let clicked: Array<{ href: string; download: string }> = [];

beforeEach(() => {
  api.assetTags.mockResolvedValue([]);
  api.download.mockResolvedValue({
    blob: new Blob(["x"]),
    fileName: "Császár-tisztitott.jpg",
  });
  clicked = [];
  Object.defineProperty(URL, "createObjectURL", {
    value: created,
    configurable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    value: revoked,
    configurable: true,
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push({ href: this.href, download: this.download });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const renderPanel = (
  over: { canShare?: boolean; assetType?: string; checkFace?: boolean } = {},
) =>
  render(
    <MediaDownloadPanel
      token="t"
      assetId={ASSET}
      assetType={over.assetType ?? "IMAGE"}
      canShare={over.canShare ?? false}
      checkFace={over.checkFace ?? true}
    />,
  );

describe("MediaDownloadPanel: a tisztított másolat", () => {
  it("a gomb a TISZTÍTOTT másolatot kéri, a böngésző a szerver adta néven menti, a blob-címet felszabadítja, és kiírja, mi lett mentve", async () => {
    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Letöltés (tisztított)" }),
    );
    await waitFor(() =>
      expect(api.download).toHaveBeenCalledWith("t", ASSET, "CLEANED"),
    );
    await screen.findByText("Letöltve: Császár-tisztitott.jpg");
    expect(clicked).toEqual([
      { href: "blob:letoltes", download: "Császár-tisztitott.jpg" },
    ]);
    // the address is NOT released at the click (the timing is its own test, below)
    expect(revoked).not.toHaveBeenCalled();
    // minden letöltés naplóba kerül: a felület ki is mondja, és megmondja, mi marad ki a másolatból
    expect(screen.getByText(/Minden letöltés naplóba kerül/)).toBeTruthy();
    expect(
      screen.getByText(
        /helyadat, a készülék, a szerző és a szabad szöveg kikerül/,
      ),
    ).toBeTruthy();
  });

  it("az eredeti gombja a szűk jog nélkül NINCS a lapon (nem csak tiltott): a gomb és a magyarázata sem jelenik meg", () => {
    renderPanel({ canShare: false });
    expect(
      screen.queryByRole("button", { name: /Eredeti letöltése/ }),
    ).toBeNull();
    expect(screen.queryByText(/metaadattal/)).toBeNull();
    expect(api.download).not.toHaveBeenCalled();
  });

  it("a szerver elutasítása (a kép nem tisztítható biztosan) a szerver magyar mondatával látszik, és semmi nem mentődik", async () => {
    api.download.mockRejectedValue(
      new ApiError(
        "A kép adatai nem olvashatók biztosan, ezért tisztított másolatot nem adok.",
        422,
      ),
    );
    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Letöltés (tisztított)" }),
    );
    await screen.findByText(/nem olvashatók biztosan/);
    expect(clicked).toEqual([]);
    expect(screen.queryByText(/Letöltve:/)).toBeNull();
    // a gomb újra használható
    expect(
      (
        screen.getByRole("button", {
          name: "Letöltés (tisztított)",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("egy nem ApiError hiba általános mondatot kap, nem a nyers üzenetet", async () => {
    api.download.mockRejectedValue(
      new TypeError("Failed to fetch https://belso.example/x"),
    );
    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Letöltés (tisztított)" }),
    );
    await screen.findByText("A letöltés nem sikerült. Próbáld újra.");
    expect(screen.queryByText(/belso\.example/)).toBeNull();
  });

  it("letöltés közben mindkét gomb tiltva van (egy kérés egyszerre)", async () => {
    let finish: (value: { blob: Blob; fileName: string }) => void = () =>
      undefined;
    api.download.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderPanel({ canShare: true });
    fireEvent.click(
      screen.getByRole("button", { name: "Letöltés (tisztított)" }),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("button")
          .every((b) => (b as HTMLButtonElement).disabled),
      ).toBe(true),
    );
    finish({ blob: new Blob(["x"]), fileName: "a.jpg" });
    await screen.findByText("Letöltve: a.jpg");
  });
});

describe("MediaDownloadPanel: az eredeti, a szűk jognak", () => {
  it("mediatar.share joggal ott a gomb, az eredetit kéri, és a helyadat és a készülék adata figyelmeztetésben áll", async () => {
    renderPanel({ canShare: true });
    expect(screen.getByText(/felvétel helye és a készülék adata/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Eredeti letöltése (metaadattal)" }),
    );
    await waitFor(() =>
      expect(api.download).toHaveBeenCalledWith("t", ASSET, "ORIGINAL"),
    );
    await screen.findByText(/Letöltve:/);
  });

  it("a videóra a tisztított gomb nincs (a tisztító nem ismeri), a szűk jogúnak az eredeti van, másnak csak a magyarázat", () => {
    const { unmount } = renderPanel({ assetType: "VIDEO", canShare: true });
    expect(
      screen.queryByRole("button", { name: "Letöltés (tisztított)" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Eredeti letöltése (metaadattal)" }),
    ).toBeTruthy();
    unmount();
    renderPanel({ assetType: "VIDEO", canShare: false });
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(
      screen.getByText(/Videót csak az eredetiben lehet letölteni/),
    ).toBeTruthy();
  });
});

describe("MediaDownloadPanel: a felismerhető arc (barracuda)", () => {
  it("címke-szótár nélkül (a címkék képernyője nincs) a kép címkéit meg sem kéri, és figyelmeztetés sincs", async () => {
    api.assetTags.mockResolvedValue([tag({ key: "RECOGNIZABLE_FACE" })]);
    renderPanel({ checkFace: false });
    expect(
      screen.getByRole("button", { name: "Letöltés (tisztított)" }),
    ).toBeTruthy();
    await settle();
    expect(api.assetTags).not.toHaveBeenCalled();
    expect(screen.queryByText("Ezen a képen felismerhető arc van")).toBeNull();
  });

  it("a RECOGNIZABLE_FACE jelölés figyelmeztetést ad; az elutasított jelölés, a más jelölés és a címkék olvasásának hibája nem", async () => {
    api.assetTags.mockResolvedValue([tag({ key: "RECOGNIZABLE_FACE" })]);
    const first = renderPanel();
    await screen.findByText("Ezen a képen felismerhető arc van");
    first.unmount();

    api.assetTags.mockResolvedValue([
      tag({ key: "RECOGNIZABLE_FACE", rejected: true }),
    ]);
    const second = renderPanel();
    await waitFor(() => expect(api.assetTags).toHaveBeenCalledTimes(2));
    await settle();
    expect(screen.queryByText("Ezen a képen felismerhető arc van")).toBeNull();
    second.unmount();

    api.assetTags.mockResolvedValue([tag({ key: "PRESENT" })]);
    const third = renderPanel();
    await waitFor(() => expect(api.assetTags).toHaveBeenCalledTimes(3));
    await settle();
    expect(screen.queryByText("Ezen a képen felismerhető arc van")).toBeNull();
    third.unmount();

    api.assetTags.mockRejectedValue(new Error("down"));
    renderPanel();
    await waitFor(() => expect(api.assetTags).toHaveBeenCalledTimes(4));
    await settle();
    expect(screen.queryByText("Ezen a képen felismerhető arc van")).toBeNull();
    // és a letöltés a címkék nélkül is megy
    expect(
      screen.getByRole("button", { name: "Letöltés (tisztított)" }),
    ).toBeTruthy();
  });
});

describe("saveBlob: the blob address outlives the click (barracuda, #3319)", () => {
  it("is NOT revoked at the click or a moment after (a browser starts the download later: an address revoked at once can cut it short on Safari, iOS and iPadOS above all), and is revoked once, after the lifetime", () => {
    vi.useFakeTimers();
    try {
      saveBlob(new Blob(["x"]), "a.jpg");
      expect(clicked).toEqual([{ href: "blob:letoltes", download: "a.jpg" }]);
      expect(revoked).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5_000);
      expect(revoked).not.toHaveBeenCalled();
      vi.advanceTimersByTime(BLOB_URL_LIFETIME_MS - 5_001);
      expect(revoked).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(revoked).toHaveBeenCalledTimes(1);
      expect(revoked).toHaveBeenCalledWith("blob:letoltes");
      vi.advanceTimersByTime(BLOB_URL_LIFETIME_MS * 2);
      expect(revoked).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the lifetime is seconds, not milliseconds: at least five", () => {
    expect(BLOB_URL_LIFETIME_MS).toBeGreaterThanOrEqual(5_000);
  });
});
