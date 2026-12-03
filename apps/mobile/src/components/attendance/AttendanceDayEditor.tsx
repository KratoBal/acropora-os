import { useMemo, useState } from "react";
import {
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import type { SaveAttendanceDayInput } from "@/lib/api/attendance";
import {
  attendanceDayProblem,
  attendanceNoteProblem,
  DAY_CHOICES,
  dayChoiceOf,
  dayLabel,
  isRestingRow,
  normalizeClock,
  NOTE_MAX_LENGTH,
  type AttendanceSheetRow,
  type DayChoice,
} from "@/lib/attendance/presentation";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";

/** Where the editor writes: the manager's routes for any employee, or the employee's own (`attendance/me`). */
export interface AttendanceDayWrites {
  saveDay: (input: SaveAttendanceDayInput) => Promise<unknown>;
  /** Removes the day's entry: the day follows the schedule again. */
  clearDay: () => Promise<unknown>;
  saveNote: (note: string) => Promise<unknown>;
  clearNote: () => Promise<unknown>;
}

/**
 * ONE DAY OF THE SHEET ON THE PHONE (t-20261130-jelenleti-iv-mobil; t-20261201-jelenleti-sajat-nap): the day's mark (back
 * to the schedule, asked first; other times, sick, leave, day off) and its note ("Biodom ügyelet"), shared by the manager's
 * day screen and the employee's own. The screens read the sheet and the stored times; this keeps what is typed.
 *
 * `markLocked` names why the mark is not this person's to change (an admin's entry on the employee's own sheet): the mark is
 * then shown and not offered, the note still is; `noteLocked` does the same for an admin's note (barracuda on #3097).
 * `choices` narrows the marks (no sick day ahead on the own sheet). The
 * server checks every rule again and answers in its own words, which this shows.
 */
export function AttendanceDayEditor({
  row,
  storedTimes,
  loadingStored,
  choices = DAY_CHOICES.map((choice) => choice.value),
  markLocked = null,
  noteLocked = null,
  writes,
  onDone,
}: {
  row: AttendanceSheetRow;
  /** The stored times of an "other times" entry the sheet does not show yet; null when not needed or not read. */
  storedTimes: { start: string | null; end: string | null } | null;
  loadingStored: boolean;
  choices?: readonly DayChoice[];
  markLocked?: string | null;
  noteLocked?: string | null;
  writes: AttendanceDayWrites;
  onDone: () => Promise<void>;
}) {
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  /*
    WHAT IS TYPED, OVER WHAT IS STORED: null means untouched, and then the field shows the day's stored value. So nothing
    is copied into state in an effect, and a refetch never overwrites what is being edited.
  */
  const [picked, setPicked] = useState<DayChoice | null>(null);
  const [typedStart, setTypedStart] = useState<string | null>(null);
  const [typedEnd, setTypedEnd] = useState<string | null>(null);
  const [typedNote, setTypedNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const initial = dayChoiceOf(row);
  const entryTimes =
    row.source === "ENTRY"
      ? {
          start: storedTimes?.start ?? row.start ?? "",
          end: storedTimes?.end ?? row.end ?? "",
        }
      : { start: "", end: "" };
  const choice = picked ?? initial;
  const start = typedStart ?? entryTimes.start;
  const end = typedEnd ?? entryTimes.end;
  const note = typedNote ?? row.note ?? "";
  const noteText = note.trim();
  const noteChanged = !noteLocked && noteText !== (row.note ?? "");
  const options = DAY_CHOICES.filter(
    (option) => choices.includes(option.value) || option.value === initial,
  );

  const commit = async (removesEntry: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (!markLocked) {
        if (removesEntry) await writes.clearDay();
        else if (choice !== "SCHEDULE")
          await writes.saveDay(
            choice === "WORKED"
              ? {
                  kind: choice,
                  start: normalizeClock(start),
                  end: normalizeClock(end),
                }
              : { kind: choice },
          );
      }
      if (noteChanged)
        await (noteText ? writes.saveNote(noteText) : writes.clearNote());
      await onDone();
    } catch (cause) {
      // the server's own sentence goes out: it names why (a month printed for signature meanwhile, an admin's mark)
      setError(
        cause instanceof Error ? cause.message : "A mentés nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    setError(null);
    if (!markLocked && choice !== "SCHEDULE") {
      const problem = attendanceDayProblem(
        choice === "WORKED"
          ? {
              kind: choice,
              start: normalizeClock(start),
              end: normalizeClock(end),
            }
          : { kind: choice },
      );
      if (problem) return setError(problem);
    }
    if (noteChanged && noteText) {
      const problem = attendanceNoteProblem(noteText);
      if (problem) return setError(problem);
    }
    const removesEntry =
      !markLocked && choice === "SCHEDULE" && row.source === "ENTRY";
    const markWrite =
      !markLocked && (choice !== "SCHEDULE" || row.source === "ENTRY");
    if (!markWrite && !noteChanged) return void onDone();
    if (!removesEntry) return void commit(false);
    // asked first, like every delete a screen can start
    Alert.alert(
      "Visszaállítod a napot a munkarendre?",
      `${dayLabel(row)}: a jelölés törlődik, és a nap ismét a munkarend és a naptár szerint számít. A változás a naplóban megmarad.`,
      [
        { text: "Mégse", style: "cancel" },
        {
          text: "Visszaállítás",
          style: "destructive",
          onPress: () => void commit(true),
        },
      ],
    );
  };

  return (
    <>
      {markLocked ? (
        <Text style={styles.hint}>
          {DAY_CHOICES.find((option) => option.value === initial)?.label}.{" "}
          {markLocked}
        </Text>
      ) : (
        <View style={styles.card} accessibilityRole="radiogroup">
          {options.map((option) => {
            const selected = option.value === choice;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                accessibilityLabel={option.label}
                disabled={busy}
                onPress={() => setPicked(option.value)}
                style={({ pressed }) => [
                  styles.option,
                  pressed && styles.pressed,
                ]}
              >
                <View
                  style={[styles.radio, selected && styles.radioSelected]}
                />
                <Text style={styles.optionLabel}>{option.label}</Text>
              </Pressable>
            );
          })}
        </View>
      )}

      {!markLocked && choice === "WORKED" ? (
        <View style={styles.timeRow}>
          <View style={styles.timeField}>
            <Text style={styles.label}>Érkezés</Text>
            <TextInput
              accessibilityLabel="Érkezés"
              value={start}
              onChangeText={setTypedStart}
              placeholder="07:00"
              placeholderTextColor={tokens.textSecondary}
              keyboardType="numbers-and-punctuation"
              maxLength={5}
              editable={!loadingStored && !busy}
              style={styles.input}
            />
          </View>
          <View style={styles.timeField}>
            <Text style={styles.label}>Távozás</Text>
            <TextInput
              accessibilityLabel="Távozás"
              value={end}
              onChangeText={setTypedEnd}
              placeholder="16:00"
              placeholderTextColor={tokens.textSecondary}
              keyboardType="numbers-and-punctuation"
              maxLength={5}
              editable={!loadingStored && !busy}
              style={styles.input}
            />
          </View>
        </View>
      ) : null}

      {/* barracuda on #2502: leave on a day that is not a working day still counts as a day of leave */}
      {!markLocked && choice === "LEAVE" && isRestingRow(row) ? (
        <Text style={styles.warning}>
          Ez a nap nem munkanap: a szabadság itt is egy napnak számít.
        </Text>
      ) : null}

      {noteLocked ? (
        <Text style={styles.hint}>
          Megjegyzés: {row.note}. {noteLocked}
        </Text>
      ) : (
        <View style={styles.noteField}>
          <Text style={styles.label}>Megjegyzés</Text>
          <TextInput
            accessibilityLabel="Megjegyzés"
            value={note}
            onChangeText={setTypedNote}
            placeholder="Például: Biodom ügyelet"
            placeholderTextColor={tokens.textSecondary}
            maxLength={NOTE_MAX_LENGTH}
            editable={!busy}
            style={styles.input}
          />
          <Text style={styles.hint}>Az íven és a PDF-en is látszik.</Text>
        </View>
      )}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Mentés"
        disabled={busy || loadingStored}
        onPress={save}
        style={({ pressed }) => [
          styles.primary,
          (busy || loadingStored) && styles.disabled,
          pressed && styles.pressed,
        ]}
      >
        <Text style={styles.primaryText}>{busy ? "Mentés…" : "Mentés"}</Text>
      </Pressable>
    </>
  );
}

function createStyles(t: ThemeTokens) {
  return StyleSheet.create({
    hint: { color: t.textSecondary, fontSize: 13, lineHeight: 18 },
    warning: { color: t.danger, fontSize: 13, lineHeight: 18 },
    error: { color: t.danger, fontSize: 13 },
    card: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderRadius: 18,
      borderWidth: 1,
      paddingHorizontal: 12,
    },
    option: {
      alignItems: "center",
      borderBottomColor: t.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 12,
      paddingVertical: 14,
    },
    radio: {
      borderColor: t.border,
      borderRadius: 10,
      borderWidth: 2,
      height: 20,
      width: 20,
    },
    radioSelected: { backgroundColor: t.accent, borderColor: t.accent },
    optionLabel: { color: t.textPrimary, fontSize: 15, fontWeight: "700" },
    timeRow: { flexDirection: "row", gap: 12 },
    timeField: { flex: 1, gap: 6 },
    noteField: { gap: 6 },
    label: { color: t.textSecondary, fontSize: 13, fontWeight: "700" },
    input: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderRadius: 12,
      borderWidth: 1,
      color: t.textPrimary,
      fontSize: 16,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    primary: {
      alignItems: "center",
      backgroundColor: t.accent,
      borderRadius: 14,
      paddingVertical: 14,
    },
    primaryText: { color: t.textOnAccent, fontSize: 15, fontWeight: "800" },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.6 },
  });
}
