import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { SectionTitle } from "@/components/SectionTitle";
import { ApiError, ApiNetworkError } from "@/lib/api/client";
import { uploadServiceWorksheet } from "@/lib/api/assets";
import { toPickedImages } from "@/lib/api/picked-image";
import {
  recordMaintenanceStep,
  type ServiceJobDetail,
} from "@/lib/api/service-jobs";
import { deviceConnectivity } from "@/lib/offline/connectivity";
import { uploadOrQueuePhotos } from "@/lib/offline/photo-upload-or-queue";
import { assetPhotoClientKey } from "@/lib/offline/queue-order";
import {
  enqueueJobStep,
  enqueuePhoto,
  queuedGeneralMaintenanceState,
} from "@/lib/offline/queue-store";
import { formatDateTime } from "@/lib/orders/presentation";
import {
  pickPhotosFromLibrary,
  takePhotoFromCamera,
} from "@/lib/photos/pick-photos";
import {
  GENERAL_MAINTENANCE_STEPS,
  GENERAL_STEP_ACTION,
  GENERAL_STEP_LABEL,
  jobStepOperationId,
  nextGeneralStep,
  serviceWorksheetOperationId,
  stepStates,
} from "@/lib/service-jobs/general-maintenance";
import { useAppTheme } from "@/lib/theme/useAppTheme";
import type { ThemeTokens } from "@/lib/theme/tokens";
import { ownerStillSignedIn, saveStarter } from "@/lib/offline/queue-owner";

/**
 * AZ ÁLTALÁNOS KARBANTARTÁS A KARBANTARTÁSI LAPON (kártya e8d15fd8; Balázs 2026-11-30 21:27-21:32 UTC): kiszerelés, szervizben, a külső
 * szerviz-munkalap feltöltése az eszközhöz, visszaszerelés, beüzemelés. A döntések a `lib/service-jobs/general-maintenance.ts`-ben állnak;
 * ez bekötés. A Kezdés és Befejezés, és a fotók (Előtte, cserélt alkatrészek, visszaszerelés utáni Utána) a MUNKALAPON vannak (593d8014):
 * a blokk ezt ki is mondja, hogy a szerelő ne itt keresse.
 *
 * TÉRERŐ NÉLKÜL a lépés `update` sorként a lapra kerül, a szerviz-munkalap képe az eszköz kép-sorába (fajtával és a lap azonosítójával). A
 * szerver sorrendfüggetlen (murena 63910), tehát a sor sorrendje nem számít.
 */
export function GeneralMaintenanceSteps({
  job,
  fromCache,
}: {
  job: ServiceJobDetail;
  /** A mentett (térerő nélküli) másolat: a lépés ilyenkor is mehet, a sorba. */
  fromCache: boolean;
}) {
  const { tokens } = useAppTheme();
  const styles = useMemo(() => createStyles(tokens), [tokens]);
  const queryClient = useQueryClient();
  const id = job.id;

  const sor = useQuery({
    queryKey: ["general-maintenance-queue", id],
    queryFn: () => queuedGeneralMaintenanceState(id),
  });
  const queued = sor.data ?? { steps: {}, serviceWorksheets: 0 };
  const states = stepStates(job.maintenanceSteps, queued.steps);
  const next = nextGeneralStep(states);
  const lezart = job.status === "COMPLETED" || job.status === "CANCELLED";

  const [chosenAsset, setChosenAsset] = useState<string | null>(
    job.assets.length === 1 ? job.assets[0]!.assetId : null,
  );
  const [busy, setBusy] = useState<"step" | "upload" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const frissit = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["service-job", id] }),
      queryClient.invalidateQueries({
        queryKey: ["general-maintenance-queue", id],
      }),
    ]);
  };

  const lepes = async () => {
    const startedBy = saveStarter();
    if (!next || busy) return;
    setBusy("step");
    setNotice(null);
    const at = new Date().toISOString();
    const sorba = async () => {
      const r = await enqueueJobStep({
        startedBy,
        id: jobStepOperationId(id, next),
        jobId: id,
        payload: { step: next, at, label: job.jobNumber },
        createdAt: at,
      });
      setNotice(
        r.ok
          ? `Nincs térerő: „${GENERAL_STEP_LABEL[next]}” a telefonon vár, és magától felmegy, amint visszajön a hálózat.`
          : `Nincs térerő, és a lépést nem sikerült a telefonra menteni (${r.error}). Próbáld újra.`,
      );
    };
    try {
      if (deviceConnectivity.offline()) await sorba();
      else {
        try {
          await recordMaintenanceStep(id, { step: next, at });
          setNotice(`${GENERAL_STEP_LABEL[next]}: rögzítve.`);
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

  const szervizMunkalap = async (source: "camera" | "library") => {
    const startedBy = saveStarter();
    if (busy) return;
    if (!chosenAsset) {
      setNotice("Előbb válaszd ki, melyik eszköz szerviz-munkalapja.");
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
    const assetId = chosenAsset;
    setBusy("upload");
    let fent = 0;
    let var_ = 0;
    const hibak: string[] = [];
    try {
      for (const file of files) {
        const eredmeny = await uploadOrQueuePhotos({
          connectivity: deviceConnectivity,
          ownerGone: () => !ownerStillSignedIn(startedBy),
          files: [file],
          upload: async (egy) => {
            const created = await uploadServiceWorksheet(assetId, {
              files: egy,
              serviceJobId: id,
              // ugyanaz a kulcs, mint a sorból újraküldötté (barracuda 63979)
              clientOperationId: assetPhotoClientKey(
                serviceWorksheetOperationId({
                  jobId: id,
                  assetId,
                  uri: file.uri,
                }),
              ),
            });
            return { count: created.length };
          },
          enqueue: async (egy) =>
            (
              await enqueuePhoto({
                startedBy,
                id: serviceWorksheetOperationId({
                  jobId: id,
                  assetId,
                  uri: egy.uri,
                }),
                payload: {
                  uri: egy.uri,
                  name: egy.name,
                  type: egy.type,
                  documentType: "SERVICE_WORKSHEET",
                  serviceJobId: id,
                },
                createdAt: new Date().toISOString(),
                entityType: "asset",
                ownerId: assetId,
              })
            ).ok,
          statusOf: (cause) =>
            cause instanceof ApiError ? cause.status : null,
          describeRejection: (cause) =>
            cause instanceof Error
              ? cause.message
              : "A feltöltés nem sikerült. Próbáld újra.",
        });
        if (eredmeny.type === "uploaded") fent += eredmeny.count;
        else if (eredmeny.type === "queued") {
          var_ += eredmeny.queued;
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
      fent > 0 ? `${fent} szerviz-munkalap az eszközhöz került.` : null,
      var_ > 0
        ? `Nincs térerő: ${var_} kép a telefonon vár, és magától felmegy.`
        : null,
      ...hibak,
      skipped.length > 0
        ? `Kimaradt (csak JPEG és PNG megy): ${skipped.join(", ")}.`
        : null,
    ].filter(Boolean);
    setNotice(reszek.length > 0 ? reszek.join(" ") : null);
    await frissit();
  };

  const tiltva = busy !== null || lezart;
  const munkalapok = job.serviceWorksheets ?? [];

  return (
    <View style={styles.block}>
      <SectionTitle>Általános karbantartás</SectionTitle>
      <View style={styles.card}>
        {fromCache ? (
          <Text style={styles.muted}>
            Mentett másolat: a lépés a telefonra kerül, és magától felmegy.
          </Text>
        ) : null}
        {GENERAL_MAINTENANCE_STEPS.map((step) => {
          const s = states[step];
          return (
            <Text key={step} style={styles.line}>
              {GENERAL_STEP_LABEL[step]}:{" "}
              {s.state === "done"
                ? formatDateTime(s.at)
                : s.state === "queued"
                  ? `${formatDateTime(s.at)} (a telefonon vár)`
                  : "még nem"}
            </Text>
          );
        })}
        {next && !lezart ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={GENERAL_STEP_ACTION[next]}
            accessibilityState={{ disabled: tiltva }}
            disabled={tiltva}
            onPress={() => void lepes()}
            style={({ pressed }) => [
              styles.stepButton,
              tiltva && styles.disabled,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.stepButtonText}>
              {busy === "step" ? "Mentés..." : GENERAL_STEP_ACTION[next]}
            </Text>
          </Pressable>
        ) : null}

        <Text style={styles.title}>Szerviz munkalap</Text>
        <Text style={styles.muted}>
          {munkalapok.length === 0 && queued.serviceWorksheets === 0
            ? "Még nincs feltöltve."
            : `${munkalapok.length} feltöltve${queued.serviceWorksheets > 0 ? `, ${queued.serviceWorksheets} a telefonon vár` : ""}.`}
        </Text>
        {munkalapok.map((doc) => (
          <Text key={doc.documentId} style={styles.muted}>
            {doc.assetName} ({doc.assetNumber}): {doc.fileName}
          </Text>
        ))}
        {job.assets.length > 1 && !lezart ? (
          <View style={styles.chips}>
            {job.assets.map((asset) => {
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
        ) : null}
        {job.assets.length === 0 ? (
          <Text style={styles.muted}>
            A laphoz nincs eszköz rendelve, ezért a szerviz munkalap nem
            tölthető fel innen.
          </Text>
        ) : lezart ? null : (
          <View style={styles.row}>
            {(["camera", "library"] as const).map((source) => (
              <Pressable
                key={source}
                accessibilityRole="button"
                accessibilityLabel={`Szerviz munkalap ${source === "camera" ? "fényképezése" : "választása a galériából"}`}
                accessibilityState={{ disabled: tiltva }}
                disabled={tiltva}
                onPress={() => void szervizMunkalap(source)}
                style={({ pressed }) => [
                  styles.photoButton,
                  tiltva && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.photoButtonText}>
                  {busy === "upload"
                    ? "Feltöltés..."
                    : source === "camera"
                      ? "Fényképezés"
                      : "Galéria"}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        <Text style={styles.muted}>
          A kezdés és a befejezés, az Előtte, a cserélt alkatrész és a
          visszaszerelés utáni (Utána) fénykép a munkalapon van, a Karbantartás
          blokkban.
        </Text>
        {notice ? <Text style={styles.muted}>{notice}</Text> : null}
      </View>
    </View>
  );
}

function createStyles(t: ThemeTokens) {
  return StyleSheet.create({
    block: { gap: 8 },
    card: {
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: 16,
      gap: 8,
      padding: 14,
    },
    title: {
      color: t.textPrimary,
      fontSize: 13,
      fontWeight: "800",
      marginTop: 6,
    },
    line: { color: t.textPrimary, fontSize: 13 },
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
