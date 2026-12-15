import DateTimePicker, {
  type DateTimePickerEvent,
} from "@react-native-community/datetimepicker";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import { useMemo, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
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
import { SourcingItemPhotos } from "@/components/sourcing/SourcingPhotos";
import { ApiError } from "@/lib/api/client";
import {
  addSourcingNote,
  changeSourcingItemStatus,
  deleteSourcingItemPhoto,
  getSourcingRequest,
  listSourcingPhotos,
  updateSourcingItem,
  uploadSourcingItemPhotos,
} from "@/lib/api/sourcing-requests";
import { useAuth } from "@/lib/auth/AuthProvider";
import { getSourcingCapabilities } from "@/lib/auth/webshop-authorization";
import {
  budapestDayKey,
  formatForint,
  formatLogTime,
  formatShortDay,
  parseForint,
  sourcingCustomerName,
  sourcingDelay,
  sourcingItemSubject,
  sourcingLogText,
  sourcingProgressText,
  sourcingPriceText,
  sourcingQuotedTotal,
  sourcingStepNeedsPanel,
} from "@/lib/sourcing/presentation";
import {
  isSourcingItemClosed,
  SOURCING_ITEM_STATUS_LABELS,
  SOURCING_LOST_REASON_CHOICES,
  SOURCING_LOST_REASON_LABELS,
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_STEP_ACTION_LABELS,
  SOURCING_WAY,
  sourcingItemNextStatuses,
  sourcingItemNextStep,
  sourcingStatusNeedsQuotedPrice,
  type SourcingItemStatus,
  type SourcingLostReason,
} from "@/lib/sourcing/rules";
import type {
  SourcingRequestDetail,
  SourcingRequestItemView,
  SourcingStatusInput,
} from "@/lib/sourcing/types";
import type { ThemeTokens } from "@/lib/theme/tokens";
import { useAppTheme } from "@/lib/theme/useAppTheme";

/** What opens under an item: a step that asks first, the closing, or the other statuses. */
type Panel =
  | { kind: "step"; itemId: string; to: SourcingItemStatus }
  | { kind: "lost"; itemId: string }
  | { kind: "other"; itemId: string }
  | null;

/**
 * VEVŐI MEGKERESÉS, THE DETAIL ON THE PHONE (task beszerzes-s3; Picasso's plan, adatlap-390.png and lezaras-390.png).
 * The items one under the other, each with its badge, prices, the eight-step bar, "6 / 8 · …" and ONE main button for the
 * next step (no status list to pick from); "Nem valósult meg" beside it, and the other statuses behind "Más állapotba".
 * A step that needs something (the price, the expected day, the reason) opens a panel under the item instead of a modal:
 * this app opens no `<Modal>` (worksheets/send-for-signature). Every step writes a log row on the server; the log stands
 * below with who and when, and a note field. The buttons come from the shared rules (`@/lib/sourcing/rules`), the same the
 * API checks with; a 409 (the item moved meanwhile) reloads the request.
 */
export default function SourcingDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { status, user } = useAuth();
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const capabilities = user ? getSourcingCapabilities(user) : null;
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const now = useMemo(() => new Date(), []);

  const queryKey = ["sourcing-requests", "detail", id] as const;
  const detail = useQuery({
    queryKey,
    queryFn: () => getSourcingRequest(id),
    enabled: Boolean(id && capabilities?.sourcingView),
    retry: (failureCount, cause) =>
      !(
        cause instanceof ApiError &&
        (cause.status === 403 || cause.status === 404)
      ) && failureCount < 2,
  });

  // the items' photos (beszerzes-kep): one read for the whole request; a failure here leaves the request readable
  const photosKey = ["sourcing-requests", "photos", id] as const;
  const photos = useQuery({
    queryKey: photosKey,
    queryFn: () => listSourcingPhotos(id),
    enabled: Boolean(id && capabilities?.sourcingView),
  });

  if (status !== "authenticated" || !user || !capabilities)
    return <Redirect href="/login" />;
  if (!capabilities.sourcingView) return <Redirect href="/" />;

  /** One write: the answer is the whole fresh request; on a 409 the request is read again. */
  const write = async (
    action: () => Promise<SourcingRequestDetail>,
  ): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    try {
      queryClient.setQueryData(queryKey, await action());
      void queryClient.invalidateQueries({
        queryKey: ["sourcing-requests", "list"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["sourcing-requests", "turn-counts"],
      });
      return true;
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "A mentés nem sikerült.",
      );
      if (cause instanceof ApiError && cause.status === 409)
        void detail.refetch();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const step = (
    item: SourcingRequestItemView,
    input: Omit<SourcingStatusInput, "fromStatus">,
  ) =>
    write(() =>
      changeSourcingItemStatus(id, item.id, {
        ...input,
        fromStatus: item.status,
      }),
    );

  const startStep = (item: SourcingRequestItemView, to: SourcingItemStatus) => {
    setActionError(null);
    if (to === "LOST") setPanel({ kind: "lost", itemId: item.id });
    else if (sourcingStepNeedsPanel(item, to))
      setPanel({ kind: "step", itemId: item.id, to });
    else
      void step(item, { status: to }).then((ok) => {
        if (ok) setPanel(null);
      });
  };

  const data = detail.data;
  const forbidden =
    detail.error instanceof ApiError &&
    (detail.error.status === 403 || detail.error.status === 404);

  return (
    <SafeAreaView style={styles.safeArea} edges={["bottom", "left", "right"]}>
      <Stack.Screen
        options={{ title: data ? sourcingCustomerName(data) : "Megkeresés" }}
      />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.container}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={detail.isRefetching}
              onRefresh={() => {
                void detail.refetch();
                void photos.refetch();
              }}
              tintColor={tokens.accent}
            />
          }
        >
          {detail.isPending ? (
            <ActivityIndicator color={tokens.accent} />
          ) : null}

          {detail.isError ? (
            <View style={styles.failed} accessibilityRole="alert">
              <Text style={styles.failedText}>
                {forbidden
                  ? "Ez a megkeresés nem található, vagy nincs hozzá jogod."
                  : "A megkeresés nem töltődött be."}
              </Text>
              {forbidden ? null : (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void detail.refetch()}
                  style={({ pressed }) => [
                    styles.secondary,
                    styles.alignStart,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.secondaryText}>Újra</Text>
                </Pressable>
              )}
            </View>
          ) : null}

          {data ? (
            <>
              <View style={styles.header}>
                <Text style={styles.title} accessibilityRole="header">
                  {sourcingCustomerName(data)}
                </Text>
                <Text style={styles.meta}>
                  {[
                    SOURCING_REQUEST_CHANNEL_LABELS[data.channel],
                    `beérkezett ${formatShortDay(data.receivedAt)}`,
                    data.owner ? `felelős: ${data.owner.name}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>

              {actionError ? (
                <Text style={styles.actionError} accessibilityRole="alert">
                  {actionError}
                </Text>
              ) : null}

              <Text style={styles.section}>Tételek</Text>
              {photos.isError ? (
                <Text style={styles.actionError} accessibilityRole="alert">
                  A tételek képei nem töltődtek be. Húzd le a frissítéshez.
                </Text>
              ) : null}
              {data.items.map((item, index) => (
                <ItemCard
                  key={item.id}
                  photos={
                    <SourcingItemPhotos
                      requestId={id}
                      itemId={item.id}
                      label={`${index + 1}. tétel`}
                      photos={(photos.data?.items ?? []).filter(
                        (photo) => photo.itemId === item.id,
                      )}
                      canManage={capabilities.sourcingManage}
                      onUpload={async (files) => {
                        try {
                          await uploadSourcingItemPhotos(id, item.id, files);
                        } finally {
                          // a batch can fail half way (the server stores one by one): show what did get in
                          await queryClient.invalidateQueries({
                            queryKey: photosKey,
                          });
                        }
                      }}
                      onRemove={async (photo) => {
                        await deleteSourcingItemPhoto(id, item.id, photo.id);
                        await queryClient.invalidateQueries({
                          queryKey: photosKey,
                        });
                      }}
                    />
                  }
                  item={item}
                  now={now}
                  canManage={capabilities.sourcingManage}
                  busy={busy}
                  panel={panel?.itemId === item.id ? panel : null}
                  styles={styles}
                  tokens={tokens}
                  onStart={(to) => startStep(item, to)}
                  onOther={() =>
                    setPanel(
                      panel?.kind === "other" && panel.itemId === item.id
                        ? null
                        : { kind: "other", itemId: item.id },
                    )
                  }
                  onClose={() => setPanel(null)}
                  onStep={async (input, expectedArrivalOn) => {
                    // the expected day is an item field, not a step field: it is saved first, then the step goes
                    if (
                      expectedArrivalOn &&
                      !(await write(() =>
                        updateSourcingItem(id, item.id, { expectedArrivalOn }),
                      ))
                    )
                      return;
                    if (await step(item, input)) setPanel(null);
                  }}
                />
              ))}

              <Text style={styles.section}>Vevő</Text>
              <View style={styles.card}>
                <Text style={styles.cardTitle}>
                  {sourcingCustomerName(data)}
                </Text>
                {data.contactPhone ? (
                  <Pressable
                    accessibilityRole="link"
                    accessibilityLabel={`Hívás: ${data.contactPhone}`}
                    onPress={() =>
                      void Linking.openURL(
                        `tel:${data.contactPhone!.replace(/[^\d+]/g, "")}`,
                      )
                    }
                    style={({ pressed }) => [
                      styles.linkRow,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.link}>{data.contactPhone}</Text>
                  </Pressable>
                ) : null}
                {data.contactEmail ? (
                  <Text style={styles.body}>{data.contactEmail}</Text>
                ) : null}
                <Fact
                  label="Csatorna"
                  value={SOURCING_REQUEST_CHANNEL_LABELS[data.channel]}
                  styles={styles}
                />
                <Fact
                  label="Első megkeresés"
                  value={formatShortDay(data.receivedAt)}
                  styles={styles}
                />
                <Fact
                  label="Összesen (vevőnek mondott)"
                  value={formatForint(sourcingQuotedTotal(data.items)) ?? "–"}
                  styles={styles}
                />
                {data.note ? (
                  <Fact label="Megjegyzés" value={data.note} styles={styles} />
                ) : null}
              </View>

              <Text style={styles.section}>Napló</Text>
              <View style={styles.card}>
                {data.log.length === 0 ? (
                  <Text style={styles.meta}>Még nincs bejegyzés.</Text>
                ) : null}
                {data.log.map((entry) => (
                  <View key={entry.id} style={styles.logRow}>
                    <Text style={styles.logMeta}>
                      {formatLogTime(entry.createdAt)}
                      {entry.actor ? ` · ${entry.actor.name}` : ""}
                    </Text>
                    <Text style={styles.body}>
                      {sourcingLogText(entry, data.items)}
                    </Text>
                  </View>
                ))}
                {capabilities.sourcingManage ? (
                  <View style={styles.noteBox}>
                    <TextInput
                      value={note}
                      onChangeText={setNote}
                      placeholder="Jegyzet a naplóba"
                      placeholderTextColor={tokens.textSecondary}
                      accessibilityLabel="Jegyzet a naplóba"
                      maxLength={2000}
                      multiline
                      style={[styles.input, styles.noteInput]}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{
                        disabled: busy || note.trim() === "",
                      }}
                      disabled={busy || note.trim() === ""}
                      onPress={() => {
                        const text = note.trim();
                        void write(() => addSourcingNote(id, { text })).then(
                          (ok) => {
                            if (ok) setNote("");
                          },
                        );
                      }}
                      style={({ pressed }) => [
                        styles.secondary,
                        styles.alignStart,
                        pressed && styles.pressed,
                        (busy || note.trim() === "") && styles.disabled,
                      ]}
                    >
                      <Text style={styles.secondaryText}>Hozzáadás</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

type Styles = ReturnType<typeof createStyles>;

function Fact({
  label,
  value,
  styles,
}: {
  label: string;
  value: string;
  styles: Styles;
}) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.body}>{value}</Text>
    </View>
  );
}

/** The eight steps of the way: done dark green, the current one amber, the rest grey; the words below say the same. */
function StepBar({
  status,
  styles,
}: {
  status: SourcingItemStatus;
  styles: Styles;
}) {
  const at = SOURCING_WAY.indexOf(status);
  return (
    <View
      style={styles.stepBar}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {SOURCING_WAY.map((key, index) => (
        <View
          key={key}
          style={[
            styles.stepSegment,
            index < at && styles.stepDone,
            index === at && styles.stepNow,
          ]}
        />
      ))}
    </View>
  );
}

function ItemCard({
  item,
  now,
  canManage,
  busy,
  panel,
  styles,
  tokens,
  onStart,
  onOther,
  onClose,
  onStep,
  photos,
}: {
  /** The item's photos block (beszerzes-kep): the screen owns the calls. */
  photos?: ReactNode;
  item: SourcingRequestItemView;
  now: Date;
  canManage: boolean;
  busy: boolean;
  panel: Panel;
  styles: Styles;
  tokens: ThemeTokens;
  onStart: (to: SourcingItemStatus) => void;
  onOther: () => void;
  onClose: () => void;
  onStep: (
    input: Omit<SourcingStatusInput, "fromStatus">,
    expectedArrivalOn: string | null,
  ) => Promise<void>;
}) {
  const delay = sourcingDelay(item, now);
  const next = sourcingItemNextStep(item.status);
  const others = sourcingItemNextStatuses(item.status).filter(
    (to) => to !== next && to !== "LOST",
  );
  const open = !isSourcingItemClosed(item.status);
  // a price is per piece: with more than one, the line's amount too (Luca, 2026-12-15)
  const purchase = sourcingPriceText(item, item.purchasePrice);
  const quoted = sourcingPriceText(item, item.quotedPrice);
  const supplier = item.supplier?.name ?? item.supplierName;
  return (
    <View style={[styles.card, delay && styles.cardLate]}>
      <View style={styles.itemTop}>
        <Text style={styles.cardTitle}>{sourcingItemSubject(item)}</Text>
        <SourcingStatusBadge status={item.status} />
      </View>
      {delay ? (
        <Text style={styles.delay}>
          {delay.text}. {delay.action}.
        </Text>
      ) : null}
      {purchase || quoted || supplier || item.expectedArrivalOn ? (
        <View style={styles.facts}>
          {quoted ? (
            <Fact label="Vevőnek mondott" value={quoted} styles={styles} />
          ) : null}
          {purchase ? (
            <Fact label="Beszerzési" value={purchase} styles={styles} />
          ) : null}
          {supplier ? (
            <Fact label="Szállító" value={supplier} styles={styles} />
          ) : null}
          {item.expectedArrivalOn ? (
            <Fact
              label="Várható érkezés"
              value={formatShortDay(item.expectedArrivalOn)}
              styles={styles}
            />
          ) : null}
        </View>
      ) : null}
      {photos}
      {item.status !== "LOST" ? (
        <StepBar status={item.status} styles={styles} />
      ) : null}
      <Text style={styles.progress}>{sourcingProgressText(item)}</Text>
      {item.status === "LOST" && item.lostNote ? (
        <Text style={styles.meta}>{item.lostNote}</Text>
      ) : null}

      {canManage && !panel ? (
        <View style={styles.actions}>
          {next ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => onStart(next)}
              style={({ pressed }) => [
                styles.primary,
                pressed && styles.primaryPressed,
                busy && styles.disabled,
              ]}
            >
              <Text style={styles.primaryText}>
                {SOURCING_STEP_ACTION_LABELS[next]}
              </Text>
            </Pressable>
          ) : null}
          <View style={styles.secondaryRow}>
            {open ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => onStart("LOST")}
                style={({ pressed }) => [
                  styles.secondary,
                  styles.flex,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.secondaryText}>Nem valósult meg</Text>
              </Pressable>
            ) : null}
            {others.length ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: false }}
                disabled={busy}
                onPress={onOther}
                style={({ pressed }) => [
                  styles.secondary,
                  styles.flex,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.secondaryText}>Más állapotba</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      {canManage && panel?.kind === "other" ? (
        <View style={styles.panel}>
          <Text style={styles.panelTitle}>Más állapotba</Text>
          {others.map((to) => (
            <Pressable
              key={to}
              accessibilityRole="button"
              disabled={busy}
              onPress={() => onStart(to)}
              style={({ pressed }) => [
                styles.secondary,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.secondaryText}>
                {SOURCING_ITEM_STATUS_LABELS[to]}
              </Text>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={({ pressed }) => [styles.plain, pressed && styles.pressed]}
          >
            <Text style={styles.secondaryText}>Mégsem</Text>
          </Pressable>
        </View>
      ) : null}

      {canManage && panel?.kind === "step" ? (
        <StepPanel
          item={item}
          to={panel.to}
          busy={busy}
          styles={styles}
          tokens={tokens}
          onClose={onClose}
          onSend={onStep}
        />
      ) : null}

      {canManage && panel?.kind === "lost" ? (
        <LostPanel
          busy={busy}
          styles={styles}
          tokens={tokens}
          onClose={onClose}
          onSend={(lostReason, text) =>
            void onStep(
              {
                status: "LOST",
                lostReason,
                ...(text ? { text } : {}),
              },
              null,
            )
          }
        />
      ) : null}
    </View>
  );
}

/** A step that needs the told price (from PRICE_GIVEN on) or offers the expected day (ORDERED), with a remark. */
function StepPanel({
  item,
  to,
  busy,
  styles,
  tokens,
  onClose,
  onSend,
}: {
  item: SourcingRequestItemView;
  to: SourcingItemStatus;
  busy: boolean;
  styles: Styles;
  tokens: ThemeTokens;
  onClose: () => void;
  onSend: (
    input: Omit<SourcingStatusInput, "fromStatus">,
    expectedArrivalOn: string | null,
  ) => Promise<void>;
}) {
  const asksPrice = sourcingStatusNeedsQuotedPrice(to);
  const [price, setPrice] = useState(
    item.quotedPrice === null ? "" : String(item.quotedPrice),
  );
  const [day, setDay] = useState<string | null>(item.expectedArrivalOn);
  const [picking, setPicking] = useState(false);
  const [text, setText] = useState("");
  const parsed = parseForint(price);
  const ready = !asksPrice || (parsed !== undefined && parsed !== null);
  return (
    <View style={styles.panel}>
      <Text style={styles.panelTitle}>
        {SOURCING_STEP_ACTION_LABELS[to].replace("…", "")}
      </Text>
      {asksPrice ? (
        <View style={styles.fieldGap}>
          <Text style={styles.label}>Vevőnek mondott egységár</Text>
          <TextInput
            value={price}
            onChangeText={setPrice}
            placeholder="Ft"
            placeholderTextColor={tokens.textSecondary}
            accessibilityLabel="Vevőnek mondott egységár"
            keyboardType="number-pad"
            autoFocus
            style={[styles.input, parsed === undefined && styles.inputInvalid]}
          />
          {parsed === undefined ? (
            <Text style={styles.invalid}>
              Az ár egész forint legyen, például 24 000.
            </Text>
          ) : null}
        </View>
      ) : null}
      {to === "ORDERED" ? (
        <View style={styles.fieldGap}>
          <Text style={styles.label}>Várható érkezés (nem kötelező)</Text>
          <View style={styles.secondaryRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Várható érkezés: ${day ? formatShortDay(day) : "nincs megadva"}`}
              onPress={() => setPicking(true)}
              style={({ pressed }) => [
                styles.secondary,
                styles.flex,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.secondaryText}>
                {day ? formatShortDay(day) : "Nap választása"}
              </Text>
            </Pressable>
            {day ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setDay(item.expectedArrivalOn)}
                style={({ pressed }) => [
                  styles.plain,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.secondaryText}>Vissza</Text>
              </Pressable>
            ) : null}
          </View>
          {picking ? (
            <DateTimePicker
              value={day ? new Date(`${day}T12:00:00Z`) : new Date()}
              mode="date"
              onChange={(event: DateTimePickerEvent, picked?: Date) => {
                // Android closes the picker itself, iOS with the "Kész" below (the measurement screen's pattern)
                if (Platform.OS !== "ios") setPicking(false);
                if (event.type === "dismissed" || !picked) return;
                setDay(budapestDayKey(picked));
              }}
            />
          ) : null}
          {picking && Platform.OS === "ios" ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setPicking(false)}
              style={({ pressed }) => [styles.plain, pressed && styles.pressed]}
            >
              <Text style={styles.secondaryText}>Kész</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={styles.fieldGap}>
        <Text style={styles.label}>Megjegyzés a naplóba (nem kötelező)</Text>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholderTextColor={tokens.textSecondary}
          accessibilityLabel="Megjegyzés a naplóba, nem kötelező"
          maxLength={2000}
          style={styles.input}
        />
      </View>
      <PanelButtons
        busy={busy}
        ready={ready}
        confirm="Mentés"
        styles={styles}
        tokens={tokens}
        onClose={onClose}
        onConfirm={() =>
          void onSend(
            {
              status: to,
              ...(asksPrice && parsed !== item.quotedPrice
                ? { quotedPrice: parsed! }
                : {}),
              ...(text.trim() ? { text: text.trim() } : {}),
            },
            to === "ORDERED" && day && day !== item.expectedArrivalOn
              ? day
              : null,
          )
        }
      />
    </View>
  );
}

/** Closing as "Nem valósult meg": one of the three reasons (big buttons), and a remark to the log. */
function LostPanel({
  busy,
  styles,
  tokens,
  onClose,
  onSend,
}: {
  busy: boolean;
  styles: Styles;
  tokens: ThemeTokens;
  onClose: () => void;
  onSend: (reason: SourcingLostReason, text: string) => void;
}) {
  const [reason, setReason] = useState<SourcingLostReason | null>(null);
  const [text, setText] = useState("");
  return (
    <View style={styles.panel}>
      <Text style={styles.panelTitle}>Nem valósult meg. Miért?</Text>
      <View style={styles.fieldGap} accessibilityRole="radiogroup">
        {SOURCING_LOST_REASON_CHOICES.map((key) => {
          const selected = reason === key;
          return (
            <Pressable
              key={key}
              accessibilityRole="radio"
              accessibilityState={{ selected, checked: selected }}
              onPress={() => setReason(key)}
              style={({ pressed }) => [
                styles.secondary,
                styles.choice,
                selected && styles.choiceSelected,
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.secondaryText,
                  selected && styles.choiceTextSelected,
                ]}
              >
                {SOURCING_LOST_REASON_LABELS[key]}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.fieldGap}>
        <Text style={styles.label}>Jegyzet a naplóhoz (nem kötelező)</Text>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholderTextColor={tokens.textSecondary}
          accessibilityLabel="Jegyzet a naplóhoz, nem kötelező"
          maxLength={2000}
          style={styles.input}
        />
      </View>
      <PanelButtons
        busy={busy}
        ready={reason !== null}
        confirm="Lezárom"
        styles={styles}
        tokens={tokens}
        onClose={onClose}
        onConfirm={() => {
          if (reason) onSend(reason, text.trim());
        }}
      />
    </View>
  );
}

function PanelButtons({
  busy,
  ready,
  confirm,
  styles,
  tokens,
  onClose,
  onConfirm,
}: {
  busy: boolean;
  ready: boolean;
  confirm: string;
  styles: Styles;
  tokens: ThemeTokens;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const disabled = busy || !ready;
  return (
    <View style={styles.secondaryRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onConfirm}
        style={({ pressed }) => [
          styles.primary,
          styles.flex,
          pressed && styles.primaryPressed,
          disabled && styles.disabled,
        ]}
      >
        {busy ? (
          <ActivityIndicator color={tokens.textOnAccent} />
        ) : (
          <Text style={styles.primaryText}>{confirm}</Text>
        )}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={onClose}
        style={({ pressed }) => [
          styles.secondary,
          styles.flex,
          pressed && styles.pressed,
        ]}
      >
        <Text style={styles.secondaryText}>Mégsem</Text>
      </Pressable>
    </View>
  );
}

function createStyles(t: ThemeTokens) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: t.background },
    flex: { flex: 1 },
    container: { padding: 16, paddingBottom: 48, gap: 12 },
    header: { gap: 4 },
    title: { color: t.textPrimary, fontSize: 24, fontWeight: "900" },
    meta: { color: t.textSecondary, fontSize: 13 },
    section: {
      color: t.textPrimary,
      fontSize: 16,
      fontWeight: "800",
      marginTop: 6,
    },
    card: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 14,
      padding: 14,
      gap: 8,
    },
    cardLate: { borderLeftWidth: 4, borderLeftColor: t.danger },
    cardTitle: {
      color: t.textPrimary,
      fontSize: 16,
      fontWeight: "800",
      flexShrink: 1,
    },
    itemTop: {
      flexDirection: "row",
      alignItems: "flex-start",
      justifyContent: "space-between",
      gap: 8,
    },
    delay: { color: t.danger, fontSize: 13, fontWeight: "700" },
    facts: { gap: 4 },
    fact: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
    factLabel: { color: t.textSecondary, fontSize: 13 },
    body: { color: t.textPrimary, fontSize: 14, flexShrink: 1 },
    stepBar: { flexDirection: "row", gap: 3 },
    stepSegment: {
      flex: 1,
      height: 6,
      borderRadius: 3,
      backgroundColor: t.border,
    },
    stepDone: { backgroundColor: t.success },
    stepNow: { backgroundColor: t.warning },
    progress: { color: t.textPrimary, fontSize: 13 },
    actions: { gap: 8, marginTop: 4 },
    secondaryRow: { flexDirection: "row", gap: 8, alignItems: "center" },
    primary: {
      minHeight: 48,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
      backgroundColor: t.accent,
      paddingHorizontal: 14,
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
      paddingHorizontal: 12,
    },
    secondaryText: { color: t.textPrimary, fontWeight: "800" },
    plain: {
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 12,
    },
    alignStart: { alignSelf: "flex-start" },
    choice: { alignItems: "flex-start" },
    choiceSelected: {
      backgroundColor: t.textPrimary,
      borderColor: t.textPrimary,
    },
    choiceTextSelected: { color: t.background },
    panel: {
      gap: 10,
      borderTopWidth: 1,
      borderTopColor: t.border,
      paddingTop: 10,
      marginTop: 4,
    },
    panelTitle: { color: t.textPrimary, fontSize: 15, fontWeight: "800" },
    fieldGap: { gap: 6 },
    label: { color: t.textPrimary, fontSize: 14, fontWeight: "700" },
    input: {
      color: t.textPrimary,
      backgroundColor: t.background,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 10,
      minHeight: 44,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 16,
    },
    inputInvalid: { borderColor: t.danger, borderWidth: 2 },
    invalid: { color: t.danger, fontSize: 13, fontWeight: "600" },
    failed: {
      borderLeftWidth: 4,
      borderLeftColor: t.danger,
      backgroundColor: t.surface,
      borderRadius: 10,
      padding: 12,
      gap: 10,
    },
    failedText: { color: t.danger, fontWeight: "700" },
    actionError: {
      color: t.danger,
      backgroundColor: t.surface,
      borderLeftColor: t.danger,
      borderLeftWidth: 4,
      borderRadius: 10,
      padding: 12,
    },
    linkRow: { minHeight: 44, justifyContent: "center" },
    link: {
      color: t.accent,
      fontSize: 16,
      fontWeight: "700",
      textDecorationLine: "underline",
    },
    logRow: {
      gap: 2,
      paddingBottom: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.border,
    },
    logMeta: { color: t.textSecondary, fontSize: 12 },
    noteBox: { gap: 8, marginTop: 4 },
    noteInput: { minHeight: 72, textAlignVertical: "top" },
    pressed: { opacity: 0.75 },
    disabled: { opacity: 0.5 },
  });
}
