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

import {
  createSourcingRequest,
  searchSourcingCustomers,
} from "@/lib/api/sourcing-requests";
import { useAuth } from "@/lib/auth/AuthProvider";
import { getSourcingCapabilities } from "@/lib/auth/webshop-authorization";
import { sourcingLastChannelStore } from "@/lib/sourcing/last-channel-store";
import { parseForint, sourcingCreateInput } from "@/lib/sourcing/presentation";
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
 */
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
  const [what, setWhat] = useState("");
  const [channel, setChannel] = useState<SourcingRequestChannel>(
    SOURCING_REQUEST_CHANNELS[0],
  );
  const [quoted, setQuoted] = useState("");
  const [purchase, setPurchase] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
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

  const quotedPrice = parseForint(quoted);
  const purchasePrice = parseForint(purchase);
  const whoMissing = !customer && who.trim() === "";
  const whatMissing = what.trim() === "";
  const ready =
    !whoMissing &&
    !whatMissing &&
    quotedPrice !== undefined &&
    purchasePrice !== undefined;

  const save = async (andNew: boolean) => {
    setTried(true);
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const created = await createSourcingRequest(
        sourcingCreateInput({
          customer,
          who,
          what,
          channel,
          quotedPrice: quotedPrice ?? null,
          purchasePrice: purchasePrice ?? null,
        }),
      );
      void sourcingLastChannelStore.set(channel);
      void queryClient.invalidateQueries({ queryKey: ["sourcing-requests"] });
      if (!andNew) {
        queryClient.setQueryData(
          ["sourcing-requests", "detail", created.id],
          created,
        );
        router.replace({
          pathname: "/vevoi-megkeresesek/[id]",
          params: { id: created.id },
        });
        return;
      }
      setSaved(
        `Mentve: ${customer?.displayName ?? who.trim()}, ${what.trim()}.`,
      );
      setWho("");
      setCustomer(null);
      setWhat("");
      setQuoted("");
      setPurchase("");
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

          <View style={styles.field}>
            <Text style={styles.label}>Mit keres?</Text>
            <TextInput
              value={what}
              onChangeText={setWhat}
              placeholder="Például: Acropora millepora, 5 cm"
              placeholderTextColor={tokens.textSecondary}
              accessibilityLabel="Mit keres a vevő"
              maxLength={500}
              style={[
                styles.input,
                tried && whatMissing && styles.inputInvalid,
              ]}
            />
            {tried && whatMissing ? (
              <Text style={styles.invalid}>Írd le egy sorban, mit keres.</Text>
            ) : null}
          </View>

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

          <View style={styles.prices}>
            <View style={[styles.field, styles.flex]}>
              <Text style={styles.label}>
                Vevőnek mondott ár (nem kötelező)
              </Text>
              <TextInput
                value={quoted}
                onChangeText={setQuoted}
                placeholder="Ft"
                placeholderTextColor={tokens.textSecondary}
                accessibilityLabel="Vevőnek mondott ár, nem kötelező"
                keyboardType="number-pad"
                style={[
                  styles.input,
                  quotedPrice === undefined && styles.inputInvalid,
                ]}
              />
            </View>
            <View style={[styles.field, styles.flex]}>
              <Text style={styles.label}>Beszerzési ár (nem kötelező)</Text>
              <TextInput
                value={purchase}
                onChangeText={setPurchase}
                placeholder="Ft"
                placeholderTextColor={tokens.textSecondary}
                accessibilityLabel="Beszerzési ár, nem kötelező"
                keyboardType="number-pad"
                style={[
                  styles.input,
                  purchasePrice === undefined && styles.inputInvalid,
                ]}
              />
            </View>
          </View>
          {quotedPrice === undefined || purchasePrice === undefined ? (
            <Text style={styles.invalid}>
              Az ár egész forint legyen, például 24 000.
            </Text>
          ) : null}

          {error ? (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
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
