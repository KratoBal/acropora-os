import { useQuery } from "@tanstack/react-query";
import { Redirect, useRouter } from "expo-router";
import { useMemo } from "react";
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

import { getAttendanceEmployees } from "@/lib/api/attendance";
import { canManageAttendance } from "@/lib/attendance/presentation";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";

/**
 * JELENLÉTI ÍV, KEZELŐI OLDAL (t-20261130-jelenleti-iv-mobil): the web's Beállítások > Jelenléti ív employee picker on the
 * phone. Under `attendance.manage`: the entry on the profile shows only with it, and the server refuses every route without
 * it, so this screen is the picture, not the gate.
 */
export default function AttendanceEmployeesScreen() {
  const { status, user } = useAuth();
  const router = useRouter();
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);

  const allowed =
    status === "authenticated" && !!user && canManageAttendance(user);
  const employees = useQuery({
    queryKey: ["attendance-employees"],
    queryFn: getAttendanceEmployees,
    enabled: allowed,
  });

  if (status !== "authenticated" || !user) return <Redirect href="/login" />;

  if (!allowed)
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.container}>
          <Text style={styles.title}>Jelenléti ív</Text>
          <Text style={styles.hint}>
            A munkatársak jelenléti ívét a jelenléti ív kezelése jog nyitja meg.
          </Text>
        </View>
      </SafeAreaView>
    );

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            refreshing={employees.isRefetching}
            onRefresh={() => void employees.refetch()}
          />
        }
      >
        <Text style={styles.title}>Jelenléti ív</Text>
        <Text style={styles.hint}>
          Válassz munkatársat: bármely napja jelölhető, a korábbi hónapok is.
          Minden változás naplózva.
        </Text>

        {employees.isError ? (
          <Text style={styles.error}>
            {employees.error instanceof Error
              ? employees.error.message
              : "A munkatársak listája nem tölthető be."}
          </Text>
        ) : !employees.data ? (
          <ActivityIndicator color={tokens.accent} />
        ) : employees.data.items.length === 0 ? (
          <Text style={styles.hint}>Nincs munkatárs jelenléti ívvel.</Text>
        ) : (
          <View style={styles.card}>
            {employees.data.items.map((employee) => (
              <Pressable
                key={employee.id}
                accessibilityRole="button"
                accessibilityLabel={employee.displayName}
                onPress={() =>
                  router.push({
                    pathname: "/jelenleti-iv/[userId]",
                    params: {
                      userId: employee.id,
                      name: employee.displayName,
                    },
                  })
                }
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              >
                <Text style={styles.name}>
                  {employee.displayName}
                  {employee.isActive ? "" : " (inaktív)"}
                </Text>
                <Text style={styles.chevron}>›</Text>
              </Pressable>
            ))}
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
    error: { color: t.danger, fontSize: 13 },
    card: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderRadius: 18,
      borderWidth: 1,
      paddingHorizontal: 12,
    },
    row: {
      alignItems: "center",
      borderBottomColor: t.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      paddingVertical: 14,
    },
    name: { color: t.textPrimary, flex: 1, fontSize: 15, fontWeight: "700" },
    chevron: { color: t.textSecondary, fontSize: 18 },
    pressed: { opacity: 0.6 },
  });
}
