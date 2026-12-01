import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Session, UserRole } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { KnowledgeOverview } from "@/lib/api/knowledge-base";
import { KnowledgeOverviewPage } from "./knowledge-overview-page";

/**
 * A TUDÁSBÁZIS ÁTTEKINTŐJE (S4, Figma 3:2): a „Rád vár” sáv, a projekt
 * számai, a folyamat állása. Megnyitás-link csak kész képernyőre.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/tudasbazis",
  useSearchParams: () => new URLSearchParams(),
}));

const api = vi.hoisted(() => ({
  overview: vi.fn(),
  researchQuestions: vi.fn(),
  createResearchQuestion: vi.fn(),
  startQuestionDiscovery: vi.fn(),
}));
vi.mock("@/lib/api/knowledge-base", () => ({ knowledgeBaseApi: api }));

const auth = vi.hoisted(() => ({ role: "OWNER" as UserRole }));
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
    } satisfies Session,
  }),
}));

const OVERVIEW: KnowledgeOverview = {
  question: "Foszfát SPS-akváriumban",
  waiting: { sourcesToScreen: 38, claimsToCheck: 14, problems: 6 },
  project: {
    sources: 82,
    included: 24,
    acceptedClaims: 9,
    openChecks: 6,
    stage: "EXTRACTION",
  },
  stages: [
    { key: "DISCOVERY", state: "DONE" },
    { key: "SCREENING", state: "ACTIVE" },
    { key: "EXTRACTION", state: "ACTIVE" },
    { key: "CHECKING", state: "TODO" },
    { key: "CONCLUSION", state: "TODO" },
    { key: "ARTICLE", state: "TODO" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.role = "OWNER";
  api.overview.mockResolvedValue(OVERVIEW);
  api.researchQuestions.mockResolvedValue([]);
});

describe("Tudásbázis áttekintő", () => {
  it("a Rád vár sáv: a szűrés és az ellenőrzés a saját képernyőjére visz, a problémák kártyája link nélkül áll", async () => {
    render(<KnowledgeOverviewPage />);
    const waiting = (
      await screen.findByRole("heading", { name: "Rád vár" })
    ).closest("section") as HTMLElement;
    expect(within(waiting).getByText("38")).toBeTruthy();
    expect(within(waiting).getByText("14")).toBeTruthy();
    const links = within(waiting).getAllByRole("link", { name: /Megnyitás/ });
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "/tudasbazis/forrasok",
      "/tudasbazis/kiolvasas",
    ]);
  });

  it("a projekt kártya és a folyamat: a kérdés, a szakasz, a négy szám, a hat lépés állapottal", async () => {
    render(<KnowledgeOverviewPage />);
    expect(
      await screen.findByRole("heading", { name: "Kutatási projektek" }),
    ).toBeTruthy();
    expect(
      screen.getAllByText("Foszfát SPS-akváriumban").length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByText("A befogadott publikációk kiolvasása folyamatban van."),
    ).toBeTruthy();
    expect(screen.getByText("82")).toBeTruthy();
    const steps = within(
      screen.getByRole("list", { name: "Kutatási folyamat" }),
    ).getAllByRole("listitem");
    expect(steps.map((s) => s.getAttribute("data-state"))).toEqual([
      "DONE",
      "ACTIVE",
      "ACTIVE",
      "TODO",
      "TODO",
      "TODO",
    ]);
    // 2026-12-01 (card 77f91576, R1): the "new research question" button now has a question model and the discovery behind it,
    // and the editor (OWNER here) sees it; until then this line asserted its absence, on purpose
    expect(
      screen.getByRole("button", { name: /Új kutatási kérdés/ }),
    ).toBeTruthy();
  });

  /*
    A KUTATÁSI KÉRDÉSEK (kártya 77f91576, R1). MI PIROSÍT: ha a gomb a felderítés joga nélkül is látszik; ha a mentés nem a beírt
    kérdést és a soronkénti kifejezéseket küldi; ha a nem induló felderítés oka elvész, vagy a kérdés sora nem indítható újra; ha
    a lista üres vagy hibás állapota nem mond semmit.
  */
  it("kutatási kérdés: a gomb űrlapot nyit, a mentés a kérdést és a soronkénti kifejezéseket küldi, a nem induló felderítés okát kimondja", async () => {
    api.createResearchQuestion.mockResolvedValue({
      id: "q-1",
      discovery: {
        started: false,
        reason: "Már fut egy felderítés; egyszerre egy futhat.",
      },
    });
    render(<KnowledgeOverviewPage />);
    expect(await screen.findByText(/Még nincs kutatási kérdés/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Új kutatási kérdés" }));
    fireEvent.change(screen.getByLabelText(/^Kérdés/), {
      target: { value: "  Mennyi foszfát ideális egy SPS-akváriumban?  " },
    });
    fireEvent.change(screen.getByLabelText(/^Keresőkifejezések/), {
      target: { value: "phosphate coral\n\n SPS phosphate \n" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Mentés és felderítés indítása" }),
    );
    await waitFor(() =>
      expect(api.createResearchQuestion).toHaveBeenCalledWith("token-1", {
        question: "Mennyi foszfát ideális egy SPS-akváriumban?",
        searchTerms: ["phosphate coral", "SPS phosphate"],
      }),
    );
    expect(
      await screen.findByText(
        "A kérdés mentve, a felderítés most nem indult el",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Már fut egy felderítés/)).toBeTruthy();
    expect(api.researchQuestions).toHaveBeenCalledTimes(2);
  });

  it("kutatási kérdés: a sor a legutóbbi felderítés állapotát mutatja, és onnan újraindítható; futás közben nem", async () => {
    api.researchQuestions.mockResolvedValue([
      {
        id: "q-1",
        question: "Mennyi foszfát ideális egy SPS-akváriumban?",
        searchTerms: ["phosphate coral", "SPS phosphate"],
        createdAt: "2026-12-01T10:00:00.000Z",
        createdBy: "Szerkesztő",
        latestRun: {
          id: "r-1",
          status: "FINISHED",
          startedAt: "2026-12-01T10:00:00.000Z",
          finishedAt: "2026-12-01T10:05:00.000Z",
          sourcesCreated: 17,
        },
      },
      {
        id: "q-2",
        question: "Milyen gyorsan nő a Montipora?",
        searchTerms: ["Montipora growth"],
        createdAt: "2026-12-01T11:00:00.000Z",
        createdBy: "Szerkesztő",
        latestRun: {
          id: "r-2",
          status: "RUNNING",
          startedAt: "2026-12-01T11:00:00.000Z",
          finishedAt: null,
          sourcesCreated: 0,
        },
      },
    ]);
    api.startQuestionDiscovery.mockResolvedValue({
      id: "r-3",
      status: "RUNNING",
    });
    render(<KnowledgeOverviewPage />);
    const list = await screen.findByRole("list", { name: "Kutatási kérdések" });
    expect(within(list).getByText("Felderítés kész")).toBeTruthy();
    expect(within(list).getByText("17 új forrás")).toBeTruthy();
    expect(
      within(list).getByText("phosphate coral · SPS phosphate"),
    ).toBeTruthy();
    expect(within(list).getByText("Felderítés fut")).toBeTruthy();
    // a futó kérdésnek nincs indító gombja: egyszerre egy felderítés
    const again = within(list).getAllByRole("button", {
      name: "Felderítés újra",
    });
    expect(again).toHaveLength(1);
    fireEvent.click(again[0]!);
    await waitFor(() =>
      expect(api.startQuestionDiscovery).toHaveBeenCalledWith("token-1", "q-1"),
    );
    expect(await screen.findByText("A felderítés elindult")).toBeTruthy();
  });

  it("kutatási kérdés: a felderítés joga nélkül (MANAGER) a lista látszik, a gomb és az indítás nem", async () => {
    auth.role = "MANAGER";
    api.researchQuestions.mockResolvedValue([
      {
        id: "q-1",
        question: "Mennyi foszfát ideális egy SPS-akváriumban?",
        searchTerms: ["phosphate coral"],
        createdAt: "2026-12-01T10:00:00.000Z",
        createdBy: "Szerkesztő",
        latestRun: null,
      },
    ]);
    render(<KnowledgeOverviewPage />);
    expect(await screen.findByText("Felderítés még nem indult")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Új kutatási kérdés" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Felderítés indítása" }),
    ).toBeNull();
  });

  it("kutatási kérdés: a lista hibája kimondja, és újrapróbálható", async () => {
    api.researchQuestions.mockRejectedValueOnce(new Error("502 Bad Gateway"));
    render(<KnowledgeOverviewPage />);
    expect(
      await screen.findByText("A kutatási kérdések nem tölthetők be"),
    ).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Újra" }).at(-1)!);
    expect(await screen.findByText(/Még nincs kutatási kérdés/)).toBeTruthy();
  });

  it("jog nélkül nem kér semmit", async () => {
    auth.role = "SALES";
    render(<KnowledgeOverviewPage />);
    expect(await screen.findByText("Nincs jogosultság")).toBeTruthy();
    expect(api.overview).not.toHaveBeenCalled();
  });

  it("hiba: kimondja, és újrapróbálható", async () => {
    api.overview.mockRejectedValueOnce(new Error("HTTP 500"));
    render(<KnowledgeOverviewPage />);
    expect(
      await screen.findByText("Az áttekintő nem tölthető be"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Újra" }));
    expect(
      await screen.findByRole("heading", { name: "Rád vár" }),
    ).toBeTruthy();
  });

  it("betöltés közben egy státusz-jelzés áll", () => {
    api.overview.mockReturnValue(new Promise(() => undefined));
    render(<KnowledgeOverviewPage />);
    expect(screen.getByRole("status", { name: "Betöltés" })).toBeTruthy();
  });
});
