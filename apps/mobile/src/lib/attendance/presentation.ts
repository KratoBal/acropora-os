/**
 * THE EMPLOYEE'S OWN ATTENDANCE SHEET ON THE PHONE (os-jelenleti-iv, S3b): the shapes and the rules the screen needs.
 *
 * COPIES, NOT IMPORTS: the Expo app does not pull the pnpm workspace packages (docs/MOBILE-DEVELOPMENT.md). The field names
 * copy the server's (`packages/types/src/attendance-sheet.ts`), and the own-day rules copy `attendanceOwnDayProblem` and
 * `attendanceNoteProblem` (`packages/types/src/attendance.ts`). The server checks the same rules again, under its lock, so
 * a copy that drifts shows a button the server then refuses with its own sentence; it cannot write past the rule.
 */
export type AttendanceSheetRowKind =
  | "WORK"
  | "SICK"
  | "LEAVE"
  | "DAY_OFF"
  | "HOLIDAY"
  | "SWAPPED_REST"
  | "FREE"
  | "NO_SCHEDULE";

export interface AttendanceSheetRow {
  date: string;
  weekday: number;
  kind: AttendanceSheetRowKind;
  start: string | null;
  end: string | null;
  minutes: number;
  mark: "B" | "SZ" | null;
  source: "ENTRY" | "SCHEDULE" | "CALENDAR" | "NONE";
  holiday: string | null;
  /** A day after today (Budapest): the server sends no time, mark or minutes for it (filled up to today only). */
  future: boolean;
  /** The entry was set by the employee themselves (S3); only such a day is theirs to change. */
  ownEntry?: boolean;
  /** The day's own note ("Biodom ügyelet"; t-20261201-jelenleti-sajat-nap); absent from an older server. */
  note?: string | null;
  /** The note was written by the employee themselves; only such a note is theirs to change (barracuda on #3097). */
  ownNote?: boolean;
}

export interface AttendanceSheet {
  userId: string;
  month: string;
  rows: AttendanceSheetRow[];
  totalMinutes: number;
  sickDays: number;
  leaveDays: number;
  swapsDecree: string | null;
}

/** What a day entry may say; the server's `ATTENDANCE_DAY_KINDS` (`packages/types/src/attendance.ts`). */
export type AttendanceDayKind = "WORKED" | "SICK" | "LEAVE" | "DAY_OFF";

/**
 * The latest copy of the month printed for signature, and whether the month changed since (then a new print and signature
 * are needed; the old copy stays). Null when the month was never printed for signature.
 */
export interface AttendanceSignedCopy {
  id: string;
  printedAt: string;
  differs: boolean;
}

/** The sheet as the manager's route serves it (`AttendanceSheetResponse`). */
export interface AttendanceSheetResponse extends AttendanceSheet {
  signedCopy: AttendanceSignedCopy | null;
}

/** One row of the manager's employee picker (`AttendanceEmployee`). */
export interface AttendanceEmployee {
  id: string;
  displayName: string;
  nickname: string | null;
  role: string;
  isActive: boolean;
}

/** The roles with a sheet: our own human colleagues (not a partner account, not a machine account). */
const NO_SHEET_ROLES = new Set([
  "PARTNER_SERVICE",
  "CONTENT_AGENT",
  "ASSET_IMPORT_AGENT",
  "ASSISTANT",
]);
export const hasAttendanceSheet = (role: string): boolean =>
  !NO_SHEET_ROLES.has(role);

const WEEKDAYS = ["H", "K", "Sze", "Cs", "P", "Szo", "V"] as const;
const MONTHS = [
  "január",
  "február",
  "március",
  "április",
  "május",
  "június",
  "július",
  "augusztus",
  "szeptember",
  "október",
  "november",
  "december",
] as const;

const budapestDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The Budapest calendar day of an instant, "YYYY-MM-DD". */
export const budapestToday = (now: Date): string => budapestDay.format(now);

/** "2026-11" moved by whole months. */
export function shiftMonth(month: string, delta: number): string {
  const index =
    Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** "2026-11" -> "2026. november". */
export const monthLabel = (month: string): string =>
  `${month.slice(0, 4)}. ${MONTHS[Number(month.slice(5, 7)) - 1]}`;

/** "2026-11-02", 1 -> "11. 02. H". */
export const dayLabel = (
  row: Pick<AttendanceSheetRow, "date" | "weekday">,
): string =>
  `${row.date.slice(5, 7)}. ${row.date.slice(8, 10)}. ${WEEKDAYS[row.weekday - 1]}`;

/** 540 -> "9:00". */
export const formatHours = (minutes: number): string =>
  `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/** What the row shows for the time: "07:00-16:00", today's "07:00-" before the departure, the mark, or nothing. */
export const rowTimes = (row: AttendanceSheetRow): string =>
  row.start && row.end
    ? `${row.start}-${row.end}`
    : row.start
      ? `${row.start}-`
      : (row.mark ?? "");

/** The hours of a finished working day; nothing for today before the departure or a later day. */
export const rowHours = (row: AttendanceSheetRow): string =>
  row.kind === "WORK" && row.end ? formatHours(row.minutes) : "";

const PLANNED: Partial<Record<AttendanceSheetRowKind, string>> = {
  LEAVE: "Szabadság",
  DAY_OFF: "Szabadnap",
  SICK: "Betegség",
  WORK: "Eltérő munkaidő",
};

/**
 * The note of a row, as on the web's sheets: the day in words (a later day only its planned mark, these screens are where
 * it is entered), then the day's own note, "Eltérő munkaidő · Biodom ügyelet".
 */
export function rowNote(row: AttendanceSheetRow): string {
  return [kindNote(row), row.note].filter(Boolean).join(" · ");
}

function kindNote(row: AttendanceSheetRow): string {
  if (row.future) {
    const planned = row.source === "ENTRY" ? PLANNED[row.kind] : undefined;
    return planned ? `Tervezett: ${planned}` : "";
  }
  switch (row.kind) {
    case "WORK":
      return row.source === "ENTRY" ? "Eltérő munkaidő" : "";
    case "SICK":
      return "Betegség";
    case "LEAVE":
      return "Szabadság";
    case "DAY_OFF":
      return "Szabadnap";
    case "HOLIDAY":
      return row.holiday ?? "Munkaszüneti nap";
    case "SWAPPED_REST":
      return "Áthelyezett pihenőnap";
    case "FREE":
      return "Pihenőnap";
    case "NO_SCHEDULE":
      return "Nincs érvényes munkarend";
  }
}

/**
 * THE EMPLOYEE'S OWN DAYS (t-20261201-jelenleti-sajat-nap; Balázs 2026-12-01 05:58-06:00 UTC): every day of a month not yet
 * printed for signature is offered, back to the past and ahead. A day an admin marked keeps its mark (`ownMarkLocked`), its
 * note is still the employee's; a sick day is not offered ahead. The server's `attendanceOwnDayProblem` decides again.
 *
 * The admin's entry on the employee's own day: shown, not offered to change (barracuda on #2516). */
export const ownMarkLocked = (row: AttendanceSheetRow): boolean =>
  row.source === "ENTRY" && row.ownEntry !== true;

/** An admin's note on the employee's own day: shown, not offered to change (barracuda on #3097). */
export const ownNoteLocked = (row: AttendanceSheetRow): boolean =>
  !!row.note && row.ownNote !== true;

/** The server's `ATTENDANCE_NOTE_TAKEN`. */
export const NOTE_TAKEN =
  "Ezt a megjegyzést az adminisztrátor írta; módosítani ő tud.";

/** The server's `ATTENDANCE_OWN_MONTH_CLOSED`. */
export const OWN_MONTH_CLOSED =
  "Ez a hónap már aláírásra került; módosítani az adminisztrátor tud.";

/** The marks the employee may choose on a day: no sick day ahead (it is not known yet). */
export const ownDayChoices = (date: string, today: string): DayChoice[] =>
  DAY_CHOICES.map((choice) => choice.value).filter(
    (value) => value !== "SICK" || date <= today,
  );

/** The server's `ATTENDANCE_NOTE_MAX_LENGTH`. */
export const NOTE_MAX_LENGTH = 120;

/** Why a note is refused; null when it is fine. A copy of the server's `attendanceNoteProblem`, with its sentences. */
export function attendanceNoteProblem(note: string): string | null {
  const text = note.trim();
  if (!text) return "A megjegyzés üres.";
  if (text.length > NOTE_MAX_LENGTH)
    return `A megjegyzés legfeljebb ${NOTE_MAX_LENGTH} karakter lehet.`;
  if (/[\u0000-\u001f\u007f]/.test(text))
    return "A megjegyzés egy sor legyen, sortörés nélkül.";
  return null;
}

/**
 * KEEPING ANYONE'S SHEET (t-20261130-jelenleti-iv-mobil): the right the web's Beállítások > Jelenléti ív opens with. Only
 * the person's own list decides; an older server that sends no list hides the entry (the server refuses the routes anyway).
 */
export const ATTENDANCE_MANAGE = "attendance.manage";
export const canManageAttendance = (user: {
  permissions?: readonly string[];
}): boolean => user.permissions?.includes(ATTENDANCE_MANAGE) ?? false;

/** The manager's choice for a day: back to the schedule (the entry goes), or one of the entry kinds. */
export type DayChoice = "SCHEDULE" | AttendanceDayKind;

/** The labels of the web's day editor (`attendance-sheet-page.tsx`), in its order. */
export const DAY_CHOICES: readonly { value: DayChoice; label: string }[] = [
  { value: "SCHEDULE", label: "Munkarend szerint" },
  { value: "WORKED", label: "Eltérő munkaidő" },
  { value: "SICK", label: "Betegség (B)" },
  { value: "LEAVE", label: "Szabadság (SZ)" },
  { value: "DAY_OFF", label: "Szabadnap" },
];

/** What the row's entry says now, as the editor starts from it. */
export const dayChoiceOf = (row: AttendanceSheetRow): DayChoice => {
  if (row.source !== "ENTRY") return "SCHEDULE";
  switch (row.kind) {
    case "WORK":
      return "WORKED";
    case "SICK":
      return "SICK";
    case "LEAVE":
      return "LEAVE";
    default:
      return "DAY_OFF";
  }
};

/** The rows that are not working days by the calendar or the schedule: leave marked there still counts as a day. */
const RESTING = new Set<AttendanceSheetRowKind>([
  "HOLIDAY",
  "SWAPPED_REST",
  "FREE",
  "NO_SCHEDULE",
]);
export const isRestingRow = (row: AttendanceSheetRow): boolean =>
  row.source !== "ENTRY" && RESTING.has(row.kind);

/**
 * A stored "other times" entry whose times the sheet does not show yet (a later day, or today before the departure): its
 * times are read from the stored entry, not retyped (the web's rule, barracuda on #2520).
 */
export const needsStoredTimes = (row: AttendanceSheetRow): boolean =>
  row.source === "ENTRY" && row.kind === "WORK" && !(row.start && row.end);

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "7:30" or "0730" -> "07:30", what the server takes; anything else is returned trimmed, for the check to name. */
export function normalizeClock(value: string): string {
  const text = value.trim();
  const match = /^(\d{1,2}):?(\d{2})$/.exec(text);
  if (!match) return text;
  const [, hours = "", minutes = ""] = match;
  return `${hours.padStart(2, "0")}:${minutes}`;
}

/**
 * Why a day entry is refused; null when it is fine. A copy of the server's `attendanceDayProblem` and
 * `attendanceRangeProblem`, with their sentences: the server checks the same again and answers in the same words.
 */
export function attendanceDayProblem(input: {
  kind: AttendanceDayKind;
  start?: string;
  end?: string;
}): string | null {
  const hasStart = input.start !== undefined;
  const hasEnd = input.end !== undefined;
  if (input.kind === "WORKED") {
    if (!hasStart || !hasEnd || !input.start || !input.end)
      return "Eltérő munkaidőnél az érkezést és a távozást is meg kell adni.";
    if (!CLOCK.test(input.start))
      return `Az érkezés nem érvényes időpont: ${input.start}`;
    if (!CLOCK.test(input.end))
      return `A távozás nem érvényes időpont: ${input.end}`;
    if (input.end <= input.start)
      return "A távozásnak az érkezés után kell lennie.";
    return null;
  }
  if (hasStart || hasEnd)
    return "Betegség, szabadság és szabadnap mellé nem tartozik időpont.";
  return null;
}

const budapestMinute = new Intl.DateTimeFormat("hu-HU", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** An instant as the office reads it: Budapest time. */
export const formatBudapestDateTime = (iso: string): string =>
  budapestMinute.format(new Date(iso));

/** The query key of the employee's own month: the own sheet and its day screen share it, the day screen invalidates it. */
export const myAttendanceKey = (month: string) =>
  ["my-attendance", month] as const;

/** The query key of one employee's month: the sheet screen and the day editor share it, the editor invalidates it. */
export const attendanceSheetKey = (userId: string, month: string) =>
  ["attendance-sheet", userId, month] as const;
