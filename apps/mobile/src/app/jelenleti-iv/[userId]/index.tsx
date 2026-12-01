import { useQuery } from "@tanstack/react-query";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { getAttendanceSheet } from "@/lib/api/attendance";
import {
  attendanceSheetKey,
  budapestToday,
  canManageAttendance,
  dayLabel,
  formatBudapestDateTime,
  formatHours,
  monthLabel,
  rowHours,
  rowNote,
  rowTimes,
  shiftMonth,
} from "@/lib/attendance/presentation";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";

/**
 * ONE EMPLOYEE'S MONTH, KEPT BY THE OFFICE (t-20261130-jelenleti-iv-mobil): the web's Beállítások > Jelenléti ív sheet.
 * Every day is editable, past months too (Luca: the accountant books leave later); the server audits each change.
 *
 * THE SHEET ON SCREEN IS ONLY EVER THE CHOSEN ONE (barracuda on #2505, the web's rule): a sheet is shown, and its days
 * opened, only when its `userId` and `month` are the current choice, so a day of the previous month or person is never
 * saved onto this one. The weekly schedule and the printing stay on the web.
 */
export default function EmployeeAttendanceScreen() {
  const params = useLocalSearchParams<{ userId: string; name?: string }>();
  const userId = params.userId ?? "";
  const { status, user } = useAuth();
  const router = useRouter();
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const [month, setMonth] = useState(() =>
    budapestToday(new Date()).slice(0, 7),
  );

  const allowed =
    status === "authenticated" && !!user && canManageAttendance(user);
  const sheet = useQuery({
    queryKey: attendanceSheetKey(userId, month),
    queryFn: () => getAttendanceSheet(userId, month),
    enabled: allowed && !!userId,
  });

  if (status !== "authenticated" || !user) return <Redirect href="/login" />;
  if (!allowed) return <Redirect href="/jelenleti-iv" />;

  const shown =
    sheet.data && sheet.data.userId === userId && sheet.data.month === month
      ? sheet.data
      : null;

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            refreshing={sheet.isRefetching}
            onRefresh={() => void sheet.refetch()}
          />
        }
      >
        <Text style={styles.title}>{params.name ?? "Jelenléti ív"}</Text>
        <Text style={styles.hint}>
          A heti munkarendből és a naptárból töltődik ki. Egy napra koppintva
          jelölhető a betegség, a szabadság, a szabadnap vagy az eltérő
          munkaidő.
        </Text>

        <View style={styles.monthRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Előző hónap"
            onPress={() => setMonth(shiftMonth(month, -1))}
            style={styles.monthButton}
          >
            <Text style={styles.monthButtonText}>‹</Text>
          </Pressable>
          <Text style={styles.monthLabel}>{monthLabel(month)}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Következő hónap"
            onPress={() => setMonth(shiftMonth(month, 1))}
            style={styles.monthButton}
          >
            <Text style={styles.monthButtonText}>›</Text>
          </Pressable>
        </View>

        {sheet.isError ? (
          <Text style={styles.error}>
            {sheet.error instanceof Error
              ? sheet.error.message
              : "A jelenléti ív nem tölthető be."}
          </Text>
        ) : !shown ? (
          <ActivityIndicator color={tokens.accent} />
        ) : (
          <>
            {shown.signedCopy ? (
              shown.signedCopy.differs ? (
                <View style={styles.alert}>
                  <Text style={styles.alertTitle}>
                    Az aláírásra nyomtatott példány óta a hónap megváltozott
                  </Text>
                  <Text style={styles.alertText}>
                    Aláírásra nyomtatva:{" "}
                    {formatBudapestDateTime(shown.signedCopy.printedAt)}. Új
                    nyomtatás és aláírás kell (a weben); a korábbi példány
                    megmarad.
                  </Text>
                </View>
              ) : (
                <Text style={styles.hint}>
                  Aláírásra nyomtatva:{" "}
                  {formatBudapestDateTime(shown.signedCopy.printedAt)}, azóta
                  változatlan.
                </Text>
              )
            ) : null}
            {shown.swapsDecree ? null : (
              <Text style={styles.hint}>
                Az áthelyezett munkanapok erre az évre még nincsenek a
                rendszerben: ezeket addig egyenként kell jelölni.
              </Text>
            )}
            <View style={styles.card}>
              {shown.rows.map((row) => (
                <Pressable
                  key={row.date}
                  accessibilityRole="button"
                  accessibilityLabel={`${dayLabel(row)} ${rowTimes(row)} ${rowNote(row)}`.trim()}
                  onPress={() =>
                    router.push({
                      pathname: "/jelenleti-iv/[userId]/[date]",
                      params: {
                        userId: shown.userId,
                        date: row.date,
                        name: params.name ?? "",
                      },
                    })
                  }
                  style={({ pressed }) => [
                    styles.dayRow,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.dayLabel}>{dayLabel(row)}</Text>
                  <Text style={styles.dayTimes}>{rowTimes(row)}</Text>
                  <Text style={styles.dayHours}>{rowHours(row)}</Text>
                  <Text style={styles.dayNote} numberOfLines={1}>
                    {rowNote(row)} ›
                  </Text>
                </Pressable>
              ))}
              <Text style={styles.total}>
                Ledolgozott: {formatHours(shown.totalMinutes)} óra · Betegség:{" "}
                {shown.sickDays} nap · Szabadság: {shown.leaveDays} nap
              </Text>
            </View>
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
    monthRow: { alignItems: "center", flexDirection: "row", gap: 12 },
    monthButton: {
      alignItems: "center",
      borderColor: t.border,
      borderRadius: 12,
      borderWidth: 1,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    monthButtonText: { color: t.textPrimary, fontSize: 20, fontWeight: "800" },
    monthLabel: {
      color: t.textPrimary,
      flex: 1,
      fontSize: 16,
      fontWeight: "800",
      textAlign: "center",
    },
    error: { color: t.danger, fontSize: 13 },
    alert: {
      borderColor: t.danger,
      borderRadius: 14,
      borderWidth: 1,
      gap: 4,
      padding: 12,
    },
    alertTitle: { color: t.danger, fontSize: 14, fontWeight: "800" },
    alertText: { color: t.textPrimary, fontSize: 13, lineHeight: 18 },
    card: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderRadius: 18,
      borderWidth: 1,
      padding: 12,
    },
    dayRow: {
      alignItems: "center",
      borderBottomColor: t.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 8,
      paddingVertical: 8,
    },
    dayLabel: {
      color: t.textPrimary,
      fontSize: 13,
      fontWeight: "700",
      width: 78,
    },
    dayTimes: { color: t.textPrimary, fontSize: 13, width: 92 },
    dayHours: { color: t.textSecondary, fontSize: 13, width: 40 },
    dayNote: { color: t.textSecondary, flex: 1, fontSize: 12 },
    pressed: { opacity: 0.6 },
    total: {
      color: t.textPrimary,
      fontSize: 13,
      fontWeight: "700",
      marginTop: 10,
    },
  });
}
