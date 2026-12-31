import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MediaLibraryAsset,
  MediaProjectAssetPage,
  MediaProjectView,
  Session,
  UserRole,
} from "@acropora/types";
import { MEDIA_PROJECT_FOLDERS } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaProjectPage } from "./media-project-page";

/** A projektlap képei mappánként (mediatar-projektek-s3): renderek, képek, közzététel; a közzétett render jelölése; a nagy nézet. */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/mediatar/projektek/p1",
  useSearchParams: () => new URLSearchParams(),
}));
const api = vi.hoisted(() => ({
  project: vi.fn(),
  updateProject: vi.fn(),
  projectAssets: vi.fn(),
  assetProject: vi.fn(),
  tagVocabulary: vi.fn(),
  projectNasFolder: vi.fn(),
  thumbnail: vi.fn(),
  assetLinks: vi.fn(),
  assetTags: vi.fn(),
  shares: vi.fn(),
  albums: vi.fn(),
  albumShares: vi.fn(),
  collections: vi.fn(),
  assetCollections: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));
vi.mock("@/lib/api/products", () => ({
  productApi: { list: vi.fn().mockResolvedValue({ items: [] }) },
}));
const auth = vi.hoisted(() => ({ role: "MANAGER" as UserRole }));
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
      },
    } as Session,
  }),
}));

const project = (over: Partial<MediaProjectView> = {}): MediaProjectView => ({
  id: "p1",
  code: "2026-12-kalcium-alapok",
  title: "Kalcium alapok",
  status: "EDITING",
  month: "2026-12",
  relativePath: "2026/2026-12-kalcium-alapok",
  nasUrl: "smb://nas.belso/projektek/2026/2026-12-kalcium-alapok",
  finderPath: "/Volumes/projektek/2026/2026-12-kalcium-alapok",
  folders: MEDIA_PROJECT_FOLDERS,
  cutDone: null,
  youtubeVideoId: null,
  youtubeUrl: null,
  publishedRenderAssetId: null,
  archivedAt: null,
  createdByName: "Anna",
  createdAt: "2026-12-08T10:00:00.000Z",
  updatedAt: "2026-12-08T10:00:00.000Z",
  ...over,
});
const asset = (
  n: number,
  over: Partial<MediaLibraryAsset> = {},
): MediaLibraryAsset => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  type: "IMAGE",
  fileName: `render_${n}.png`,
  mimeType: "image/png",
  takenAt: "2026-12-05T10:15:00.000Z",
  width: 3840,
  height: 2160,
  durationMs: null,
  fileSizeBytes: 4_100_000,
  city: null,
  country: null,
  description: null,
  isFavorite: false,
  isOffline: false,
  ...over,
});
const page = (
  folder: MediaProjectAssetPage["folder"],
  items: MediaLibraryAsset[],
  over: Partial<MediaProjectAssetPage> = {},
): MediaProjectAssetPage => ({
  items,
  total: items.length,
  totalIsExact: true,
  page: 1,
  nextPage: null,
  folder,
  skipped: 0,
  ...over,
});
/** What each folder answers; a folder not listed is empty. */
const folders = (
  byFolder: Partial<
    Record<MediaProjectAssetPage["folder"], MediaProjectAssetPage>
  >,
) =>
  api.projectAssets.mockImplementation(
    async (_token: string, _id: string, query: URLSearchParams) => {
      const folder = query.get("folder") as MediaProjectAssetPage["folder"];
      return byFolder[folder] ?? page(folder, []);
    },
  );
const section = (name: string) => screen.getByRole("region", { name });

beforeEach(() => {
  auth.role = "MANAGER";
  api.project.mockResolvedValue(project());
  // the NAS folder (ac6f3a34) is off here; its own tests are in media-projects.component.test.tsx
  api.projectNasFolder.mockResolvedValue({
    state: "off",
    missing: [],
    made: [],
    reason: null,
  });
  folders({});
  api.assetProject.mockResolvedValue(null);
  api.tagVocabulary.mockImplementation(() =>
    Promise.reject(new ApiError("x", 404)),
  );
  api.thumbnail.mockResolvedValue(new Blob(["x"], { type: "image/png" }));
  api.assetLinks.mockResolvedValue([]);
  api.assetTags.mockResolvedValue([]);
  api.shares.mockResolvedValue([]);
  api.albums.mockResolvedValue([]);
  api.albumShares.mockResolvedValue([]);
  api.collections.mockResolvedValue([]);
  api.assetCollections.mockResolvedValue([]);
  URL.createObjectURL = vi.fn(() => "blob:thumb");
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  cleanup();
  await Promise.resolve();
  vi.clearAllMocks();
});

describe("the project page: the library pictures by folder", () => {
  it("asks each of the three folders on its own and lists its files with a count", async () => {
    folders({
      "08_render": page("08_render", [asset(1), asset(2)]),
      "03_kepek": page("03_kepek", [asset(3, { fileName: "kep_3.jpg" })]),
    });
    render(<MediaProjectPage projectId="p1" />);
    const renders = await screen.findByRole("region", { name: "Renderek" });
    expect(await within(renders).findByText("render_1.png")).toBeTruthy();
    expect(within(renders).getByText("2 fájl")).toBeTruthy();
    expect(await within(section("Képek")).findByText("kep_3.jpg")).toBeTruthy();
    const asked = api.projectAssets.mock.calls.map((call) =>
      (call[2] as URLSearchParams).get("folder"),
    );
    expect(asked.sort()).toEqual(["03_kepek", "08_render", "09_kozzetetel"]);
    expect(api.projectAssets.mock.calls[0]?.[1]).toBe("p1");
    expect(
      (api.projectAssets.mock.calls[0]?.[2] as URLSearchParams).get("size"),
    ).toBe("24");
  });

  it("an empty folder says where the files go; the render folder carries the hand mark button only on the renders", async () => {
    render(<MediaProjectPage projectId="p1" />);
    const covers = await screen.findByRole("region", {
      name: "Közzététel (borító)",
    });
    expect(
      await within(covers).findByText(/még nincs fájl, amit a könyvtár lát/),
    ).toBeTruthy();
    expect(within(covers).getByText(/09_kozzetetel mappába/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Közzétettnek jelölöm/ }),
    ).toBeNull();
  });

  it("the file count says 'legalább' while the library does not know the total, and the exact count on the last page (task os-mediatar-projekt-fajlszam)", async () => {
    api.projectAssets.mockImplementation(
      async (_t: string, _id: string, query: URLSearchParams) => {
        const folder = query.get("folder") as MediaProjectAssetPage["folder"];
        if (folder !== "03_kepek") return page(folder, []);
        return query.get("page") === "2"
          ? page(folder, [asset(25)], { page: 2, total: 25 })
          : page(folder, [asset(24)], {
              nextPage: 2,
              total: 24,
              totalIsExact: false,
            });
      },
    );
    render(<MediaProjectPage projectId="p1" />);
    const images = await screen.findByRole("region", { name: "Képek" });
    expect(await within(images).findByText("legalább 24 fájl")).toBeTruthy();
    fireEvent.click(
      within(images).getByRole("button", { name: "Több betöltése" }),
    );
    expect(await within(images).findByText("25 fájl")).toBeTruthy();
    expect(within(images).queryByText(/legalább/)).toBeNull();
  });

  it("the next page is appended by the load-more button, with the skipped count added up and the button gone on the last page", async () => {
    api.projectAssets.mockImplementation(
      async (_t: string, _id: string, query: URLSearchParams) => {
        const folder = query.get("folder") as MediaProjectAssetPage["folder"];
        if (folder !== "03_kepek") return page(folder, []);
        return query.get("page") === "2"
          ? page(folder, [asset(25)], { page: 2, skipped: 1 })
          : page(folder, [asset(24)], { nextPage: 2, skipped: 2 });
      },
    );
    render(<MediaProjectPage projectId="p1" />);
    const images = await screen.findByRole("region", { name: "Képek" });
    await within(images).findByText("render_24.png");
    expect(
      within(images).getByText(/A könyvtár 2 találatát kihagytuk/),
    ).toBeTruthy();
    fireEvent.click(
      within(images).getByRole("button", { name: "Több betöltése" }),
    );
    await within(images).findByText("render_25.png");
    expect(within(images).getByText("render_24.png")).toBeTruthy();
    expect(
      within(images).getByText(/A könyvtár 3 találatát kihagytuk/),
    ).toBeTruthy();
    expect(
      within(images).queryByRole("button", { name: "Több betöltése" }),
    ).toBeNull();
  });

  it("a failed folder is its own sentence with a retry, and the other folders stay", async () => {
    api.projectAssets.mockImplementation(
      async (_t: string, _id: string, query: URLSearchParams) => {
        const folder = query.get("folder") as MediaProjectAssetPage["folder"];
        if (folder === "09_kozzetetel") throw new ApiError("x", 502);
        return page(folder, folder === "03_kepek" ? [asset(3)] : []);
      },
    );
    render(<MediaProjectPage projectId="p1" />);
    const covers = await screen.findByRole("region", {
      name: "Közzététel (borító)",
    });
    expect(
      await within(covers).findByRole("button", { name: "Újrapróbálás" }),
    ).toBeTruthy();
    expect(
      await within(section("Képek")).findByText("render_3.png"),
    ).toBeTruthy();
  });
});

describe("the published render mark", () => {
  it("shows the badge on the marked render only, and marks another one by hand with the asset id", async () => {
    const first = asset(1);
    const second = asset(2);
    api.project.mockResolvedValue(
      project({ publishedRenderAssetId: first.id }),
    );
    folders({ "08_render": page("08_render", [first, second]) });
    api.updateProject.mockResolvedValue(
      project({ publishedRenderAssetId: second.id }),
    );
    render(<MediaProjectPage projectId="p1" />);
    const renders = await screen.findByRole("region", { name: "Renderek" });
    await within(renders).findByText("render_2.png");
    expect(within(renders).getAllByText("Közzétett render")).toHaveLength(1);
    expect(
      within(renders).getByRole("button", {
        name: "Jelölés levétele: render_1.png",
      }),
    ).toBeTruthy();
    fireEvent.click(
      within(renders).getByRole("button", {
        name: "Közzétettnek jelölöm: render_2.png",
      }),
    );
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith("token-1", "p1", {
        publishedRender: second.id,
      }),
    );
    await waitFor(() =>
      expect(
        within(section("Renderek")).getByRole("button", {
          name: "Jelölés levétele: render_2.png",
        }),
      ).toBeTruthy(),
    );
  });

  it("clearing the mark sends null", async () => {
    const first = asset(1);
    api.project.mockResolvedValue(
      project({ publishedRenderAssetId: first.id }),
    );
    folders({ "08_render": page("08_render", [first]) });
    api.updateProject.mockResolvedValue(project());
    render(<MediaProjectPage projectId="p1" />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Jelölés levétele: render_1.png",
      }),
    );
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith("token-1", "p1", {
        publishedRender: null,
      }),
    );
  });

  it("a refused mark is the server's sentence for it, and a file gone from the library (404) is its own sentence", async () => {
    folders({ "08_render": page("08_render", [asset(1)]) });
    api.updateProject.mockImplementationOnce(() =>
      Promise.reject(new ApiError("x", 400, "not_a_render_of_project")),
    );
    render(<MediaProjectPage projectId="p1" />);
    const button = await screen.findByRole("button", {
      name: "Közzétettnek jelölöm: render_1.png",
    });
    fireEvent.click(button);
    expect(
      await screen.findByText(
        /nem ennek a projektnek a 08_render mappájában van/,
      ),
    ).toBeTruthy();
    api.updateProject.mockImplementationOnce(() =>
      Promise.reject(new ApiError("x", 404, "not_found")),
    );
    fireEvent.click(button);
    expect(
      await screen.findByText("Ez a fájl már nincs meg a könyvtárban."),
    ).toBeTruthy();
  });
});

describe("the large view", () => {
  it("a click on a file opens the library's large view with that file, and it closes again", async () => {
    folders({
      "03_kepek": page("03_kepek", [asset(3, { fileName: "kep_3.jpg" })]),
    });
    render(<MediaProjectPage projectId="p1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "kep_3.jpg, megnyitás" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "kep_3.jpg" });
    expect(dialog).toBeTruthy();
    await waitFor(() =>
      expect(api.assetProject).toHaveBeenCalledWith(
        "token-1",
        asset(3).id,
        expect.anything(),
      ),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Bezárás" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
