import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MediaProjectList,
  MediaProjectView,
  Session,
  UserRole,
} from "@acropora/types";
import { MEDIA_PROJECT_FOLDERS } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaProjectPage } from "./media-project-page";
import { projectFolderZip } from "./media-project-zip";
import { MediaProjectsPage } from "./media-projects-page";

/** A videós projektek képernyői (mediatar-projektek-s2): a lista, az új projekt ablaka és a projektlap. */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  usePathname: () => "/mediatar/projektek",
  useSearchParams: () => new URLSearchParams(),
}));
const api = vi.hoisted(() => ({
  projects: vi.fn(),
  project: vi.fn(),
  createProject: vi.fn(),
  updateProject: vi.fn(),
  projectAssets: vi.fn(),
  assetProject: vi.fn(),
  tagVocabulary: vi.fn(),
  projectNasFolder: vi.fn(),
  makeProjectNasFolder: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));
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

const project = (over: Partial<MediaProjectView> = {}): MediaProjectView => ({
  id: "p1",
  code: "2026-12-kalcium-alapok",
  title: "Kalcium alapok",
  status: "PLANNING",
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
const list = (
  projects: MediaProjectView[],
  rootConfigured = true,
): MediaProjectList => ({ rootConfigured, projects });
const YT_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

beforeEach(() => {
  auth.role = "MANAGER";
  auth.permissions = undefined;
  api.projects.mockResolvedValue(list([project()]));
  api.project.mockResolvedValue(project());
  // the NAS folder (ac6f3a34): off unless a test says otherwise, as on a server without the writer
  api.projectNasFolder.mockResolvedValue({
    state: "off",
    missing: [],
    made: [],
    reason: null,
  });
  // the picture sections of the project page (mediatar-projektek-s3): empty folders and no vocabulary by default
  api.projectAssets.mockImplementation(
    async (_token: string, _id: string, query: { folder: string }) => ({
      items: [],
      total: 0,
      totalIsExact: true,
      page: 1,
      nextPage: null,
      folder: query.folder,
      skipped: 0,
    }),
  );
  // the tags are off until the server has the vocabulary route: 404, as in the library screen's tests
  api.tagVocabulary.mockImplementation(() =>
    Promise.reject(new ApiError("x", 404)),
  );
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the project list", () => {
  it("shows a card for each project in the order the server gives (newest first): the title as a link to its page, the code and month, the status, Luca's cut and the YouTube link", async () => {
    api.projects.mockResolvedValue(
      list([
        project({
          id: "p2",
          title: "Vízcsere",
          code: "2026-12-vizcsere",
          status: "EDITING",
          cutDone: { at: "2026-12-07T09:00:00.000Z", byName: "Anna" },
          youtubeVideoId: "dQw4w9WgXcQ",
          youtubeUrl: YT_URL,
        }),
        project({ id: "p1" }),
      ]),
    );
    render(<MediaProjectsPage />);
    const cards = await screen.findAllByRole("listitem");
    expect(cards).toHaveLength(2);
    const first = within(cards[0]!);
    const link = first.getByRole("link", { name: "Vízcsere" });
    expect(link.getAttribute("href")).toBe("/mediatar/projektek/p2");
    expect(first.getByText("Vágás")).toBeTruthy();
    expect(first.getByText(/2026-12-vizcsere · 2026\. december/)).toBeTruthy();
    expect(
      first.getByText(/Luca vágása kész \(2026\. 12\. 07\.\)/),
    ).toBeTruthy();
    const youtube = first.getByRole("link", { name: "YouTube-videó" });
    expect(youtube.getAttribute("href")).toBe(YT_URL);
    expect(youtube.getAttribute("rel")).toBe("noopener noreferrer");
    const second = within(cards[1]!);
    expect(second.getByText("Luca vágása még nincs kész")).toBeTruthy();
    expect(second.queryByRole("link", { name: "YouTube-videó" })).toBeNull();
    // the active ones are what the list asks for first
    expect(api.projects).toHaveBeenCalledWith(
      "token-1",
      false,
      expect.anything(),
    );
  });

  it("the archived projects are a view of their own: it asks for them, shows each with its day of archiving, and the empty one says there is none; back to the active ones asks again", async () => {
    api.projects.mockImplementation(
      async (_token: string, archived: boolean) =>
        archived
          ? list([
              project({
                id: "old",
                title: "Régi videó",
                archivedAt: "2026-12-05T10:00:00.000Z",
              }),
            ])
          : list([project()]),
    );
    render(<MediaProjectsPage />);
    await screen.findByRole("link", { name: "Kalcium alapok" });
    expect(screen.queryByText(/Archiválva:/)).toBeNull();
    const active = screen.getByRole("button", { name: "Aktív" });
    expect(active.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Archivált" }));
    await screen.findByRole("link", { name: "Régi videó" });
    expect(api.projects).toHaveBeenLastCalledWith(
      "token-1",
      true,
      expect.anything(),
    );
    expect(screen.getByText("Archiválva: 2026. 12. 05.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Kalcium alapok" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Archivált" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    api.projects.mockImplementation(async (_token: string, archived: boolean) =>
      list(archived ? [] : [project()]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Aktív" }));
    await screen.findByRole("link", { name: "Kalcium alapok" });
    fireEvent.click(screen.getByRole("button", { name: "Archivált" }));
    await screen.findByText("Nincs archivált projekt");
  });

  it("says when the NAS root is not set (and not when it is)", async () => {
    api.projects.mockResolvedValue(
      list([project({ nasUrl: null, finderPath: null })], false),
    );
    const view = render(<MediaProjectsPage />);
    await screen.findByText(
      "A NAS gyökere még nincs beállítva ezen a környezeten",
    );
    view.unmount();
    api.projects.mockResolvedValue(list([project()]));
    render(<MediaProjectsPage />);
    await screen.findByText("Kalcium alapok");
    expect(screen.queryByText(/NAS gyökere még nincs beállítva/)).toBeNull();
  });

  it("an empty list says so and still offers the new-project button; a failed load is a sentence with a retry; without the right nothing is asked", async () => {
    api.projects.mockResolvedValue(list([]));
    const empty = render(<MediaProjectsPage />);
    await screen.findByText("Még nincs videóprojekt");
    expect(
      screen.getByRole("button", { name: "Új videóprojekt" }),
    ).toBeTruthy();
    empty.unmount();

    api.projects.mockRejectedValueOnce(new ApiError("raw english", 500));
    render(<MediaProjectsPage />);
    await screen.findByText("A mentés nem sikerült. Próbáld újra.");
    expect(screen.queryByText(/raw english/)).toBeNull();
    api.projects.mockResolvedValue(list([project()]));
    fireEvent.click(screen.getByRole("button", { name: "Újrapróbálás" }));
    await screen.findByText("Kalcium alapok");
    cleanup();

    api.projects.mockClear();
    auth.permissions = ["service.view"];
    render(<MediaProjectsPage />);
    await screen.findByText("Nincs jogosultságod a Mediatárhoz");
    expect(api.projects).not.toHaveBeenCalled();
  });
});

describe("the new project dialog", () => {
  const open = async () => {
    render(<MediaProjectsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Új videóprojekt" }),
    );
    return screen.findByRole("dialog", { name: "Új videóprojekt" });
  };

  it("previews the folder's name from the title and the month (the types' function), and does not allow a title with no letter or digit", async () => {
    const dialog = await open();
    const create = within(dialog).getByRole("button", {
      name: "Létrehozás",
    }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Hónap"), {
      target: {
        value:
          new Date().getFullYear() +
          "-" +
          String(new Date().getMonth() + 1).padStart(2, "0"),
      },
    });
    fireEvent.change(within(dialog).getByLabelText("A videó címe"), {
      target: { value: "  Kalcium alapok: ő és ű  " },
    });
    const month = (within(dialog).getByLabelText("Hónap") as HTMLSelectElement)
      .value;
    expect(within(dialog).getByLabelText("A mappa neve").textContent).toBe(
      `${month}-kalcium-alapok-o-es-u`,
    );
    expect(create.disabled).toBe(false);
    fireEvent.change(within(dialog).getByLabelText("A videó címe"), {
      target: { value: "!!! ???" },
    });
    within(dialog).getByText(/betű vagy szám/);
    expect(create.disabled).toBe(true);
    expect(within(dialog).getByLabelText("A mappa neve").textContent).toBe(
      "a cím és a hónap adja",
    );
  });

  it("creates the project with the cleaned title and the month and opens its page", async () => {
    api.createProject.mockResolvedValue({
      created: true,
      project: project({ id: "p9" }),
    });
    const dialog = await open();
    fireEvent.change(within(dialog).getByLabelText("Hónap"), {
      target: { value: "2026-12" },
    });
    fireEvent.change(within(dialog).getByLabelText("A videó címe"), {
      target: { value: "  Kalcium alapok  " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Létrehozás" }));
    await waitFor(() => expect(api.createProject).toHaveBeenCalled());
    expect(api.createProject).toHaveBeenCalledWith("token-1", {
      title: "Kalcium alapok",
      month: "2026-12",
    });
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith("/mediatar/projektek/p9"),
    );
  });

  it("a server refusal is its Hungarian sentence, and the same title and month makes no second project: the dialog says so and opens the one that is there", async () => {
    api.createProject.mockRejectedValueOnce(
      new ApiError("raw", 400, "invalid_month"),
    );
    api.createProject.mockResolvedValueOnce({
      created: false,
      project: project({ id: "p1", title: "Kalcium alapok" }),
    });
    const dialog = await open();
    fireEvent.change(within(dialog).getByLabelText("Hónap"), {
      target: { value: "2026-12" },
    });
    fireEvent.change(within(dialog).getByLabelText("A videó címe"), {
      target: { value: "Kalcium alapok" },
    });
    const create = () =>
      within(dialog).getByRole("button", {
        name: "Létrehozás",
      }) as HTMLButtonElement;
    fireEvent.click(create());
    await within(dialog).findByText("A hónap ÉÉÉÉ-HH alakú legyen.");
    // the button is busy until the save has settled
    await waitFor(() => expect(create().disabled).toBe(false));
    fireEvent.click(create());
    await within(dialog).findByText(
      "Ilyen cím és hónap már van: Kalcium alapok",
    );
    // the earlier refusal is gone, and nothing was opened yet
    expect(
      within(dialog).queryByText("A hónap ÉÉÉÉ-HH alakú legyen."),
    ).toBeNull();
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Megnyitás" }));
    expect(navigation.push).toHaveBeenCalledWith("/mediatar/projektek/p1");
  });

  it("the same title and month as an ARCHIVED project says that the one there is archived, and opens it", async () => {
    api.createProject.mockResolvedValueOnce({
      created: false,
      project: project({
        id: "old",
        title: "Régi videó",
        archivedAt: "2026-12-05T10:00:00.000Z",
      }),
    });
    const dialog = await open();
    fireEvent.change(within(dialog).getByLabelText("Hónap"), {
      target: { value: "2026-12" },
    });
    fireEvent.change(within(dialog).getByLabelText("A videó címe"), {
      target: { value: "Régi videó" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Létrehozás" }));
    await within(dialog).findByText(
      /A meglévő archivált: megnyitva visszaállíthatod\./,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Megnyitás" }));
    expect(navigation.push).toHaveBeenCalledWith("/mediatar/projektek/old");
  });
});

describe("the project page", () => {
  it("shows the title, the code, the three paths each with its own copy button, the steps and the eleven folders in order with a copy-all", async () => {
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    expect(
      screen.getByText(/2026-12-kalcium-alapok · 2026\. december/),
    ).toBeTruthy();
    expect(api.project).toHaveBeenCalledWith(
      "token-1",
      "p1",
      expect.anything(),
    );
    const nas = screen.getByLabelText(
      "NAS-cím (Finder: Kapcsolódás szerverhez)",
    ) as HTMLInputElement;
    expect(nas.value).toBe(
      "smb://nas.belso/projektek/2026/2026-12-kalcium-alapok",
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Másolás: NAS-cím (Finder: Kapcsolódás szerverhez)",
      }),
    );
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "smb://nas.belso/projektek/2026/2026-12-kalcium-alapok",
      ),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Másolás: A mappa a Finderben (kapcsolódás után)",
      }),
    );
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(
        "/Volumes/projektek/2026/2026-12-kalcium-alapok",
      ),
    );
    const folders = within(
      screen.getByRole("list", { name: "Az almappák" }),
    ).getAllByRole("listitem");
    expect(folders.map((f) => f.textContent)).toEqual([
      ...MEDIA_PROJECT_FOLDERS,
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "A mappák neveinek másolása" }),
    );
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(
        MEDIA_PROJECT_FOLDERS.join("\n"),
      ),
    );
    const steps = screen.getByRole("region", { name: "A mappa létrehozása" });
    expect(
      within(steps).getByText(/írd be: smb:\/\/nas\.belso\/projektek/),
    ).toBeTruthy();
    expect(within(steps).getByText(/Az OS nem ír a NAS-ra/)).toBeTruthy();
  });

  it("the folder's template downloads as <code>.zip, the same bytes as the zip module's (card 763fc725), and nothing goes to the server", async () => {
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return "blob:mappa";
    });
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const downloads: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });
    try {
      render(<MediaProjectPage projectId="p1" />);
      await screen.findByRole("heading", { name: "Kalcium alapok" });
      const steps = screen.getByRole("region", { name: "A mappa létrehozása" });
      fireEvent.click(
        within(steps).getByRole("button", { name: "Mappa letöltése (zip)" }),
      );
      expect(downloads).toEqual(["2026-12-kalcium-alapok.zip"]);
      expect(blobs[0]!.type).toBe("application/zip");
      const sent = new Uint8Array(await blobs[0]!.arrayBuffer());
      const expected = projectFolderZip("2026-12-kalcium-alapok").bytes;
      // the DOS time can differ by a second between the two builds: compare the length and the names' bytes
      expect(sent.length).toBe(expected.length);
      expect(new TextDecoder().decode(sent)).toContain(
        "2026-12-kalcium-alapok/10_licenc/.keep",
      );
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:mappa");
      expect(api.updateProject).not.toHaveBeenCalled();
      expect(
        within(steps).getByText(/csomagold ki a\(z\) 2026 mappába/),
      ).toBeTruthy();
    } finally {
      click.mockRestore();
    }
  });

  it("without a NAS root it says so and shows only the path relative to the store", async () => {
    api.project.mockResolvedValue(project({ nasUrl: null, finderPath: null }));
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByText(
      "A NAS gyökere még nincs beállítva ezen a környezeten",
    );
    expect(screen.getByLabelText("Út a tárhoz képest")).toBeTruthy();
    expect(screen.queryByLabelText(/NAS-cím/)).toBeNull();
    expect(screen.queryByLabelText(/A mappa a Finderben/)).toBeNull();
  });

  it("the status is set by hand and sent as it is; the answer is shown", async () => {
    api.updateProject.mockResolvedValue(project({ status: "EDITING" }));
    render(<MediaProjectPage projectId="p1" />);
    const select = (await screen.findByLabelText(
      "Állapot",
    )) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Tervezés",
      "Forgatás",
      "Vágás",
      "Kész",
      "Közzétéve",
    ]);
    fireEvent.change(select, { target: { value: "EDITING" } });
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith("token-1", "p1", {
        status: "EDITING",
      }),
    );
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Állapot") as HTMLSelectElement).value,
      ).toBe("EDITING"),
    );
  });

  it("an active project can be archived (sends archived: true, shows the notice and the way back); an archived one can be put back (sends false)", async () => {
    api.updateProject.mockResolvedValueOnce(
      project({ archivedAt: "2026-12-08T21:00:00.000Z" }),
    );
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    expect(screen.queryByText(/A projekt archivált/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Archiválás" }));
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith("token-1", "p1", {
        archived: true,
      }),
    );
    await screen.findByText("A projekt archivált (2026. 12. 08.)");
    expect(
      screen.getByText(
        /Nincs törölve: a kódja és a mappája neve foglalt marad/,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Archiválás" })).toBeNull();

    api.updateProject.mockResolvedValueOnce(project());
    fireEvent.click(screen.getByRole("button", { name: "Visszaállítás" }));
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenLastCalledWith("token-1", "p1", {
        archived: false,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/A projekt archivált/)).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Archiválás" })).toBeTruthy();
  });

  it("an archived project opens as one: the notice and the Visszaállítás button are there from the start", async () => {
    api.project.mockResolvedValue(
      project({ archivedAt: "2026-12-05T10:00:00.000Z" }),
    );
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByText("A projekt archivált (2026. 12. 05.)");
    expect(screen.getByRole("button", { name: "Visszaállítás" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Archiválás" })).toBeNull();
  });

  it("Luca's cut is a hand mark: unchecked shows no date, checking sends true, the answer's date and person show, unchecking sends false", async () => {
    api.updateProject.mockResolvedValueOnce(
      project({ cutDone: { at: "2026-12-08T10:00:00.000Z", byName: "Anna" } }),
    );
    render(<MediaProjectPage projectId="p1" />);
    const box = (await screen.findByLabelText(
      "Luca vágása kész",
    )) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith("token-1", "p1", {
        cutDone: true,
      }),
    );
    await screen.findByText(/2026\. 12\. 08\., jelölte: Anna/);
    expect(
      (screen.getByLabelText("Luca vágása kész") as HTMLInputElement).checked,
    ).toBe(true);
    api.updateProject.mockResolvedValueOnce(project());
    fireEvent.click(screen.getByLabelText("Luca vágása kész"));
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenLastCalledWith("token-1", "p1", {
        cutDone: false,
      }),
    );
  });

  it("the YouTube field takes a pasted link and previews its id, sends the link, refuses what is no link, and clears with null", async () => {
    api.updateProject.mockResolvedValueOnce(
      project({ youtubeVideoId: "dQw4w9WgXcQ", youtubeUrl: YT_URL }),
    );
    render(<MediaProjectPage projectId="p1" />);
    const field = await screen.findByLabelText(
      "YouTube-videó (link vagy azonosító)",
    );
    const save = () =>
      screen.getByRole("button", { name: /^YouTube/ }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(field, { target: { value: "https://példa.hu/valami" } });
    await screen.findByText(/Ez nem YouTube-azonosító/);
    expect(save().disabled).toBe(true);
    fireEvent.change(field, {
      target: { value: " https://youtu.be/dQw4w9WgXcQ " },
    });
    await screen.findByText("Az azonosító: dQw4w9WgXcQ");
    fireEvent.click(save());
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenCalledWith("token-1", "p1", {
        youtube: "https://youtu.be/dQw4w9WgXcQ",
      }),
    );
    const open = await screen.findByRole("link", {
      name: "Megnyitás a YouTube-on",
    });
    expect(open.getAttribute("href")).toBe(YT_URL);
    expect(
      (
        screen.getByLabelText(
          "YouTube-videó (link vagy azonosító)",
        ) as HTMLInputElement
      ).value,
    ).toBe(YT_URL);
    api.updateProject.mockResolvedValueOnce(project());
    fireEvent.change(
      screen.getByLabelText("YouTube-videó (link vagy azonosító)"),
      { target: { value: "" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "YouTube-link törlése" }),
    );
    await waitFor(() =>
      expect(api.updateProject).toHaveBeenLastCalledWith("token-1", "p1", {
        youtube: null,
      }),
    );
  });

  it("a refused save is the server's Hungarian sentence and keeps the page; a missing project is a sentence with a retry; without the right nothing is asked", async () => {
    api.updateProject.mockRejectedValueOnce(
      new ApiError("raw", 400, "invalid_youtube"),
    );
    const view = render(<MediaProjectPage projectId="p1" />);
    fireEvent.change(await screen.findByLabelText("Állapot"), {
      target: { value: "DONE" },
    });
    await screen.findByText(/Ez nem YouTube-azonosító és nem YouTube-link/);
    expect(
      screen.getByRole("heading", { name: "Kalcium alapok" }),
    ).toBeTruthy();
    view.unmount();

    api.project.mockRejectedValueOnce(new ApiError("raw", 404, "not_found"));
    render(<MediaProjectPage projectId="p404" />);
    await screen.findByText("Ez a projekt már nincs meg.");
    api.project.mockResolvedValue(project());
    fireEvent.click(screen.getByRole("button", { name: "Újrapróbálás" }));
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    cleanup();

    api.project.mockClear();
    auth.permissions = ["service.view"];
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByText("Nincs jogosultságod a Mediatárhoz");
    expect(api.project).not.toHaveBeenCalled();
  });
});

describe("the project page: the folder on the NAS (ac6f3a34)", () => {
  const PROJECT_DIR = "2026/2026-12-kalcium-alapok";
  const section = () =>
    screen.getByRole("region", { name: "A mappa létrehozása" });

  it("the writer off: no NAS line, the page says the OS does not write to the NAS, and nothing is made", async () => {
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    await waitFor(() =>
      expect(api.projectNasFolder).toHaveBeenCalledWith(
        "token-1",
        "p1",
        expect.anything(),
      ),
    );
    expect(section().textContent).toContain("Az OS nem ír a NAS-ra");
    expect(
      within(section()).queryByRole("button", { name: "Létrehozás a NAS-on" }),
    ).toBeNull();
    expect(api.makeProjectNasFolder).not.toHaveBeenCalled();
  });

  it("a failed look reads as off (the hand-made way stays), not as an error", async () => {
    api.projectNasFolder.mockRejectedValue(new ApiError("x", 500));
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    await waitFor(() => expect(api.projectNasFolder).toHaveBeenCalled());
    expect(section().textContent).toContain("Az OS nem ír a NAS-ra");
    expect(within(section()).queryByRole("alert")).toBeNull();
  });

  it("complete: says the folder is there, offers nothing to make, and the zip stays", async () => {
    api.projectNasFolder.mockResolvedValue({
      state: "complete",
      missing: [],
      made: [],
      reason: null,
    });
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    expect(
      await within(section()).findByText("A mappa megvan a NAS-on"),
    ).toBeTruthy();
    expect(section().textContent).not.toContain("Az OS nem ír a NAS-ra");
    expect(
      within(section()).queryByRole("button", { name: "Létrehozás a NAS-on" }),
    ).toBeNull();
    expect(
      within(section()).getByRole("button", { name: "Mappa letöltése (zip)" }),
    ).toBeTruthy();
  });

  it("partial: names what is missing, and the button makes it and shows what the OS made", async () => {
    api.projectNasFolder.mockResolvedValue({
      state: "partial",
      missing: [`${PROJECT_DIR}/05_zene`],
      made: [],
      reason: null,
    });
    api.makeProjectNasFolder.mockResolvedValue({
      state: "complete",
      missing: [],
      made: [`${PROJECT_DIR}/05_zene`],
      reason: null,
    });
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    expect(
      await within(section()).findByText("A NAS-on 1 almappa hiányzik."),
    ).toBeTruthy();
    fireEvent.click(
      within(section()).getByRole("button", { name: "Létrehozás a NAS-on" }),
    );
    expect(
      await within(section()).findByText("Az OS most hozta létre: 1 mappa."),
    ).toBeTruthy();
    expect(api.makeProjectNasFolder).toHaveBeenCalledWith("token-1", "p1");
  });

  it("failed: an alert with the reason, the hand-made way, a retry, and the zip", async () => {
    api.projectNasFolder.mockResolvedValue({
      state: "failed",
      missing: [],
      made: [],
      reason: "host_key",
    });
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    const alert = await within(section()).findByRole("alert");
    expect(alert.textContent).toContain(
      "A mappát az OS most nem tudta létrehozni a NAS-on",
    );
    expect(alert.textContent).toContain("más azonosító kulccsal válaszolt");
    expect(alert.textContent).toContain("Hozd létre kézzel");
    expect(
      within(alert).getByRole("button", { name: "Újrapróbálás" }),
    ).toBeTruthy();
    expect(
      within(section()).getByRole("button", { name: "Mappa letöltése (zip)" }),
    ).toBeTruthy();
  });

  it("an archived project with its folder missing: says so, and offers no button", async () => {
    api.project.mockResolvedValue(
      project({ archivedAt: "2026-12-09T10:00:00.000Z" }),
    );
    api.projectNasFolder.mockResolvedValue({
      state: "missing",
      missing: [PROJECT_DIR],
      made: [],
      reason: null,
    });
    render(<MediaProjectPage projectId="p1" />);
    await screen.findByRole("heading", { name: "Kalcium alapok" });
    expect(
      await within(section()).findByText(
        /Archivált projekt mappáját az OS nem hozza létre/,
      ),
    ).toBeTruthy();
    expect(
      within(section()).queryByRole("button", { name: "Létrehozás a NAS-on" }),
    ).toBeNull();
  });
});
