import { useQuery } from "@tanstack/react-query";
import { Redirect, useRouter } from "expo-router";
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

import { getMyAttendanceSheet } from "@/lib/api/attendance";
import {
  budapestToday,
  dayLabel,
  formatBudapestDateTime,
  formatHours,
  hasAttendanceSheet,
  monthLabel,
  myAttendanceKey,
  OWN_MONTH_CLOSED,
  rowHours,
  rowNote,
  rowTimes,
  shiftMonth,
} from "@/lib/attendance/presentation";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";

/**
 * JELENLÉTI ÍVEM (os-jelenleti-iv, S3b; t-20261201-jelenleti-sajat-nap): the employee's own month on the phone. Every day
 * of a month not yet printed for signature opens its day screen, back to the past and ahead (other times, sick, leave, day
 * off, and a note); a closed month says why and opens nothing. The server checks the same rules again. Reached from
 * Beállítások, like the web's user menu: it needs no right.
 */
export default function OwnAttendanceScreen() {
  const { status, user } = useAuth();
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const today = budapestToday(new Date());
  const [month, setMonth] = useState(today.slice(0, 7));
  const router = useRouter();

  const enabled =
    status === "authenticated" && !!user && hasAttendanceSheet(user.role);
  const sheet = useQuery({
    queryKey: myAttendanceKey(month),
    queryFn: () => getMyAttendanceSheet(month),
    enabled,
  });

  if (status !== "authenticated" || !user) return <Redirect href="/login" />;

  if (!hasAttendanceSheet(user.role))
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.container}>
          <Text style={styles.title}>Jelenléti ívem</Text>
          <Text style={styles.hint}>
            Ehhez a fiókhoz nem tartozik jelenléti ív: partner- és gépi fióknak
            nincs.
          </Text>
        </View>
      </SafeAreaView>
    );

  const data = sheet.data && sheet.data.month === month ? sheet.data : null;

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
        <Text style={styles.title}>Jelenléti ívem</Text>
        <Text style={styles.hint}>
          A napjaidat (érkezés, távozás, betegség, szabadság, szabadnap) és a
          megjegyzéseidet visszamenőleg és előre is rögzítheted, amíg a hónapot
          aláírásra ki nem nyomtatják. Minden módosítás naplózva van.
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
        ) : !data ? (
          <ActivityIndicator color={tokens.accent} />
        ) : (
          <View style={styles.card}>
            {data.signedCopy ? (
              <Text style={styles.closed}>
                Aláírásra nyomtatva:{" "}
                {formatBudapestDateTime(data.signedCopy.printedAt)}.{" "}
                {OWN_MONTH_CLOSED}
              </Text>
            ) : null}
            {data.rows.map((row) => {
              const editable = !data.signedCopy;
              return (
                <Pressable
                  key={row.date}
                  accessibilityRole={editable ? "button" : undefined}
                  accessibilityLabel={`${dayLabel(row)} ${rowTimes(row)} ${rowNote(row)}`.trim()}
                  disabled={!editable}
                  onPress={() =>
                    router.push({
                      pathname: "/jelenleti-ivem/[date]",
                      params: { date: row.date },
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
                    {rowNote(row)}
                    {editable ? "  ›" : ""}
                  </Text>
                </Pressable>
              );
            })}
            <Text style={styles.total}>
              Ledolgozott: {formatHours(data.totalMinutes)} óra · Betegség:{" "}
              {data.sickDays} nap · Szabadság: {data.leaveDays} nap
            </Text>
          </View>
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
    closed: {
      color: t.textSecondary,
      fontSize: 13,
      lineHeight: 18,
      paddingBottom: 8,
    },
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
