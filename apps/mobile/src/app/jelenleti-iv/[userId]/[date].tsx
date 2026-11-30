import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  clearAttendanceDay,
  getAttendanceDays,
  getAttendanceSheet,
  saveAttendanceDay,
  type SaveAttendanceDayInput,
} from "@/lib/api/attendance";
import {
  attendanceDayProblem,
  attendanceSheetKey,
  canManageAttendance,
  DAY_CHOICES,
  dayChoiceOf,
  dayLabel,
  isRestingRow,
  needsStoredTimes,
  normalizeClock,
  rowNote,
  type DayChoice,
} from "@/lib/attendance/presentation";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";

/**
 * ONE DAY OF AN EMPLOYEE'S SHEET (t-20261130-jelenleti-iv-mobil): the web's day editor (`attendance-sheet-page.tsx`
 * DayEditor), as its own screen, because this app opens no `<Modal>` (worksheets/send-for-signature). Back to the schedule
 * (the entry is removed, asked first), other times, sick, leave or day off; any day, past ones too.
 *
 * The row comes from the same cached month the sheet screen shows, and only when that sheet is this employee's: the save goes
 * to the route's `userId`, never to a row borrowed from another sheet.
 */
export default function AttendanceDayScreen() {
  const params = useLocalSearchParams<{
    userId: string;
    date: string;
    name?: string;
  }>();
  const userId = params.userId ?? "";
  const date = params.date ?? "";
  const month = date.slice(0, 7);
  const { status, user } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  const allowed =
    status === "authenticated" && !!user && canManageAttendance(user);
  const sheet = useQuery({
    queryKey: attendanceSheetKey(userId, month),
    queryFn: () => getAttendanceSheet(userId, month),
    enabled: allowed && !!userId && !!month,
  });
  const shown =
    sheet.data && sheet.data.userId === userId && sheet.data.month === month
      ? sheet.data
      : null;
  const row = shown?.rows.find((r) => r.date === date) ?? null;

  /*
    WHAT IS TYPED, OVER WHAT IS STORED: null means untouched, and then the field shows the day's stored entry. So nothing
    is copied into state in an effect, and a refetch never overwrites what is being edited.
  */
  const [picked, setPicked] = useState<DayChoice | null>(null);
  const [typedStart, setTypedStart] = useState<string | null>(null);
  const [typedEnd, setTypedEnd] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // a stored "other times" entry the sheet does not show the times of yet: the fields wait for the stored times
  const needsStored = !!row && needsStoredTimes(row);
  const stored = useQuery({
    queryKey: ["attendance-day", userId, date],
    queryFn: () => getAttendanceDays(userId, date, date),
    enabled: allowed && needsStored,
  });
  const loadingStored = needsStored && stored.isPending;
  const storedEntry = stored.data?.items.find(
    (item) => item.date === date && item.kind === "WORKED",
  );
  const entryTimes =
    row?.source === "ENTRY"
      ? {
          start: storedEntry?.start ?? row.start ?? "",
          end: storedEntry?.end ?? row.end ?? "",
        }
      : { start: "", end: "" };

  const choice = picked ?? (row ? dayChoiceOf(row) : null);
  const start = typedStart ?? entryTimes.start;
  const end = typedEnd ?? entryTimes.end;

  if (status !== "authenticated" || !user) return <Redirect href="/login" />;
  if (!allowed) return <Redirect href="/jelenleti-iv" />;

  const done = async () => {
    // the stored day too: reopened, the editor must not start from the times this save replaced
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: attendanceSheetKey(userId, month),
      }),
      queryClient.invalidateQueries({
        queryKey: ["attendance-day", userId, date],
      }),
    ]);
    router.back();
  };

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await done();
    } catch (cause) {
      // the server's own sentence goes out: it names why
      setError(
        cause instanceof Error ? cause.message : "A mentés nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!row || !choice) return;
    setError(null);
    if (choice === "SCHEDULE") {
      if (row.source !== "ENTRY") {
        router.back();
        return;
      }
      // asked first, like every delete a screen can start
      Alert.alert(
        "Visszaállítod a napot a munkarendre?",
        `${dayLabel(row)}: a jelölés törlődik, és a nap ismét a munkarend és a naptár szerint számít. A változás a naplóban megmarad.`,
        [
          { text: "Mégse", style: "cancel" },
          {
            text: "Visszaállítás",
            style: "destructive",
            onPress: () => void run(() => clearAttendanceDay(userId, date)),
          },
        ],
      );
      return;
    }
    const input: SaveAttendanceDayInput =
      choice === "WORKED"
        ? {
            kind: choice,
            start: normalizeClock(start),
            end: normalizeClock(end),
          }
        : { kind: choice };
    const problem = attendanceDayProblem(input);
    if (problem) {
      setError(problem);
      return;
    }
    void run(() => saveAttendanceDay(userId, date, input));
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
      >
        {params.name ? <Text style={styles.hint}>{params.name}</Text> : null}
        <Text style={styles.title}>
          {row ? dayLabel(row) : date.replace(/-/g, ". ")}
        </Text>

        {sheet.isError ? (
          <Text style={styles.error}>
            {sheet.error instanceof Error
              ? sheet.error.message
              : "A jelenléti ív nem tölthető be."}
          </Text>
        ) : !shown ? (
          <ActivityIndicator color={tokens.accent} />
        ) : !row ? (
          <Text style={styles.error}>Ez a nap nincs a hónap ívén.</Text>
        ) : (
          <>
            {rowNote(row) ? (
              <Text style={styles.hint}>Most: {rowNote(row)}</Text>
            ) : null}
            {shown.signedCopy ? (
              <Text style={styles.warning}>
                Ezt a hónapot már aláírásra nyomtatták: a módosítás után új
                nyomtatás és aláírás kell (a weben). A korábbi példány megmarad.
              </Text>
            ) : null}

            <View style={styles.card} accessibilityRole="radiogroup">
              {DAY_CHOICES.map((option) => {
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

            {choice === "WORKED" ? (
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
            {choice === "LEAVE" && isRestingRow(row) ? (
              <Text style={styles.warning}>
                Ez a nap nem munkanap ({rowNote(row).toLowerCase()}): a
                szabadság itt is egy napnak számít.
              </Text>
            ) : null}

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Mentés"
              disabled={busy || loadingStored || !choice}
              onPress={save}
              style={({ pressed }) => [
                styles.primary,
                (busy || loadingStored) && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.primaryText}>
                {busy ? "Mentés…" : "Mentés"}
              </Text>
            </Pressable>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles(t: ThemeTokens) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: t.background },
    container: { gap: 12, padding: 18, paddingBottom: 28 },
    title: { color: t.textPrimary, fontSize: 26, fontWeight: "900" },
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
