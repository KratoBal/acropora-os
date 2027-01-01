import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { SectionTitle } from "@/components/SectionTitle";
import { ApiError, ApiNetworkError } from "@/lib/api/client";
import { toPickedImages } from "@/lib/api/picked-image";
import {
  finishWorksheetWork,
  startWorksheetWork,
  uploadWorksheetDocuments,
  type WorksheetDetail,
} from "@/lib/api/worksheets";
import type { ServiceDocumentSummary } from "@/lib/documents/document-view";
import { deviceConnectivity } from "@/lib/offline/connectivity";
import { uploadOrQueuePhotos } from "@/lib/offline/photo-upload-or-queue";
import {
  enqueuePhoto,
  enqueueWorksheetStep,
  queuedMaintenanceState,
} from "@/lib/offline/queue-store";
import { formatDateTime } from "@/lib/orders/presentation";
import {
  pickPhotosFromLibrary,
  takePhotoFromCamera,
} from "@/lib/photos/pick-photos";
import {
  maintenanceGate,
  maintenancePhotoClientKey,
  maintenancePhotoOperationId,
  PHOTO_PHASE_LABEL,
  phaseCounts,
  photoAssetChoice,
  stepNotice,
  worksheetStepOperationId,
  type WorksheetPhotoPhase,
  type WorksheetStep,
} from "@/lib/worksheets/maintenance-steps";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";
import { ownerStillSignedIn, saveStarter } from "@/lib/offline/queue-owner";

/**
 * KARBANTARTÁS A TELEFONON (kártya 593d8014, Balázs 2026-11-30 21:22 UTC): Előtte fotó, Kezdés, Közben és Cserélt alkatrész fotók, Utána
 * fotó, leírás, Befejezés. A döntések a `lib/worksheets/maintenance-steps.ts`-ben állnak (ott mérhetők); ez a komponens csak bekötés.
 *
 * TÉRERŐ NÉLKÜL MINDEN LÉPÉS A SORBA MEGY (acrobot 63878): a kép a meglévő kép-sorba (fázissal, eszközzel), a kezdés és a befejezés
 * `update` sorként a munkalapra. A gombok a sorban álló képet és lépést is beszámítják, különben a gépteremben a munka nem lenne befejezhető.
 * A lezárás NEM itt van: az osztja a számot, és térerőt kér (a képernyő saját Lezárás gombja).
 */
export function MaintenanceSteps({
  worksheet,
  documents,
  closed,
}: {
  worksheet: WorksheetDetail;
  documents: readonly ServiceDocumentSummary[];
  /** Lezárt verzió: a lépések csak olvashatók. */
  closed: boolean;
}) {
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const queryClient = useQueryClient();
  const id = worksheet.id;

  const sor = useQuery({
    queryKey: ["worksheet-maintenance-queue", id],
    queryFn: () => queuedMaintenanceState(id),
  });
  const queued = sor.data ?? { photos: {}, start: null, finish: null };

  const [chosenAsset, setChosenAsset] = useState<string | null>(null);
  const [description, setDescription] = useState(
    worksheet.currentVersion.description ?? "",
  );
  const [busy, setBusy] = useState<WorksheetPhotoPhase | WorksheetStep | null>(
    null,
  );
  const [notice, setNotice] = useState<string | null>(null);

  const counts = phaseCounts(documents, queued.photos);
  const started = Boolean(worksheet.workStartedAt) || queued.start !== null;
  const finished = Boolean(worksheet.workFinishedAt) || queued.finish !== null;
  const gate = maintenanceGate({
    counts,
    started,
    finished,
    closed,
    description,
  });

  const frissit = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["worksheet", id] }),
      queryClient.invalidateQueries({ queryKey: ["worksheet-documents", id] }),
      queryClient.invalidateQueries({
        queryKey: ["worksheet-maintenance-queue", id],
      }),
    ]);
  };

  const fenykep = async (
    phase: WorksheetPhotoPhase,
    source: "camera" | "library",
  ) => {
    const startedBy = saveStarter();
    if (busy) return;
    const choice = photoAssetChoice(worksheet.assets, chosenAsset);
    if (!choice.ok) {
      setNotice(choice.message);
      return;
    }
    setNotice(null);
    const picked =
      source === "camera"
        ? await takePhotoFromCamera()
        : await pickPhotosFromLibrary();
    if (picked.kind === "denied") {
      setNotice(picked.notice);
      return;
    }
    if (picked.kind === "cancelled") return;
    const { files, skipped } = toPickedImages(picked.assets);
    setBusy(phase);
    let uploaded = 0;
    let waiting = 0;
    const hibak: string[] = [];
    try {
      // EGYESÉVEL: a kép kulcsa egy sort azonosít, és a szerver kulccsal egy fájlt fogad
      for (const file of files) {
        const operationId = maintenancePhotoOperationId({
          worksheetId: id,
          phase,
          uri: file.uri,
        });
        const eredmeny = await uploadOrQueuePhotos({
          connectivity: deviceConnectivity,
          ownerGone: () => !ownerStillSignedIn(startedBy),
          files: [file],
          upload: async (egy) => {
            const created = await uploadWorksheetDocuments(id, {
              files: egy,
              phase,
              ...(choice.assetId ? { assetId: choice.assetId } : {}),
              clientOperationId: maintenancePhotoClientKey(operationId),
            });
            return { count: created.length };
          },
          enqueue: async (egy) =>
            (
              await enqueuePhoto({
                startedBy,
                id: operationId,
                payload: {
                  uri: egy.uri,
                  name: egy.name,
                  type: egy.type,
                  phase,
                  ...(choice.assetId ? { assetId: choice.assetId } : {}),
                },
                createdAt: new Date().toISOString(),
                entityType: "worksheet",
                ownerId: id,
              })
            ).ok,
          statusOf: (cause) =>
            cause instanceof ApiError ? cause.status : null,
          describeRejection: (cause) =>
            cause instanceof Error
              ? cause.message
              : "A feltöltés nem sikerült. Próbáld újra.",
        });
        if (eredmeny.type === "uploaded") uploaded += eredmeny.count;
        else if (eredmeny.type === "queued") {
          waiting += eredmeny.queued;
          if (eredmeny.failed > 0)
            hibak.push(
              `${eredmeny.failed} képet nem sikerült a telefonra menteni, fényképezd újra.`,
            );
        } else if (eredmeny.type === "rejected") hibak.push(eredmeny.message);
      }
    } finally {
      setBusy(null);
    }
    const reszek = [
      uploaded > 0
        ? `${uploaded} ${PHOTO_PHASE_LABEL[phase]} kép a laphoz került.`
        : null,
      waiting > 0
        ? `Nincs térerő: ${waiting} kép a telefonon vár, és magától felmegy.`
        : null,
      ...hibak,
      skipped.length > 0
        ? `Kimaradt (csak JPEG és PNG megy): ${skipped.join(", ")}.`
        : null,
    ].filter(Boolean);
    setNotice(reszek.length > 0 ? reszek.join(" ") : null);
    await frissit();
  };

  const lepes = async (step: WorksheetStep) => {
    const startedBy = saveStarter();
    if (busy) return;
    setBusy(step);
    setNotice(null);
    const at = new Date().toISOString();
    const startedAt = worksheet.workStartedAt ?? queued.start?.at ?? undefined;
    const label = worksheet.number ?? worksheet.currentVersion.subject;
    const sorba = async () => {
      const r = await enqueueWorksheetStep({
        startedBy,
        id: worksheetStepOperationId(id, step),
        worksheetId: id,
        payload:
          step === "start"
            ? { step, at, label }
            : {
                step,
                at,
                ...(startedAt ? { startedAt } : {}),
                description: description.trim(),
                label,
              },
        createdAt: at,
      });
      setNotice(
        r.ok
          ? stepNotice(step, true)
          : `Nincs térerő, és a lépést nem sikerült a telefonra menteni (${r.error}). Próbáld újra.`,
      );
    };
    try {
      if (deviceConnectivity.offline()) await sorba();
      else {
        try {
          if (step === "start") await startWorksheetWork(id, { at });
          else
            await finishWorksheetWork(id, {
              at,
              ...(startedAt ? { startedAt } : {}),
              description: description.trim(),
            });
          setNotice(stepNotice(step, false));
        } catch (cause) {
          if (cause instanceof ApiNetworkError) {
            deviceConnectivity.unreachable();
            await sorba();
          } else
            setNotice(
              cause instanceof Error
                ? cause.message
                : "A lépés nem sikerült. Próbáld újra.",
            );
        }
      }
    } finally {
      setBusy(null);
    }
    await frissit();
  };

  const allapotSor = (
    nev: string,
    server: string | null | undefined,
    serverName: string | null | undefined,
    sorban: { at: string } | null,
  ) =>
    server
      ? `${nev}: ${formatDateTime(server)}${serverName ? `, ${serverName}` : ""}`
      : sorban
        ? `${nev}: ${formatDateTime(sorban.at)} (a telefonon vár)`
        : `${nev}: még nem történt meg`;

  const fazisSor = (phase: WorksheetPhotoPhase) => {
    const varo = queued.photos[phase] ?? 0;
    const tiltva = busy !== null || closed;
    return (
      <View key={phase} style={styles.phase}>
        <Text style={styles.phaseTitle}>
          {PHOTO_PHASE_LABEL[phase]} fénykép: {counts[phase]}
          {varo > 0 ? ` (${varo} a telefonon vár)` : ""}
        </Text>
        {closed ? null : (
          <View style={styles.row}>
            {(["camera", "library"] as const).map((source) => (
              <Pressable
                key={source}
                accessibilityRole="button"
                accessibilityLabel={`${PHOTO_PHASE_LABEL[phase]} fénykép ${source === "camera" ? "készítése" : "választása a galériából"}`}
                accessibilityState={{ disabled: tiltva }}
                disabled={tiltva}
                onPress={() => void fenykep(phase, source)}
                style={({ pressed }) => [
                  styles.photoButton,
                  tiltva && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.photoButtonText}>
                  {busy === phase
                    ? "Feltöltés..."
                    : source === "camera"
                      ? "Fényképezés"
                      : "Galéria"}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
    );
  };

  const lepesGomb = (
    step: WorksheetStep,
    felirat: string,
    enabled: boolean,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={felirat}
      accessibilityState={{ disabled: !enabled || busy !== null }}
      disabled={!enabled || busy !== null}
      onPress={() => void lepes(step)}
      style={({ pressed }) => [
        styles.stepButton,
        (!enabled || busy !== null) && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text style={styles.stepButtonText}>
        {busy === step ? "Mentés..." : felirat}
      </Text>
    </Pressable>
  );

  return (
    <>
      <SectionTitle style={{ marginTop: 6 }}>Karbantartás</SectionTitle>
      <View style={styles.card}>
        <Text style={styles.muted}>
          {allapotSor(
            "Kezdés",
            worksheet.workStartedAt,
            worksheet.workStartedByName,
            queued.start,
          )}
        </Text>
        <Text style={styles.muted}>
          {allapotSor(
            "Befejezés",
            worksheet.workFinishedAt,
            worksheet.workFinishedByName,
            queued.finish,
          )}
        </Text>

        {worksheet.assets.length > 1 && !closed ? (
          <View style={styles.phase}>
            <Text style={styles.phaseTitle}>
              Melyik eszközről készül a kép?
            </Text>
            <View style={styles.chips}>
              {worksheet.assets.map((asset) => {
                const on = chosenAsset === asset.assetId;
                return (
                  <Pressable
                    key={asset.assetId}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    onPress={() => setChosenAsset(asset.assetId)}
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>
                      {asset.assetName} ({asset.assetNumber})
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        {fazisSor("BEFORE")}
        {started || closed ? null : lepesGomb("start", "Kezdés", gate.canStart)}
        {gate.startHint && !closed ? (
          <Text style={styles.muted}>{gate.startHint}</Text>
        ) : null}

        {fazisSor("DURING")}
        {fazisSor("REPLACED_PARTS")}
        {fazisSor("AFTER")}

        {finished || closed ? null : (
          <>
            <Text style={styles.phaseTitle}>Mit végeztél el?</Text>
            <TextInput
              accessibilityLabel="A karbantartás leírása"
              multiline
              value={description}
              onChangeText={setDescription}
              placeholder="Pl. szűrőcsere, tisztítás, beüzemelés."
              placeholderTextColor={tokens.textSecondary}
              style={styles.input}
            />
            {lepesGomb("finish", "Befejezés", gate.canFinish)}
            {gate.finishHint ? (
              <Text style={styles.muted}>{gate.finishHint}</Text>
            ) : null}
          </>
        )}

        {notice ? <Text style={styles.muted}>{notice}</Text> : null}
      </View>
    </>
  );
}

function createStyles(t: ThemeTokens) {
  return StyleSheet.create({
    card: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 16,
      gap: 8,
      padding: 14,
    },
    phase: { gap: 6, marginTop: 4 },
    phaseTitle: { color: t.textPrimary, fontSize: 13, fontWeight: "800" },
    row: { flexDirection: "row", gap: 10 },
    photoButton: {
      backgroundColor: t.surfaceRaised,
      borderColor: t.border,
      borderRadius: 10,
      borderWidth: 1,
      flex: 1,
      padding: 12,
    },
    photoButtonText: {
      color: t.textPrimary,
      fontWeight: "800",
      textAlign: "center",
    },
    stepButton: {
      backgroundColor: t.accent,
      borderRadius: 10,
      marginTop: 4,
      padding: 12,
    },
    stepButtonText: {
      color: t.textOnAccent,
      fontWeight: "900",
      textAlign: "center",
    },
    input: {
      backgroundColor: t.background,
      borderColor: t.border,
      borderRadius: 10,
      borderWidth: 1,
      color: t.textPrimary,
      minHeight: 72,
      paddingHorizontal: 12,
      paddingVertical: 10,
      textAlignVertical: "top",
    },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
      borderColor: t.border,
      borderRadius: 999,
      borderWidth: 1,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    chipOn: { backgroundColor: t.accent, borderColor: t.accent },
    chipText: { color: t.textPrimary, fontSize: 13 },
    chipTextOn: { color: t.textOnAccent, fontWeight: "800" },
    muted: { color: t.textSecondary, fontSize: 12 },
    disabled: { opacity: 0.55 },
    pressed: { opacity: 0.75 },
  });
}
