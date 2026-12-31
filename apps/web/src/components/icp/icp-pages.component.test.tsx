import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  IcpReportDetail,
  IcpReportListResponse,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IcpDetailPage } from "./icp-detail-page";
import { IcpListPage } from "./icp-list-page";

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const navigation = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  push: vi.fn(),
}));
const api = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  requestLetter: vi.fn(),
  saveLetter: vi.fn(),
  approveLetter: vi.fn(),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/icp",
  useRouter: () => navigation,
  useSearchParams: () => navigation.params,
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));
vi.mock("@/lib/api/icp-reports", () => ({ icpReportsApi: api }));

function session(role: Session["user"]["role"]): Session {
  return {
    id: "s",
    token: "token-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    user: {
      id: "u",
      email: "teszt@example.invalid",
      displayName: "Teszt Kolléga",
      role,
      customerId: null,
      supplierId: null,
    },
  };
}

/** Invented data only. */
const list: IcpReportListResponse = {
  items: [
    {
      documentId: "d1",
      documentName: "icp-ok.pdf",
      uploadedAt: "2026-12-11T10:00:00.000Z",
      aquariumId: "a1",
      aquariumName: "Korallos teszt",
      customerName: "Minta Vevő",
      reefClubShared: false,
      status: "READ",
      reasonCode: null,
      reportId: "r1",
      laboratoryCode: "FAUNAMARIN",
      reportNumber: "90001",
      sampleNumber: "S-90001",
      sampledAt: "2026-11-02",
      kind: "INORGANIC",
    },
    {
      documentId: "d2",
      documentName: "icp-hibas.pdf",
      uploadedAt: "2026-12-11T10:05:00.000Z",
      aquariumId: "a2",
      aquariumName: "Másik teszt",
      customerName: null,
      reefClubShared: false,
      status: "UNREADABLE",
      reasonCode: "UNKNOWN_LAB",
      reportId: null,
      laboratoryCode: null,
      reportNumber: null,
      sampleNumber: null,
      sampledAt: null,
      kind: null,
    },
  ],
  pagination: { page: 1, pageSize: 25, totalItems: 2, totalPages: 1 },
};

const detail: IcpReportDetail = {
  kind: "INORGANIC",
  organicResults: [],
  screeningHits: [],
  companionReportId: null,
  unmeasuredRows: null,
  letter: null,
  id: "r1",
  aquariumId: "a1",
  aquariumName: "Korallos teszt",
  customerName: "Minta Vevő",
  reefClubShared: false,
  laboratoryCode: "FAUNAMARIN",
  reportNumber: "90001",
  sampleNumber: "S-90001",
  sampledAt: "2026-11-02",
  documentId: "d1",
  documentName: "icp-ok.pdf",
  results: [
    row("Mg", 1100, "BELOW", { minimum: 1200, target: 1350, maximum: 1450 }),
    row("Ca", 420, "WITHIN", { minimum: 400, target: 425, maximum: 440 }),
    row("K", 450, "ABOVE", { minimum: 380, target: 395, maximum: 420 }),
    row("Co", null, null, { maximum: 1.9, unit: "µg/l" }, true),
    row("Na", 1.9, null, {}, false, "RO_WATER"),
  ],
};

type Organic = IcpReportDetail["organicResults"][number];
const substance = (
  name: string,
  groupCode: Organic["groupCode"],
  value: number | null,
  ideal: number | "nd" | null,
  labRating: Organic["labRating"] = "GREEN",
): Organic => ({
  groupCode,
  name,
  value,
  notDetected: value === null,
  unit: "µg/l",
  ideal: typeof ideal === "number" ? ideal : null,
  idealNotDetected: ideal === "nd",
  labRating,
});

/** Invented values only. */
const organic: IcpReportDetail = {
  ...detail,
  kind: "ORGANIC",
  laboratoryCode: "OCEAMO",
  reportNumber: "OMS000001",
  results: [],
  organicResults: [
    substance("Arginine", "AMINO_ACIDS", null, 0.7, "RED"),
    substance("Glutamic acid", "AMINO_ACIDS", 1.8, 0.7, "YELLOW"),
    substance("Diethylphthalate", "PLASTICISERS", 2.5, "nd"),
    substance("Nicotinamide", "VITAMINS", 0.02, null),
    substance("Palytoxin", "MARINE_TOXINS", null, "nd"),
    substance("Domoic acid", "MARINE_TOXINS", null, "nd"),
  ],
  screeningHits: [
    {
      name: "Invented substance",
      category: "Industrial Chemicals",
      signal: 1643108,
    },
  ],
};

function row(
  elementCode: string,
  value: number | null,
  position: IcpReportDetail["results"][number]["position"],
  limits: {
    minimum?: number;
    target?: number;
    maximum?: number;
    unit?: string;
  },
  notDetected = false,
  sampleKind: "TANK" | "RO_WATER" = "TANK",
  labRating: "GREEN" | "YELLOW" | "RED" | null = null,
): IcpReportDetail["results"][number] {
  return {
    sampleKind,
    elementCode,
    value,
    notDetected,
    unit: limits.unit ?? "mg/l",
    minimum: limits.minimum ?? null,
    target: limits.target ?? null,
    maximum: limits.maximum ?? null,
    position,
    labRating,
  };
}

describe("az ICP menü oldalai", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navigation.params = new URLSearchParams();
    auth.session = session("OWNER");
    api.list.mockResolvedValue(list);
    api.detail.mockResolvedValue(detail);
  });

  it("a lista kiírja az akváriumot, a labort, az elemzésszámot, a mintavétel napját és az állapotot, a hibásat az okával", async () => {
    render(<IcpListPage />);
    expect(await screen.findByText("Korallos teszt")).toBeTruthy();
    expect(screen.getByText("Fauna Marin")).toBeTruthy();
    expect(screen.getByText("90001")).toBeTruthy();
    expect(screen.getByText("2026. 11. 02.")).toBeTruthy();
    // the status words are also the filter's options: look in the rows
    const okRow = screen.getByText("90001").closest("tr")!;
    expect(within(okRow).getByText("Kiolvasva")).toBeTruthy();
    const failedRow = screen.getByText("icp-hibas.pdf").closest("tr")!;
    expect(within(failedRow).getByText("Nem olvasható ki")).toBeTruthy();
    expect(within(failedRow).getByText(/Ismeretlen labor/)).toBeTruthy();
  });

  it("a kiolvasott sor a jelentést nyitja, a hibás az akvárium oldalát", async () => {
    render(<IcpListPage />);
    await screen.findByText("Korallos teszt");
    fireEvent.click(screen.getByText("90001"));
    expect(navigation.push).toHaveBeenLastCalledWith("/icp/r1");
    fireEvent.click(screen.getByText("icp-hibas.pdf"));
    expect(navigation.push).toHaveBeenLastCalledWith("/akvariumok/a2");
  });

  it("a keresés és az állapot a kérésbe kerül (search, status), a lap és a méret is", async () => {
    navigation.params = new URLSearchParams("q=9000&status=UNREADABLE");
    render(<IcpListPage />);
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    const query = api.list.mock.calls.at(-1)![1] as URLSearchParams;
    expect(query.get("search")).toBe("9000");
    expect(query.get("status")).toBe("UNREADABLE");
    expect(query.get("page")).toBe("1");
    expect(query.get("pageSize")).toBe("25");
  });

  it("jog nélkül nincs hívás és nincs lista, és a betöltési hiba látszik", async () => {
    auth.session = session("VIEWER");
    api.list.mockRejectedValue(new Error("Szerverhiba"));
    const denied = render(<IcpListPage />);
    // VIEWER has icp.view; the failure shows instead of an empty list
    expect(await screen.findByText("Szerverhiba")).toBeTruthy();
    denied.unmount();
    auth.session = null;
    api.list.mockClear();
    render(<IcpListPage />);
    expect(
      screen.getByText("Nincs hozzáférésed az ICP-jelentésekhez"),
    ).toBeTruthy();
    expect(api.list).not.toHaveBeenCalled();
  });

  it("a jelentés a medence és az ozmózisvíz táblájában mutatja az elemeket a labor határaival és a jelöléssel", async () => {
    render(<IcpDetailPage reportId="r1" />);
    expect(await screen.findByText("ICP-jelentés 90001")).toBeTruthy();
    expect(screen.getByText("1200 – 1450 (cél: 1350)")).toBeTruthy();
    // the band words (Balázs 2026-12-11): Alacsony, Megfelelő, Magas; the old ones are gone
    expect(screen.getByText("Alacsony")).toBeTruthy();
    expect(screen.getByText("Megfelelő")).toBeTruthy();
    expect(screen.getByText("Magas")).toBeTruthy();
    for (const old of ["Alatta", "Benne", "Felette"])
      expect(screen.queryByText(old)).toBeNull();
    // the not-detected row: no value, no verdict
    expect(screen.getByText("n.d.")).toBeTruthy();
    expect(screen.getByText("max. 1,9")).toBeTruthy();
    expect(screen.getByText("Ozmózisvíz")).toBeTruthy();
    expect(
      screen.getByText("2 elem nem megfelelő: 1 magas, 1 alacsony"),
    ).toBeTruthy();
  });

  it("a labor teendő-jelzése mellett a fejléc nem mondja, hogy minden megfelelő", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      results: [
        row("Ca", 420, "WITHIN", { minimum: 400, maximum: 440 }),
        row("Mo", 12, null, { minimum: 10, maximum: 15 }, false, "TANK", "RED"),
      ],
    });
    render(<IcpDetailPage reportId="r1" />);
    expect(
      await screen.findByText("A labor 1 sornál jelez teendőt"),
    ).toBeTruthy();
    expect(
      screen.queryByText("Minden határral rendelkező elem megfelelő"),
    ).toBeNull();
  });

  it("értékelt sor nélkül a fejléc nem állítja, hogy minden megfelelő; a határon belüli sorokkal igen", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      results: [
        row("Co", null, null, { maximum: 1.9, unit: "µg/l" }, true),
        row("Ba", 4, null, {}),
      ],
    });
    const none = render(<IcpDetailPage reportId="r1" />);
    await screen.findByText("Medence");
    expect(screen.queryByText(/megfelelő/i)).toBeNull();
    none.unmount();

    api.detail.mockResolvedValue({
      ...detail,
      results: [row("Ca", 420, "WITHIN", { minimum: 400, maximum: 440 })],
    });
    render(<IcpDetailPage reportId="r1" />);
    expect(
      await screen.findByText("Minden határral rendelkező elem megfelelő"),
    ).toBeTruthy();
  });

  it("a Modern Reef jelentésénél kimondja, hogy az „u.” sorok nincsenek átvéve; más labornál nem", async () => {
    api.detail.mockResolvedValue({ ...detail, laboratoryCode: "MODERNREEF" });
    const reef = render(<IcpDetailPage reportId="r1" />);
    expect(await screen.findByText(/sorai nincsenek átvéve/)).toBeTruthy();
    reef.unmount();

    api.detail.mockResolvedValue(detail);
    render(<IcpDetailPage reportId="r1" />);
    await screen.findByText("Medence");
    expect(screen.queryByText(/sorai nincsenek átvéve/)).toBeNull();
  });

  it("az eltérő sorok felül, a többi a saját sorrendjében; az elem mellett a magyar neve", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      results: [
        row("Ca", 420, "WITHIN", { minimum: 400, maximum: 440 }),
        row("Mg", 1100, "BELOW", { minimum: 1200 }),
        row("Ba", 4, null, {}),
        row("K", 450, "ABOVE", { maximum: 420 }),
        row("XX", 1, null, {}),
      ],
    });
    render(<IcpDetailPage reportId="r1" />);
    const table = await screen.findByLabelText("Medence elemei");
    const names = within(table)
      .getAllByText(/^(Ca|Mg|Ba|K|XX)(,|$)/)
      .map((node) => node.textContent);
    expect([...new Set(names)]).toEqual([
      "Mg, magnézium",
      "K, kálium",
      "Ca, kalcium",
      "Ba, bárium",
      "XX",
    ]);
  });

  it("a 0 célértékű szennyező mért értéke semleges: az eltérők után, a többi előtt, és nem számít eltérésnek", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      results: [
        row("Ca", 420, "WITHIN", { minimum: 400, maximum: 440 }),
        row("Sn", 3.12, "DETECTED", { target: 0 }),
        row("Mg", 1100, "BELOW", { minimum: 1200 }),
      ],
    });
    render(<IcpDetailPage reportId="r1" />);
    const table = await screen.findByLabelText("Medence elemei");
    const names = within(table)
      .getAllByText(/^(Ca|Mg|Sn),/)
      .map((node) => node.textContent);
    expect([...new Set(names)]).toEqual([
      "Mg, magnézium",
      "Sn, ón",
      "Ca, kalcium",
    ]);
    expect(screen.getAllByText("Kimutatható").length).toBeGreaterThan(0);
    expect(screen.getByText("1 elem nem megfelelő: 1 alacsony")).toBeTruthy();
  });

  it("ha csak kimutatható szennyező kapott jelet, nem mondja, hogy minden megfelelő", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      results: [row("Sn", 3.12, "DETECTED", { target: 0 })],
    });
    render(<IcpDetailPage reportId="r1" />);
    await screen.findByLabelText("Medence elemei");
    expect(
      screen.queryByText("Minden határral rendelkező elem megfelelő"),
    ).toBeNull();
  });

  it("a labor sárga és piros sora a határon kívüliek után, a többi elé kerül: a határ nélküli piros sor sem süllyed le", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      results: [
        row("Ca", 420, "WITHIN", { minimum: 400 }, false, "TANK", "GREEN"),
        row("Zn", null, null, { target: 1 }, true, "TANK", "RED"),
        row("Sn", 3.12, "DETECTED", { target: 0 }),
        row("Mg", 1100, "BELOW", { minimum: 1200 }),
      ],
    });
    render(<IcpDetailPage reportId="r1" />);
    const table = await screen.findByLabelText("Medence elemei");
    const names = within(table)
      .getAllByText(/^(Ca|Zn|Sn|Mg),/)
      .map((node) => node.textContent);
    expect([...new Set(names)]).toEqual([
      "Mg, magnézium",
      "Zn, cink",
      "Sn, ón",
      "Ca, kalcium",
    ]);
  });

  it("a labor jelzése külön oszlop, a határoktól függetlenül; jelzés nélküli jelentésnél nincs oszlop", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      results: [
        // outside the laboratory's own range, and marked fine by the laboratory: both are shown
        row("Li", 168, "ABOVE", { maximum: 150 }, false, "TANK", "GREEN"),
        row("Zn", null, null, { target: 1 }, true, "TANK", "RED"),
      ],
    });
    const marked = render(<IcpDetailPage reportId="r1" />);
    expect(
      (await screen.findAllByText("Labor jelzése")).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Rendben").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Sürgős teendő").length).toBeGreaterThan(0);
    expect(screen.getByText("A labor 1 sornál jelez teendőt")).toBeTruthy();
    marked.unmount();

    api.detail.mockResolvedValue(detail);
    render(<IcpDetailPage reportId="r1" />);
    await screen.findByLabelText("Medence elemei");
    expect(screen.queryByText("Labor jelzése")).toBeNull();
  });

  it("az icp.view önmagában kevés: az aquariums.view nélkül sem a lista, sem a jelentés nem tölt be", async () => {
    auth.session = {
      ...session("OWNER"),
      user: {
        ...session("OWNER").user,
        permissions: ["icp.view"],
      },
    };
    const denied = render(<IcpListPage />);
    expect(
      screen.getByText("Nincs hozzáférésed az ICP-jelentésekhez"),
    ).toBeTruthy();
    denied.unmount();
    render(<IcpDetailPage reportId="r1" />);
    expect(
      screen.getByText("Nincs hozzáférésed az ICP-jelentésekhez"),
    ).toBeTruthy();
    expect(api.list).not.toHaveBeenCalled();
    expect(api.detail).not.toHaveBeenCalled();
  });

  it("a hiányzó jelentés hibája látszik, nem üres oldal", async () => {
    api.detail.mockRejectedValue(new Error("Az ICP-jelentés nem található."));
    render(<IcpDetailPage reportId="nincs" />);
    expect(
      await screen.findByText("Az ICP-jelentés nem található."),
    ).toBeTruthy();
  });

  it("a szerves lelet: a labor jelzései, a nem kívánt kimutatott, a többi, a nem kimutatható csoportonként, a szűrés; a sárga sorok csukva", async () => {
    api.detail.mockResolvedValue(organic);
    render(<IcpDetailPage reportId="r1" />);
    expect(
      await screen.findByText("Szerves vízanalízis OMS000001"),
    ).toBeTruthy();
    expect(screen.getByText("1 sürgős teendő")).toBeTruthy();
    expect(screen.getByText("1 teendő")).toBeTruthy();
    // nothing on an organic page says that everything is fine, and there is no element table
    expect(screen.queryByText(/megfelelő/i)).toBeNull();
    expect(screen.queryByLabelText("Medence elemei")).toBeNull();

    const red = screen.getByLabelText("Sürgős teendők");
    expect(within(red).getAllByText("arginin").length).toBeGreaterThan(0);
    expect(within(red).getAllByText("nem kimutatható").length).toBeGreaterThan(
      0,
    );
    expect(within(red).getAllByText("az ideálisnál kevesebb,")[0]).toBeTruthy();
    const yellow = screen.getByText("1 teendő, mind aminosav");
    expect(yellow.closest("details")!.open).toBe(false);
    expect(
      within(yellow.closest("details")!).getAllByText("az ideálisnál több,")[0],
    ).toBeTruthy();

    const unwanted = screen.getByLabelText(
      "Kimutatva, bár a labor ideális értéke „nem kimutatható”",
    );
    expect(screen.getByText(/nem számítjuk eltérésnek/)).toBeTruthy();
    expect(screen.queryByText(/nem sikerült kiolvasni/)).toBeNull();
    expect(
      within(unwanted).getAllByText("Diethylphthalate").length,
    ).toBeGreaterThan(0);
    expect(within(unwanted).getAllByText("Kimutatható")[0]).toBeTruthy();
    expect(
      within(screen.getByLabelText("További kimutatott értékek")).getAllByText(
        "Nicotinamide",
      )[0],
    ).toBeTruthy();

    const toxins = screen.getByText("Tengeri méreganyagok").closest("details")!;
    expect(toxins.open).toBe(false);
    expect(
      within(toxins).getByText("2 nem kimutatható (2 vizsgált)"),
    ).toBeTruthy();
    // a flagged not-detected substance is shown with the flags, not folded away a second time
    expect(screen.queryByText("Aminosavak")).toBeNull();

    const screening = screen.getByLabelText("Szélesebb szűrés");
    expect(within(screening).getAllByText("Ipari vegyszerek")[0]).toBeTruthy();
    expect(within(screening).getAllByText(/^1\s643\s108$/)[0]).toBeTruthy();
    // nothing unmeasured, nothing said about it
    expect(screen.queryByText(/nem mért meg/)).toBeNull();
    // no tabs without a companion report
    expect(screen.queryByLabelText("A mintavétel jelentései")).toBeNull();
  });

  const letter = (
    extra: Partial<NonNullable<IcpReportDetail["letter"]>> = {},
    staff: Partial<
      NonNullable<NonNullable<IcpReportDetail["letter"]>["staff"]>
    > = {},
  ): NonNullable<IcpReportDetail["letter"]> => ({
    original: "The lab found Invented substance in the water of [név].",
    approvedText: null,
    approvedByName: null,
    approvedAt: null,
    staff: {
      draftText:
        "Összegzés\nKitalált összegzés.\nA labor javaslata\nAktív szén.\nCélzott vizsgálat\nSemmi.",
      aiInput: "What the model was given [név].",
      updatedAt: "2026-12-24T10:00:00.000Z",
      canEdit: true,
      ...staff,
    },
    ...extra,
  });

  it("a levél vázlata: az összegzés és a javaslat nyitva, a többi csukva, és a jóváhagyás a látott változatra szól", async () => {
    api.detail.mockResolvedValue({ ...organic, letter: letter() });
    api.approveLetter.mockResolvedValue(
      letter({
        approvedText: letter().staff!.draftText,
        approvedByName: "Teszt Kolléga",
      }),
    );
    render(<IcpDetailPage reportId="r1" />);
    expect(
      await screen.findByText("Vázlat: AI írta, jóváhagyásra vár"),
    ).toBeTruthy();
    expect(screen.getByText("Aktív szén.").closest("details")).toBeNull();
    expect(screen.getByText("Semmi.").closest("details")!.open).toBe(false);
    // what the model was given stands beside the English letter for the approver
    expect(
      screen.getByText("What the model was given [név].").closest("details"),
    ).toBeTruthy();
    const screening = screen.getByLabelText("Szélesebb szűrés");
    expect(within(screening).getAllByText("kiemeli")[0]).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Jóváhagyom" }));
    expect(await screen.findByText("Jóváhagyva · Teszt Kolléga")).toBeTruthy();
    expect(api.approveLetter).toHaveBeenCalledWith("token-1", "r1", {
      expectedUpdatedAt: "2026-12-24T10:00:00.000Z",
    });
    expect(screen.queryByRole("button", { name: "Jóváhagyom" })).toBeNull();
  });

  it("a levél szerkesztése a mentett szöveget küldi, a látott változattal", async () => {
    api.detail.mockResolvedValue({ ...organic, letter: letter() });
    api.saveLetter.mockResolvedValue(
      letter({}, { draftText: "Összegzés\nÁtírva." }),
    );
    render(<IcpDetailPage reportId="r1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Szerkesztés" }));
    fireEvent.change(screen.getByLabelText("Az összefoglaló szövege"), {
      target: { value: "Összegzés\nÁtírva." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    expect(await screen.findByText("Átírva.")).toBeTruthy();
    expect(api.saveLetter).toHaveBeenCalledWith("token-1", "r1", {
      text: "Összegzés\nÁtírva.",
      expectedUpdatedAt: "2026-12-24T10:00:00.000Z",
    });
  });

  it("vázlat nélkül a gomb kéri; belsőn kívül nincs gomb, vázlat és AI-bemenet, csak a jóváhagyott és az eredeti", async () => {
    api.detail.mockResolvedValue({
      ...organic,
      letter: letter({}, { draftText: null, aiInput: null }),
    });
    api.requestLetter.mockResolvedValue(letter());
    const view = render(<IcpDetailPage reportId="r1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Magyar vázlat kérése" }),
    );
    expect(await screen.findByText("Kitalált összegzés.")).toBeTruthy();
    expect(api.requestLetter).toHaveBeenCalledWith("token-1", "r1");
    view.unmount();

    api.detail.mockResolvedValue({
      ...organic,
      letter: { ...letter(), staff: null },
    });
    render(<IcpDetailPage reportId="r1" />);
    expect(
      await screen.findByText("Még nincs magyar összefoglaló."),
    ).toBeTruthy();
    expect(screen.queryByText(/Kitalált összegzés/)).toBeNull();
    expect(screen.queryByText("Ezt kapta az AI")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /vázlat|Jóváhagyom/ }),
    ).toBeNull();
    expect(screen.getByText("Eredeti levél (angol)")).toBeTruthy();
  });

  it("levél nélkül nincs kártya és nincs „A levélben” oszlop", async () => {
    api.detail.mockResolvedValue(organic);
    render(<IcpDetailPage reportId="r1" />);
    expect(await screen.findByLabelText("Szélesebb szűrés")).toBeTruthy();
    expect(screen.queryByText("A labor levele, magyarul")).toBeNull();
    expect(screen.queryByText("A levélben")).toBeNull();
  });

  it("a labor nem mért sorait megmondja, a számukkal", async () => {
    api.detail.mockResolvedValue({ ...organic, unmeasuredRows: 3 });
    render(<IcpDetailPage reportId="r1" />);
    expect(await screen.findByText(/A labor 3 sort nem mért meg/)).toBeTruthy();
  });

  it("a kiolvasatlan jelzés nem látszik „nincs jelzés”-nek", async () => {
    api.detail.mockResolvedValue({
      ...organic,
      organicResults: organic.organicResults.map((r) => ({
        ...r,
        labRating: null,
      })),
    });
    render(<IcpDetailPage reportId="r1" />);
    expect(
      await screen.findByText(/jelzéseit nem sikerült kiolvasni/),
    ).toBeTruthy();
    expect(screen.queryByText(/sürgős teendő/)).toBeNull();
    // without the marks the page does not judge in the laboratory's place
    expect(screen.queryByText(/nem számítjuk eltérésnek/i)).toBeNull();
    expect(screen.getByText(/nem mindegyiknél ismert/)).toBeTruthy();
  });

  it("ha akár egy sornak nincs jelzése, a lap megmondja, hánynak, és megnevezi", async () => {
    const without = new Set(["Arginine", "Diethylphthalate"]);
    api.detail.mockResolvedValue({
      ...organic,
      organicResults: organic.organicResults.map((r) =>
        without.has(r.name) ? { ...r, labRating: null } : r,
      ),
    });
    render(<IcpDetailPage reportId="r1" />);
    const note = await screen.findByText(
      /2 sornál nem sikerült kiolvasni a labor jelzését/,
    );
    expect(note.textContent).toContain("Arginine, Diethylphthalate");
    expect(screen.getByText("2 sor jelzése nem olvasható")).toBeTruthy();
    expect(screen.queryByText(/nem számítjuk eltérésnek/i)).toBeNull();
  });

  it("ha ugyanarról a mintavételről mindkét jelentés megvan, két fül visz egyikről a másikra, mindkét lapon", async () => {
    api.detail.mockResolvedValue({ ...organic, companionReportId: "r2" });
    const first = render(<IcpDetailPage reportId="r1" />);
    let tabs = within(
      await screen.findByLabelText("A mintavétel jelentései"),
    ).getAllByRole("link");
    expect(tabs.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Szervetlen ICP", "/icp/r2"],
      ["Szerves", "/icp/r1"],
    ]);
    expect(tabs[1]!.getAttribute("aria-current")).toBe("page");
    first.unmount();

    api.detail.mockResolvedValue({ ...detail, companionReportId: "r2" });
    render(<IcpDetailPage reportId="r1" />);
    tabs = within(
      await screen.findByLabelText("A mintavétel jelentései"),
    ).getAllByRole("link");
    expect(tabs.map((a) => a.getAttribute("href"))).toEqual([
      "/icp/r1",
      "/icp/r2",
    ]);
  });

  it("a lista Típus oszlopa a jelentés fajtáját írja", async () => {
    render(<IcpListPage />);
    const okRow = (await screen.findByText("90001")).closest("tr")!;
    expect(within(okRow).getByText("Szervetlen")).toBeTruthy();
  });
});
