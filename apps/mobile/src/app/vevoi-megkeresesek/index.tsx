import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Redirect, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { SourcingStatusBadge } from "@/components/sourcing/SourcingParts";
import { ApiError } from "@/lib/api/client";
import {
  getSourcingTurnCounts,
  listSourcingRequests,
  sourcingListSearch,
} from "@/lib/api/sourcing-requests";
import { useAuth } from "@/lib/auth/AuthProvider";
import { getSourcingCapabilities } from "@/lib/auth/webshop-authorization";
import {
  formatDaysAgo,
  formatForint,
  readSourcingTabPage,
  SOURCING_LOAD_FAILED_TEXT,
  SOURCING_TABS,
  sourcingCustomerName,
  sourcingDelay,
  sourcingEmptyText,
  sourcingItemSubject,
  sourcingLastMove,
  sourcingLeadItem,
  sourcingNextStepText,
  sourcingQuotedTotal,
  sourcingTabSources,
  type SourcingPagePosition,
  type SourcingTab,
} from "@/lib/sourcing/presentation";
import {
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_TURN_LABELS,
} from "@/lib/sourcing/rules";
import type { SourcingRequestSummary } from "@/lib/sourcing/types";
import type { ThemeTokens } from "@/lib/theme/tokens";
import { useAppTheme } from "@/lib/theme/useAppTheme";

const TAB_LABELS: Record<SourcingTab, string> = {
  ...SOURCING_TURN_LABELS,
  ALL: "Mind",
};

/**
 * VEVŐI MEGKERESÉSEK ON THE PHONE, THE LIST (task beszerzes-s3; Picasso's plan, exchange/beszerzestamogatas/design-s2,
 * the 390 px pictures). Grouped by WHOSE TURN it is, with the server's counts; under "Rám vár" the late and still requests
 * first. One card per customer: name and badge, the request, the next step with the channel, the price and the time or
 * the red delay. The "+ Új" button floats bottom right.
 *
 * A failed load is never an empty list: the counts say "?" and a red band says the load failed (Picasso: Luca would
 * think she has nothing to do). Visibility comes from the server's menu (`sourcing-requests`); the screen checks the
 * right itself too, because a deep link can reach it without the tile.
 */
export default function SourcingListScreen() {
  const router = useRouter();
  const { status, user } = useAuth();
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const capabilities = user ? getSourcingCapabilities(user) : null;
  const [tab, setTab] = useState<SourcingTab>("MINE");
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setTimeout(() => setApplied(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const enabled = Boolean(capabilities?.sourcingView);
  const sources = sourcingTabSources(tab);
  const list = useInfiniteQuery({
    queryKey: ["sourcing-requests", "list", tab, applied],
    queryFn: ({ pageParam }) =>
      readSourcingTabPage<SourcingRequestSummary>(
        sources,
        pageParam,
        (source, cursor) =>
          listSourcingRequests(
            sourcingListSearch({
              ...sources[source],
              q: applied || undefined,
              cursor: cursor ?? undefined,
            }),
          ),
      ),
    initialPageParam: { source: 0, cursor: null } as SourcingPagePosition,
    getNextPageParam: (page) => page.next ?? undefined,
    enabled,
    retry: (failureCount, cause) =>
      !(cause instanceof ApiError && cause.status === 403) && failureCount < 2,
  });
  const counts = useQuery({
    queryKey: ["sourcing-requests", "turn-counts", applied],
    queryFn: () =>
      getSourcingTurnCounts(sourcingListSearch({ q: applied || undefined })),
    enabled,
  });

  const { refetch: refetchList } = list;
  const { refetch: refetchCounts } = counts;
  useFocusEffect(
    useCallback(() => {
      setNow(new Date());
      void refetchList();
      void refetchCounts();
    }, [refetchList, refetchCounts]),
  );

  if (status !== "authenticated" || !user || !capabilities)
    return <Redirect href="/login" />;

  if (!capabilities.sourcingView)
    return (
      <SafeAreaView style={styles.safeArea} edges={["bottom", "left", "right"]}>
        <View style={styles.centered}>
          <Text style={styles.errorTitle}>
            Nincs hozzáférésed a vevői megkeresésekhez
          </Text>
          <Text style={styles.errorText}>
            A megnyitáshoz sourcing.view jogosultság szükséges.
          </Text>
        </View>
      </SafeAreaView>
    );

  const failed = list.isError || counts.isError;
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  const attention = tab === "MINE" ? (counts.data?.ATTENTION ?? 0) : 0;
  const countOf = (key: SourcingTab) =>
    counts.isError || !counts.data
      ? counts.isError
        ? "?"
        : null
      : String(counts.data[key]);
  const empty = sourcingEmptyText(tab, applied !== "");

  return (
    <SafeAreaView style={styles.safeArea} edges={["bottom", "left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={list.isRefetching && !list.isFetchingNextPage}
            onRefresh={() => {
              setNow(new Date());
              void list.refetch();
              void counts.refetch();
            }}
            tintColor={tokens.accent}
          />
        }
      >
        <Text style={styles.eyebrow}>BOLT</Text>
        <Text style={styles.title} accessibilityRole="header">
          Vevői megkeresések
        </Text>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabs}
          accessibilityRole="tablist"
        >
          {SOURCING_TABS.map((key) => {
            const selected = tab === key;
            const count = countOf(key);
            const urgent =
              key === "MINE" &&
              count !== null &&
              count !== "0" &&
              count !== "?";
            return (
              <Pressable
                key={key}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${TAB_LABELS[key]}${count === null ? "" : `, ${count === "?" ? "nem ismert" : count}`}`}
                onPress={() => setTab(key)}
                style={[styles.tab, selected && styles.tabSelected]}
              >
                <Text
                  style={[styles.tabText, selected && styles.tabTextSelected]}
                >
                  {TAB_LABELS[key]}
                </Text>
                {count !== null ? (
                  <Text
                    style={[
                      styles.tabCount,
                      selected && styles.tabTextSelected,
                      urgent && !selected && styles.tabCountUrgent,
                    ]}
                  >
                    {count}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>

        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Keresés: vevő, termék, faj"
          placeholderTextColor={tokens.textSecondary}
          accessibilityLabel="Keresés vevőre, termékre vagy fajra"
          style={styles.input}
        />

        {failed ? (
          <View style={styles.failed} accessibilityRole="alert">
            <Text style={styles.failedText}>{SOURCING_LOAD_FAILED_TEXT}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void list.refetch();
                void counts.refetch();
              }}
              style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
            >
              <Text style={styles.retryText}>Újra</Text>
            </Pressable>
          </View>
        ) : null}

        {!failed && attention > 0 ? (
          <Text style={styles.attention} accessibilityLiveRegion="polite">
            {attention} megkeresés áll vagy késik: elöl állnak a listában.
          </Text>
        ) : null}

        {list.isPending && !failed ? (
          <ActivityIndicator color={tokens.accent} />
        ) : null}

        {!list.isPending && !failed && rows.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{empty.title}</Text>
            <Text style={styles.emptyText}>{empty.text}</Text>
          </View>
        ) : null}

        {failed
          ? null
          : rows.map((request) => {
              const lead = sourcingLeadItem(request);
              const delay = request.attention
                ? (request.items
                    .map((item) => sourcingDelay(item, now))
                    .find((found) => found !== null) ?? null)
                : null;
              const price = formatForint(sourcingQuotedTotal(request.items));
              const more = request.items.length - 1;
              return (
                <Pressable
                  key={request.id}
                  accessibilityRole="button"
                  onPress={() =>
                    router.push({
                      pathname: "/vevoi-megkeresesek/[id]",
                      params: { id: request.id },
                    })
                  }
                  style={({ pressed }) => [
                    styles.row,
                    delay && styles.rowLate,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.rowTop}>
                    <Text style={styles.rowName} numberOfLines={1}>
                      {sourcingCustomerName(request)}
                    </Text>
                    <SourcingStatusBadge status={lead.status} />
                  </View>
                  <Text style={styles.rowWhat} numberOfLines={2}>
                    {sourcingItemSubject(lead)}
                    {more > 0 ? ` +${more} tétel` : ""}
                  </Text>
                  <Text style={styles.rowNext} numberOfLines={1}>
                    {sourcingNextStepText(lead)} ·{" "}
                    {SOURCING_REQUEST_CHANNEL_LABELS[request.channel]}
                  </Text>
                  <View style={styles.rowBottom}>
                    {delay ? (
                      <Text style={styles.rowDelay}>
                        {delay.text}. {delay.action}.
                      </Text>
                    ) : (
                      <Text style={styles.rowMeta}>
                        {formatDaysAgo(sourcingLastMove(request), now)}
                      </Text>
                    )}
                    {price ? (
                      <Text style={styles.rowPrice} numberOfLines={1}>
                        {price}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}

        {list.hasNextPage && !failed ? (
          <Pressable
            accessibilityRole="button"
            disabled={list.isFetchingNextPage}
            onPress={() => void list.fetchNextPage()}
            style={({ pressed }) => [styles.more, pressed && styles.pressed]}
          >
            {list.isFetchingNextPage ? (
              <ActivityIndicator color={tokens.accent} />
            ) : (
              <Text style={styles.moreText}>Továbbiak betöltése</Text>
            )}
          </Pressable>
        ) : null}
      </ScrollView>

      {capabilities.sourcingManage ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Új megkeresés"
          onPress={() => router.push("/vevoi-megkeresesek/uj")}
          style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
        >
          <Text style={styles.fabText}>+ Új</Text>
        </Pressable>
      ) : null}
    </SafeAreaView>
  );
}

function createStyles(t: ThemeTokens) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: t.background },
    // room under the last card for the floating button
    container: { padding: 16, paddingBottom: 112, gap: 12 },
    centered: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      padding: 24,
    },
    eyebrow: {
      color: t.accent,
      fontSize: 10,
      fontWeight: "600",
      letterSpacing: 1,
    },
    title: { color: t.textPrimary, fontSize: 26, fontWeight: "900" },
    tabs: { gap: 8, paddingVertical: 2 },
    tab: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      minHeight: 44,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.surface,
      paddingHorizontal: 14,
    },
    tabSelected: { backgroundColor: t.accent, borderColor: t.accent },
    tabText: { color: t.textPrimary, fontWeight: "700", fontSize: 14 },
    tabTextSelected: { color: t.textOnAccent },
    tabCount: { color: t.textSecondary, fontWeight: "800", fontSize: 13 },
    // "Rám vár" with work in it: the amber of a to-do, as a ground under a dark number (the amber word alone is 3.1:1)
    tabCountUrgent: {
      color: t.textPrimary,
      backgroundColor: t.warningSoft,
      borderRadius: 8,
      overflow: "hidden",
      paddingHorizontal: 6,
    },
    input: {
      color: t.textPrimary,
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 10,
      minHeight: 44,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    failed: {
      borderLeftWidth: 4,
      borderLeftColor: t.danger,
      backgroundColor: t.surface,
      borderRadius: 10,
      padding: 12,
      gap: 10,
    },
    failedText: { color: t.danger, fontWeight: "700" },
    retry: {
      alignSelf: "flex-start",
      minHeight: 44,
      justifyContent: "center",
      borderRadius: 10,
      borderWidth: 1,
      borderColor: t.border,
      paddingHorizontal: 16,
    },
    retryText: { color: t.textPrimary, fontWeight: "800" },
    attention: {
      color: t.textPrimary,
      backgroundColor: t.warningSoft,
      borderRadius: 10,
      padding: 12,
      fontWeight: "600",
    },
    empty: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 14,
      padding: 16,
      gap: 4,
    },
    emptyTitle: { color: t.textPrimary, fontSize: 16, fontWeight: "800" },
    emptyText: { color: t.textSecondary },
    row: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 14,
      padding: 14,
      gap: 4,
    },
    // late or still: a red bar on the left, and the red words below say it too (never colour alone)
    rowLate: { borderLeftWidth: 4, borderLeftColor: t.danger },
    pressed: { opacity: 0.75 },
    rowTop: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
    },
    rowName: {
      color: t.textPrimary,
      fontSize: 16,
      fontWeight: "800",
      flexShrink: 1,
    },
    rowWhat: { color: t.textPrimary, fontSize: 14 },
    rowNext: { color: t.textSecondary, fontSize: 13 },
    rowBottom: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      gap: 8,
      marginTop: 2,
    },
    rowMeta: { color: t.textSecondary, fontSize: 12 },
    rowDelay: {
      color: t.danger,
      fontSize: 12,
      fontWeight: "700",
      flexShrink: 1,
    },
    // the price keeps its line: next to a long red delay "89 000 Ft" broke into "89 000 / Ft" (stage picture, 2026-12-15)
    rowPrice: {
      color: t.textPrimary,
      fontSize: 14,
      fontWeight: "800",
      flexShrink: 0,
    },
    more: {
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 10,
      borderWidth: 1,
      borderColor: t.border,
    },
    moreText: { color: t.textPrimary, fontWeight: "800" },
    errorTitle: { color: t.textPrimary, fontSize: 18, fontWeight: "900" },
    errorText: { color: t.textSecondary, marginTop: 6, textAlign: "center" },
    fab: {
      position: "absolute",
      right: 16,
      bottom: 24,
      minHeight: 52,
      minWidth: 88,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 26,
      backgroundColor: t.accent,
      paddingHorizontal: 20,
      elevation: 4,
      shadowColor: t.textPrimary,
      shadowOpacity: 0.2,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
    },
    fabPressed: { backgroundColor: t.accentPressed },
    fabText: { color: t.textOnAccent, fontSize: 16, fontWeight: "900" },
  });
}
