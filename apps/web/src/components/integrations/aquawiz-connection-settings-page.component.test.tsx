import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  AquaWizConnectionView,
  AquaWizSyncStatusView,
  AquariumListResponse,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { AquaWizConnectionSettingsPage } from "./aquawiz-connection-settings-page";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  clearPassword: vi.fn(),
  syncStatus: vi.fn(),
}));
const aquariums = vi.hoisted(() => ({ list: vi.fn() }));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session, isLoading: false }),
}));
vi.mock("@/lib/api/aquawiz-connection", () => ({ aquawizConnectionApi: api }));
vi.mock("@/lib/api/aquariums", () => ({ aquariumsApi: aquariums }));

const session = (role: "OWNER" | "VIEWER"): Session => ({
  id: `session-${role}`,
  token: `token-${role}`,
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: role,
    email: `${role.toLowerCase()}@acropora.local`,
    displayName: role,
    role,
    customerId: null,
    supplierId: null,
  },
});

const PASSWORD = "regi-jelszo-ami-nem-lathato";

const configured: AquaWizConnectionView = {
  username: "owner@example.invalid",
  serialNumber: "KH0001-AB",
  aquariumId: "aq-home",
  passwordSet: true,
  modifiedAt: "2026-12-11T20:00:00.000Z",
};

const empty: AquaWizConnectionView = {
  username: null,
  serialNumber: null,
  aquariumId: null,
  passwordSet: false,
  modifiedAt: null,
};

const syncOff: AquaWizSyncStatusView = {
  enabled: false,
  intervalMinutes: 60,
  description: "AquaWiz sync disabled (AQUAWIZ_SYNC_ENABLED is not set)",
  startedAt: "2026-12-11T19:00:00.000Z",
  lastRun: null,
  lastSuccessAt: null,
  implausibleReadings: 0,
};

function aquariumList(): AquariumListResponse {
  const base = {
    ownershipType: "OWN" as const,
    waterBodyType: "AQUARIUM" as const,
    equipmentCount: 0,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  return {
    items: [
      { ...base, id: "aq-home", aquariumNumber: "AQ-1", name: "Otthoni" },
      { ...base, id: "aq-shop", aquariumNumber: "AQ-2", name: "Bolti" },
      {
        ...base,
        id: "aq-reefclub",
        aquariumNumber: "AQ-3",
        name: "Vevő ReefClub tartálya",
        reefClubSharedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    pagination: { page: 1, pageSize: 200, totalItems: 3, totalPages: 1 },
  } as unknown as AquariumListResponse;
}

describe("AquaWizConnectionSettingsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.session = session("OWNER");
    api.get.mockResolvedValue(configured);
    api.syncStatus.mockResolvedValue(syncOff);
    aquariums.list.mockResolvedValue(aquariumList());
  });

  it("shows the account state: user name, serial number, aquarium by name, and that the password is set without showing it", async () => {
    render(<AquaWizConnectionSettingsPage />);

    expect(await screen.findByText("Teljesen beállítva")).toBeInTheDocument();
    expect(
      screen.getByText("Beállítva (nem olvasható vissza)"),
    ).toBeInTheDocument();
    expect(screen.getAllByText("owner@example.invalid").length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByText("KH0001-AB").length).toBeGreaterThan(0);
    // the aquarium is named in the state block (and is one option of the select)
    expect((await screen.findAllByText("AQ-1 Otthoni")).length).toBeGreaterThan(
      0,
    );
    // the password field is write-only: empty on load
    expect(screen.getByLabelText("AquaWiz jelszó")).toHaveValue("");
    expect(api.get).toHaveBeenCalledWith("token-OWNER", expect.anything());
  });

  it("offers the internal aquariums only: a ReefClub aquarium shared with the shop is not in the list", async () => {
    render(<AquaWizConnectionSettingsPage />);
    await screen.findByText("Teljesen beállítva");

    const select = await screen.findByLabelText("Akvárium");
    await waitFor(() =>
      expect(within(select).getByText("AQ-2 Bolti")).toBeInTheDocument(),
    );
    expect(within(select).queryByText(/ReefClub/)).not.toBeInTheDocument();
    expect(within(select).getAllByRole("option")).toHaveLength(3);
  });

  it("an unchanged form cannot be saved", async () => {
    render(<AquaWizConnectionSettingsPage />);
    await screen.findByText("Teljesen beállítva");

    expect(screen.getByRole("button", { name: "Mentés" })).toBeDisabled();
  });

  it("sends ONLY what changed: the serial number alone, no password key", async () => {
    api.update.mockResolvedValue({ ...configured, serialNumber: "KH0002-ZZ" });
    render(<AquaWizConnectionSettingsPage />);
    await screen.findByText("Teljesen beállítva");

    fireEvent.change(screen.getByLabelText("A KH-vezérlő sorszáma"), {
      target: { value: " KH0002-ZZ " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await screen.findByText("Az AquaWiz beállítások elmentve.");
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(api.update).toHaveBeenCalledWith("token-OWNER", {
      serialNumber: "KH0002-ZZ",
    });
  });

  it("a typed password is sent, and after the save it is gone from the page: the field is empty and no input holds it", async () => {
    api.update.mockResolvedValue(configured);
    const { container } = render(<AquaWizConnectionSettingsPage />);
    await screen.findByText("Teljesen beállítva");

    fireEvent.change(screen.getByLabelText("AquaWiz jelszó"), {
      target: { value: PASSWORD },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await screen.findByText("Az AquaWiz beállítások elmentve.");
    expect(api.update).toHaveBeenCalledWith("token-OWNER", {
      password: PASSWORD,
    });
    expect(screen.getByLabelText("AquaWiz jelszó")).toHaveValue("");
    expect(screen.queryByDisplayValue(PASSWORD)).not.toBeInTheDocument();
    expect(container.textContent).not.toContain(PASSWORD);
  });

  it("clears the mapping with null when 'Nincs kiválasztva' is chosen", async () => {
    api.update.mockResolvedValue({ ...configured, aquariumId: null });
    render(<AquaWizConnectionSettingsPage />);
    await screen.findByText("Teljesen beállítva");
    const select = await screen.findByLabelText("Akvárium");
    await waitFor(() =>
      expect(within(select).getByText("AQ-2 Bolti")).toBeInTheDocument(),
    );

    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith("token-OWNER", {
        aquariumId: null,
      }),
    );
  });

  it("an empty account shows 'not fully set' and the password delete button is off", async () => {
    api.get.mockResolvedValue(empty);
    render(<AquaWizConnectionSettingsPage />);

    expect(
      await screen.findByText("Nincs teljesen beállítva"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Jelszó törlése" }),
    ).toBeDisabled();
  });

  it("deleting the password asks first, and only the confirmation sends it", async () => {
    api.clearPassword.mockResolvedValue({ ...configured, passwordSet: false });
    render(<AquaWizConnectionSettingsPage />);
    await screen.findByText("Teljesen beállítva");

    fireEvent.click(screen.getByRole("button", { name: "Jelszó törlése" }));
    expect(api.clearPassword).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Törlöd a tárolt AquaWiz jelszót?"),
    ).toBeInTheDocument();

    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Jelszó törlése" }),
    );

    await waitFor(() =>
      expect(api.clearPassword).toHaveBeenCalledWith("token-OWNER"),
    );
    expect(
      await screen.findByText("A tárolt AquaWiz jelszó törölve."),
    ).toBeInTheDocument();
  });

  it("shows an API error code as a Hungarian sentence", async () => {
    api.update.mockRejectedValue(
      new ApiError("AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND", 422),
    );
    render(<AquaWizConnectionSettingsPage />);
    await screen.findByText("Teljesen beállítva");

    fireEvent.change(screen.getByLabelText("AquaWiz felhasználónév"), {
      target: { value: "masik@example.invalid" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    expect(
      await screen.findByText(
        /ReefClub-akvárium nem lehet|ReefClub-akvárium nem\./,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND"),
    ).not.toBeInTheDocument();
  });

  describe("the hourly sync", () => {
    it("says it is off and that the switch is on the server, and that nothing has run yet", async () => {
      render(<AquaWizConnectionSettingsPage />);

      expect(await screen.findByText("Kikapcsolva")).toBeInTheDocument();
      expect(
        screen.getByText(/AQUAWIZ_SYNC_ENABLED\), nem ezen az oldalon áll/),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "A szerver indulása óta még nem futott le a szinkron.",
        ),
      ).toBeInTheDocument();
    });

    it("shows the last run: the outcome, the controller's time, the problem count, and a failure code as a sentence with the raw code only in the tooltip", async () => {
      api.syncStatus.mockResolvedValue({
        enabled: true,
        intervalMinutes: 60,
        description: "AquaWiz sync enabled (60 min)",
        startedAt: "2026-12-11T10:00:00.000Z",
        lastRun: {
          at: "2026-12-11T20:00:00.000Z",
          outcome: "FAILED",
          code: "LOGIN_FAILED",
          measuredAt: null,
          consecutiveProblems: 3,
        },
        lastSuccessAt: "2026-12-11T16:00:00.000Z",
        implausibleReadings: 7,
      } satisfies AquaWizSyncStatusView);
      render(<AquaWizConnectionSettingsPage />);

      expect(await screen.findByText("Bekapcsolva")).toBeInTheDocument();
      expect(screen.getByText("Sikertelen")).toBeInTheDocument();
      expect(screen.getByText("3")).toBeInTheDocument();
      // the last success is its own field (a failing run does not erase it), and the refused-reading count is shown
      expect(screen.getByText("Utolsó sikeres futás")).toBeInTheDocument();
      expect(
        screen.getByText(
          new Intl.DateTimeFormat("hu-HU", {
            dateStyle: "short",
            timeStyle: "medium",
          }).format(new Date("2026-12-11T16:00:00.000Z")),
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText("Hihetetlen értékű mérések az indulás óta"),
      ).toBeInTheDocument();
      expect(screen.getByText("7")).toBeInTheDocument();
      const sentence = screen.getByText(
        "Az AquaWiz elutasította a belépést (felhasználónév vagy jelszó).",
      );
      expect(sentence.getAttribute("title")).toBe("LOGIN_FAILED");
      expect(screen.queryByText("LOGIN_FAILED")).not.toBeInTheDocument();
    });

    it("a status that cannot be read does not hide the form", async () => {
      api.syncStatus.mockRejectedValue(new ApiError("boom", 500));
      render(<AquaWizConnectionSettingsPage />);

      expect(
        await screen.findByText("A szinkron állapota most nem olvasható."),
      ).toBeInTheDocument();
      expect(
        screen.getByLabelText("AquaWiz felhasználónév"),
      ).toBeInTheDocument();
    });
  });

  it("an aquarium list that cannot be read says so and keeps the form and the current choice", async () => {
    aquariums.list.mockRejectedValue(new ApiError("forbidden", 403));
    render(<AquaWizConnectionSettingsPage />);

    expect(
      await screen.findByText(/Az akvárium-lista nem érhető el/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Akvárium")).toHaveValue("aq-home");
  });

  it("blocks access without settings.manage permission, and loads nothing", async () => {
    auth.session = session("VIEWER");
    render(<AquaWizConnectionSettingsPage />);

    expect(
      await screen.findByText("Nincs hozzáférésed az AquaWiz beállításaihoz"),
    ).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
    expect(api.syncStatus).not.toHaveBeenCalled();
  });
});
