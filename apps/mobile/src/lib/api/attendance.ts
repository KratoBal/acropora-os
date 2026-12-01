import { apiRequest } from "./client";
import type {
  AttendanceDayKind,
  AttendanceEmployee,
  AttendanceSheetResponse,
} from "../attendance/presentation";

/**
 * THE EMPLOYEE'S OWN ATTENDANCE SHEET (os-jelenleti-iv, S3b; t-20261201-jelenleti-sajat-nap): the server's `/attendance/me`
 * routes. Every call acts on the signed-in user; there is no user id to send.
 */
const ME = "/attendance/me";

/** The own month, with the copy printed for signature: from then on the month is the admin's to change. */
export function getMyAttendanceSheet(month: string) {
  return apiRequest<AttendanceSheetResponse>(
    `${ME}/sheet?month=${encodeURIComponent(month)}`,
  );
}

/** The own stored entries of a range: a planned "other times" day the sheet does not show the times of yet. */
export function getMyAttendanceDays(from: string, to: string) {
  return apiRequest<{ items: AttendanceDayEntry[] }>(
    `${ME}/days?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );
}

/** The body of an own day; the server's `SaveOwnAttendanceDayDto` (paired in `mobile-request-body.spec.ts`). */
export interface SaveMyAttendanceDayInput {
  kind: AttendanceDayKind;
  start?: string;
  end?: string;
}

/** Other times, sick, leave or day off on one of the employee's own days, until the month is printed for signature. */
export function saveMyAttendanceDay(
  date: string,
  input: SaveMyAttendanceDayInput,
) {
  return apiRequest<unknown>(`${ME}/days/${encodeURIComponent(date)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

/** Removes the employee's own entry: the day follows the schedule again. */
export function clearMyAttendanceDay(date: string) {
  return apiRequest<void>(`${ME}/days/${encodeURIComponent(date)}`, {
    method: "DELETE",
  });
}

/** The body of a day's note; the server's `SaveAttendanceDayNoteDto` (paired in `mobile-request-body.spec.ts`). */
export interface SaveAttendanceNoteInput {
  note: string;
}

/** The employee's own note on a day ("Biodom ügyelet"): the sheet and its PDF print it. */
export function saveMyAttendanceNote(
  date: string,
  input: SaveAttendanceNoteInput,
) {
  return apiRequest<unknown>(`${ME}/days/${encodeURIComponent(date)}/note`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function clearMyAttendanceNote(date: string) {
  return apiRequest<void>(`${ME}/days/${encodeURIComponent(date)}/note`, {
    method: "DELETE",
  });
}

/**
 * ANY EMPLOYEE'S SHEET, KEPT BY WHOEVER HOLDS `attendance.manage` (t-20261130-jelenleti-iv-mobil): the same routes the web's
 * Beállítások > Jelenléti ív calls. The right is decided by the server on every route; the phone only hides the entry.
 */
const EMPLOYEES = "/attendance/employees";
const USERS = "/attendance/users";

export function getAttendanceEmployees() {
  return apiRequest<{ items: AttendanceEmployee[] }>(EMPLOYEES);
}

export function getAttendanceSheet(userId: string, month: string) {
  return apiRequest<AttendanceSheetResponse>(
    `${USERS}/${encodeURIComponent(userId)}/sheet?month=${encodeURIComponent(month)}`,
  );
}

/** A stored day entry, as `GET days` lists it: the times of a later "other times" day the sheet does not show yet. */
export interface AttendanceDayEntry {
  date: string;
  kind: AttendanceDayKind;
  start: string | null;
  end: string | null;
}

export function getAttendanceDays(userId: string, from: string, to: string) {
  return apiRequest<{ items: AttendanceDayEntry[] }>(
    `${USERS}/${encodeURIComponent(userId)}/days?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );
}

/** The body of a day mark; the server's `SaveAttendanceDayDto` (paired in `mobile-request-body.spec.ts`). */
export interface SaveAttendanceDayInput {
  kind: AttendanceDayKind;
  start?: string;
  end?: string;
}

/** Other times, sick, leave or day off on any day of the employee, past ones too; audited by the server. */
export function saveAttendanceDay(
  userId: string,
  date: string,
  input: SaveAttendanceDayInput,
) {
  return apiRequest<unknown>(
    `${USERS}/${encodeURIComponent(userId)}/days/${encodeURIComponent(date)}`,
    { method: "PUT", body: JSON.stringify(input) },
  );
}

/** Removes the day's entry: the day follows the schedule and the calendar again. */
export function clearAttendanceDay(userId: string, date: string) {
  return apiRequest<void>(
    `${USERS}/${encodeURIComponent(userId)}/days/${encodeURIComponent(date)}`,
    { method: "DELETE" },
  );
}

/** A day's note on any employee's day, under `attendance.manage`. */
export function saveAttendanceNote(
  userId: string,
  date: string,
  input: SaveAttendanceNoteInput,
) {
  return apiRequest<unknown>(
    `${USERS}/${encodeURIComponent(userId)}/days/${encodeURIComponent(date)}/note`,
    { method: "PUT", body: JSON.stringify(input) },
  );
}

export function clearAttendanceNote(userId: string, date: string) {
  return apiRequest<void>(
    `${USERS}/${encodeURIComponent(userId)}/days/${encodeURIComponent(date)}/note`,
    { method: "DELETE" },
  );
}
