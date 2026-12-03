import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  ATTENDANCE_MANAGE,
  attendanceDayProblem,
  budapestToday,
  attendanceNoteProblem,
  canManageAttendance,
  DAY_CHOICES,
  dayChoiceOf,
  isRestingRow,
  needsStoredTimes,
  normalizeClock,
  dayLabel,
  formatHours,
  hasAttendanceSheet,
  monthLabel,
  NOTE_MAX_LENGTH,
  ownDayChoices,
  ownMarkLocked,
  ownNoteLocked,
  rowHours,
  rowNote,
  rowTimes,
  shiftMonth,
  type AttendanceSheetRow,
} from "./presentation";

/*
  WHAT TURNS THIS RED. "Today" taken from the device's zone instead of Budapest's (after 23:00 UTC in winter the day is
  already the next one); a month step that breaks over the year's end; a mark not in place of the times; a sick day offered
  ahead on the own sheet, or an admin's mark offered to change (t-20261201-jelenleti-sajat-nap); a day's own note not shown
  after the kind, or a note the server would refuse let through; the copied list of roles
  without a sheet drifting from the server's machine and partner roles.
*/
const row = (patch: Partial<AttendanceSheetRow>): AttendanceSheetRow => ({
  date: "2026-11-16",
  weekday: 1,
  kind: "WORK",
  start: "07:00",
  end: "16:00",
  minutes: 540,
  mark: null,
  source: "SCHEDULE",
  holiday: null,
  future: false,
  ...patch,
});

describe("the phone's attendance sheet", () => {
  it("takes today as the Budapest day", () => {
    assert.equal(
      budapestToday(new Date("2026-11-12T23:30:00.000Z")),
      "2026-11-13",
    );
    assert.equal(
      budapestToday(new Date("2026-11-12T22:30:00.000Z")),
      "2026-11-12",
    );
  });

  it("steps months over the year's end, and names them in Hungarian", () => {
    assert.equal(shiftMonth("2026-12", 1), "2027-01");
    assert.equal(shiftMonth("2026-01", -1), "2025-12");
    assert.equal(shiftMonth("2026-11", 0), "2026-11");
    assert.equal(monthLabel("2026-11"), "2026. november");
  });

  it("shows times, marks and hours as on the paper sheet", () => {
    assert.equal(dayLabel(row({})), "11. 16. H");
    assert.equal(rowTimes(row({})), "07:00-16:00");
    assert.equal(formatHours(540), "9:00");
    assert.equal(
      rowTimes(
        row({
          kind: "SICK",
          start: null,
          end: null,
          mark: "B",
          source: "ENTRY",
        }),
      ),
      "B",
    );
    assert.equal(
      rowNote(
        row({ kind: "HOLIDAY", holiday: "Karácsony", start: null, end: null }),
      ),
      "Karácsony",
    );
    assert.equal(
      rowNote(row({ kind: "WORK", source: "ENTRY" })),
      "Eltérő munkaidő",
    );
  });

  it("offers every mark on a past day and today, no sick day ahead, and keeps an admin's mark", () => {
    const today = "2026-12-01";
    for (const date of ["2026-11-03", today])
      assert.deepEqual(ownDayChoices(date, today), [
        "SCHEDULE",
        "WORKED",
        "SICK",
        "LEAVE",
        "DAY_OFF",
      ]);
    assert.deepEqual(ownDayChoices("2026-12-02", today), [
      "SCHEDULE",
      "WORKED",
      "LEAVE",
      "DAY_OFF",
    ]);
    const entry = { source: "ENTRY" as const, kind: "LEAVE" as const };
    assert.equal(ownMarkLocked(row({ ...entry, ownEntry: false })), true);
    // an older server sends no author: the admin's, the safe side
    assert.equal(ownMarkLocked(row(entry)), true);
    assert.equal(ownMarkLocked(row({ ...entry, ownEntry: true })), false);
    assert.equal(ownMarkLocked(row({})), false);
    // an admin's note too (barracuda on #3097); an older server sends no author: the admin's, the safe side
    assert.equal(ownNoteLocked(row({ note: "ellenőrizve" })), true);
    assert.equal(
      ownNoteLocked(row({ note: "Biodom ügyelet", ownNote: true })),
      false,
    );
    assert.equal(ownNoteLocked(row({})), false);
  });

  it("shows a day's own note after the kind, and alone on a schedule day", () => {
    assert.equal(
      rowNote(row({ kind: "WORK", source: "ENTRY", note: "Biodom ügyelet" })),
      "Eltérő munkaidő · Biodom ügyelet",
    );
    assert.equal(rowNote(row({ note: "Biodom ügyelet" })), "Biodom ügyelet");
    assert.equal(
      rowNote(
        row({
          future: true,
          start: null,
          end: null,
          kind: "LEAVE",
          source: "ENTRY",
          note: "nyaralás",
        }),
      ),
      "Tervezett: Szabadság · nyaralás",
    );
    assert.equal(rowNote(row({ note: null })), "");
  });

  it("refuses the notes the server refuses, with its sentences", () => {
    assert.equal(attendanceNoteProblem(" Biodom ügyelet "), null);
    assert.equal(attendanceNoteProblem("x".repeat(NOTE_MAX_LENGTH)), null);
    assert.match(attendanceNoteProblem("  ")!, /üres/);
    assert.match(
      attendanceNoteProblem("x".repeat(NOTE_MAX_LENGTH + 1))!,
      /legfeljebb 120/,
    );
    assert.match(attendanceNoteProblem("két\nsor")!, /egy sor/);
  });

  it("copies the server's note limit and sentences", () => {
    const source = readFileSync(
      "../../packages/types/src/attendance.ts",
      "utf8",
    );
    assert.match(source, /ATTENDANCE_NOTE_MAX_LENGTH = 120;/);
    for (const sentence of [
      "A megjegyzés üres.",
      "A megjegyzés egy sor legyen, sortörés nélkül.",
      "Ez a hónap már aláírásra került; módosítani az adminisztrátor tud.",
      "Ezt a megjegyzést az adminisztrátor írta; módosítani ő tud.",
    ])
      assert.ok(source.includes(sentence), sentence);
  });

  it("keeps the roles without a sheet in step with the server's machine and partner roles", () => {
    const source = readFileSync("../../packages/types/src/auth.ts", "utf8");
    const list = (name: string) => {
      const match = new RegExp(
        `export const ${name}[^=]*= \\[([^\\]]*)\\]`,
      ).exec(source);
      assert.ok(match, `${name} not found in packages/types/src/auth.ts`);
      return [...match[1]!.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]!);
    };
    const without = [...list("MACHINE_ROLES"), ...list("PARTNER_ROLES")];
    assert.ok(without.length >= 4);
    for (const role of without)
      assert.equal(hasAttendanceSheet(role), false, role);
    for (const role of [
      "OWNER",
      "ADMIN",
      "MANAGER",
      "SALES",
      "WAREHOUSE",
      "SERVICE",
      "VIEWER",
    ])
      assert.equal(hasAttendanceSheet(role), true, role);
  });

  it("shows the day up to now, and a later day only as the employee's own plan (Balázs, 2026-11-13)", () => {
    const today = row({ end: null, minutes: 0 });
    assert.equal(rowTimes(today), "07:00-");
    assert.equal(rowHours(today), "");
    assert.equal(rowHours(row({})), "9:00");
    const later = row({ future: true, start: null, end: null, minutes: 0 });
    assert.deepEqual(
      [rowTimes(later), rowHours(later), rowNote(later)],
      ["", "", ""],
    );
    const plannedLeave = row({
      future: true,
      kind: "LEAVE",
      source: "ENTRY",
      start: null,
      end: null,
      minutes: 0,
    });
    assert.equal(rowNote(plannedLeave), "Tervezett: Szabadság");
    assert.equal(
      rowNote(
        row({
          future: true,
          kind: "HOLIDAY",
          holiday: "Karácsony",
          source: "CALENDAR",
        }),
      ),
      "",
    );
  });
});

/*
  THE MANAGER'S PART (t-20261130-jelenleti-iv-mobil). What turns this red: the entry shown without the right (or with only
  the role), the right's name drifting from the server's, the editor starting from the wrong choice (a schedule day shown
  as an entry, or the other way), a check that lets through what the server refuses or refuses what it takes, and the copied
  day kinds or sentences drifting from `packages/types/src/attendance.ts`.
*/
describe("keeping anyone's sheet on the phone", () => {
  it("opens only with attendance.manage in the person's own list", () => {
    assert.equal(
      canManageAttendance({ permissions: [ATTENDANCE_MANAGE] }),
      true,
    );
    assert.equal(
      canManageAttendance({ permissions: ["users.manage", "orders.view"] }),
      false,
    );
    // an older server without the list: hidden, the routes are refused anyway
    assert.equal(canManageAttendance({}), false);
    const source = readFileSync("../../packages/types/src/auth.ts", "utf8");
    assert.match(source, /ATTENDANCE_MANAGE: "attendance\.manage"/);
  });

  it("starts the editor from the day's entry, or from the schedule when it has none", () => {
    assert.equal(dayChoiceOf(row({})), "SCHEDULE");
    assert.equal(
      dayChoiceOf(row({ kind: "LEAVE", source: "CALENDAR" })),
      "SCHEDULE",
    );
    assert.equal(dayChoiceOf(row({ source: "ENTRY" })), "WORKED");
    for (const kind of ["SICK", "LEAVE", "DAY_OFF"] as const)
      assert.equal(dayChoiceOf(row({ kind, source: "ENTRY" })), kind);
  });

  it("keeps the day kinds and the checks' sentences in step with the server", () => {
    const source = readFileSync(
      "../../packages/types/src/attendance.ts",
      "utf8",
    );
    const kinds = /export const ATTENDANCE_DAY_KINDS = \[([^\]]*)\]/.exec(
      source,
    );
    assert.ok(kinds, "ATTENDANCE_DAY_KINDS not found");
    const server = [...kinds[1]!.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]);
    assert.deepEqual(
      DAY_CHOICES.map((c) => c.value).filter((v) => v !== "SCHEDULE"),
      server,
    );
    const sentences = [
      attendanceDayProblem({ kind: "WORKED" }),
      attendanceDayProblem({ kind: "WORKED", start: "7", end: "16:00" }),
      attendanceDayProblem({ kind: "WORKED", start: "07:00", end: "25:00" }),
      attendanceDayProblem({ kind: "WORKED", start: "16:00", end: "07:00" }),
      attendanceDayProblem({ kind: "SICK", start: "07:00" }),
    ];
    for (const sentence of sentences) {
      assert.ok(sentence);
      // the fixed part of the sentence (before a quoted value) stands in the server's source
      assert.ok(
        source.includes(sentence.split(": ")[0]!),
        `not the server's sentence: ${sentence}`,
      );
    }
  });

  it("takes what the server takes, and refuses the rest", () => {
    assert.equal(
      attendanceDayProblem({ kind: "WORKED", start: "07:30", end: "16:00" }),
      null,
    );
    for (const kind of ["SICK", "LEAVE", "DAY_OFF"] as const)
      assert.equal(attendanceDayProblem({ kind }), null, kind);
    assert.ok(
      attendanceDayProblem({ kind: "WORKED", start: "09:00", end: "09:00" }),
    );
    assert.ok(attendanceDayProblem({ kind: "WORKED", start: "", end: "" }));
    assert.ok(attendanceDayProblem({ kind: "LEAVE", end: "16:00" }));
  });

  it("writes a typed time the way the server takes it", () => {
    assert.equal(normalizeClock("7:30"), "07:30");
    assert.equal(normalizeClock(" 0730 "), "07:30");
    assert.equal(normalizeClock("16:00"), "16:00");
    assert.equal(normalizeClock("7.30"), "7.30");
  });

  it("names a resting day, and a stored other-times day whose times the sheet does not show", () => {
    assert.equal(isRestingRow(row({ kind: "FREE", source: "SCHEDULE" })), true);
    assert.equal(
      isRestingRow(row({ kind: "HOLIDAY", source: "CALENDAR" })),
      true,
    );
    assert.equal(isRestingRow(row({})), false);
    assert.equal(isRestingRow(row({ kind: "LEAVE", source: "ENTRY" })), false);
    assert.equal(
      needsStoredTimes(
        row({ source: "ENTRY", future: true, start: null, end: null }),
      ),
      true,
    );
    assert.equal(needsStoredTimes(row({ source: "ENTRY", end: null })), true);
    assert.equal(needsStoredTimes(row({ source: "ENTRY" })), false);
    assert.equal(needsStoredTimes(row({ start: null, end: null })), false);
  });
});
