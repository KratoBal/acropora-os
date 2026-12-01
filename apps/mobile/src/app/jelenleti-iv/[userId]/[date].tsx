import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { AttendanceDayEditor } from "@/components/attendance/AttendanceDayEditor";
import {
  clearAttendanceDay,
  clearAttendanceNote,
  getAttendanceDays,
  getAttendanceSheet,
  saveAttendanceDay,
  saveAttendanceNote,
} from "@/lib/api/attendance";
import {
  attendanceSheetKey,
  canManageAttendance,
  dayLabel,
  needsStoredTimes,
  rowNote,
} from "@/lib/attendance/presentation";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";

/**
 * ONE DAY OF AN EMPLOYEE'S SHEET (t-20261130-jelenleti-iv-mobil): the web's day editor (`attendance-sheet-page.tsx`
 * DayEditor), as its own screen, because this app opens no `<Modal>` (worksheets/send-for-signature). Back to the schedule
 * (the entry is removed, asked first), other times, sick, leave or day off, and the day's note; any day, past ones too.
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

            <AttendanceDayEditor
              row={row}
              storedTimes={storedEntry ?? null}
              loadingStored={loadingStored}
              writes={{
                saveDay: (input) => saveAttendanceDay(userId, date, input),
                clearDay: () => clearAttendanceDay(userId, date),
                saveNote: (note) => saveAttendanceNote(userId, date, { note }),
                clearNote: () => clearAttendanceNote(userId, date),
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
    warning: { color: t.danger, fontSize: 13, lineHeight: 18 },
    error: { color: t.danger, fontSize: 13 },
  });
}
