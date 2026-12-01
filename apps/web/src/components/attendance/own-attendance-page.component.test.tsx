import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  attendanceSheet,
  type AttendanceDayEntry,
  type AttendanceSheetResponse,
  type Session,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OwnAttendancePage } from "./own-attendance-page";

const api = vi.hoisted(() => ({
  mySheet: vi.fn(),
  myDays: vi.fn(),
  saveOwnDay: vi.fn(),
  clearOwnDay: vi.fn(),
  saveOwnNote: vi.fn(),
  clearOwnNote: vi.fn(),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));
vi.mock("@/lib/api/attendance", () => ({ attendanceApi: api }));

/*
  WHAT TURNS THIS RED. A partner or machine account offered a sheet; the month not asked for the signed-in user (the client
  sends no user id at all); a past or today's day not offered (t-20261201-jelenleti-sajat-nap); a month printed for
  signature still offered; an admin's mark offered to change (its note is the employee's); a sick day offered ahead; other
  times sent without both times; an own mark removed without a confirmation; a note not sent, or sent when unchanged.
*/
function sessionAs(role: Session["user"]["role"]): Session {
  return {
    id: "session-1",
    token: "token-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    user: {
      id: "u-1",
      email: "anna@acropora.local",
      displayName: "Kovács Anna",
      nickname: null,
      role,
      customerId: null,
      supplierId: null,
    },
  };
}

const schedule = {
  validFrom: "2026-10-01",
  days: [1, 2, 3, 4, 5].map((weekday) => ({
    weekday,
    start: "07:00",
    end: "16:00",
  })),
  updatedAt: "2026-10-01T08:00:00.000Z",
};
const entry = (
  date: string,
  kind: AttendanceDayEntry["kind"],
  start: string | null = null,
  end: string | null = null,
): AttendanceDayEntry => ({
  date,
  kind,
  start,
  end,
  updatedAt: "2026-11-13T09:00:00.000Z",
});
const sheetFor = (
  month: string,
  signedCopy: AttendanceSheetResponse["signedCopy"] = null,
): AttendanceSheetResponse => ({
  userId: "u-1",
  ...attendanceSheet({
    now: new Date("2026-11-13T09:00:00.000Z"),
    month,
    schedules: [schedule],
    entries: [
      {
        ...entry("2026-11-10", "WORKED", "07:00", "18:00"),
        setByEmployee: true,
      },
      { ...entry("2026-11-19", "LEAVE"), setByEmployee: true },
      {
        ...entry("2026-11-20", "WORKED", "06:00", "14:00"),
        setByEmployee: true,
      },
      // an admin's booked leave: its mark stays the admin's (barracuda on #2516), its note is the employee's
      { ...entry("2026-11-24", "LEAVE"), setByEmployee: false },
    ],
    notes: [
      { date: "2026-11-11", note: "Biodom ügyelet", setByEmployee: true },
      { date: "2026-11-12", note: "ellenőrizve", setByEmployee: false },
    ],
  }),
  signedCopy,
});

describe("OwnAttendancePage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 13 November 2026, 10:00 in Budapest
    vi.setSystemTime(new Date("2026-11-13T09:00:00.000Z"));
    auth.session = sessionAs("SALES");
    api.mySheet
      .mockReset()
      .mockImplementation(async (_t: string, month: string) => sheetFor(month));
    api.myDays.mockReset().mockResolvedValue({
      userId: "u-1",
      from: "2026-11-20",
      to: "2026-11-20",
      items: [
        {
          ...entry("2026-11-20", "WORKED", "06:00", "14:00"),
          setByEmployee: true,
        },
      ],
    });
    api.saveOwnDay.mockReset().mockResolvedValue({});
    api.clearOwnDay.mockReset().mockResolvedValue(undefined);
    api.saveOwnNote.mockReset().mockResolvedValue({});
    api.clearOwnNote.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.useRealTimers());

  it("shows the own month, and offers every day of it, back to the past and ahead", async () => {
    render(<OwnAttendancePage />);
    await screen.findByRole("table", { name: "Jelenléti ív" });
    expect(api.mySheet).toHaveBeenCalledWith(
      "token-1",
      "2026-11",
      expect.anything(),
    );
    for (const day of ["02", "12", "13", "14", "24", "30"])
      expect(
        screen.getByLabelText(`2026. 11. ${day}. módosítása`),
        day,
      ).toBeTruthy();
  });

  it("offers nothing in a month printed for signature, and says why", async () => {
    api.mySheet.mockImplementation(async (_t: string, month: string) =>
      sheetFor(month, {
        id: "copy-1",
        printedAt: "2026-11-30T15:00:00.000Z",
        differs: false,
      }),
    );
    render(<OwnAttendancePage />);
    expect(
      await screen.findByText("Ez a hónap már aláírásra került"),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/módosítása$/)).toBeNull();
  });

  it("writes other times on a past day, with both times", async () => {
    render(<OwnAttendancePage />);
    fireEvent.click(await screen.findByLabelText("2026. 11. 03. módosítása"));
    // a past day: every mark, a sick day too
    expect(screen.getByLabelText("Betegség (B)")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Eltérő munkaidő"));
    fireEvent.change(screen.getByLabelText("Érkezés"), {
      target: { value: "08:00" },
    });
    fireEvent.click(screen.getByText("Mentés"));
    expect(await screen.findByText(/távozás nem érvényes/)).toBeTruthy();
    expect(api.saveOwnDay).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Távozás"), {
      target: { value: "17:30" },
    });
    fireEvent.click(screen.getByText("Mentés"));
    await waitFor(() =>
      expect(api.saveOwnDay).toHaveBeenCalledWith("token-1", "2026-11-03", {
        kind: "WORKED",
        start: "08:00",
        end: "17:30",
      }),
    );
    expect(api.saveOwnNote).not.toHaveBeenCalled();
    expect(api.clearOwnNote).not.toHaveBeenCalled();
  });

  it("offers no sick day ahead, and reads a planned day's stored times", async () => {
    render(<OwnAttendancePage />);
    fireEvent.click(await screen.findByLabelText("2026. 11. 20. módosítása"));
    expect(screen.queryByLabelText("Betegség (B)")).toBeNull();
    await waitFor(() =>
      expect((screen.getByLabelText("Távozás") as HTMLInputElement).value).toBe(
        "14:00",
      ),
    );
    expect(api.myDays).toHaveBeenCalledWith(
      "token-1",
      "2026-11-20",
      "2026-11-20",
      expect.anything(),
    );
  });

  it("keeps an admin's mark, and still takes the employee's note on that day", async () => {
    render(<OwnAttendancePage />);
    fireEvent.click(await screen.findByLabelText("2026. 11. 24. módosítása"));
    expect(screen.queryByLabelText("Szabadnap")).toBeNull();
    expect(screen.getByText(/adminisztrátor jelölte/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Megjegyzés"), {
      target: { value: " Biodom ügyelet " },
    });
    fireEvent.click(screen.getByText("Mentés"));
    await waitFor(() =>
      expect(api.saveOwnNote).toHaveBeenCalledWith(
        "token-1",
        "2026-11-24",
        "Biodom ügyelet",
      ),
    );
    expect(api.saveOwnDay).not.toHaveBeenCalled();
    expect(api.clearOwnDay).not.toHaveBeenCalled();
  });

  it("shows a day's note in the sheet, and removes it when emptied", async () => {
    render(<OwnAttendancePage />);
    const table = await screen.findByRole("table", { name: "Jelenléti ív" });
    const row = within(table)
      .getByText(/2026\. 11\. 11\./)
      .closest("tr")!;
    expect(within(row).getByText("Biodom ügyelet")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("2026. 11. 11. módosítása"));
    fireEvent.change(screen.getByLabelText("Megjegyzés"), {
      target: { value: "  " },
    });
    fireEvent.click(screen.getByText("Mentés"));
    await waitFor(() =>
      expect(api.clearOwnNote).toHaveBeenCalledWith("token-1", "2026-11-11"),
    );
    expect(api.saveOwnDay).not.toHaveBeenCalled();
  });

  it("shows an admin's note and does not offer to change it (barracuda on #3097)", async () => {
    render(<OwnAttendancePage />);
    fireEvent.click(await screen.findByLabelText("2026. 11. 12. módosítása"));
    expect(screen.queryByLabelText("Megjegyzés")).toBeNull();
    expect(screen.getByText(/ellenőrizve\. Ezt a megjegyzést/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Szabadnap"));
    fireEvent.click(screen.getByText("Mentés"));
    await waitFor(() =>
      expect(api.saveOwnDay).toHaveBeenCalledWith("token-1", "2026-11-12", {
        kind: "DAY_OFF",
      }),
    );
    expect(api.saveOwnNote).not.toHaveBeenCalled();
    expect(api.clearOwnNote).not.toHaveBeenCalled();
  });

  it("asks before taking an own day back to the schedule", async () => {
    render(<OwnAttendancePage />);
    fireEvent.click(await screen.findByLabelText("2026. 11. 10. módosítása"));
    fireEvent.click(screen.getByLabelText("Munkarend szerint"));
    fireEvent.click(screen.getByText("Mentés"));
    expect(
      await screen.findByText("Visszaállítod a napot a munkarendre?"),
    ).toBeTruthy();
    expect(api.clearOwnDay).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Visszaállítás"));
    await waitFor(() =>
      expect(api.clearOwnDay).toHaveBeenCalledWith("token-1", "2026-11-10"),
    );
  });

  it("says so to an account without a sheet, and asks nothing", async () => {
    auth.session = sessionAs("PARTNER_SERVICE");
    render(<OwnAttendancePage />);
    expect(
      await screen.findByText("Ehhez a fiókhoz nem tartozik jelenléti ív"),
    ).toBeTruthy();
    expect(api.mySheet).not.toHaveBeenCalled();
  });

  it("keeps the sheet's sideways scroll inside its card on a phone", async () => {
    render(<OwnAttendancePage />);
    const table = await screen.findByRole("table", { name: "Jelenléti ív" });
    // the scroll box is positioned, so the header's sr-only label cannot widen the page (stage, 390 px)
    expect(table.parentElement?.className).toContain("relative");
    expect(table.parentElement?.className).toContain("overflow-x-auto");
  });

  it("shows the employee's own advance leave as planned, and no times on later days", async () => {
    render(<OwnAttendancePage />);
    const table = await screen.findByRole("table", { name: "Jelenléti ív" });
    const planned = within(table)
      .getByText(/2026\. 11\. 19\./)
      .closest("tr")!;
    expect(within(planned).getByText("Tervezett: Szabadság")).toBeTruthy();
    expect(within(planned).queryByText("SZ")).toBeNull();
    const monday = within(table)
      .getByText(/2026\. 11\. 16\./)
      .closest("tr")!;
    expect(within(monday).queryByText("07:00")).toBeNull();
  });
});
