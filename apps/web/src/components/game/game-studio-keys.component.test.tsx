import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  studioKeys: vi.fn(),
  createStudioKey: vi.fn(),
  revokeStudioKey: vi.fn(),
}));
vi.mock("@/lib/api/game", () => ({ gameApi: api }));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

import { GameStudioKeys } from "./game-studio-keys";

/*
  STÚDIÓ KULCS (2026-12-23). MI PIROSÍT: ha kikapcsolt kapcsolónál is kínálja a készítést, vagy nem írja ki, hogy ki van
  kapcsolva; ha az alapérték nem 7 nap; ha az új kulcs nem látszik, nem másolható, vagy a visszavonása után is ott marad; ha
  a visszavonás megerősítés nélkül indul; ha a visszavont vagy lejárt kulcs érvényesnek látszik.
*/
const RAW = `stk_${"a".repeat(43)}`;
const key = (over: Record<string, unknown> = {}) => ({
  id: "k1",
  name: "Live Studio",
  createdAt: "2026-12-23T10:00:00.000Z",
  expiresAt: "2026-12-30T10:00:00.000Z",
  lastUsedAt: null,
  revokedAt: null,
  ...over,
});
const writeText = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T12:00:00.000Z"));
  api.studioKeys.mockReset().mockResolvedValue({ enabled: true, keys: [] });
  api.createStudioKey.mockReset().mockResolvedValue({
    id: "k1",
    name: "Live Studio",
    expiresAt: "2026-12-30T12:00:00.000Z",
    key: RAW,
  });
  api.revokeStudioKey.mockReset().mockResolvedValue({ revoked: true });
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});
afterEach(() => vi.useRealTimers());

const create = () => screen.queryByRole("button", { name: "Kulcs készítése" });

describe("GameStudioKeys", () => {
  it("says it is off and offers no key while the switch is off", async () => {
    api.studioKeys.mockResolvedValue({ enabled: false, keys: [key()] });
    render(<GameStudioKeys token="t" />);
    await screen.findByText(/ki van kapcsolva/);
    expect(create()).toBeNull();
    // a key made earlier stays revocable
    screen.getByRole("button", { name: "Visszavonás: Live Studio" });
  });

  it("makes a 7 day key by default, shows it and copies it", async () => {
    render(<GameStudioKeys token="t" />);
    await waitFor(() => expect(create()).not.toBeNull());
    fireEvent.click(create()!);
    const box = await screen.findByTestId("game-studio-key-made");
    expect(api.createStudioKey).toHaveBeenCalledWith("t", {
      name: "Live Studio",
      days: 7,
    });
    within(box).getByText(RAW);
    fireEvent.click(within(box).getByRole("button", { name: "Másolás" }));
    await screen.findByText("Vágólapra másolva.");
    expect(writeText).toHaveBeenCalledWith(RAW);
  });

  it("names both fields by their labels", async () => {
    render(<GameStudioKeys token="t" />);
    await waitFor(() => expect(create()).not.toBeNull());
    expect(screen.getByLabelText("Kulcs neve")).toHaveProperty(
      "value",
      "Live Studio",
    );
    expect(screen.getByLabelText(/Érvényes \(nap/)).toHaveProperty(
      "value",
      "7",
    );
  });

  it("refuses a name or a day count the server would refuse", async () => {
    render(<GameStudioKeys token="t" />);
    await waitFor(() => expect(create()).not.toBeNull());
    const days = screen.getByDisplayValue("7");
    for (const value of ["0", "31", "1.5", ""]) {
      fireEvent.change(days, { target: { value } });
      expect(create()).toHaveProperty("disabled", true);
    }
    fireEvent.change(days, { target: { value: "30" } });
    expect(create()).toHaveProperty("disabled", false);
    fireEvent.change(screen.getByDisplayValue("Live Studio"), {
      target: { value: "  " },
    });
    expect(create()).toHaveProperty("disabled", true);
  });

  it("revokes only after the confirmation, and takes the shown key away", async () => {
    api.studioKeys
      .mockReset()
      .mockResolvedValueOnce({ enabled: true, keys: [] })
      .mockResolvedValueOnce({ enabled: true, keys: [key()] })
      .mockResolvedValue({
        enabled: true,
        keys: [key({ revokedAt: "2026-12-23T12:00:00.000Z" })],
      });
    render(<GameStudioKeys token="t" />);
    await waitFor(() => expect(create()).not.toBeNull());
    fireEvent.click(create()!);
    fireEvent.click(
      await screen.findByRole("button", { name: "Visszavonás: Live Studio" }),
    );
    expect(api.revokeStudioKey).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Visszavonás" }),
    );
    await screen.findByText("Visszavonva");
    expect(api.revokeStudioKey).toHaveBeenCalledWith("t", "k1");
    expect(screen.queryByText(RAW)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Visszavonás: Live Studio" }),
    ).toBeNull();
  });

  it("an expired key does not look valid", async () => {
    api.studioKeys.mockResolvedValue({
      enabled: true,
      keys: [key({ expiresAt: "2026-12-23T11:00:00.000Z" })],
    });
    render(<GameStudioKeys token="t" />);
    await screen.findByText("Lejárt");
    expect(screen.queryByText("Érvényes")).toBeNull();
  });
});
