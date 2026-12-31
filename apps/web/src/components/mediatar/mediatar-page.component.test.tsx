import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MediaLibraryAsset,
  MediaLibrarySearchResult,
  MediaLibraryStatus,
  MediaTagVocabulary,
  Session,
  UserRole,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediatarPage } from "./mediatar-page";

/** A Mediatár képernyője (os-mediatar-menu, 2. szelet). */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  search: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  usePathname: () => "/mediatar",
  useSearchParams: () => navigation.search,
}));

const api = vi.hoisted(() => ({
  status: vi.fn(),
  search: vi.fn(),
  thumbnail: vi.fn(),
  assetLinks: vi.fn(),
  createLink: vi.fn(),
  removeLink: vi.fn(),
  tagVocabulary: vi.fn(),
  assetTags: vi.fn(),
  shares: vi.fn(),
  albums: vi.fn(),
  albumShares: vi.fn(),
  taggingUsage: vi.fn(),
  taggingBatches: vi.fn(),
  taggingProgress: vi.fn(),
  uploadStatus: vi.fn(),
  upload: vi.fn(),
  videoStatus: vi.fn(),
  videoInit: vi.fn(),
  videoGet: vi.fn(),
  videoPutChunk: vi.fn(),
  videoComplete: vi.fn(),
  videoAbort: vi.fn(),
  collections: vi.fn(),
  assetProject: vi.fn(),
  collectionAssets: vi.fn(),
  assetCollections: vi.fn(),
  createCollection: vi.fn(),
  updateCollection: vi.fn(),
  removeCollection: vi.fn(),
  setCollectionMember: vi.fn(),
  clearCollectionMember: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));
vi.mock("@/lib/api/products", () => ({
  productApi: { list: vi.fn().mockResolvedValue({ items: [] }) },
}));

const auth = vi.hoisted(() => ({
  role: "MANAGER" as UserRole,
  // a person's own list instead of the role's (a right taken from them one by one)
  permissions: undefined as string[] | undefined,
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      id: "s",
      token: "token-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "u",
        email: "u@acropora.local",
        displayName: "U",
        role: auth.role,
        customerId: null,
        supplierId: null,
        ...(auth.permissions ? { permissions: auth.permissions } : {}),
      },
    } as Session,
  }),
}));

const asset = (
  n: number,
  over: Partial<MediaLibraryAsset> = {},
): MediaLibraryAsset => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  type: "IMAGE",
  fileName: `Acropora_${n}.jpg`,
  mimeType: "image/jpeg",
  takenAt: "2026-06-12T10:15:00.000Z",
  width: 4032,
  height: 3024,
  durationMs: null,
  fileSizeBytes: 4_100_000,
  city: "Szeged",
  country: "Magyarország",
  description: "Demo: Acropora",
  isFavorite: false,
  isOffline: false,
  ...over,
});

const result = (
  items: MediaLibraryAsset[],
  total = items.length,
  over: Partial<MediaLibrarySearchResult> = {},
): MediaLibrarySearchResult => ({
  items,
  total,
  totalIsExact: true,
  page: 1,
  nextPage: null,
  ...over,
});

const TAG_VOCABULARY: MediaTagVocabulary = {
  version: "media-vocabulary/v1",
  taxon: {
    selection: "multi",
    entries: [{ key: "ACROPORA", labelHu: "Acropora", level: "GENUS" }],
  },
  equipment: {
    selection: "multi",
    entries: [{ key: "VILAGITAS", labelHu: "Világítás" }],
  },
  scene: { selection: "single", entries: [] },
  quality: { selection: "single", entries: [] },
  person: { selection: "single", entries: [] },
};

const STATUS: MediaLibraryStatus = {
  ok: true,
  version: "3.4.2",
  errorCode: null,
  mode: "live",
  smartSearch: false,
};

/** A controllable IntersectionObserver: `visible()` reports every observed element as on screen (the page asks for thumbnails only then). */
const observers = vi.hoisted(() => ({
  callbacks: [] as Array<() => void>,
  /** every element an observer was asked to watch: a test waits on these before it fires (the page has other observers too) */
  targets: [] as Element[],
  auto: true,
}));
class FakeObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {
    const fire = () =>
      this.callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    if (observers.auto) queueMicrotask(fire);
    else observers.callbacks.push(fire);
  }
  observe(target: Element) {
    observers.targets.push(target);
  }
  disconnect() {}
  unobserve() {}
}

beforeEach(() => {
  observers.auto = true;
  observers.callbacks = [];
  observers.targets = [];
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  navigation.search = new URLSearchParams();
  auth.role = "MANAGER";
  auth.permissions = undefined;
  api.status.mockResolvedValue(STATUS);
  // the upload (56d7a410) is off unless a test turns it on; its panel has its own tests in media-upload-panel.component.test.tsx
  api.uploadStatus.mockResolvedValue({
    enabled: false,
    kinds: ["jpeg", "png", "heic", "webp"],
    maxBytes: 52_428_800,
    maxPixels: 100_000_000,
    albumId: null,
  });
  // the video panel (task os-mediatar-video-feltoltes) shows itself only when its own status says on; its tests are in media-video-upload-panel.component.test.tsx
  api.videoStatus.mockResolvedValue({ enabled: false, current: null });
  // the tagging panel (mediatar-cimkezes-allapot) loads with the page; its own tests are in media-tagging-status.component.test.tsx
  api.taggingUsage.mockResolvedValue({
    day: "2026-12-07",
    calls: 0,
    limit: 200,
    inputTokens: 0,
    outputTokens: 0,
  });
  api.taggingBatches.mockResolvedValue([]);
  api.taggingProgress.mockResolvedValue({ albumSet: false, processed: 0 });
  api.search.mockResolvedValue(
    result([
      asset(1),
      asset(2, { type: "VIDEO", durationMs: 12_000, fileName: "Clip_2.mp4" }),
    ]),
  );
  api.thumbnail.mockResolvedValue(new Blob(["x"], { type: "image/jpeg" }));
  api.assetLinks.mockResolvedValue([]);
  // the tags are off until the server has the vocabulary route: 404 by default
  api.tagVocabulary.mockRejectedValue(new ApiError("x", 404));
  api.assetTags.mockResolvedValue([]);
  api.shares.mockResolvedValue([]);
  api.albums.mockResolvedValue([]);
  api.albumShares.mockResolvedValue([]);
  // the collections (b4058c7e): none unless a test brings some; their own tests are in media-collections.component.test.tsx
  api.collections.mockResolvedValue([]);
  api.assetCollections.mockResolvedValue([]);
  // the open picture's project line (mediatar-projektek-s3): none by default; its own tests are in media-asset-project.component.test.tsx
  api.assetProject.mockResolvedValue(null);
  URL.createObjectURL = vi.fn(() => "blob:thumb");
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  // unmount first and let the pending microtasks settle, so a late thumbnail request of this test cannot count in the next one
  cleanup();
  await Promise.resolve();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("MediatarPage: the results", () => {
  it("lists the assets with their name and date, asks the API for each thumbnail, and shows the total", async () => {
    render(<MediatarPage />);
    expect(await screen.findByText("Acropora_1.jpg")).toBeTruthy();
    expect(screen.getByText("Clip_2.mp4")).toBeTruthy();
    expect(screen.getAllByText("2026. 06. 12. 10:15").length).toBe(2);
    expect(screen.getByText("▶ 0:12")).toBeTruthy();
    expect(screen.getByText("2 találat")).toBeTruthy();
    await waitFor(() => expect(api.thumbnail).toHaveBeenCalledTimes(2));
    expect(api.thumbnail.mock.calls.map((c) => c[2])).toEqual([
      "thumbnail",
      "thumbnail",
    ]);
    expect(api.thumbnail.mock.calls[0]![0]).toBe("token-1");
    // the first request: page 1 with the page size, no filters
    expect(api.search.mock.calls[0]![1].toString()).toBe("page=1&size=48");
  });

  it("says so when the library is empty, and offers clearing only when filters are on", async () => {
    api.search.mockResolvedValue(result([]));
    const { unmount } = render(<MediatarPage />);
    expect(await screen.findByText("A fotótár üres")).toBeTruthy();
    expect(screen.queryByText("Szűrők törlése")).toBeNull();
    unmount();
    navigation.search = new URLSearchParams("type=VIDEO");
    render(<MediatarPage />);
    expect(await screen.findByText("Nincs találat")).toBeTruthy();
    fireEvent.click(screen.getAllByText("Szűrők törlése")[0]!);
    expect(navigation.replace).toHaveBeenCalledWith("/mediatar", {
      scroll: false,
    });
  });

  it('says "több mint" while there is a next page (the library does not give the whole count), and the exact count on the last page', async () => {
    api.search.mockResolvedValue(
      result([asset(1), asset(2)], 48, {
        totalIsExact: false,
        nextPage: 2,
      }),
    );
    const first = render(<MediatarPage />);
    expect(await screen.findByText("több mint 48 találat")).toBeTruthy();
    // the pager offers the next page, and does NOT call the pages known so far a total: "1. oldal", never "1. / 2 oldal" (card 4ddd7996)
    expect(screen.getByRole("button", { name: /Következő/ })).toBeTruthy();
    expect(screen.getAllByText("1. oldal").length).toBeGreaterThan(0);
    expect(screen.queryByText(/1\. \/ 2 oldal/)).toBeNull();
    first.unmount();
    api.search.mockResolvedValue(result([asset(1), asset(2)], 50, { page: 2 }));
    render(<MediatarPage />);
    expect(await screen.findByText("50 találat")).toBeTruthy();
    expect(screen.queryByText(/több mint/)).toBeNull();
    // the last page knows the total, so the pager says it: "2. / 2 oldal"
    expect(screen.getAllByText("2. / 2 oldal").length).toBeGreaterThan(0);
  });

  it("the filters in the URL become the search request", async () => {
    navigation.search = new URLSearchParams(
      "q=koral&type=VIDEO&from=2026-06-01&to=2026-06-30&city=Szeged&page=2",
    );
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "2",
      size: "48",
      text: "koral",
      type: "VIDEO",
      takenAfter: "2026-06-01T00:00:00.000Z",
      takenBefore: "2026-06-30T23:59:59.999Z",
      city: "Szeged",
    });
  });
});

const ALBUM_A = "00000000-0000-4000-9000-000000000001";
const ALBUMS = [
  {
    id: ALBUM_A,
    name: "Bemutató: korallok",
    description: null,
    assetCount: 12,
    updatedAt: null,
  },
  {
    id: "00000000-0000-4000-9000-000000000002",
    name: "Bemutató: eszközök",
    description: null,
    assetCount: 7,
    updatedAt: null,
  },
];

describe("MediatarPage: the album filter", () => {
  it("lists the albums with their counts and the own pictures, and choosing one writes the address at once, back to page 1", async () => {
    api.albums.mockResolvedValue(ALBUMS);
    navigation.search = new URLSearchParams("page=3");
    render(<MediatarPage />);
    const select = (await screen.findByLabelText("Album")) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3));
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Bemutató: korallok (12)",
      "Bemutató: eszközök (7)",
      "Saját képek (albumon kívül)",
    ]);
    fireEvent.change(select, { target: { value: ALBUMS[1]!.id } });
    expect(navigation.replace).toHaveBeenCalledWith(
      `/mediatar?album=${ALBUMS[1]!.id}`,
      { scroll: false },
    );
  });

  it("with no album in the address the FIRST album is searched and shown as chosen, and the search waits for the albums (no empty own-pictures request first)", async () => {
    let resolve!: (value: typeof ALBUMS) => void;
    api.albums.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<MediatarPage />);
    await Promise.resolve();
    expect(api.search).not.toHaveBeenCalled();
    resolve(ALBUMS);
    await screen.findByText("Acropora_1.jpg");
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
      albumId: ALBUM_A,
    });
    const select = screen.getByLabelText("Album") as HTMLSelectElement;
    expect(select.value).toBe(ALBUM_A);
    // the default is not a filter of the user's: nothing to clear
    expect(screen.queryByRole("button", { name: /Szűrők törlése/ })).toBeNull();
  });

  it("with no album in the address an EMPTY first album is skipped: the first album with pictures is searched and shown as chosen", async () => {
    // the live order on 2026-12-09: the OS upload album came first with 0 pictures, and the screen opened on an empty grid
    const upload = {
      id: "00000000-0000-4000-9000-000000000009",
      name: "OS feltöltés",
      description: null,
      assetCount: 0,
      updatedAt: null,
    };
    api.albums.mockResolvedValue([upload, ...ALBUMS]);
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
      albumId: ALBUM_A,
    });
    const select = screen.getByLabelText("Album") as HTMLSelectElement;
    expect(select.value).toBe(ALBUM_A);
  });

  it("an album in the address is used at once (no waiting for the list), next to the other filters, and counts as a filter (clearing is offered)", async () => {
    api.albums.mockResolvedValue(ALBUMS);
    navigation.search = new URLSearchParams(`album=${ALBUM_A}&city=Szeged`);
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
      city: "Szeged",
      albumId: ALBUM_A,
    });
    const select = (await screen.findByLabelText("Album")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe(ALBUM_A));
    fireEvent.click(screen.getByRole("button", { name: /Szűrők törlése/ }));
    expect(navigation.replace).toHaveBeenCalledWith("/mediatar", {
      scroll: false,
    });
  });

  it("the own pictures are searched without an album, and an empty answer there says the pictures are in albums", async () => {
    api.albums.mockResolvedValue(ALBUMS);
    api.search.mockResolvedValue(result([]));
    navigation.search = new URLSearchParams("album=own");
    render(<MediatarPage />);
    expect(
      await screen.findByText(
        "A könyvtár képei albumokban vannak: válassz egy albumot a szűrősávban.",
      ),
    ).toBeTruthy();
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
    });
  });

  it("an album that is not in the list (deleted) stays visible as chosen instead of silently showing another option", async () => {
    api.albums.mockResolvedValue(ALBUMS);
    navigation.search = new URLSearchParams(
      "album=00000000-0000-4000-9000-0000000fffff",
    );
    render(<MediatarPage />);
    const select = (await screen.findByLabelText("Album")) as HTMLSelectElement;
    await waitFor(() =>
      expect(select.selectedOptions[0]?.textContent).toBe(
        "Album (már nem található)",
      ),
    );
  });

  it("without albums (none, or the library does not answer) there is no album select and the search runs on the own pictures", async () => {
    api.albums.mockRejectedValue(new ApiError("x", 502));
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(api.albums).toHaveBeenCalled();
    expect(screen.queryByLabelText("Album")).toBeNull();
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
    });
  });

  it("a tag in the address with no album searches the whole library by the tag: no default album, and the album select offers 'bármelyik'", async () => {
    api.albums.mockResolvedValue(ALBUMS);
    api.tagVocabulary.mockResolvedValue(TAG_VOCABULARY);
    navigation.search = new URLSearchParams("tag=TAXON:ACROPORA&q=koral");
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
      tags: "TAXON:ACROPORA",
    });
    const select = (await screen.findByLabelText("Album")) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3));
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Album: bármelyik",
      "Bemutató: korallok (12)",
      "Bemutató: eszközök (7)",
    ]);
    expect(select.value).toBe("");
  });

  it("a tag and an album in the address go to the search together, and the text, city and type are left out", async () => {
    api.albums.mockResolvedValue(ALBUMS);
    api.tagVocabulary.mockResolvedValue(TAG_VOCABULARY);
    navigation.search = new URLSearchParams(
      `tag=TAXON:ACROPORA&album=${ALBUM_A}&city=Szeged&type=VIDEO`,
    );
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
      tags: "TAXON:ACROPORA",
      albumId: ALBUM_A,
    });
    // an album chosen is the same select; changing it writes the address and stays inside the tag
    const select = (await screen.findByLabelText("Album")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe(ALBUM_A));
    fireEvent.change(select, { target: { value: "" } });
    expect(navigation.replace).toHaveBeenCalledWith(
      "/mediatar?tag=TAXON%3AACROPORA&city=Szeged&type=VIDEO",
      { scroll: false },
    );
  });

  it("choosing a tag keeps the album the screen showed (the chosen one or the default), drops text, type, date and city, and the own pictures mean no album", async () => {
    api.albums.mockResolvedValue(ALBUMS);
    api.tagVocabulary.mockResolvedValue(TAG_VOCABULARY);
    const pick = async (search: string) => {
      navigation.search = new URLSearchParams(search);
      navigation.replace.mockClear();
      const view = render(<MediatarPage />);
      const tag = (await screen.findByLabelText(
        "Címke hozzáadása",
      )) as HTMLSelectElement;
      await waitFor(() =>
        expect(
          (screen.getByLabelText("Album") as HTMLSelectElement).options.length,
        ).toBe(3),
      );
      fireEvent.change(tag, { target: { value: "TAXON:ACROPORA" } });
      const written = navigation.replace.mock.calls.at(-1)![0] as string;
      view.unmount();
      return written;
    };
    expect(await pick(`album=${ALBUMS[1]!.id}&city=Szeged&q=koral`)).toBe(
      `/mediatar?album=${ALBUMS[1]!.id}&tags=TAXON%3AACROPORA`,
    );
    // nothing in the address: the screen showed the default (first) album, so the tag searches inside it
    expect(await pick("")).toBe(
      `/mediatar?tags=TAXON%3AACROPORA&album=${ALBUM_A}`,
    );
    expect(await pick("album=own")).toBe("/mediatar?tags=TAXON%3AACROPORA");
  });
});

describe("MediatarPage: thumbnails load only near the screen", () => {
  it("asks for none while the images are far away, and for each when it comes near", async () => {
    observers.auto = false;
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    // each picture's observer starts watching in an effect that can run after the names show; firing before that fires
    // nothing, and the thumbnails are never asked for (0 calls: CI on main 2026-12-08 and on #3370, task
    // os-mediatar-lap-teszt-verseny). So wait for both pictures, not for a count: the help panel watches the page too.
    const list = screen.getByRole("list", { name: "Találatok" });
    await waitFor(() =>
      expect(
        observers.targets.filter((target) => list.contains(target)),
      ).toHaveLength(2),
    );
    expect(api.thumbnail).not.toHaveBeenCalled();
    await act(async () => {
      observers.callbacks.forEach((fire) => fire());
    });
    await waitFor(() => expect(api.thumbnail).toHaveBeenCalledTimes(2));
  });
});

describe("MediatarPage: what it says when the library is not what it should be", () => {
  it("the stub is announced as demo data", async () => {
    api.status.mockResolvedValue({
      ...STATUS,
      mode: "stub",
      version: "0.0.0-stub",
    });
    render(<MediatarPage />);
    expect(await screen.findByText("Bemutató adatok")).toBeTruthy();
  });

  it("a live library that does not answer is a danger alert with the sentence of its code", async () => {
    api.status.mockResolvedValue({
      ...STATUS,
      ok: false,
      version: null,
      errorCode: "unauthorized",
    });
    render(<MediatarPage />);
    expect(await screen.findByText("A fotótár nem válaszol")).toBeTruthy();
    expect(
      screen.getByText(
        "A fotótár elutasította az OS kulcsát. Szólj a rendszergazdának.",
      ),
    ).toBeTruthy();
  });

  it("an album that is gone (a deleted album in the address) says so, not 'try again': the sentence of album_not_found", async () => {
    api.search.mockRejectedValueOnce(
      new ApiError("the album is not in the library", 404, "album_not_found"),
    );
    navigation.search = new URLSearchParams(
      "album=00000000-0000-4000-9000-0000000fffff",
    );
    render(<MediatarPage />);
    expect(
      await screen.findByText("Ez az album már nincs a fotótárban."),
    ).toBeTruthy();
    expect(screen.queryByText(/Próbáld újra/)).toBeNull();
  });

  it("a failed search shows the sentence of the server's code, never the server's own text, with a retry", async () => {
    api.search.mockRejectedValueOnce(
      new ApiError("ImmichApiError: secret detail", 502, "unreachable"),
    );
    render(<MediatarPage />);
    expect(
      await screen.findByText(
        "A fotótár most nem érhető el. Próbáld újra egy perc múlva.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/secret detail/)).toBeNull();
    fireEvent.click(screen.getByText("Újrapróbálás"));
    expect(await screen.findByText("Acropora_1.jpg")).toBeTruthy();
  });

  it("the search box says what it searches: the file name, or the content when smart search is on", async () => {
    const { unmount } = render(<MediatarPage />);
    expect(await screen.findByLabelText("Keresés a fájlnévben")).toBeTruthy();
    unmount();
    api.status.mockResolvedValue({ ...STATUS, smartSearch: true });
    render(<MediatarPage />);
    expect(
      await screen.findByLabelText("Keresés a képek tartalmában"),
    ).toBeTruthy();
  });
});

describe("MediatarPage: the right to look", () => {
  it("without mediatar.view nothing is requested", async () => {
    auth.role = "SALES";
    render(<MediatarPage />);
    expect(
      await screen.findByText("Nincs jogosultságod a Mediatárhoz"),
    ).toBeTruthy();
    expect(api.status).not.toHaveBeenCalled();
    expect(api.search).not.toHaveBeenCalled();
  });
});

describe("MediatarPage: typing and opening", () => {
  it("typing in the search box writes the URL after a pause, and back to page 1", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    fireEvent.change(screen.getByLabelText("Keresés a fájlnévben"), {
      target: { value: "bohóchal" },
    });
    expect(navigation.replace).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    expect(navigation.replace).toHaveBeenCalledWith(
      "/mediatar?q=boh%C3%B3chal",
      { scroll: false },
    );
  });

  it("choosing the type writes the URL at once", async () => {
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    fireEvent.change(screen.getByLabelText("Fajta"), {
      target: { value: "VIDEO" },
    });
    expect(navigation.replace).toHaveBeenCalledWith("/mediatar?type=VIDEO", {
      scroll: false,
    });
  });

  it("opening an asset shows a preview and its details; Escape closes it", async () => {
    render(<MediatarPage />);
    fireEvent.click(await screen.findByLabelText("Acropora_1.jpg, megnyitás"));
    const dialog = await screen.findByRole("dialog", {
      name: "Acropora_1.jpg",
    });
    expect(within(dialog).getByText("4032 × 3024")).toBeTruthy();
    expect(within(dialog).getByText("Szeged, Magyarország")).toBeTruthy();
    expect(within(dialog).getByText("Demo: Acropora")).toBeTruthy();
    await waitFor(() =>
      expect(api.thumbnail.mock.calls.some((c) => c[2] === "preview")).toBe(
        true,
      ),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a page past the end says so and offers the first page, instead of saying the library is empty", async () => {
    navigation.search = new URLSearchParams("page=9");
    api.search.mockResolvedValue(result([], 0, { page: 9 }));
    render(<MediatarPage />);
    expect(
      await screen.findByText("Ezen az oldalon nincs találat"),
    ).toBeTruthy();
    expect(screen.queryByText("A fotótár üres")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Vissza az első oldalra" }),
    );
    expect(navigation.replace).toHaveBeenCalledWith("/mediatar", {
      scroll: false,
    });
  });

  it("without the vocabulary route (404) the screen shows nothing of the tags: no filter, no panel in the open picture", async () => {
    render(<MediatarPage />);
    fireEvent.click(await screen.findByLabelText("Acropora_1.jpg, megnyitás"));
    await screen.findByRole("dialog", { name: "Acropora_1.jpg" });
    expect(api.tagVocabulary).toHaveBeenCalled();
    expect(screen.queryByLabelText("Címke hozzáadása")).toBeNull();
    expect(screen.queryByRole("region", { name: "Címkék" })).toBeNull();
    expect(api.assetTags).not.toHaveBeenCalled();
  });

  it("with the vocabulary the filter lists the tags by kind, and choosing one clears the other filters and writes the tag to the address", async () => {
    api.tagVocabulary.mockResolvedValue(TAG_VOCABULARY);
    navigation.search = new URLSearchParams("q=koral&city=Szeged");
    render(<MediatarPage />);
    const select = (await screen.findByLabelText(
      "Címke hozzáadása",
    )) as HTMLSelectElement;
    expect(
      [...select.querySelectorAll("optgroup")].map((g) => g.label),
    ).toEqual(["Faj vagy csoport", "Eszköz"]);
    fireEvent.change(select, { target: { value: "TAXON:ACROPORA" } });
    expect(navigation.replace).toHaveBeenCalledWith(
      "/mediatar?tags=TAXON%3AACROPORA",
      { scroll: false },
    );
  });

  it("a tag in the address takes none of the text, type, date or city filters (they are not shown), and the open picture has the tags panel", async () => {
    api.tagVocabulary.mockResolvedValue(TAG_VOCABULARY);
    navigation.search = new URLSearchParams("tag=TAXON:ACROPORA&q=koral");
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
      tags: "TAXON:ACROPORA",
    });
    expect(
      screen.getByText(/A címke-szűrő a szöveggel, a fajtával/),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Város")).toBeNull();
    fireEvent.click(screen.getByLabelText("Acropora_1.jpg, megnyitás"));
    expect(await screen.findByRole("region", { name: "Címkék" })).toBeTruthy();
    expect(api.assetTags).toHaveBeenCalledWith(
      "token-1",
      asset(1).id,
      expect.anything(),
    );
  });

  it("the share panel is for OWNER and ADMIN only: a MANAGER, who may tag and link, does not see it, and the list of links is not even asked for", async () => {
    auth.role = "MANAGER";
    const manager = render(<MediatarPage />);
    fireEvent.click(await screen.findByLabelText("Acropora_1.jpg, megnyitás"));
    await screen.findByRole("dialog", { name: "Acropora_1.jpg" });
    expect(
      screen.queryByRole("region", { name: "Megosztás linkkel" }),
    ).toBeNull();
    expect(api.shares).not.toHaveBeenCalled();
    manager.unmount();
    auth.role = "ADMIN";
    render(<MediatarPage />);
    fireEvent.click(await screen.findByLabelText("Acropora_1.jpg, megnyitás"));
    expect(
      await screen.findByRole("region", { name: "Megosztás linkkel" }),
    ).toBeTruthy();
    expect(api.shares).toHaveBeenCalledWith(
      "token-1",
      asset(1).id,
      expect.anything(),
    );
  });

  it("the album share button is for OWNER and ADMIN only, and opens the album dialog, which asks for the albums and our album links", async () => {
    auth.role = "MANAGER";
    const manager = render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(
      screen.queryByRole("button", { name: "Album megosztása" }),
    ).toBeNull();
    manager.unmount();
    auth.role = "ADMIN";
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    fireEvent.click(screen.getByRole("button", { name: "Album megosztása" }));
    expect(
      await screen.findByRole("dialog", { name: "Album megosztása linkkel" }),
    ).toBeTruthy();
    expect(api.albums).toHaveBeenCalledWith("token-1", expect.anything());
    expect(api.albumShares).toHaveBeenCalledWith("token-1", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Bezárás" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Escape over the detaching question closes only the question, the open picture stays", async () => {
    api.assetLinks.mockResolvedValue([
      {
        id: "l1",
        assetId: asset(1).id,
        subjectType: "PRODUCT",
        subjectId: "p1",
        subjectLabel: "Acropora tenuis",
        note: null,
        createdAt: "2026-12-07T09:00:00.000Z",
        createdByName: null,
        asset: null,
        assetState: "ok",
      },
    ]);
    render(<MediatarPage />);
    fireEvent.click(await screen.findByLabelText("Acropora_1.jpg, megnyitás"));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Leválasztás: Acropora tenuis",
      }),
    );
    await screen.findByRole("dialog", {
      name: "Leválasztod a képet a termékről?",
    });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Leválasztod/ })).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "Acropora_1.jpg" })).toBeTruthy();
    // and a second Escape closes the picture
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("an offline asset says the file cannot be reached in Immich", async () => {
    api.search.mockResolvedValue(result([asset(3, { isOffline: true })]));
    render(<MediatarPage />);
    fireEvent.click(await screen.findByLabelText("Acropora_3.jpg, megnyitás"));
    expect(
      await screen.findByText("A fájl most nem érhető el az Immichben"),
    ).toBeTruthy();
  });

  it("a thumbnail that cannot be loaded says so instead of staying blank", async () => {
    api.thumbnail.mockRejectedValue(new ApiError("x", 404, "not_found"));
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    // both tiles: findAllBy* resolves at the FIRST match, and the second tile's failed load may still be on its way (a CI flake, #3313)
    await waitFor(() =>
      expect(screen.getAllByText("A kép nem tölthető be")).toHaveLength(2),
    );
  });
});

describe("MediatarPage: the upload (56d7a410)", () => {
  const on = {
    enabled: true,
    kinds: ["jpeg", "png", "heic", "webp"],
    maxBytes: 52_428_800,
    maxPixels: 100_000_000,
    albumId: null,
  };

  it("with the right and the upload set up: the button opens the panel, and closing only hides it", async () => {
    api.uploadStatus.mockResolvedValue(on);
    render(<MediatarPage />);
    const button = await screen.findByRole("button", {
      name: "Feltöltés",
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(
      screen.getByRole("region", { name: "Képek feltöltése" }),
    ).toBeTruthy();
    fireEvent.click(button);
    // hidden, still mounted: the uploads it runs go on
    expect(
      screen.queryByRole("region", { name: "Képek feltöltése" }),
    ).toBeNull();
    expect(
      screen.getByRole("region", { name: "Képek feltöltése", hidden: true }),
    ).toBeTruthy();
  });

  // Balázs 2026-12-09: "Kész. Feltöltve 1", and the picture was nowhere: the screen stayed on the first album with pictures, another one
  const UPLOAD_ALBUM = "00000000-0000-4000-9000-000000000009";
  const uploadAlbum = {
    id: UPLOAD_ALBUM,
    name: "OS feltöltés",
    description: null,
    assetCount: 0,
    updatedAt: null,
  };
  const uploaded = {
    assetId: "be76a17b-2fad-4f4f-be7e-838b04b7f560",
    status: "created",
    album: "added",
    kind: "png",
    fileName: "acropora-20261209-140137-4b963d.png",
    removed: [],
  };
  const choosePicture = () =>
    fireEvent.change(screen.getByLabelText("Képek kiválasztása"), {
      target: {
        files: [
          new File([new Uint8Array(10)], "Képernyőfotó.png", {
            type: "image/png",
          }),
        ],
      },
    });

  it("after a finished upload with the panel open: the page opens the upload album with the filters off, and asks the albums and the list again", async () => {
    api.uploadStatus.mockResolvedValue({ ...on, albumId: UPLOAD_ALBUM });
    api.albums.mockResolvedValue([uploadAlbum, ...ALBUMS]);
    api.upload.mockResolvedValue(uploaded);
    navigation.search = new URLSearchParams("q=korall&city=Szeged&page=2");
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    const searches = api.search.mock.calls.length;
    fireEvent.click(await screen.findByRole("button", { name: "Feltöltés" }));
    choosePicture();
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(
        `/mediatar?album=${UPLOAD_ALBUM}`,
        { scroll: false },
      ),
    );
    await waitFor(() => expect(api.albums).toHaveBeenCalledTimes(2));
    // the address is a mock here and does not change: the list is asked again by the page itself
    await waitFor(() =>
      expect(api.search.mock.calls.length).toBeGreaterThan(searches),
    );
    expect(
      screen.getByText("A fotótárban: acropora-20261209-140137-4b963d.png"),
    ).toBeTruthy();
  });

  it("an upload that finishes while the panel is closed does not move the page, but the albums and the list are asked again", async () => {
    api.uploadStatus.mockResolvedValue({ ...on, albumId: UPLOAD_ALBUM });
    api.albums.mockResolvedValue([uploadAlbum, ...ALBUMS]);
    let finish!: (value: typeof uploaded) => void;
    api.upload.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    const button = await screen.findByRole("button", {
      name: "Feltöltés",
    });
    fireEvent.click(button);
    choosePicture();
    await waitFor(() => expect(api.upload).toHaveBeenCalled());
    fireEvent.click(button);
    finish(uploaded);
    await waitFor(() => expect(api.albums).toHaveBeenCalledTimes(2));
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("after a finished VIDEO upload with the panel open: the same: the upload album with the filters off, and the albums and the list asked again", async () => {
    api.uploadStatus.mockResolvedValue({ ...on, albumId: UPLOAD_ALBUM });
    api.albums.mockResolvedValue([uploadAlbum, ...ALBUMS]);
    const view = {
      id: "6b0d6b0e-0000-4000-8000-000000000001",
      state: "UPLOADING",
      sizeBytes: 10,
      chunkBytes: 8,
      chunkCount: 2,
      receivedChunks: [] as number[],
      assetId: null,
      failureCode: null,
      extension: "mp4",
      lastModified: 1_700_000_000_000,
    };
    api.videoStatus.mockResolvedValue({
      enabled: true,
      kinds: ["mp4", "mov"],
      maxBytes: 4 * 1024 ** 3,
      chunkBytes: 8,
      dailyBytes: 1,
      current: null,
    });
    api.videoInit.mockResolvedValue(view);
    api.videoPutChunk.mockResolvedValue(undefined);
    api.videoComplete.mockResolvedValue({ ...view, state: "PROCESSING" });
    api.videoGet.mockResolvedValue({ ...view, state: "DONE", assetId: "a1" });
    navigation.search = new URLSearchParams("q=korall&city=Szeged&page=2");
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    const searches = api.search.mock.calls.length;
    fireEvent.click(await screen.findByRole("button", { name: "Feltöltés" }));
    fireEvent.change(await screen.findByLabelText("Videó kiválasztása"), {
      target: {
        files: [
          new File([new Uint8Array(10)], "klip.mp4", {
            type: "video/mp4",
            lastModified: 1_700_000_000_000,
          }),
        ],
      },
    });
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(
        `/mediatar?album=${UPLOAD_ALBUM}`,
        { scroll: false },
      ),
    );
    await waitFor(() => expect(api.albums).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(api.search.mock.calls.length).toBeGreaterThan(searches),
    );
  });

  it("a batch with no picture up (every one refused) changes nothing", async () => {
    api.uploadStatus.mockResolvedValue({ ...on, albumId: UPLOAD_ALBUM });
    api.albums.mockResolvedValue([uploadAlbum, ...ALBUMS]);
    api.upload.mockRejectedValue(new TypeError("network"));
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    fireEvent.click(await screen.findByRole("button", { name: "Feltöltés" }));
    choosePicture();
    await screen.findByText(/Kész\./);
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(api.albums).toHaveBeenCalledTimes(1);
  });

  it("the upload not set up on the server: no button", async () => {
    render(<MediatarPage />);
    await waitFor(() => expect(api.uploadStatus).toHaveBeenCalled());
    await screen.findByText("Acropora_1.jpg");
    expect(screen.queryByRole("button", { name: "Feltöltés" })).toBeNull();
  });

  it("without mediatar.upload: no button, and the status is not even asked", async () => {
    auth.permissions = ["mediatar.view"];
    api.uploadStatus.mockResolvedValue(on);
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(api.uploadStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Feltöltés" })).toBeNull();
  });
});

describe("MediatarPage: several tags, the order and paging in the open picture (5fe0bd74)", () => {
  const lastWritten = () => navigation.replace.mock.calls.at(-1)![0] as string;

  it("tags with match=any from the address: the request carries both, the chips show the names, and one is taken off", async () => {
    api.tagVocabulary.mockResolvedValue(TAG_VOCABULARY);
    navigation.search = new URLSearchParams(
      "tags=TAXON:ACROPORA,EQUIPMENT:VILAGITAS&match=any",
    );
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(Object.fromEntries(api.search.mock.calls[0]![1])).toEqual({
      page: "1",
      size: "48",
      tags: "TAXON:ACROPORA,EQUIPMENT:VILAGITAS",
      match: "any",
    });
    const chips = await screen.findByRole("list", {
      name: "A kiválasztott címkék",
    });
    expect(
      within(chips)
        .getAllByRole("listitem")
        .map((li) => li.querySelector("span")?.textContent),
    ).toEqual(["Acropora", "Világítás"]);
    expect(
      (screen.getByLabelText("Címkék egyezése") as HTMLSelectElement).value,
    ).toBe("any");
    fireEvent.click(
      screen.getByRole("button", { name: "Címke levétele: Acropora" }),
    );
    expect(lastWritten()).toContain("tags=EQUIPMENT%3AVILAGITAS");
  });

  it("the last tag taken off takes the match with it (the server refuses a match without tags)", async () => {
    api.tagVocabulary.mockResolvedValue(TAG_VOCABULARY);
    navigation.search = new URLSearchParams("tags=TAXON:ACROPORA&match=any");
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    fireEvent.click(
      await screen.findByRole("button", { name: "Címke levétele: Acropora" }),
    );
    expect(lastWritten()).toBe("/mediatar");
  });

  it("a second tag is added to the first, and the match is chosen with two", async () => {
    api.tagVocabulary.mockResolvedValue(TAG_VOCABULARY);
    navigation.search = new URLSearchParams("tags=TAXON:ACROPORA");
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(screen.queryByLabelText("Címkék egyezése")).toBeNull();
    fireEvent.change(screen.getByLabelText("Még egy címke"), {
      target: { value: "EQUIPMENT:VILAGITAS" },
    });
    expect(lastWritten()).toBe(
      "/mediatar?tags=TAXON%3AACROPORA%2CEQUIPMENT%3AVILAGITAS",
    );
  });

  it("the order goes to the address and to the request", async () => {
    navigation.search = new URLSearchParams("sort=name");
    render(<MediatarPage />);
    await screen.findByText("Acropora_1.jpg");
    expect(api.search.mock.calls[0]![1].get("sort")).toBe("name");
    const select = screen.getByLabelText("Rendezés") as HTMLSelectElement;
    expect(select.value).toBe("name");
    fireEvent.change(select, { target: { value: "oldest" } });
    expect(lastWritten()).toBe("/mediatar?sort=oldest");
  });

  it("the open picture pages through the results with the buttons and the arrows, and crosses to the next page", async () => {
    api.search.mockImplementation(
      async (_token: string, query: URLSearchParams) =>
        query.get("page") === "2"
          ? result([asset(3), asset(4)], 4, { page: 2, nextPage: null })
          : result([asset(1), asset(2)], 2, {
              page: 1,
              nextPage: 2,
              totalIsExact: false,
            }),
    );
    navigation.replace.mockImplementation((url: string) => {
      navigation.search = new URLSearchParams(url.split("?")[1] ?? "");
    });
    const view = render(<MediatarPage />);
    fireEvent.click(await screen.findByLabelText("Acropora_1.jpg, megnyitás"));
    await screen.findByRole("dialog", { name: "Acropora_1.jpg" });
    expect(
      (screen.getByRole("button", { name: "Előző kép" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Következő kép" }));
    await screen.findByRole("dialog", { name: "Acropora_2.jpg" });
    fireEvent.keyDown(document, { key: "ArrowLeft" });
    await screen.findByRole("dialog", { name: "Acropora_1.jpg" });
    fireEvent.keyDown(document, { key: "ArrowRight" });
    await screen.findByRole("dialog", { name: "Acropora_2.jpg" });
    // the last picture of the page: the next one is the first of the next page
    fireEvent.click(screen.getByRole("button", { name: "Következő kép" }));
    expect(lastWritten()).toContain("page=2");
    view.rerender(<MediatarPage />);
    await screen.findByRole("dialog", { name: "Acropora_3.jpg" });
    navigation.replace.mockReset();
  });
});
