import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { AttendanceDayEditor } from "@/components/attendance/AttendanceDayEditor";
import {
  clearMyAttendanceDay,
  clearMyAttendanceNote,
  getMyAttendanceDays,
  getMyAttendanceSheet,
  saveMyAttendanceDay,
  saveMyAttendanceNote,
} from "@/lib/api/attendance";
import {
  budapestToday,
  dayLabel,
  hasAttendanceSheet,
  myAttendanceKey,
  needsStoredTimes,
  NOTE_TAKEN,
  OWN_MONTH_CLOSED,
  ownDayChoices,
  ownMarkLocked,
  ownNoteLocked,
  rowNote,
} from "@/lib/attendance/presentation";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";

/** An admin's entry on the employee's own day: the mark stays the admin's, a note is still the employee's. */
const ADMIN_MARK =
  "Ezt a napot az adminisztrátor jelölte; módosítani ő tud. Megjegyzést írhatsz hozzá.";

/**
 * ONE OF THE EMPLOYEE'S OWN DAYS (t-20261201-jelenleti-sajat-nap; Balázs 2026-12-01 05:58-06:00 UTC): the day's mark and
 * note, back to the past and ahead, until the month is printed for signature. A sick day is not offered ahead; an admin's
 * mark is shown and kept, its note is the employee's. The server checks the same rules again under its lock and answers in
 * its own words (a month printed meanwhile), which the editor shows.
 */
export default function OwnAttendanceDayScreen() {
  const params = useLocalSearchParams<{ date: string }>();
  const date = params.date ?? "";
  const month = date.slice(0, 7);
  const { status, user } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const today = budapestToday(new Date());

  const allowed =
    status === "authenticated" && !!user && hasAttendanceSheet(user.role);
  const sheet = useQuery({
    queryKey: myAttendanceKey(month),
    queryFn: () => getMyAttendanceSheet(month),
    enabled: allowed && !!month,
  });
  const shown = sheet.data && sheet.data.month === month ? sheet.data : null;
  const row = shown?.rows.find((r) => r.date === date) ?? null;

  // a planned "other times" day the sheet does not show the times of yet: the fields wait for the stored times
  const needsStored = !!row && needsStoredTimes(row);
  const stored = useQuery({
    queryKey: ["my-attendance-day", date],
    queryFn: () => getMyAttendanceDays(date, date),
    enabled: allowed && needsStored,
  });
  const loadingStored = needsStored && stored.isPending;
  const storedEntry = stored.data?.items.find(
    (item) => item.date === date && item.kind === "WORKED",
  );

  if (status !== "authenticated" || !user) return <Redirect href="/login" />;
  if (!allowed) return <Redirect href="/jelenleti-ivem" />;

  const done = async () => {
    // the stored day too: reopened, the editor must not start from the times this save replaced
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: myAttendanceKey(month) }),
      queryClient.invalidateQueries({
        queryKey: ["my-attendance-day", date],
      }),
    ]);
    router.back();
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
      >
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
        ) : shown.signedCopy ? (
          <Text style={styles.hint}>{OWN_MONTH_CLOSED}</Text>
        ) : (
          <>
            {rowNote(row) ? (
              <Text style={styles.hint}>Most: {rowNote(row)}</Text>
            ) : null}
            <AttendanceDayEditor
              row={row}
              storedTimes={storedEntry ?? null}
              loadingStored={loadingStored}
              choices={ownDayChoices(date, today)}
              markLocked={ownMarkLocked(row) ? ADMIN_MARK : null}
              noteLocked={ownNoteLocked(row) ? NOTE_TAKEN : null}
              writes={{
                saveDay: (input) => saveMyAttendanceDay(date, input),
                clearDay: () => clearMyAttendanceDay(date),
                saveNote: (note) => saveMyAttendanceNote(date, { note }),
                clearNote: () => clearMyAttendanceNote(date),
              }}
              onDone={done}
            />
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
    error: { color: t.danger, fontSize: 13 },
  });
}
