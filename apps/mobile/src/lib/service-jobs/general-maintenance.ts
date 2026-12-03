/**
 * AZ ÁLTALÁNOS KARBANTARTÁS LÉPÉSEI A TELEFONON (kártya e8d15fd8; Balázs 2026-11-30 21:27-21:32 UTC, acrobot 63931). A menet: Kezdés fotó,
 * kiszerelés, szervizben, külső munkalap feltöltése az eszközhöz, alkatrész fotók, visszaszerelés fotó, beüzemelés, Befejezés. A négy lépés
 * a KARBANTARTÁSI LAPON áll (murena, OS #3087: `POST /service/jobs/:id/maintenance-steps`); a fotók és a Kezdés/Befejezés a MUNKALAPON
 * (593d8014, `MaintenanceSteps`). Ez a modul a képernyő döntési része, React és hálózat nélkül.
 *
 * === OFFLINE ===
 *
 * A szerver sorrendfüggetlen (murena 63910): egy későbbi lépés kitölti a hiányzó korábbiakat ugyanazzal az idővel, ugyanannak a lépésnek az
 * ismétlése no-op, az idő a telefoné. Ezért a lépés térerő nélkül a sorba mehet (`update` sor a lapon), és a sorrend nem számít.
 */

/** A lépések a munka sorrendjében. KÉZI MÁSOLAT: a forrás a `packages/types` `asset-maintenance.ts` (a mobil kívül van a workspace-en). */
export const GENERAL_MAINTENANCE_STEPS = [
  "REMOVED",
  "AT_SERVICE",
  "REINSTALLED",
  "COMMISSIONED",
] as const;
export type GeneralMaintenanceStep = (typeof GENERAL_MAINTENANCE_STEPS)[number];

export const GENERAL_STEP_LABEL: Record<GeneralMaintenanceStep, string> = {
  REMOVED: "Kiszerelve",
  AT_SERVICE: "Szervizben",
  REINSTALLED: "Visszaszerelve",
  COMMISSIONED: "Beüzemelve",
};

/** A gomb felirata: amit a szerelő most rögzít. */
export const GENERAL_STEP_ACTION: Record<GeneralMaintenanceStep, string> = {
  REMOVED: "Kiszerelés rögzítése",
  AT_SERVICE: "Szervizbe adva",
  REINSTALLED: "Visszaszerelés rögzítése",
  COMMISSIONED: "Beüzemelés rögzítése",
};

/** A szerver válaszának mezője lépésenként (`MaintenanceStepTimes`). */
export interface MaintenanceStepTimes {
  removedAt: string | null;
  atServiceAt: string | null;
  reinstalledAt: string | null;
  commissionedAt: string | null;
}

const MEZO: Record<GeneralMaintenanceStep, keyof MaintenanceStepTimes> = {
  REMOVED: "removedAt",
  AT_SERVICE: "atServiceAt",
  REINSTALLED: "reinstalledAt",
  COMMISSIONED: "commissionedAt",
};

export function isGeneralMaintenanceStep(
  value: unknown,
): value is GeneralMaintenanceStep {
  return (GENERAL_MAINTENANCE_STEPS as readonly unknown[]).includes(value);
}

/** Megjelenjen-e a blokk: csak az általános (GENERAL) fajtájú karbantartási lapon. */
export function showsGeneralMaintenance(job: {
  kind: string;
  maintenanceKind?: string | null;
}): boolean {
  return job.kind === "MAINTENANCE" && job.maintenanceKind === "GENERAL";
}

export type StepState =
  | { state: "done"; at: string }
  | { state: "queued"; at: string }
  | { state: "open" };

/**
 * A NÉGY LÉPÉS ÁLLAPOTA: a szerver ideje, vagy a telefonon váró lépés. A sorban váró későbbi lépés a korábbiakat is késznek mutatja, mert a
 * szerver ugyanígy kitölti őket (murena 63910); különben a szerelő azt látná, hogy ki kell még szerelnie, amit már visszaszerelt.
 */
export function stepStates(
  server: MaintenanceStepTimes | null | undefined,
  queued: Partial<Record<GeneralMaintenanceStep, string>>,
): Record<GeneralMaintenanceStep, StepState> {
  const out = {} as Record<GeneralMaintenanceStep, StepState>;
  const legkesobbSorban = [...GENERAL_MAINTENANCE_STEPS]
    .reverse()
    .find((step) => queued[step] !== undefined);
  const sorIdeje = legkesobbSorban ? queued[legkesobbSorban]! : null;
  const sorIndex = legkesobbSorban
    ? GENERAL_MAINTENANCE_STEPS.indexOf(legkesobbSorban)
    : -1;
  GENERAL_MAINTENANCE_STEPS.forEach((step, index) => {
    const at = server?.[MEZO[step]] ?? null;
    if (at) out[step] = { state: "done", at };
    else if (queued[step]) out[step] = { state: "queued", at: queued[step]! };
    else if (sorIdeje && index < sorIndex)
      out[step] = { state: "queued", at: sorIdeje };
    else out[step] = { state: "open" };
  });
  return out;
}

/** A következő lépés, amit a gomb rögzít; `null`, ha mind megvan (vagy a sorban vár). */
export function nextGeneralStep(
  states: Record<GeneralMaintenanceStep, StepState>,
): GeneralMaintenanceStep | null {
  const utolso = [...GENERAL_MAINTENANCE_STEPS]
    .reverse()
    .find((step) => states[step].state !== "open");
  const index = utolso ? GENERAL_MAINTENANCE_STEPS.indexOf(utolso) + 1 : 0;
  return GENERAL_MAINTENANCE_STEPS[index] ?? null;
}

/** A lépés sora laponként és lépésenként egy: a kétszer megnyomott gomb nem két sor (a szerveren amúgy is no-op). */
export function jobStepOperationId(
  jobId: string,
  step: GeneralMaintenanceStep,
): string {
  return `job-step:${step}:${jobId}`;
}

export interface QueuedJobStep {
  step: GeneralMaintenanceStep;
  at: string;
  label: string;
}

export function readQueuedJobStep(json: string): QueuedJobStep | null {
  try {
    const p = JSON.parse(json) as Partial<QueuedJobStep>;
    if (!isGeneralMaintenanceStep(p.step)) return null;
    if (typeof p.at !== "string" || typeof p.label !== "string") return null;
    return p as QueuedJobStep;
  } catch {
    return null;
  }
}

/** A külső szerviz-munkalap képének sor-azonosítója: a lap és az eszköz is benne van (ugyanaz a kép két eszközhöz két feltöltés). */
export function serviceWorksheetOperationId(input: {
  jobId: string;
  assetId: string;
  uri: string;
}): string {
  return `service-worksheet:${input.jobId}:${input.assetId}:${input.uri}`;
}

/** A lap sorban váró lépései és szerviz-munkalapjai (a `queuedGeneralMaintenanceState` tiszta fele). */
export function summarizeQueuedGeneralMaintenance(
  stepRows: readonly { payload_json: string }[],
  worksheetRows: readonly { payload_json: string }[],
  jobId: string,
): {
  steps: Partial<Record<GeneralMaintenanceStep, string>>;
  serviceWorksheets: number;
} {
  const steps: Partial<Record<GeneralMaintenanceStep, string>> = {};
  for (const row of stepRows) {
    const step = readQueuedJobStep(row.payload_json);
    if (step) steps[step.step] = step.at;
  }
  let serviceWorksheets = 0;
  for (const row of worksheetRows) {
    try {
      const p = JSON.parse(row.payload_json) as {
        documentType?: unknown;
        serviceJobId?: unknown;
      };
      if (p.documentType === "SERVICE_WORKSHEET" && p.serviceJobId === jobId)
        serviceWorksheets += 1;
    } catch {
      // az olvashatatlan sort a sor saját listája mutatja meg
    }
  }
  return { steps, serviceWorksheets };
}
