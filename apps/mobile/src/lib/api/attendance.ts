import { apiRequest } from "./client";
import type {
  AttendanceDayKind,
  AttendanceEmployee,
  AttendanceSheet,
  AttendanceSheetResponse,
  OwnMark,
} from "../attendance/presentation";

/**
 * THE EMPLOYEE'S OWN ATTENDANCE SHEET (os-jelenleti-iv, S3b): the server's `/attendance/me` routes. Every call acts on the
 * signed-in user; there is no user id to send.
 */
const ME = "/attendance/me";

export function getMyAttendanceSheet(month: string) {
  return apiRequest<AttendanceSheet>(
    `${ME}/sheet?month=${encodeURIComponent(month)}`,
  );
}

/** The body of an own mark; the server's `SaveOwnAttendanceDayDto` (paired in `mobile-request-body.spec.ts`). */
export interface MarkMyAttendanceDayInput {
  kind: OwnMark;
}

/** Leave or a day off on one of the employee's own future days. */
export function markMyAttendanceDay(
  date: string,
  input: MarkMyAttendanceDayInput,
) {
  return apiRequest<unknown>(`${ME}/days/${encodeURIComponent(date)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

/** Removes the employee's own advance mark: the day follows the schedule again. */
export function clearMyAttendanceDay(date: string) {
  return apiRequest<void>(`${ME}/days/${encodeURIComponent(date)}`, {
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
