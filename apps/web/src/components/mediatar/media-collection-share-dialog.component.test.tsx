import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MediaCollectionView, MediaShareLinkView } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaCollectionShareDialog } from "./media-collection-share-dialog";

/** Egy gyűjtemény megosztása linkkel (93949ded): a pillanatkép kimondva, a szabályok, a gyűjtemény linkjei és a visszavonás. */
const api = vi.hoisted(() => ({
  shares: vi.fn(),
  createCollectionShare: vi.fn(),
  revokeShare: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const collection = (
  over: Partial<MediaCollectionView> = {},
): MediaCollectionView => ({
  id: "c-doktor",
  name: "Doktorhalak",
  description: null,
  expression: { match: "any", terms: [{ kind: "TAXON", key: "SURGEONFISH" }] },
  total: 3,
  included: 0,
  excluded: 0,
  createdByName: "Anna",
  createdAt: "2026-12-08T10:00:00.000Z",
  updatedAt: "2026-12-08T10:00:00.000Z",
  ...over,
});
const link = (over: Partial<MediaShareLinkView> = {}): MediaShareLinkView => ({
  id: "s1",
  url: "https://fotok.example.hu/share/abcDEF123_-xyz",
  assetIds: ["a1", "a2", "a3"],
  albumId: null,
  albumName: null,
  collectionId: "c-doktor",
  collectionName: "Doktorhalak",
  expiresAt: "2026-12-15T10:00:00.000Z",
  allowDownload: false,
  hasPassword: false,
  description: null,
  state: "ACTIVE",
  createdAt: "2026-12-08T10:00:00.000Z",
  createdByName: "Teszt Elek",
  revokedAt: null,
  revokedByName: null,
  ...over,
});

beforeEach(() => {
  api.shares.mockResolvedValue([]);
  api.createCollectionShare.mockResolvedValue(link());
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

const renderDialog = (
  over: Partial<MediaCollectionView> = {},
  onClose = vi.fn(),
) => {
  render(
    <MediaCollectionShareDialog
      token="t"
      collection={collection(over)}
      onClose={onClose}
    />,
  );
  return onClose;
};

describe("MediaCollectionShareDialog: a pillanatkép kimondva", () => {
  it("a gyűjtemény nevével és a mostani képszámmal nyílik, és kimondja: a link nem követi a gyűjteményt (a később betett nem látszik, a később kivett a lejáratig látszik), ezért vissza kell vonni", async () => {
    renderDialog();
    const dialog = await screen.findByRole("dialog", {
      name: "Gyűjtemény megosztása linkkel",
    });
    expect(within(dialog).getByText(/Doktorhalak/)).toBeTruthy();
    expect(
      within(dialog).getByText("A link a gyűjtemény mostani 3 képét mutatja."),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        /Ez pillanatkép: ami később kerül a gyűjteménybe/,
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(/ami kikerül belőle, a lejáratig/),
    ).toBeTruthy();
    expect(within(dialog).getByText(/vond vissza a linket/)).toBeTruthy();
    // a szabály nem ad privát látszatot: a gyűjtemény csak csoportosít
    expect(screen.queryByText(/privát/i)).toBeNull();
  });
});

describe("MediaCollectionShareDialog: a link készítése", () => {
  it("az alapérték 7 nap; a kérés a gyűjtemény azonosítójához megy a közös mezőkkel (lejárat, jelszó, megjegyzés), képek és album nélkül; a kész link címe látszik és másolható", async () => {
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Meddig él a link"), {
      target: { value: "14" },
    });
    fireEvent.change(screen.getByLabelText("Jelszó (nem kötelező)"), {
      target: { value: "titok-szo" },
    });
    fireEvent.change(
      screen.getByLabelText("Megjegyzés a linkhez (nem kötelező)"),
      { target: { value: "  Partnernek  " } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Link készítése" }));
    await screen.findByRole("status");
    expect(api.createCollectionShare).toHaveBeenCalledTimes(1);
    expect(api.createCollectionShare).toHaveBeenCalledWith("t", "c-doktor", {
      expiresInDays: 14,
      password: "titok-szo",
      description: "Partnernek",
    });
    expect(
      (screen.getByLabelText("A link címe") as HTMLInputElement).value,
    ).toBe("https://fotok.example.hu/share/abcDEF123_-xyz");
    fireEvent.click(screen.getByRole("button", { name: "Másolás" }));
    await screen.findByText("Átmásolva.");
  });

  it("az alapérték 7 nap, és a jelszó nélküli kérés nem visz jelszót", async () => {
    renderDialog();
    expect(
      ((await screen.findByLabelText("Meddig él a link")) as HTMLSelectElement)
        .value,
    ).toBe("7");
    fireEvent.click(screen.getByRole("button", { name: "Link készítése" }));
    await waitFor(() => expect(api.createCollectionShare).toHaveBeenCalled());
    expect(api.createCollectionShare).toHaveBeenCalledWith("t", "c-doktor", {
      expiresInDays: 7,
    });
  });

  it("a szerver hibája mondat, nem a szerver szövege; a gyűjtemény-hibáknak saját mondatuk van", async () => {
    for (const [status, code, expected] of [
      [400, "collection_too_large", /legfeljebb 50/],
      [400, "collection_empty", /nincs megosztható kép/],
      [403, undefined, /nincs jogod/],
      [502, "unreachable", /fotótár most nem érhető el/],
    ] as const) {
      api.createCollectionShare.mockRejectedValue(
        new ApiError("raw english", status, code),
      );
      const view = render(
        <MediaCollectionShareDialog
          token="t"
          collection={collection()}
          onClose={() => {}}
        />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Link készítése" }),
      );
      await screen.findByText(expected);
      expect(screen.queryByText(/raw english/)).toBeNull();
      view.unmount();
    }
  });
});

describe("MediaCollectionShareDialog: üres és túl nagy gyűjtemény", () => {
  it("üres gyűjteménynél nincs űrlap, csak a mondat", async () => {
    renderDialog({ total: 0 });
    await screen.findByText("A gyűjteményben nincs megosztható kép.");
    expect(screen.queryByRole("button", { name: "Link készítése" })).toBeNull();
  });

  it("50 kép még link, 51 már nem: ott nincs űrlap, a mondat a számot és a határt mondja, és a meglévő linkek látszanak", async () => {
    renderDialog({ total: 50 });
    expect(
      await screen.findByRole("button", { name: "Link készítése" }),
    ).toBeTruthy();
    cleanup();
    api.shares.mockResolvedValue([link()]);
    renderDialog({ total: 51 });
    await screen.findByText(
      "A gyűjteményben 51 kép van: egy link legfeljebb 50 képet mutat.",
    );
    expect(screen.queryByRole("button", { name: "Link készítése" })).toBeNull();
    await screen.findByText(/Gyűjtemény: Doktorhalak, 3 kép \(pillanatkép\)/);
  });
});

describe("MediaCollectionShareDialog: a gyűjtemény linkjei", () => {
  it("csak ennek a gyűjteménynek a linkjeit listázza (másik gyűjtemény, album és képes link nem), a gyűjtemény nevével és a kiment képek számával", async () => {
    api.shares.mockResolvedValue([
      link({ id: "s1" }),
      link({
        id: "s2",
        collectionId: "c-masik",
        collectionName: "Bohóchalak",
      }),
      link({ id: "s3", collectionId: null, collectionName: null }),
      link({
        id: "s4",
        collectionId: null,
        collectionName: null,
        albumId: "al",
        albumName: "Korallok",
        assetIds: [],
      }),
    ]);
    renderDialog();
    await screen.findByText(/Gyűjtemény: Doktorhalak, 3 kép \(pillanatkép\)/);
    expect(screen.queryByText(/Bohóchalak/)).toBeNull();
    expect(screen.queryByText(/Album: Korallok/)).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("a visszavonás előbb kérdez, és csak a megerősítésre vonja vissza; a kérdés a gyűjtemény linkjéről szól", async () => {
    api.shares.mockResolvedValue([link()]);
    renderDialog();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Visszavonás: / }),
    );
    expect(api.revokeShare).not.toHaveBeenCalled();
    await screen.findByText("Visszavonod a linket?");
    expect(
      screen.getByText(/nem látja a gyűjtemény képeit ezen a linken/),
    ).toBeTruthy();
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "Visszavonás" })
        .find((b) => b.closest('[role="alertdialog"], [role="dialog"]'))!,
    );
    await waitFor(() =>
      expect(api.revokeShare).toHaveBeenCalledWith("t", "s1"),
    );
  });

  it("a visszavont link állapotot mutat, gomb nélkül; a lista betöltési hibája mondat", async () => {
    api.shares.mockResolvedValue([
      link({
        state: "REVOKED",
        revokedAt: "2026-12-09T10:00:00.000Z",
        revokedByName: "Anna",
      }),
    ]);
    const view = render(
      <MediaCollectionShareDialog
        token="t"
        collection={collection()}
        onClose={() => {}}
      />,
    );
    await screen.findByText(/visszavonta: Anna/);
    expect(screen.queryByRole("button", { name: /^Visszavonás: / })).toBeNull();
    view.unmount();
    api.shares.mockRejectedValue(new ApiError("raw", 403));
    render(
      <MediaCollectionShareDialog
        token="t"
        collection={collection()}
        onClose={() => {}}
      />,
    );
    await screen.findByText(/nincs jogod/);
  });
});

describe("MediaCollectionShareDialog: zárás", () => {
  it("az Escape bezárja, a háttér is, a tartalma nem", async () => {
    const onClose = renderDialog();
    await screen.findByRole("dialog");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Bezárás" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
