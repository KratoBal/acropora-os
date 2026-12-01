"use client";

import {
  Alert,
  ConfirmDialog,
  PilotButton,
  PilotDialog,
  PilotFormField,
  PilotInput,
  PilotRadioGroup,
} from "@acropora/ui";
import {
  ATTENDANCE_NOTE_MAX_LENGTH,
  attendanceDayProblem,
  attendanceNoteProblem,
  attendanceNoteText,
  type AttendanceDayEntry,
  type AttendanceDayInput,
  type AttendanceDayKind,
  type AttendanceSheetRow,
} from "@acropora/types";
import { useEffect, useRef, useState } from "react";

import { attendanceApi } from "@/lib/api/attendance";
import { formatDayHu } from "@/lib/format/date";

import { RESTING, rowNote, WEEKDAY_SHORT } from "./attendance-sheet-table";

type Choice = "SCHEDULE" | AttendanceDayKind;

const CHOICES: { value: Choice; label: string }[] = [
  { value: "SCHEDULE", label: "Munkarend szerint" },
  { value: "WORKED", label: "Eltérő munkaidő" },
  { value: "SICK", label: "Betegség (B)" },
  { value: "LEAVE", label: "Szabadság (SZ)" },
  { value: "DAY_OFF", label: "Szabadnap" },
];

const choiceOf = (row: AttendanceSheetRow): Choice =>
  row.source !== "ENTRY"
    ? "SCHEDULE"
    : row.kind === "WORK"
      ? "WORKED"
      : row.kind === "SICK"
        ? "SICK"
        : row.kind === "LEAVE"
          ? "LEAVE"
          : "DAY_OFF";

/** Where the dialog writes: the admin's routes for any employee, or the employee's own (`attendance/me`). */
export interface AttendanceDayWrites {
  saveDay: (input: AttendanceDayInput) => Promise<unknown>;
  /** Removes the day's entry: the day follows the schedule again. */
  clearDay: () => Promise<unknown>;
  /** The day's stored entry, for a planned "other times" day the sheet shows empty. */
  storedDay: (signal: AbortSignal) => Promise<AttendanceDayEntry | null>;
  saveNote: (note: string) => Promise<unknown>;
  clearNote: () => Promise<unknown>;
}

/** The admin's routes for any employee's day (`attendance.manage`). */
export const adminDayWrites = (
  token: string,
  userId: string,
  date: string,
): AttendanceDayWrites => ({
  saveDay: (input) => attendanceApi.saveDay(token, userId, date, input),
  clearDay: () => attendanceApi.deleteDay(token, userId, date),
  storedDay: async (signal) =>
    (await attendanceApi.days(token, userId, date, date, signal)).items.find(
      (item) => item.date === date,
    ) ?? null,
  saveNote: (note) => attendanceApi.saveDayNote(token, userId, date, note),
  clearNote: () => attendanceApi.deleteDayNote(token, userId, date),
});

/** The employee's own routes (`attendance/me`): the server refuses a closed month and an admin's mark. */
export const ownDayWrites = (
  token: string,
  date: string,
): AttendanceDayWrites => ({
  saveDay: (input) => attendanceApi.saveOwnDay(token, date, input),
  clearDay: () => attendanceApi.clearOwnDay(token, date),
  storedDay: async (signal) =>
    (await attendanceApi.myDays(token, date, date, signal)).items.find(
      (item) => item.date === date,
    ) ?? null,
  saveNote: (note) => attendanceApi.saveOwnNote(token, date, note),
  clearNote: () => attendanceApi.clearOwnNote(token, date),
});

/**
 * ONE DAY OF THE SHEET (os-jelenleti-iv, S2b; t-20261201-jelenleti-sajat-nap): the day's mark (back to the schedule, other
 * times, sick, leave, day off) and its note ("Biodom ügyelet"), in one dialog, for the admin's sheet and the employee's own.
 *
 * `markLocked` says why the mark is not this person's to change (an admin's entry on the employee's own sheet): the mark is
 * then shown and not offered, the note still is. `noteLocked` does the same for an admin's note (barracuda on #3097).
 * `choices` narrows the marks (no sick day ahead on the own sheet). The
 * server checks every rule again; this only does not offer what it would refuse.
 */
export function AttendanceDayDialog({
  row,
  writes,
  choices = CHOICES.map((choice) => choice.value),
  markLocked = null,
  noteLocked = null,
  onClose,
  onSaved,
}: {
  row: AttendanceSheetRow;
  writes: AttendanceDayWrites;
  choices?: readonly Choice[];
  markLocked?: string | null;
  noteLocked?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const initial = choiceOf(row);
  const [choice, setChoice] = useState<Choice>(initial);
  const [start, setStart] = useState(
    row.source === "ENTRY" ? (row.start ?? "") : "",
  );
  const [end, setEnd] = useState(row.source === "ENTRY" ? (row.end ?? "") : "");
  const [note, setNote] = useState(row.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  /*
    A STORED "OTHER TIMES" ENTRY WHOSE TIMES THE SHEET DOES NOT SHOW YET (a later day, or today before the departure):
    the row is cut to now, so its times are read from the stored entry, not retyped (barracuda on #2520). The time fields
    wait for them, so nothing typed meanwhile is overwritten.
  */
  const needsStored =
    row.source === "ENTRY" && row.kind === "WORK" && !(row.start && row.end);
  const [loadingStored, setLoadingStored] = useState(needsStored);
  // the page builds `writes` on every render; the read follows the row, not a new object of the same routes
  const writesRef = useRef(writes);
  writesRef.current = writes;
  useEffect(() => {
    if (!needsStored) return;
    const controller = new AbortController();
    writesRef.current
      .storedDay(controller.signal)
      .then((stored) => {
        if (stored?.kind === "WORKED") {
          setStart(stored.start ?? "");
          setEnd(stored.end ?? "");
        }
      })
      .catch(() => {
        // the dialog still works: the times are then typed again
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingStored(false);
      });
    return () => controller.abort();
  }, [needsStored, row]);

  const options = CHOICES.filter(
    (option) => choices.includes(option.value) || option.value === initial,
  );
  const noteText = attendanceNoteText(note);
  const noteChanged = !noteLocked && noteText !== (row.note ?? "");
  const removesEntry =
    !markLocked && choice === "SCHEDULE" && row.source === "ENTRY";

  const commit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!markLocked) {
        if (removesEntry) await writes.clearDay();
        else if (choice !== "SCHEDULE")
          await writes.saveDay(
            choice === "WORKED"
              ? { kind: choice, start, end }
              : { kind: choice },
          );
      }
      if (noteChanged)
        await (noteText ? writes.saveNote(noteText) : writes.clearNote());
      onSaved();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A mentés nem sikerült.",
      );
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  const save = () => {
    setError(null);
    if (!markLocked && choice !== "SCHEDULE") {
      const problem = attendanceDayProblem(
        choice === "WORKED" ? { kind: choice, start, end } : { kind: choice },
      );
      if (problem) return setError(problem);
    }
    if (noteChanged && noteText) {
      const problem = attendanceNoteProblem(noteText);
      if (problem) return setError(problem);
    }
    const markWrite =
      !markLocked && (choice !== "SCHEDULE" || row.source === "ENTRY");
    if (!markWrite && !noteChanged) return onClose();
    // back to the schedule removes the day's entry: asked first, like every delete a screen can start
    if (removesEntry) return setConfirming(true);
    void commit();
  };

  if (confirming)
    return (
      <ConfirmDialog
        open
        title="Visszaállítod a napot a munkarendre?"
        consequence={`A(z) ${formatDayHu(row.date)} napi jelölése törlődik, és a nap ismét a munkarend és a naptár szerint számít.`}
        recovery="A jelölés bármikor újra megadható. A változás a naplóban megmarad."
        confirmLabel="Visszaállítás"
        busy={busy}
        onConfirm={() => void commit()}
        onCancel={() => setConfirming(false)}
      />
    );

  return (
    <PilotDialog open onClose={onClose}>
      <div
        role="dialog"
        aria-labelledby="nap-jeloles-cim"
        className="space-y-3 p-5"
      >
        <h2 id="nap-jeloles-cim" className="text-sm font-semibold">
          {formatDayHu(row.date)} {WEEKDAY_SHORT[row.weekday - 1]}
        </h2>
        {markLocked ? (
          <p className="text-sm text-pilot-grey-600">
            {CHOICES.find((option) => option.value === initial)?.label}.{" "}
            {markLocked}
          </p>
        ) : (
          <PilotRadioGroup
            name="napi-jeloles"
            label="A nap"
            options={options}
            value={choice}
            onChange={setChoice}
          />
        )}
        {!markLocked && choice === "WORKED" ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <PilotFormField label="Érkezés" required>
              <PilotInput
                type="time"
                value={start}
                onChange={setStart}
                aria-label="Érkezés"
                disabled={loadingStored}
              />
            </PilotFormField>
            <PilotFormField label="Távozás" required>
              <PilotInput
                type="time"
                value={end}
                onChange={setEnd}
                aria-label="Távozás"
                disabled={loadingStored}
              />
            </PilotFormField>
          </div>
        ) : null}
        {/* barracuda on #2502: leave on a day that is not a working day still counts as a day of leave */}
        {!markLocked &&
        choice === "LEAVE" &&
        row.source !== "ENTRY" &&
        RESTING.has(row.kind) ? (
          <p className="text-xs text-pilot-amber-700">
            Ez a nap nem munkanap ({rowNote(row).toLowerCase()}): a szabadság
            itt is egy napnak számít.
          </p>
        ) : null}
        {noteLocked ? (
          <p className="text-sm text-pilot-grey-600">
            Megjegyzés: {row.note}. {noteLocked}
          </p>
        ) : (
          <PilotFormField
            label="Megjegyzés"
            help={`Például: Biodom ügyelet. Az íven és a PDF-en is látszik; legfeljebb ${ATTENDANCE_NOTE_MAX_LENGTH} karakter.`}
          >
            <PilotInput
              value={note}
              onChange={setNote}
              aria-label="Megjegyzés"
              maxLength={ATTENDANCE_NOTE_MAX_LENGTH}
            />
          </PilotFormField>
        )}
        {error ? (
          <Alert variant="danger" title="Nem sikerült" description={error} />
        ) : null}
        <div className="flex justify-end gap-2">
          <PilotButton variant="secondary" disabled={busy} onClick={onClose}>
            Mégse
          </PilotButton>
          <PilotButton disabled={busy || loadingStored} onClick={save}>
            {busy ? "Mentés…" : "Mentés"}
          </PilotButton>
        </div>
      </div>
    </PilotDialog>
  );
}
