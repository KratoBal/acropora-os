"use client";

import {
  Alert,
  PilotCard,
  PilotFormField,
  PilotMonthField,
  PilotPageHeader,
  Skeleton,
} from "@acropora/ui";
import {
  ATTENDANCE_NOTE_TAKEN,
  attendanceOwnDayProblem,
  isAttendanceEmployeeRole,
  type AttendanceSheetResponse,
  type AttendanceSheetRow,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { attendanceApi } from "@/lib/api/attendance";
import { budapestDayOf, formatDateTimeHu } from "@/lib/format/date";

import { AttendanceDayDialog, ownDayWrites } from "./attendance-day-dialog";
import { AttendanceSheetTable } from "./attendance-sheet-table";

/** The marks without a sick day: that one is not marked ahead (it is not known yet). */
const AHEAD = ["SCHEDULE", "WORKED", "LEAVE", "DAY_OFF"] as const;

/** An admin's entry on the employee's own day: the mark stays the admin's, a note is still the employee's. */
const ADMIN_MARK =
  "Ezt a napot az adminisztrátor jelölte; módosítani ő tud. Megjegyzést írhatsz hozzá.";

/**
 * THE EMPLOYEE'S OWN SHEET (os-jelenleti-iv, S3; t-20261201-jelenleti-sajat-nap, Balázs 2026-12-01 05:58-06:00 UTC): the
 * month as it stands, and the own days written and corrected, back to the past and ahead (other times, sick, leave, day
 * off; a sick day not ahead), with a note per day, until the month is printed for signature. A day an admin marked keeps
 * its mark; the note is still offered. The API checks the same rules again under its lock.
 */
export function OwnAttendancePage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const employee = session
    ? isAttendanceEmployeeRole(session.user.role)
    : false;
  const today = budapestDayOf(new Date());

  const [month, setMonth] = useState(() => today.slice(0, 7));
  const [sheet, setSheet] = useState<AttendanceSheetResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<AttendanceSheetRow | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!employee || !month) return;
      try {
        setSheet(await attendanceApi.mySheet(token, month, signal));
        setError(null);
      } catch (cause) {
        if (signal?.aborted) return;
        setSheet(null);
        setError(
          cause instanceof Error
            ? cause.message
            : "A jelenléti ív nem tölthető be.",
        );
      }
    },
    [employee, month, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // only the chosen month is ever on screen (the same rule as the admin page, barracuda on #2505)
  const shown = sheet && sheet.month === month ? sheet : null;

  if (!employee)
    return (
      <div className="space-y-4">
        <PilotPageHeader title="Jelenléti ívem" />
        <Alert
          title="Ehhez a fiókhoz nem tartozik jelenléti ív"
          description="Jelenléti íve a saját munkatársainknak van; partner- és gépi fióknak nincs."
        />
      </div>
    );

  return (
    <div className="space-y-4">
      <PilotPageHeader
        title="Jelenléti ívem"
        description="A munkarended szerint töltődik ki. A napjaidat (érkezés, távozás, betegség, szabadság, szabadnap) és a megjegyzéseidet visszamenőleg és előre is rögzítheted, amíg a hónapot aláírásra ki nem nyomtatják. Minden módosítás naplózva van."
      />
      <PilotFormField label="Hónap">
        <PilotMonthField
          aria-label="Hónap"
          value={month}
          onChange={(value) => {
            setEditing(null);
            setError(null);
            setMonth(value);
          }}
        />
      </PilotFormField>

      {error ? (
        <Alert variant="danger" title="Nem tölthető be" description={error} />
      ) : !shown ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <PilotCard className="space-y-3 p-4">
          {shown.signedCopy ? (
            <Alert
              title="Ez a hónap már aláírásra került"
              // the title says it is closed; the line adds when, and who changes it now (stage shot, 2026-12-01)
              description={`Aláírásra nyomtatva: ${formatDateTimeHu(shown.signedCopy.printedAt)}. Módosítani az adminisztrátor tud.`}
            />
          ) : null}
          <AttendanceSheetTable
            sheet={shown}
            canEdit={(row) =>
              attendanceOwnDayProblem({
                date: row.date,
                today,
                monthClosed: shown.signedCopy !== null,
                // an admin's entry is still offered: its note is the employee's (the dialog keeps the mark)
                takenByOther: false,
              }) === null
            }
            onEdit={setEditing}
            showPlanned
          />
        </PilotCard>
      )}

      {editing ? (
        <AttendanceDayDialog
          row={editing}
          writes={ownDayWrites(token, editing.date)}
          choices={editing.date > today ? AHEAD : undefined}
          markLocked={
            editing.source === "ENTRY" && !editing.ownEntry ? ADMIN_MARK : null
          }
          noteLocked={
            editing.note && !editing.ownNote ? ATTENDANCE_NOTE_TAKEN : null
          }
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
