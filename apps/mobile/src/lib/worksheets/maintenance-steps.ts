// RELATIV UT, NEM `@/`: a teszt-fordito nem ismeri az aliast.
import { photoClientKey } from "../operations-log/photo-key";

/**
 * KARBANTARTÁS A TELEFONON: ELŐTTE FOTÓ, KEZDÉS, KÖZBEN ÉS CSERÉLT ALKATRÉSZ FOTÓK, UTÁNA FOTÓ, LEÍRÁS, BEFEJEZÉS (kártya 593d8014, Balázs
 * 2026-11-30 21:22 UTC; az általános karbantartás cserélt alkatrész fotója: e8d15fd8). Ez a modul a képernyő DÖNTÉSI része, React és hálózat
 * nélkül, hogy spec mérhesse; a képernyő (`components/worksheets/MaintenanceSteps.tsx`) csak bekötés.
 *
 * === A KÖTELEZŐ FOTÓT ITT KÉRJÜK, NEM A SZERVEREN ===
 *
 * Térerő nélkül a kezdés, a képek és a befejezés a telefon sorába kerülnek, és a szerverre nem a felvétel sorrendjében érnek be (acrobot 63878:
 * a Befejezés térerő nélkül is lezárható, a PDF a késői kép után újrarajzolódik). A szerver ezért nem nézi, fent van-e már a kép; a kapu ez:
 * Előtte kép nélkül nincs Kezdés, Utána kép nélkül nincs Befejezés. A számba a sorban váró kép is beleszámít.
 */

/** A FÁZISOK, A MUNKA SORRENDJÉBEN. KÉZI MÁSOLAT: a forrás a `packages/types` `WORKSHEET_PHOTO_PHASES` (a mobil kívül van a workspace-en). */
export const WORKSHEET_PHOTO_PHASES = [
  "BEFORE",
  "DURING",
  "REPLACED_PARTS",
  "AFTER",
] as const;
export type WorksheetPhotoPhase = (typeof WORKSHEET_PHOTO_PHASES)[number];

export const PHOTO_PHASE_LABEL: Record<WorksheetPhotoPhase, string> = {
  BEFORE: "Előtte",
  DURING: "Közben",
  REPLACED_PARTS: "Cserélt alkatrészek",
  AFTER: "Utána",
};

export function isPhotoPhase(value: unknown): value is WorksheetPhotoPhase {
  return (WORKSHEET_PHOTO_PHASES as readonly unknown[]).includes(value);
}

/**
 * MEGJELENJEN-E A KARBANTARTÁS BLOKK. Karbantartási lap alatti munkalapon igen; és minden lapon, ahol a karbantartás már elkezdődött (egy
 * utólag leválasztott lapon se tűnjön el a félbehagyott munka).
 */
export function showsMaintenanceSteps(detail: {
  serviceJob: { kind?: string } | null;
  workStartedAt?: string | null;
}): boolean {
  return (
    detail.serviceJob?.kind === "MAINTENANCE" || Boolean(detail.workStartedAt)
  );
}

/** Fázisonként hány kép van: a szerveren lévő és az ebből a telefonból sorba tett együtt. */
export function phaseCounts(
  serverDocuments: readonly { phase?: string | null }[],
  queued: Partial<Record<WorksheetPhotoPhase, number>>,
): Record<WorksheetPhotoPhase, number> {
  const counts = { BEFORE: 0, DURING: 0, REPLACED_PARTS: 0, AFTER: 0 };
  for (const document of serverDocuments)
    if (isPhotoPhase(document.phase)) counts[document.phase] += 1;
  for (const phase of WORKSHEET_PHOTO_PHASES)
    counts[phase] += queued[phase] ?? 0;
  return counts;
}

export interface MaintenanceGate {
  canStart: boolean;
  startHint: string | null;
  canFinish: boolean;
  finishHint: string | null;
}

/**
 * A KÉT GOMB KAPUJA. A `started`/`finished` a szerver ténye VAGY a telefonon sorba tett lépés: egy sorban álló kezdés után a Befejezés is
 * mehet, különben a pincében a szerelő nem tudná befejezni azt, amit elkezdett. Lezárt lapon egyik gomb sincs (a lezárás után a munka kész).
 */
export function maintenanceGate(input: {
  counts: Record<WorksheetPhotoPhase, number>;
  started: boolean;
  finished: boolean;
  closed: boolean;
  description: string;
}): MaintenanceGate {
  if (input.closed)
    return {
      canStart: false,
      startHint: null,
      canFinish: false,
      finishHint: null,
    };
  const canStart = !input.started && input.counts.BEFORE > 0;
  const startHint = input.started
    ? null
    : input.counts.BEFORE === 0
      ? "A kezdéshez előbb készíts legalább egy Előtte fényképet."
      : null;
  let finishHint: string | null = null;
  if (input.finished) finishHint = null;
  else if (!input.started) finishHint = "A befejezés a kezdés után lehetséges.";
  else if (input.counts.AFTER === 0)
    finishHint = "A befejezéshez készíts legalább egy Utána fényképet.";
  else if (!input.description.trim())
    finishHint = "A befejezéshez írd le, mit végeztél el.";
  return {
    canStart,
    startHint,
    canFinish: !input.finished && input.started && finishHint === null,
    finishHint,
  };
}

/**
 * MELYIK ESZKÖZHÖZ KÖTŐDIK A KÉP (acrobot 63878, 3. pont): egy eszköznél automatikusan (a szerver tölti ki), többnél a szerelő választ, és
 * választás nélkül nem fényképezhet. Eszköz nélküli lapon nincs kötés.
 */
export function photoAssetChoice(
  assets: readonly { assetId: string }[],
  chosen: string | null,
): { ok: true; assetId?: string } | { ok: false; message: string } {
  if (assets.length <= 1) return { ok: true };
  if (chosen && assets.some((asset) => asset.assetId === chosen))
    return { ok: true, assetId: chosen };
  return {
    ok: false,
    message: "Előbb válaszd ki, melyik eszközről készül a kép.",
  };
}

/**
 * A SOR-AZONOSÍTÓK. A kép kulcsában a FÁZIS is benne van: ugyanaz a fájl két fázisban két kép (a galériából kétszer kiválasztva), és fázis
 * nélkül a második csendben elesne. A szerver-kulcs ebből születik (`wsph-`), tehát az online feltöltés és a sorból újraküldött ugyanazt
 * viszi: egy időtúllépés után sorba tett kép nem lesz második sor a szerveren.
 */
export function maintenancePhotoOperationId(input: {
  worksheetId: string;
  phase: WorksheetPhotoPhase;
  uri: string;
}): string {
  return `maint-photo:${input.worksheetId}:${input.phase}:${input.uri}`;
}

export function maintenancePhotoClientKey(operationId: string): string {
  return photoClientKey("wsph", operationId);
}

export type WorksheetStep = "start" | "finish";

/** A kezdés és a befejezés sora lapononként EGY: a kétszer megnyomott gomb nem két lépés. */
export function worksheetStepOperationId(
  worksheetId: string,
  step: WorksheetStep,
): string {
  return `worksheet-step:${step}:${worksheetId}`;
}

/** A sorba tett lépés payloadja. A címke a sor listájához kell (a szerelőnek a lap száma vagy tárgya mond valamit, nem az azonosító). */
export interface QueuedWorksheetStep {
  step: WorksheetStep;
  at: string;
  startedAt?: string;
  description?: string;
  label: string;
}

export function readQueuedWorksheetStep(
  json: string,
): QueuedWorksheetStep | null {
  try {
    const p = JSON.parse(json) as Partial<QueuedWorksheetStep>;
    if (p.step !== "start" && p.step !== "finish") return null;
    if (typeof p.at !== "string" || typeof p.label !== "string") return null;
    if (p.step === "finish" && typeof p.description !== "string") return null;
    return p as QueuedWorksheetStep;
  } catch {
    return null;
  }
}

/** Mit mondunk a lépés után: a sorba tett lépésnél ki kell mondani, hogy még nincs a szerveren. */
export function stepNotice(step: WorksheetStep, queued: boolean): string {
  const name = step === "start" ? "A kezdés" : "A befejezés";
  return queued
    ? `Nincs térerő: ${name.toLowerCase()} a telefonon vár, és magától felmegy, amint visszajön a hálózat.`
    : `${name} rögzítve.`;
}

/** A sor sorainak összegzése (a `queuedMaintenanceState` tiszta fele, hogy spec mérhesse). */
export function summarizeQueuedMaintenance(
  rows: readonly { operation: string; payload_json: string }[],
): {
  photos: Partial<Record<WorksheetPhotoPhase, number>>;
  start: QueuedWorksheetStep | null;
  finish: QueuedWorksheetStep | null;
} {
  const photos: Partial<Record<WorksheetPhotoPhase, number>> = {};
  let start: QueuedWorksheetStep | null = null;
  let finish: QueuedWorksheetStep | null = null;
  for (const row of rows) {
    if (row.operation === "upload-photo") {
      try {
        const phase = (JSON.parse(row.payload_json) as { phase?: unknown })
          .phase;
        if (isPhotoPhase(phase)) photos[phase] = (photos[phase] ?? 0) + 1;
      } catch {
        // az olvashatatlan kép-sort a sor saját listája mutatja meg; itt nem számít bele
      }
    } else if (row.operation === "update") {
      const step = readQueuedWorksheetStep(row.payload_json);
      if (step?.step === "start") start = step;
      if (step?.step === "finish") finish = step;
    }
  }
  return { photos, start, finish };
}
