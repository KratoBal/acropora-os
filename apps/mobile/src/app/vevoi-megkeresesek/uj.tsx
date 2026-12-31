import { useQueryClient } from "@tanstack/react-query";
import { Redirect, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { SourcingPhotoPicker } from "@/components/sourcing/SourcingPhotos";
import type { PickedFile } from "@/lib/api/picked-image";
import {
  createSourcingRequest,
  searchSourcingCustomers,
  uploadSourcingItemPhotos,
} from "@/lib/api/sourcing-requests";
import { useAuth } from "@/lib/auth/AuthProvider";
import { getSourcingCapabilities } from "@/lib/auth/webshop-authorization";
import { sourcingLastChannelStore } from "@/lib/sourcing/last-channel-store";
import {
  parseForint,
  parseQuantity,
  sourcingCreateInput,
} from "@/lib/sourcing/presentation";
import {
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_REQUEST_CHANNELS,
  type SourcingRequestChannel,
} from "@/lib/sourcing/rules";
import type { SourcingCustomerMatch } from "@/lib/sourcing/types";
import type { ThemeTokens } from "@/lib/theme/tokens";
import { useAppTheme } from "@/lib/theme/useAppTheme";

/**
 * VEVŐI MEGKERESÉS, QUICK ENTRY ON THE PHONE (task beszerzes-s3; Picasso's plan, uj-390.png). The phone is the main use:
 * Luca enters a request from home. Three things are required: who (a name or a phone; an existing customer is offered
 * while typing, with `customers.view`), what (one line), and where it came from (big buttons, one tap, the last one used
 * chosen). The prices may wait. "Mentés" opens the new request, "Mentés és új" clears the form for the next one.
 *
 * SEVERAL ITEMS, EACH WITH ITS COUNT AND PHOTOS (beszerzes-kep, Luca 2026-12-15): "Tétel hozzáadása" adds a row; a row is
 * what they ask for, how many (1 by default), the optional prices and the photos (camera or gallery). The photos go after
 * the create, to the created item of the same row. If one fails, the request is already saved: the form empties (a second
 * "Mentés" would make it twice) and says which row's photos to add on the request's page.
 */
interface ItemRow {
  key: number;
  what: string;
  quantity: string;
  quoted: string;
  purchase: string;
  photos: PickedFile[];
}

/** The server's bound on one request's items. */
const MAX_ITEMS = 50;

function emptyRow(key: number): ItemRow {
  return { key, what: "", quantity: "1", quoted: "", purchase: "", photos: [] };
}

export default function SourcingCreateScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { status, user } = useAuth();
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const capabilities = user ? getSourcingCapabilities(user) : null;

  const [who, setWho] = useState("");
  const [customer, setCustomer] = useState<SourcingCustomerMatch | null>(null);
  const [matches, setMatches] = useState<SourcingCustomerMatch[]>([]);
  const nextKey = useRef(1);
  const [rows, setRows] = useState<ItemRow[]>([emptyRow(0)]);
  const [channel, setChannel] = useState<SourcingRequestChannel>(
    SOURCING_REQUEST_CHANNELS[0],
  );
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [photoProblem, setPhotoProblem] = useState<{
    requestId: string;
    lines: string[];
  } | null>(null);
  const whoRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    let alive = true;
    void sourcingLastChannelStore.get().then((stored) => {
      if (alive && stored) setChannel(stored);
    });
    return () => {
      alive = false;
    };
  }, []);

  const canSuggest = Boolean(capabilities?.customersView);
  const searching = canSuggest && !customer && who.trim().length >= 3;
  // an existing customer is offered while typing (a name or a phone, three characters on)
  useEffect(() => {
    const text = who.trim();
    if (!searching) return;
    let alive = true;
    const timer = setTimeout(() => {
      searchSourcingCustomers(text)
        .then((page) => {
          if (alive) setMatches(page.items.slice(0, 5));
        })
        // a failed suggestion is no suggestion: the typed name still saves
        .catch(() => {
          if (alive) setMatches([]);
        });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [searching, who]);
  const shownMatches = searching ? matches : [];

  if (status !== "authenticated" || !user || !capabilities)
    return <Redirect href="/login" />;

  if (!capabilities.sourcingManage)
    return (
      <SafeAreaView style={styles.safeArea} edges={["bottom", "left", "right"]}>
        <View style={styles.centered}>
          <Text style={styles.errorTitle}>Nem vehetsz fel megkeresést</Text>
          <Text style={styles.helper}>
            A felvételhez sourcing.manage jogosultság szükséges.
          </Text>
        </View>
      </SafeAreaView>
    );

  const parsed = rows.map((row) => ({
    row,
    whatMissing: row.what.trim() === "",
    quantity: parseQuantity(row.quantity),
    quotedPrice: parseForint(row.quoted),
    purchasePrice: parseForint(row.purchase),
  }));
  const whoMissing = !customer && who.trim() === "";
  const ready =
    !whoMissing &&
    parsed.every(
      (item) =>
        !item.whatMissing &&
        item.quantity !== undefined &&
        item.quotedPrice !== undefined &&
        item.purchasePrice !== undefined,
    );

  const updateRow = (key: number, change: Partial<ItemRow>) =>
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...change } : row)),
    );

  const save = async (andNew: boolean) => {
    setTried(true);
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    setPhotoProblem(null);
    try {
      const created = await createSourcingRequest(
        sourcingCreateInput({
          customer,
          who,
          channel,
          items: parsed.map((item) => ({
            what: item.row.what,
            quantity: item.quantity ?? 1,
            quotedPrice: item.quotedPrice ?? null,
            purchasePrice: item.purchasePrice ?? null,
          })),
        }),
      );
      void sourcingLastChannelStore.set(channel);
      // the photos, row by row, to the created item of the same row (the server keeps the form's order)
      const items = [...created.items].sort((a, b) => a.position - b.position);
      const lines: string[] = [];
      for (const [index, row] of rows.entries()) {
        if (!row.photos.length) continue;
        const item = items[index];
        try {
          if (!item) throw new Error("A tétel nem jött létre.");
          await uploadSourcingItemPhotos(created.id, item.id, row.photos);
        } catch (cause) {
          lines.push(
            `${index + 1}. tétel (${row.what.trim()}): ${
              cause instanceof Error
                ? cause.message
                : "a feltöltés nem sikerült"
            }`,
          );
        }
      }
      void queryClient.invalidateQueries({ queryKey: ["sourcing-requests"] });
      if (lines.length) {
        setPhotoProblem({ requestId: created.id, lines });
      } else if (!andNew) {
        queryClient.setQueryData(
          ["sourcing-requests", "detail", created.id],
          created,
        );
        router.replace({
          pathname: "/vevoi-megkeresesek/[id]",
          params: { id: created.id },
        });
        return;
      } else {
        setSaved(
          `Mentve: ${customer?.displayName ?? who.trim()}, ${rows
            .map((row) => row.what.trim())
            .join(", ")}.`,
        );
      }
      setWho("");
      setCustomer(null);
      setRows([emptyRow(nextKey.current++)]);
      setTried(false);
      whoRef.current?.focus();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A mentés nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["bottom", "left", "right"]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.container}
          keyboardShouldPersistTaps="handled"
        >
          {saved ? (
            <Text style={styles.saved} accessibilityLiveRegion="polite">
              {saved}
            </Text>
          ) : null}

          <View style={styles.field}>
            <Text style={styles.label}>Vevő</Text>
            {customer ? (
              <View style={styles.chosen}>
                <View style={styles.flexShrink}>
                  <Text style={styles.chosenName}>{customer.displayName}</Text>
                  {customer.phone || customer.email ? (
                    <Text style={styles.helper}>
                      {customer.phone ?? customer.email}
                    </Text>
                  ) : null}
                </View>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setCustomer(null);
                    whoRef.current?.focus();
                  }}
                  style={({ pressed }) => [
                    styles.secondary,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.secondaryText}>Másik vevő</Text>
                </Pressable>
              </View>
            ) : (
              <TextInput
                ref={whoRef}
                value={who}
                onChangeText={setWho}
                placeholder="Név vagy telefonszám"
                placeholderTextColor={tokens.textSecondary}
                accessibilityLabel="Vevő: név vagy telefonszám"
                autoCapitalize="words"
                autoCorrect={false}
                maxLength={200}
                style={[
                  styles.input,
                  tried && whoMissing && styles.inputInvalid,
                ]}
              />
            )}
            {shownMatches.length ? (
              <View style={styles.matches}>
                <Text style={styles.helper}>Meglévő vevő:</Text>
                {shownMatches.map((match) => (
                  <Pressable
                    key={match.id}
                    accessibilityRole="button"
                    onPress={() => {
                      setCustomer(match);
                      setMatches([]);
                    }}
                    style={({ pressed }) => [
                      styles.match,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.matchName}>{match.displayName}</Text>
                    {match.phone || match.email ? (
                      <Text style={styles.helper}>
                        {match.phone ?? match.email}
                      </Text>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            ) : null}
            {tried && whoMissing ? (
              <Text style={styles.invalid}>
                Add meg a vevő nevét vagy telefonszámát.
              </Text>
            ) : null}
          </View>

          {parsed.map((item, index) => (
            <View
              key={item.row.key}
              style={styles.itemRow}
              accessibilityLabel={`${index + 1}. tétel`}
            >
              <View style={styles.itemTop}>
                <Text style={styles.label}>
                  {rows.length > 1
                    ? `${index + 1}. tétel: mit keres?`
                    : "Mit keres?"}
                </Text>
                {rows.length > 1 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${index + 1}. tétel törlése`}
                    disabled={busy}
                    onPress={() =>
                      setRows((current) =>
                        current.filter((row) => row.key !== item.row.key),
                      )
                    }
                    style={({ pressed }) => [
                      styles.plain,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.secondaryText}>Törlés</Text>
                  </Pressable>
                ) : null}
              </View>
              <View style={styles.prices}>
                <TextInput
                  value={item.row.what}
                  onChangeText={(value) =>
                    updateRow(item.row.key, { what: value })
                  }
                  placeholder="Például: Acropora millepora, 5 cm"
                  placeholderTextColor={tokens.textSecondary}
                  accessibilityLabel={`${index + 1}. tétel: mit keres a vevő`}
                  maxLength={500}
                  style={[
                    styles.input,
                    styles.flex,
                    tried && item.whatMissing && styles.inputInvalid,
                  ]}
                />
                <TextInput
                  value={item.row.quantity}
                  onChangeText={(value) =>
                    updateRow(item.row.key, { quantity: value })
                  }
                  placeholder="db"
                  placeholderTextColor={tokens.textSecondary}
                  accessibilityLabel={`${index + 1}. tétel: mennyiség, darab`}
                  keyboardType="number-pad"
                  maxLength={6}
                  style={[
                    styles.input,
                    styles.quantity,
                    item.quantity === undefined && styles.inputInvalid,
                  ]}
                />
              </View>
              {tried && item.whatMissing ? (
                <Text style={styles.invalid}>
                  Írd le egy sorban, mit keres.
                </Text>
              ) : null}
              {item.quantity === undefined ? (
                <Text style={styles.invalid}>
                  A mennyiség egész szám, legalább 1.
                </Text>
              ) : null}
              <View style={styles.prices}>
                <View style={[styles.field, styles.flex]}>
                  <Text style={styles.helper}>Vevőnek mondott egységár</Text>
                  <TextInput
                    value={item.row.quoted}
                    onChangeText={(value) =>
                      updateRow(item.row.key, { quoted: value })
                    }
                    placeholder="Ft"
                    placeholderTextColor={tokens.textSecondary}
                    accessibilityLabel={`${index + 1}. tétel: vevőnek mondott egységár, nem kötelező`}
                    keyboardType="number-pad"
                    style={[
                      styles.input,
                      item.quotedPrice === undefined && styles.inputInvalid,
                    ]}
                  />
                </View>
                <View style={[styles.field, styles.flex]}>
                  <Text style={styles.helper}>Beszerzési egységár</Text>
                  <TextInput
                    value={item.row.purchase}
                    onChangeText={(value) =>
                      updateRow(item.row.key, { purchase: value })
                    }
                    placeholder="Ft"
                    placeholderTextColor={tokens.textSecondary}
                    accessibilityLabel={`${index + 1}. tétel: beszerzési egységár, nem kötelező`}
                    keyboardType="number-pad"
                    style={[
                      styles.input,
                      item.purchasePrice === undefined && styles.inputInvalid,
                    ]}
                  />
                </View>
              </View>
              {item.quotedPrice === undefined ||
              item.purchasePrice === undefined ? (
                <Text style={styles.invalid}>
                  Az ár egész forint legyen, például 24 000.
                </Text>
              ) : null}
              <SourcingPhotoPicker
                label={`${index + 1}. tétel`}
                files={item.row.photos}
                disabled={busy}
                onChange={(photos) => updateRow(item.row.key, { photos })}
              />
            </View>
          ))}
          {rows.length < MAX_ITEMS ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() =>
                setRows((current) => [...current, emptyRow(nextKey.current++)])
              }
              style={({ pressed }) => [
                styles.secondary,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.secondaryText}>+ Tétel hozzáadása</Text>
            </Pressable>
          ) : null}

          <View style={styles.field}>
            <Text style={styles.label}>Hol jött a kérés?</Text>
            <View style={styles.channels} accessibilityRole="radiogroup">
              {SOURCING_REQUEST_CHANNELS.map((key) => {
                const selected = channel === key;
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="radio"
                    accessibilityState={{ selected, checked: selected }}
                    onPress={() => setChannel(key)}
                    style={({ pressed }) => [
                      styles.channel,
                      selected && styles.channelSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text
                      style={[
                        styles.channelText,
                        selected && styles.channelTextSelected,
                      ]}
                    >
                      {SOURCING_REQUEST_CHANNEL_LABELS[key]}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {error ? (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
          {photoProblem ? (
            <View style={styles.problem} accessibilityRole="alert">
              <Text style={styles.problemTitle}>
                A megkeresés elmentve, de nem minden kép töltődött fel:
              </Text>
              {photoProblem.lines.map((line) => (
                <Text key={line} style={styles.helper}>
                  {line}
                </Text>
              ))}
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  router.replace({
                    pathname: "/vevoi-megkeresesek/[id]",
                    params: { id: photoProblem.requestId },
                  })
                }
                style={({ pressed }) => [
                  styles.secondary,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.secondaryText}>
                  Megnyitom, és ott pótolom
                </Text>
              </Pressable>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void save(false)}
            style={({ pressed }) => [
              styles.primary,
              pressed && styles.primaryPressed,
              busy && styles.disabled,
            ]}
          >
            {busy ? (
              <ActivityIndicator color={tokens.textOnAccent} />
            ) : (
              <Text style={styles.primaryText}>Mentés</Text>
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void save(true)}
            style={({ pressed }) => [
              styles.secondary,
              styles.secondaryWide,
              pressed && styles.pressed,
              busy && styles.disabled,
            ]}
          >
            <Text style={styles.secondaryText}>Mentés és új</Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function createStyles(t: ThemeTokens) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: t.background },
    flex: { flex: 1 },
    flexShrink: { flexShrink: 1 },
    container: { padding: 16, paddingBottom: 48, gap: 16 },
    centered: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      padding: 24,
      gap: 6,
    },
    field: { gap: 6 },
    label: { color: t.textPrimary, fontSize: 14, fontWeight: "700" },
    helper: { color: t.textSecondary, fontSize: 13 },
    input: {
      color: t.textPrimary,
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 10,
      minHeight: 48,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 16,
    },
    inputInvalid: { borderColor: t.danger, borderWidth: 2 },
    invalid: { color: t.danger, fontSize: 13, fontWeight: "600" },
    chosen: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      backgroundColor: t.surface,
      borderColor: t.accent,
      borderWidth: 1,
      borderRadius: 10,
      padding: 12,
    },
    chosenName: { color: t.textPrimary, fontSize: 16, fontWeight: "800" },
    matches: { gap: 6 },
    match: {
      minHeight: 44,
      justifyContent: "center",
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    matchName: { color: t.textPrimary, fontWeight: "700" },
    channels: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    channel: {
      flexGrow: 1,
      flexBasis: "45%",
      minHeight: 48,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 10,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.surface,
      paddingHorizontal: 10,
    },
    channelSelected: { backgroundColor: t.accent, borderColor: t.accent },
    channelText: {
      color: t.textPrimary,
      fontWeight: "700",
      textAlign: "center",
    },
    channelTextSelected: { color: t.textOnAccent },
    prices: { flexDirection: "row", gap: 10 },
    quantity: { width: 84, textAlign: "center" },
    itemRow: {
      gap: 8,
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 12,
      padding: 12,
    },
    itemTop: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
    },
    plain: {
      minHeight: 44,
      justifyContent: "center",
      paddingHorizontal: 8,
    },
    problem: {
      gap: 6,
      backgroundColor: t.surface,
      borderLeftColor: t.danger,
      borderLeftWidth: 4,
      borderRadius: 10,
      padding: 12,
    },
    problemTitle: { color: t.danger, fontWeight: "800" },
    saved: {
      color: t.success,
      backgroundColor: t.successSoft,
      borderRadius: 10,
      padding: 12,
      fontWeight: "700",
    },
    error: {
      color: t.danger,
      backgroundColor: t.surface,
      borderLeftColor: t.danger,
      borderLeftWidth: 4,
      borderRadius: 10,
      padding: 12,
    },
    primary: {
      minHeight: 52,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
      backgroundColor: t.accent,
    },
    primaryPressed: { backgroundColor: t.accentPressed },
    primaryText: { color: t.textOnAccent, fontSize: 16, fontWeight: "900" },
    secondary: {
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 10,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.surface,
      paddingHorizontal: 14,
    },
    secondaryWide: { minHeight: 52, borderRadius: 12 },
    secondaryText: { color: t.textPrimary, fontWeight: "800" },
    pressed: { opacity: 0.75 },
    disabled: { opacity: 0.5 },
    errorTitle: { color: t.textPrimary, fontSize: 18, fontWeight: "900" },
  });
}
