import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotMeasurementHistoryPage } from "./pilot-measurement-history-page";

const aquariums = vi.hoisted(() => ({
  detail: vi.fn(),
  listMeasurements: vi.fn(),
  latestMeasurements: vi.fn(),
  downloadMeasurementReportPdf: vi.fn(),
  downloadMeasurementsXlsx: vi.fn(),
  sendMeasurementEmail: vi.fn(),
}));

vi.mock("next/font/local", () => ({
  default: () => ({
    className: "font",
    style: { fontFamily: "Inter" },
    variable: "--font",
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/akvariumok/aq-1/meresek",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/navigation-history", () => ({
  useReturnTo: () => ({ href: "/akvariumok/aq-1", fromWithinApp: false }),
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      id: "s1",
      token: "token-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "user-1",
        email: "b@acropora.local",
        displayName: "Balázs",
        role: "OWNER",
        customerId: null,
        supplierId: null,
      },
    },
  }),
}));
vi.mock("@/lib/api/aquariums", () => ({ aquariumsApi: aquariums }));

const OCCASION = {
  id: "occ-1",
  measuredAt: "2026-10-08T08:45:00.000Z",
  values: [{ parameterCode: "PH", value: 7.94 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  aquariums.detail.mockResolvedValue({
    id: "aq-1",
    name: "Korall medence",
    waterType: "TENGERI",
    targets: [],
    equipment: [],
    maintainers: [],
  });
  aquariums.listMeasurements.mockResolvedValue({ occasions: [OCCASION] });
  aquariums.latestMeasurements.mockResolvedValue({
    values: [
      { parameterCode: "PH", value: 7.94, measuredAt: OCCASION.measuredAt },
    ],
  });
  aquariums.downloadMeasurementReportPdf.mockResolvedValue(undefined);
});

/**
 * THE SOURCE FILTER (task os-aquawiz-meresnaplo-szuro): All / Manual / AquaWiz, All by default, and an AquaWiz badge on the controller's
 * rows. WHAT TURNS IT RED: a filter that lets the other source's row through, drops its own, or keeps a later page the filter emptied.
 */
it("the log filters by source, All by default, and badges the AquaWiz rows", async () => {
  const day = (n: number) =>
    new Date(Date.now() - n * 86_400_000).toISOString();
  aquariums.listMeasurements.mockResolvedValue({
    occasions: [
      {
        id: "occ-a",
        measuredAt: day(1),
        source: "AQUAWIZ",
        notes: "vezerlo-sor",
        values: [{ parameterCode: "KH", value: 7.4 }],
      },
      {
        id: "occ-m",
        measuredAt: day(2),
        notes: "kezi-sor",
        values: [{ parameterCode: "KH", value: 7.9 }],
      },
    ],
  });
  render(<PilotMeasurementHistoryPage aquariumId="aq-1" />);
  const group = await screen.findByRole("group", { name: "Forrás" });
  const button = (name: string) => within(group).getByRole("button", { name });
  expect(button("Mind").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("vezerlo-sor")).toBeTruthy();
  expect(screen.getByText("kezi-sor")).toBeTruthy();
  const aquawizRow = screen.getByText("vezerlo-sor").closest("tr")!;
  expect(within(aquawizRow).getByText("AquaWiz")).toBeTruthy();
  expect(
    within(screen.getByText("kezi-sor").closest("tr")!).queryByText("AquaWiz"),
  ).toBeNull();

  fireEvent.click(button("Kézi"));
  expect(screen.queryByText("vezerlo-sor")).toBeNull();
  expect(screen.getByText("kezi-sor")).toBeTruthy();

  fireEvent.click(button("AquaWiz"));
  expect(screen.getByText("vezerlo-sor")).toBeTruthy();
  expect(screen.queryByText("kezi-sor")).toBeNull();
  expect(button("AquaWiz").getAttribute("aria-pressed")).toBe("true");
});

/**
 * THE WINDOW AND THE SOURCE GO TO THE SERVER (task os-meresnaplo-lapozas). WHAT TURNS IT RED: a filter change that does not reach the
 * request (source, the 5000 limit, the window's start), a cut list without its notice, or an empty window hiding the filter bar
 * (then the user cannot switch back): the empty page is for an aquarium with no measurement at all.
 */
it("sends the source, the limit and the window to the server, and says when the list was cut", async () => {
  render(<PilotMeasurementHistoryPage aquariumId="aq-1" />);
  const group = await screen.findByRole("group", { name: "Forrás" });
  await waitFor(() => expect(aquariums.listMeasurements).toHaveBeenCalled());
  const first = aquariums.listMeasurements.mock.calls[0]!;
  expect(first[3]).toMatchObject({ limit: 5000 });
  expect(first[3].source).toBeUndefined();
  // the default window is 90 days
  const from = Date.parse(first[3].from);
  expect(Math.round((Date.now() - from) / 86_400_000)).toBe(90);
  expect(
    screen.queryByText("Csak a legutóbbi 5000 alkalom látszik"),
  ).toBeNull();

  aquariums.listMeasurements.mockResolvedValue({
    occasions: [OCCASION],
    nextBefore: "2026-01-01T00:00:00.000Z",
  });
  fireEvent.click(within(group).getByRole("button", { name: "Kézi" }));
  await waitFor(() =>
    expect(aquariums.listMeasurements.mock.calls.at(-1)![3]).toMatchObject({
      source: "manual",
      limit: 5000,
    }),
  );
  expect(
    await screen.findByText("Csak a legutóbbi 5000 alkalom látszik"),
  ).toBeTruthy();
});

it("an empty window keeps the filter bar, the empty page is for no measurement at all", async () => {
  aquariums.listMeasurements.mockResolvedValue({ occasions: [] });
  const { unmount } = render(<PilotMeasurementHistoryPage aquariumId="aq-1" />);
  expect(await screen.findByRole("group", { name: "Forrás" })).toBeTruthy();
  unmount();
  aquariums.latestMeasurements.mockResolvedValue({ values: [] });
  render(<PilotMeasurementHistoryPage aquariumId="aq-1" />);
  await waitFor(() =>
    expect(aquariums.latestMeasurements).toHaveBeenCalledTimes(2),
  );
  await waitFor(() =>
    expect(screen.queryByRole("group", { name: "Forrás" })).toBeNull(),
  );
});

/** Card 77767969: the measurement report PDF of one occasion, from its row. */
describe("PilotMeasurementHistoryPage", () => {
  /**
   * acrobot 33818: Balázs saw a shared ReefClub aquarium as "Ügyfél". The API
   * marks it (`reefClubSharedAt`); the badge has to say so.
   */
  it("a shared ReefClub aquarium is badged as one, a shop customer's stays Ügyfél", async () => {
    aquariums.detail.mockResolvedValueOnce({
      id: "aq-1",
      name: "Otthon",
      ownershipType: "CUSTOMER",
      waterBodyType: "AKVARIUM",
      reefClubSharedAt: "2026-10-20T18:29:05.000Z",
      targets: [],
      equipment: [],
      maintainers: [],
    });
    const { unmount } = render(
      <PilotMeasurementHistoryPage aquariumId="aq-1" />,
    );
    expect(await screen.findByText("ReefClub akvárium")).toBeTruthy();
    expect(screen.queryByText("Ügyfél")).toBeNull();
    unmount();

    aquariums.detail.mockResolvedValueOnce({
      id: "aq-1",
      name: "Bolti",
      ownershipType: "CUSTOMER",
      waterBodyType: "AKVARIUM",
      targets: [],
      equipment: [],
      maintainers: [],
    });
    render(<PilotMeasurementHistoryPage aquariumId="aq-1" />);
    expect(await screen.findByText("Ügyfél")).toBeTruthy();
    expect(screen.queryByText("ReefClub akvárium")).toBeNull();
  });

  // picasso leltár 3.23 (R12): a visszalépés a többi akvárium-oldal "‹" nyila, nem morzsa; a lap neve a cím
  it("steps back to the aquarium with the shared back link, and the title names the page", async () => {
    render(<PilotMeasurementHistoryPage aquariumId="aq-1" />);
    const back = await screen.findByRole("link", { name: /Korall medence/ });
    expect(back.getAttribute("href")).toBe("/akvariumok/aq-1");
    expect(
      screen.getByRole("heading", { name: "Mérési előzmények" }),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Akváriumok" })).toBeNull();
  });

  it("an occasion's row downloads its measurement report PDF", async () => {
    render(<PilotMeasurementHistoryPage aquariumId="aq-1" />);
    fireEvent.click(await screen.findByText("PDF letöltése"));
    await waitFor(() =>
      expect(aquariums.downloadMeasurementReportPdf).toHaveBeenCalledWith(
        "token-1",
        "aq-1",
        "occ-1",
        "meresi-eredmenyek-2026-10-08.pdf",
      ),
    );
  });

  /**
   * t17 (Balázs, 2026-10-13 07:24): hosszú ajánlásnál a „Mérés és ajánlás”
   * fiók alja nem látszott, és nem lehetett görgetni. MI PIROSÍTJA: a fiók
   * tartalma nem görgető, paddingolt burokban áll.
   */
  it("the recommendation drawer's content scrolls inside the drawer", async () => {
    render(<PilotMeasurementHistoryPage aquariumId="aq-1" />);
    fireEvent.click(await screen.findByText("Ajánlás"));
    const cim = await screen.findByText("Javasolt intézkedések");
    const burok = cim.closest("section")?.parentElement;
    expect(burok?.className).toMatch(/\bflex-1\b/);
    expect(burok?.className).toMatch(/\boverflow-y-auto\b/);
    expect(burok?.className).toMatch(/\bpx-6\b/);
  });
});
