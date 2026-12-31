import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { WebshopMailEvents } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WebshopMailEventsPage } from "./webshop-mail-events-page";

/*
  AZ ÉRTESÍTÉSEK LAPJA (kártya cdb171a9). MI PIROSÍT: a kapcsoló nem a kapcsolt értékkel megy az API-nak; a Szerkeszt gomb nem a
  levél sablonját nyitja (több levélnél minden levélnek külön gomb jár); a kapcsoló forrása (itt beállítva / környezeti kapcsoló /
  nincs beállítva) nem látszik; a környezeti kapcsoló NEVE helyett értéke kerül ki; egy elutasított mentés után a lap a régi
  állapotot mutatja tovább; a beállítások joga nélkül a lap betölt.
*/
const api = vi.hoisted(() => ({ get: vi.fn(), setEnabled: vi.fn() }));
const auth = vi.hoisted(() => ({ role: "OWNER" as "OWNER" | "WAREHOUSE" }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      token: "token",
      user: {
        id: "u",
        email: "u@acropora.local",
        role: auth.role,
        customerId: null,
        supplierId: null,
      },
    },
    isLoading: false,
  }),
}));
vi.mock("@/lib/api/webshop-mail-events", () => ({
  webshopMailEventsApi: api,
}));

const events = (): WebshopMailEvents => ({
  events: [
    {
      id: "order_placed",
      label: "Megrendelés",
      osTemplates: ["WEBSHOP_ORDER_PLACED"],
      enabled: true,
      source: "default",
      envSwitch: null,
    },
    {
      id: "order_status",
      label: "Státusz módosítás",
      osTemplates: ["WEBSHOP_ORDER_CONFIRMED", "WEBSHOP_ORDER_SHIPPED"],
      enabled: false,
      source: "setting",
      envSwitch: null,
    },
    {
      id: "password_reset",
      label: "Új jelszó beállítás",
      osTemplates: ["WEBSHOP_PASSWORD_RESET"],
      enabled: false,
      source: "env",
      envSwitch: "ACROPORA_PASSWORD_RESET_MAIL",
    },
  ],
});

beforeEach(() => {
  auth.role = "OWNER";
  api.get.mockReset().mockResolvedValue(events());
  api.setEnabled.mockReset();
});
afterEach(cleanup);

const switchOf = (label: string) =>
  screen.getByRole("switch", {
    name: `${label}: levél a vevőnek`,
  }) as HTMLInputElement;

describe("WebshopMailEventsPage", () => {
  it("shows a row per event with its switch, where the switch comes from, and the env variable's NAME", async () => {
    render(<WebshopMailEventsPage />);
    await screen.findByText("Megrendelés");
    expect(screen.getAllByTestId("mail-event-row")).toHaveLength(3);
    expect(switchOf("Megrendelés").checked).toBe(true);
    expect(switchOf("Státusz módosítás").checked).toBe(false);
    expect(
      screen.getByText("Nincs beállítva: a levél megy, mint eddig"),
    ).toBeTruthy();
    expect(screen.getByText("Itt beállítva")).toBeTruthy();
    expect(
      screen.getByText(
        "A környezeti kapcsoló dönt, itt még nincs beállítva (ACROPORA_PASSWORD_RESET_MAIL)",
      ),
    ).toBeTruthy();
  });

  it("each Szerkeszt button opens the Levélsablonok editor on its own template (one per letter when an event has several)", async () => {
    render(<WebshopMailEventsPage />);
    await screen.findByText("Megrendelés");
    const hrefOf = (name: string) =>
      screen.getByRole("link", { name }).getAttribute("href");
    expect(hrefOf("Megrendelés: szerkesztés")).toBe(
      "/beallitasok/levelsablonok?csoport=webshop&sablon=WEBSHOP_ORDER_PLACED",
    );
    expect(
      hrefOf("Státusz módosítás: szerkesztés (Rendelés visszaigazolva)"),
    ).toBe(
      "/beallitasok/levelsablonok?csoport=webshop&sablon=WEBSHOP_ORDER_CONFIRMED",
    );
    expect(
      hrefOf("Státusz módosítás: szerkesztés (Csomag átadva a szállítónak)"),
    ).toBe(
      "/beallitasok/levelsablonok?csoport=webshop&sablon=WEBSHOP_ORDER_SHIPPED",
    );
  });

  it("the buttons of an event with several mails say WHICH mail (its name), and a single one says Szerkeszt; the switch and the buttons sit in the same columns as the header (md grid)", async () => {
    render(<WebshopMailEventsPage />);
    await screen.findByText("Megrendelés");
    expect(
      screen.getByRole("link", {
        name: "Státusz módosítás: szerkesztés (Rendelés visszaigazolva)",
      }).textContent,
    ).toBe("Rendelés visszaigazolva");
    expect(
      screen.getByRole("link", { name: "Megrendelés: szerkesztés" })
        .textContent,
    ).toBe("Szerkeszt");
    // a row's grid is the header's: the same class, so a row with many buttons cannot move the switch column
    const header = screen.getByText("Vásárló e-mail")
      .parentElement as HTMLElement;
    for (const row of screen.getAllByTestId("mail-event-row")) {
      expect(row.className).toContain(
        "md:grid-cols-[minmax(0,1fr)_5.5rem_minmax(0,22rem)]",
      );
    }
    expect(header.className).toContain(
      "md:grid-cols-[minmax(0,1fr)_5.5rem_minmax(0,22rem)]",
    );
  });

  it("turning a switch sends the new value for THAT event and shows the state the API answers", async () => {
    api.setEnabled.mockResolvedValue({
      events: events().events.map((event) =>
        event.id === "order_placed"
          ? { ...event, enabled: false, source: "setting" as const }
          : event,
      ),
    });
    render(<WebshopMailEventsPage />);
    await screen.findByText("Megrendelés");
    fireEvent.click(switchOf("Megrendelés"));
    await waitFor(() =>
      expect(api.setEnabled).toHaveBeenCalledWith(
        "token",
        "order_placed",
        false,
      ),
    );
    await screen.findByText("Megrendelés: a levél nem megy a vevőnek.");
    expect(switchOf("Megrendelés").checked).toBe(false);
  });

  it("a refused save shows the error and reads the real state again", async () => {
    api.setEnabled.mockRejectedValue(new Error("A webshop elutasította: x"));
    render(<WebshopMailEventsPage />);
    await screen.findByText("Megrendelés");
    fireEvent.click(switchOf("Új jelszó beállítás"));
    await screen.findByText("A webshop elutasította: x");
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(switchOf("Új jelszó beállítás").checked).toBe(false);
  });

  it("without the settings right nothing is loaded", async () => {
    auth.role = "WAREHOUSE";
    render(<WebshopMailEventsPage />);
    await screen.findByText("Nincs hozzáférésed a webshop értesítéseihez");
    expect(api.get).not.toHaveBeenCalled();
  });
});
