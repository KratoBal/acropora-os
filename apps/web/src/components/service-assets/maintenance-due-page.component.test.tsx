import type {
  AssetMaintenanceDueItem,
  Session,
  WorksheetSelectablePartnerListResponse,
} from "@acropora/types";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MaintenanceDuePage } from "./maintenance-due-page";

const api = vi.hoisted(() => ({ maintenanceDue: vi.fn() }));
const sheets = vi.hoisted(() => ({
  selectablePartners: vi.fn(),
  departments: vi.fn(),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));
vi.mock("@/lib/api/assets", () => ({ assetsApi: api }));
vi.mock("@/lib/api/worksheets", () => ({ worksheetsApi: sheets }));

function sessionAs(role: Session["user"]["role"]): Session {
  return {
    id: "session-1",
    token: "token-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    user: {
      id: "user-1",
      email: "sanyi@acropora.local",
      displayName: "Szerelő Sándor",
      nickname: "Sanyi",
      role,
      customerId: null,
      supplierId: null,
    },
  };
}

const partnerList: WorksheetSelectablePartnerListResponse = {
  items: [
    {
      customerId: "vevo-1",
      name: "Fővárosi Állat- És Növénykert",
      partnerCode: "FANK",
    },
  ],
};

const item = (
  over: Partial<AssetMaintenanceDueItem> = {},
): AssetMaintenanceDueItem => ({
  assetId: "asset-1",
  assetNumber: "ESZ-0001",
  assetName: "Külső szűrő",
  kind: "PREVENTIVE",
  intervalMonths: 1,
  lastDoneAt: "2026-10-01T00:00:00.000Z",
  dueAt: "2026-11-01T00:00:00.000Z",
  due: true,
  customerId: "vevo-1",
  customerName: "Fővárosi Állat- És Növénykert",
  departmentId: "unit-1",
  departmentPath: ["Fővárosi", "Nagy fókamedence"],
  openJob: null,
  ...over,
});

beforeEach(() => {
  auth.session = sessionAs("SERVICE");
  api.maintenanceDue.mockReset().mockResolvedValue({
    items: [item()],
    truncated: false,
  });
  sheets.selectablePartners.mockReset().mockResolvedValue(partnerList);
  sheets.departments.mockReset().mockResolvedValue({ items: [] });
});
afterEach(cleanup);

/*
  AZ ESEDÉKES KARBANTARTÁSOK LISTÁJA (kártya c8f4ec0c, 2. PR). MI PIROSÍT: ha a sor nem az eszközt, a fajtát, a partnert és a helyszínt mutatja; ha az indítás
  linkje nem viszi az eszközt és a fajtát; ha a nyitott lap melletti sor másodikat kínál; ha a kezelői jog nélküli kérő gombot kap; ha a szűrők nem mennek a kérésbe.
*/
describe("MaintenanceDuePage", () => {
  it("a sor az eszközt, a fajtát, a partnert, a helyszínt és az esedékességet mutatja, az indítás linkje az eszközt és a fajtát viszi", async () => {
    render(<MaintenanceDuePage />);

    const row = (await screen.findByText("Külső szűrő")).closest(
      "tr",
    ) as HTMLElement;
    expect(within(row).getByText("ESZ-0001")).toBeTruthy();
    expect(within(row).getByText("Megelőző karbantartás")).toBeTruthy();
    expect(within(row).getByText("1 hónaponként")).toBeTruthy();
    expect(within(row).getByText("Fővárosi / Nagy fókamedence")).toBeTruthy();
    expect(within(row).getByText("Esedékes")).toBeTruthy();
    const start = screen.getByRole("link", { name: "Új karbantartás" });
    expect(start.getAttribute("href")).toBe(
      "/szerviz/karbantartas/uj?assetId=asset-1&kind=PREVENTIVE",
    );
  });

  it("a még el nem végzett fajta kimondja, hogy nem volt", async () => {
    api.maintenanceDue.mockResolvedValue({
      items: [item({ kind: "GENERAL", intervalMonths: 12, lastDoneAt: null })],
      truncated: false,
    });
    render(<MaintenanceDuePage />);
    const row = (await screen.findByText("Még nem volt")).closest(
      "tr",
    ) as HTMLElement;
    expect(within(row).getByText("Általános karbantartás")).toBeTruthy();
  });

  it("a nyitott, ugyanilyen fajtájú lap a sorban látszik, és másodikat nem kínál", async () => {
    api.maintenanceDue.mockResolvedValue({
      items: [item({ openJob: { id: "job-7", jobNumber: "KT-2026-007" } })],
      truncated: false,
    });
    render(<MaintenanceDuePage />);
    const open = await screen.findByRole("link", {
      name: "Folyamatban: KT-2026-007",
    });
    expect(open.getAttribute("href")).toBe("/szerviz/karbantartas/job-7");
    expect(screen.queryByRole("link", { name: "Új karbantartás" })).toBeNull();
  });

  it("kezelői jog nélkül nincs indítás gomb", async () => {
    auth.session = sessionAs("VIEWER");
    render(<MaintenanceDuePage />);
    expect(await screen.findByText("Külső szűrő")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Új karbantartás" })).toBeNull();
  });

  it("a fajta és az esedékesség szűrője a kérésbe megy", async () => {
    render(<MaintenanceDuePage />);
    await screen.findByText("Külső szűrő");
    expect(api.maintenanceDue.mock.calls[0]![1].toString()).toBe("");

    fireEvent.change(screen.getByLabelText(/^Fajta/), {
      target: { value: "GENERAL" },
    });
    fireEvent.change(screen.getByLabelText(/^Esedékesség/), {
      target: { value: "30" },
    });
    await waitFor(() => {
      const last = api.maintenanceDue.mock.calls.at(-1)![1] as URLSearchParams;
      expect(last.get("kind")).toBe("GENERAL");
      expect(last.get("withinDays")).toBe("30");
    });
  });

  it("üres találatnál kimondja, a csonkolt listánál figyelmeztet", async () => {
    api.maintenanceDue.mockResolvedValue({ items: [], truncated: true });
    render(<MaintenanceDuePage />);
    expect(
      await screen.findByText("Nincs esedékes karbantartás a szűrés szerint."),
    ).toBeTruthy();
    expect(screen.getByText("A lista csonkolt")).toBeTruthy();
  });

  it("a betöltés hibája kimondja, nem üres listának látszik", async () => {
    api.maintenanceDue.mockRejectedValue(new Error("nem megy"));
    render(<MaintenanceDuePage />);
    expect(
      await screen.findByText("Az esedékes karbantartások nem tölthetők be."),
    ).toBeTruthy();
    expect(
      screen.queryByText("Nincs esedékes karbantartás a szűrés szerint."),
    ).toBeNull();
  });
});
