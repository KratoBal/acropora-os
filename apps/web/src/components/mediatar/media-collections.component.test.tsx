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
  MediaAssetCollectionView,
  MediaCollectionView,
  MediaLibraryAsset,
  MediaLibrarySearchResult,
  MediaTagVocabulary,
  Session,
  UserRole,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaCollectionPanel } from "./media-collection-panel";
import { MediatarPage } from "./mediatar-page";

/** A gyűjtemények (b4058c7e): a sáv, a gyűjtemény nézete, a szerkesztő és a kép szakasza. */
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
  tagVocabulary: vi.fn(),
  assetTags: vi.fn(),
  shares: vi.fn(),
  albums: vi.fn(),
  taggingUsage: vi.fn(),
  taggingBatches: vi.fn(),
  taggingProgress: vi.fn(),
  uploadStatus: vi.fn(),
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

const ASSET_ID = "00000000-0000-4000-8000-000000000001";
const asset = (n: number): MediaLibraryAsset => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  type: "IMAGE",
  fileName: `Doktorhal_${n}.jpg`,
  mimeType: "image/jpeg",
  takenAt: "2026-06-12T10:15:00.000Z",
  width: 4032,
  height: 3024,
  durationMs: null,
  fileSizeBytes: 4_100_000,
  city: null,
  country: null,
  description: null,
  isFavorite: false,
  isOffline: false,
});
const page = (
  items: MediaLibraryAsset[],
  over: Partial<MediaLibrarySearchResult> = {},
): MediaLibrarySearchResult => ({
  items,
  total: items.length,
  totalIsExact: true,
  page: 1,
  nextPage: null,
  ...over,
});
const VOCABULARY = {
  version: "media-vocabulary/v1",
  taxon: {
    selection: "multi",
    entries: [
      { key: "SURGEONFISH", labelHu: "doktorhal", level: "GROUP" },
      { key: "CLOWNFISH", labelHu: "bohóchal", level: "GROUP" },
    ],
  },
  equipment: { selection: "multi", entries: [] },
  scene: {
    selection: "single",
    entries: [{ key: "CLOSE_UP", labelHu: "közeli" }],
  },
  quality: { selection: "single", entries: [] },
  person: { selection: "single", entries: [] },
} as unknown as MediaTagVocabulary;
const COLLECTION: MediaCollectionView = {
  id: "c-doktor",
  name: "Doktorhalak",
  description: "Minden doktorhalas kép",
  expression: { match: "any", terms: [{ kind: "TAXON", key: "SURGEONFISH" }] },
  total: 12,
  included: 2,
  excluded: 1,
  createdByName: "Anna",
  createdAt: "2026-12-08T10:00:00.000Z",
  updatedAt: "2026-12-08T10:00:00.000Z",
};
const OTHER: MediaCollectionView = {
  ...COLLECTION,
  id: "c-bohoc",
  name: "Bohóchalak",
  description: null,
  expression: { match: "any", terms: [{ kind: "TAXON", key: "CLOWNFISH" }] },
  total: 3,
  included: 0,
  excluded: 0,
};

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
  navigation.search = new URLSearchParams();
  auth.role = "MANAGER";
  auth.permissions = undefined;
  api.status.mockResolvedValue({
    ok: true,
    version: "3",
    errorCode: null,
    mode: "live",
    smartSearch: false,
  });
  api.uploadStatus.mockResolvedValue({ enabled: false });
  api.taggingUsage.mockResolvedValue({
    day: "2026-12-08",
    calls: 0,
    limit: 200,
    inputTokens: 0,
    outputTokens: 0,
  });
  api.taggingBatches.mockResolvedValue([]);
  api.taggingProgress.mockResolvedValue({ albumSet: false, processed: 0 });
  api.search.mockResolvedValue(page([asset(1)]));
  api.thumbnail.mockResolvedValue(new Blob(["x"], { type: "image/jpeg" }));
  api.assetLinks.mockResolvedValue([]);
  api.tagVocabulary.mockResolvedValue(VOCABULARY);
  api.assetTags.mockResolvedValue([]);
  api.shares.mockResolvedValue([]);
  api.albums.mockResolvedValue([]);
  api.collections.mockResolvedValue([COLLECTION, OTHER]);
  api.collectionAssets.mockResolvedValue(page([asset(7), asset(8)]));
  api.assetCollections.mockResolvedValue([]);
  api.assetProject.mockResolvedValue(null);
  URL.createObjectURL = vi.fn(() => "blob:thumb");
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  cleanup();
  await Promise.resolve();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the collections bar", () => {
  it("lists the collections with their exact counts, and choosing one writes the address and goes back to page 1", async () => {
    navigation.search = new URLSearchParams("page=3");
    render(<MediatarPage />);
    const bar = await screen.findByRole("navigation", { name: "Gyűjtemények" });
    expect(
      within(bar)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([
      "Minden kép",
      "Doktorhalak (12)",
      "Bohóchalak (3)",
      "Új gyűjtemény",
    ]);
    fireEvent.click(within(bar).getByText("Bohóchalak (3)"));
    expect(navigation.replace).toHaveBeenCalledWith(
      "/mediatar?collection=c-bohoc",
      { scroll: false },
    );
  });

  it("without the tag right there is no 'Új gyűjtemény'; with no collection and no right the bar is not there at all", async () => {
    auth.permissions = ["mediatar.view"];
    const view = render(<MediatarPage />);
    const bar = await screen.findByRole("navigation", { name: "Gyűjtemények" });
    expect(within(bar).queryByText("Új gyűjtemény")).toBeNull();
    api.collections.mockResolvedValue([]);
    view.unmount();
    render(<MediatarPage />);
    await screen.findByText("Doktorhal_1.jpg");
    expect(
      screen.queryByRole("navigation", { name: "Gyűjtemények" }),
    ).toBeNull();
  });
});

describe("a collection in the address", () => {
  it("shows its pictures from the collection route, not from the search, with the rule, the hand counts and no filter bar", async () => {
    navigation.search = new URLSearchParams(
      "collection=c-doktor&page=2&sort=newest",
    );
    render(<MediatarPage />);
    await screen.findByText("Doktorhal_7.jpg");
    expect(api.search).not.toHaveBeenCalled();
    const [token, id, query] = api.collectionAssets.mock.calls[0]!;
    expect([token, id, Object.fromEntries(query)]).toEqual([
      "token-1",
      "c-doktor",
      { page: "2", size: "48", sort: "newest" },
    ]);
    const header = screen.getByRole("region", { name: "A gyűjtemény" });
    expect(within(header).getByText("Doktorhalak")).toBeTruthy();
    expect(within(header).getByText("Minden doktorhalas kép")).toBeTruthy();
    expect(header.textContent).toContain(
      "Szabály: doktorhal. Kézzel betett: 2, kézzel kivett: 1.",
    );
    expect(screen.queryByLabelText("Fajta")).toBeNull();
    expect(screen.getByText("2 kép")).toBeTruthy();
  });

  it("a collection that is gone says so instead of listing the library's pictures, and a 404 of the route is the same sentence", async () => {
    navigation.search = new URLSearchParams("collection=c-torolt");
    api.collectionAssets.mockRejectedValue(new ApiError("x", 404, "not_found"));
    render(<MediatarPage />);
    await screen.findByText(/Ez a gyűjtemény már nincs meg\. Válassz/);
    await screen.findByText("Ez a gyűjtemény vagy kép már nincs meg.");
    expect(api.search).not.toHaveBeenCalled();
  });

  it("an empty collection says so, and offers no 'clear the filters'", async () => {
    navigation.search = new URLSearchParams("collection=c-bohoc");
    api.collectionAssets.mockResolvedValue(page([]));
    render(<MediatarPage />);
    await screen.findByText("Ebben a gyűjteményben nincs kép");
    expect(screen.queryByText("Szűrők törlése")).toBeNull();
  });
});

describe("sharing a collection", () => {
  it("'Megosztás linkkel' is in the collection's header only with the share right (OWNER, ADMIN), and opens the share dialog for that collection", async () => {
    navigation.search = new URLSearchParams("collection=c-doktor");
    api.shares.mockResolvedValue([]);
    auth.role = "ADMIN";
    const view = render(<MediatarPage />);
    const header = await screen.findByRole("region", { name: "A gyűjtemény" });
    fireEvent.click(
      await within(header).findByRole("button", { name: "Megosztás linkkel" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Gyűjtemény megosztása linkkel",
    });
    expect(within(dialog).getByText(/Doktorhalak/)).toBeTruthy();
    // the share list is asked, and only to filter this collection's links
    expect(api.shares).toHaveBeenCalled();
    view.unmount();
    // a person without the share right (the tag right alone) sees no button
    auth.role = "MANAGER";
    auth.permissions = ["mediatar.view", "mediatar.tag"];
    render(<MediatarPage />);
    const header2 = await screen.findByRole("region", { name: "A gyűjtemény" });
    // the header is loaded when its edit button is there; only then is a missing share button a fact
    await within(header2).findByRole("button", { name: "Szerkesztés" });
    expect(
      within(header2).queryByRole("button", { name: "Megosztás linkkel" }),
    ).toBeNull();
  });
});

describe("making and editing a collection", () => {
  it("makes one from a name, a description and the tags of the rule, then opens it", async () => {
    api.createCollection.mockResolvedValue({ ...COLLECTION, id: "c-uj" });
    render(<MediatarPage />);
    fireEvent.click(await screen.findByText("Új gyűjtemény"));
    const dialog = await screen.findByRole("dialog", { name: "Új gyűjtemény" });
    const create = within(dialog).getByRole("button", { name: "Létrehozás" });
    // nothing valid yet: no name, no tag
    expect((create as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("A gyűjtemény neve"), {
      target: { value: "  Doktorhalak   és bohócok " },
    });
    fireEvent.change(within(dialog).getByLabelText("A gyűjtemény leírása"), {
      target: { value: "  " },
    });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Címke hozzáadása"), {
      target: { value: "TAXON:SURGEONFISH" },
    });
    // one tag: no and/or yet; a second one brings it
    expect(within(dialog).queryByLabelText("Címkék egyezése")).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Még egy címke"), {
      target: { value: "TAXON:CLOWNFISH" },
    });
    fireEvent.change(within(dialog).getByLabelText("Címkék egyezése"), {
      target: { value: "all" },
    });
    await waitFor(() =>
      expect((create as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(create);
    await waitFor(() => expect(api.createCollection).toHaveBeenCalled());
    expect(api.createCollection).toHaveBeenCalledWith("token-1", {
      name: "Doktorhalak és bohócok",
      description: null,
      expression: {
        match: "all",
        terms: [
          { kind: "TAXON", key: "SURGEONFISH" },
          { kind: "TAXON", key: "CLOWNFISH" },
        ],
      },
    });
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(
        "/mediatar?collection=c-uj",
        { scroll: false },
      ),
    );
  });

  it("a tag cannot be added twice, and a taken name is the server's sentence in Hungarian, not the dialog closing", async () => {
    api.createCollection.mockRejectedValue(
      new ApiError("x", 409, "name_taken"),
    );
    render(<MediatarPage />);
    fireEvent.click(await screen.findByText("Új gyűjtemény"));
    const dialog = await screen.findByRole("dialog", { name: "Új gyűjtemény" });
    fireEvent.change(within(dialog).getByLabelText("A gyűjtemény neve"), {
      target: { value: "Doktorhalak" },
    });
    fireEvent.change(within(dialog).getByLabelText("Címke hozzáadása"), {
      target: { value: "TAXON:SURGEONFISH" },
    });
    const option = within(dialog).getByRole("option", {
      name: "doktorhal",
    }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Létrehozás" }));
    await within(dialog).findByText("Ilyen nevű gyűjtemény már van.");
    expect(screen.getByRole("dialog", { name: "Új gyűjtemény" })).toBeTruthy();
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it("saving an edit sends only the saved form: the cleaned name, no description as null, the rule, to the collection's id", async () => {
    navigation.search = new URLSearchParams("collection=c-bohoc");
    api.updateCollection.mockResolvedValue({ ...OTHER, name: "Bohócok" });
    render(<MediatarPage />);
    fireEvent.click(await screen.findByText("Szerkesztés"));
    const dialog = await screen.findByRole("dialog", {
      name: "Gyűjtemény szerkesztése",
    });
    fireEvent.change(within(dialog).getByLabelText("A gyűjtemény neve"), {
      target: { value: " Bohócok  " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.updateCollection).toHaveBeenCalled());
    expect(api.updateCollection).toHaveBeenCalledWith("token-1", "c-bohoc", {
      name: "Bohócok",
      description: null,
      expression: OTHER.expression,
    });
  });

  it("editing shows what was saved and changes nothing until the button; deleting asks first and then leaves the collection's address", async () => {
    navigation.search = new URLSearchParams("collection=c-doktor");
    api.removeCollection.mockResolvedValue({ ok: true });
    render(<MediatarPage />);
    fireEvent.click(await screen.findByText("Szerkesztés"));
    const dialog = await screen.findByRole("dialog", {
      name: "Gyűjtemény szerkesztése",
    });
    expect(
      (within(dialog).getByLabelText("A gyűjtemény neve") as HTMLInputElement)
        .value,
    ).toBe("Doktorhalak");
    expect(
      within(
        within(dialog).getByRole("list", { name: "A kiválasztott címkék" }),
      ).getByText("doktorhal"),
    ).toBeTruthy();
    expect(api.updateCollection).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Gyűjtemény törlése" }),
    );
    expect(api.removeCollection).not.toHaveBeenCalled();
    const question = await screen.findByText("Törlöd a gyűjteményt?");
    expect(question).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Törlés" }));
    await waitFor(() =>
      expect(api.removeCollection).toHaveBeenCalledWith("token-1", "c-doktor"),
    );
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith("/mediatar", {
        scroll: false,
      }),
    );
  });
});

const view = (
  over: Partial<MediaAssetCollectionView>,
): MediaAssetCollectionView => ({
  collectionId: "c-doktor",
  name: "Doktorhalak",
  state: "NOT_IN",
  matchesRule: false,
  liveLinks: 0,
  ...over,
});

describe("the picture's collections section", () => {
  it("says where the picture stands in each collection, and offers the moves of that state", async () => {
    api.assetCollections.mockResolvedValue([
      view({ state: "IN_BY_RULE", matchesRule: true }),
      view({
        collectionId: "c-bohoc",
        name: "Bohóchalak",
        state: "OUT_BY_HAND",
        matchesRule: true,
      }),
    ]);
    render(
      <MediaCollectionPanel
        token="token-1"
        assetId={ASSET_ID}
        canTag
        onChanged={() => {}}
      />,
    );
    await screen.findByText("benne van (a szabály szerint)");
    expect(screen.getByText("nincs benne (kézzel kivéve)")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Kiveszem: Doktorhalak" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Visszateszem: Bohóchalak" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Betenném/ })).toBeNull();
  });

  it("taking out sends EXCLUDE, shows the state the server answers, and tells the page so its counts move", async () => {
    api.assetCollections.mockResolvedValue([
      view({ state: "IN_BY_RULE", matchesRule: true }),
    ]);
    api.setCollectionMember.mockResolvedValue([
      view({ state: "OUT_BY_HAND", matchesRule: true }),
    ]);
    const changed = vi.fn();
    render(
      <MediaCollectionPanel
        token="token-1"
        assetId={ASSET_ID}
        canTag
        onChanged={changed}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Kiveszem: Doktorhalak" }),
    );
    await screen.findByText("nincs benne (kézzel kivéve)");
    expect(api.setCollectionMember).toHaveBeenCalledWith(
      "token-1",
      "c-doktor",
      ASSET_ID,
      "EXCLUDE",
    );
    expect(changed).toHaveBeenCalledTimes(1);
    // back to the rule is the clear call, and its answer is shown
    api.clearCollectionMember.mockResolvedValue([
      view({ state: "IN_BY_RULE", matchesRule: true }),
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "Visszateszem: Doktorhalak" }),
    );
    await screen.findByText("benne van (a szabály szerint)");
    expect(api.clearCollectionMember).toHaveBeenCalledWith(
      "token-1",
      "c-doktor",
      ASSET_ID,
    );
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("without the tag right the states show and no button does; with no collection the section is not there; a refused move is a sentence, not a changed state", async () => {
    api.assetCollections.mockResolvedValue([
      view({ state: "IN_BY_HAND", matchesRule: false }),
    ]);
    const first = render(
      <MediaCollectionPanel
        token="token-1"
        assetId={ASSET_ID}
        canTag={false}
        onChanged={() => {}}
      />,
    );
    await screen.findByText("benne van (kézzel betéve)");
    expect(screen.queryAllByRole("button")).toEqual([]);
    first.unmount();

    api.assetCollections.mockResolvedValue([]);
    const none = render(
      <MediaCollectionPanel
        token="token-1"
        assetId={ASSET_ID}
        canTag
        onChanged={() => {}}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(none.container.textContent).toBe("");
    none.unmount();

    api.assetCollections.mockResolvedValue([
      view({ state: "NOT_IN", matchesRule: false }),
    ]);
    api.setCollectionMember.mockRejectedValue(
      new ApiError("x", 404, "not_found"),
    );
    const changed = vi.fn();
    render(
      <MediaCollectionPanel
        token="token-1"
        assetId={ASSET_ID}
        canTag
        onChanged={changed}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Betenném: Doktorhalak" }),
    );
    await screen.findByText("Ez a gyűjtemény vagy kép már nincs meg.");
    expect(screen.getByText("nincs benne")).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("the picture taken out of a shared collection", () => {
  const warn = /Ez a kép még (\d+) élő linken látszik/;

  it("says how many live links still show a picture that is no longer in the collection, to whoever may see the section (the tag right is not needed to read it), and not where the picture is in", async () => {
    api.assetCollections.mockResolvedValue([
      view({ state: "OUT_BY_HAND", matchesRule: true, liveLinks: 2 }),
      view({
        collectionId: "c-bohoc",
        name: "Bohóchalak",
        state: "IN_BY_RULE",
        matchesRule: true,
        liveLinks: 3,
      }),
      view({
        collectionId: "c-masik",
        name: "Korallok",
        state: "NOT_IN",
        liveLinks: 1,
      }),
      view({
        collectionId: "c-harmadik",
        name: "Üres",
        state: "OUT_BY_HAND",
        liveLinks: 0,
      }),
    ]);
    render(
      <MediaCollectionPanel
        token="token-1"
        assetId={ASSET_ID}
        canTag={false}
        onChanged={() => {}}
      />,
    );
    await screen.findByText("Doktorhalak");
    const notes = screen.getAllByRole("note");
    // out by hand with two live links, and not in with one; nothing for the member and nothing for the one with no link
    expect(notes.map((n) => n.textContent!.match(warn)?.[1])).toEqual([
      "2",
      "1",
    ]);
    expect(notes[0]!.textContent).toMatch(/vond vissza a linket/);
  });

  it("a hand move shows the warning at once, from the answer's own count, and puts it away when the picture goes back in", async () => {
    api.assetCollections.mockResolvedValue([
      view({ state: "IN_BY_RULE", matchesRule: true, liveLinks: 1 }),
    ]);
    api.setCollectionMember.mockResolvedValue([
      view({ state: "OUT_BY_HAND", matchesRule: true, liveLinks: 1 }),
    ]);
    api.clearCollectionMember.mockResolvedValue([
      view({ state: "IN_BY_RULE", matchesRule: true, liveLinks: 1 }),
    ]);
    render(
      <MediaCollectionPanel
        token="token-1"
        assetId={ASSET_ID}
        canTag
        onChanged={() => {}}
      />,
    );
    await screen.findByText("benne van (a szabály szerint)");
    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Kiveszem: Doktorhalak" }),
    );
    await screen.findByRole("note");
    expect(screen.getByRole("note").textContent).toMatch(warn);
    fireEvent.click(
      screen.getByRole("button", { name: "Visszateszem: Doktorhalak" }),
    );
    await screen.findByText("benne van (a szabály szerint)");
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("the open picture on the page", () => {
  it("shows the collections section under the tags, and a hand move reloads the open collection's list and the counts", async () => {
    navigation.search = new URLSearchParams("collection=c-doktor");
    api.assetCollections.mockResolvedValue([
      view({ state: "IN_BY_RULE", matchesRule: true }),
    ]);
    api.setCollectionMember.mockResolvedValue([
      view({ state: "OUT_BY_HAND", matchesRule: true }),
    ]);
    render(<MediatarPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Doktorhal_7.jpg, megnyitás" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Doktorhal_7.jpg",
    });
    const callsBefore = api.collectionAssets.mock.calls.length;
    const listCallsBefore = api.collections.mock.calls.length;
    fireEvent.click(
      await within(dialog).findByRole("button", {
        name: "Kiveszem: Doktorhalak",
      }),
    );
    await waitFor(() =>
      expect(api.collectionAssets.mock.calls.length).toBe(callsBefore + 1),
    );
    await waitFor(() =>
      expect(api.collections.mock.calls.length).toBe(listCallsBefore + 1),
    );
  });
});
