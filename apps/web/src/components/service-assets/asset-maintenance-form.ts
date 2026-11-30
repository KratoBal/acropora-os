import {
  ASSET_MAINTENANCE_DEFAULT_MONTHS,
  ASSET_MAINTENANCE_KIND_LABELS,
  ASSET_MAINTENANCE_KINDS,
  ASSET_MAINTENANCE_MAX_MONTHS,
  assetMaintenanceNextDue,
  isValidMaintenanceMonths,
  type AssetMaintenanceKind,
} from "@acropora/types";

/**
 * A KARBANTARTÁSI GYAKORISÁG ŰRLAP-ÁLLAPOTA FAJTÁNKÉNT (kártya c8f4ec0c). A kapcsoló és a szám KÜLÖN áll: a kikapcsolt
 * fajta megőrzi, amit beírtak, de nem megy el, és a bekapcsolt fajta üres vagy hibás száma NEM esik csendben "ki"
 * állapotba, hanem hibaüzenetet kap (a szerver a fajta megléteként érti a bekapcsolást).
 */
export interface MaintenanceCadenceField {
  enabled: boolean;
  /** A gyakoriság hónapban, szövegként (a beviteli mező értéke). */
  months: string;
}

export type MaintenanceCadenceForm = Record<
  AssetMaintenanceKind,
  MaintenanceCadenceField
>;

export const emptyMaintenanceCadenceForm = (): MaintenanceCadenceForm => ({
  PREVENTIVE: {
    enabled: false,
    months: String(ASSET_MAINTENANCE_DEFAULT_MONTHS.PREVENTIVE),
  },
  GENERAL: {
    enabled: false,
    months: String(ASSET_MAINTENANCE_DEFAULT_MONTHS.GENERAL),
  },
});

/** A tárolt eszközből az űrlap állapota: a meglévő gyakoriság be van kapcsolva, a hiányzó ki, az alap felkínálva. */
export function maintenanceCadenceFormOf(asset: {
  preventiveIntervalMonths?: number | null;
  generalIntervalMonths?: number | null;
}): MaintenanceCadenceForm {
  const form = emptyMaintenanceCadenceForm();
  if (asset.preventiveIntervalMonths)
    form.PREVENTIVE = {
      enabled: true,
      months: String(asset.preventiveIntervalMonths),
    };
  if (asset.generalIntervalMonths)
    form.GENERAL = {
      enabled: true,
      months: String(asset.generalIntervalMonths),
    };
  return form;
}

/** A fajta mentendő értéke: hónap szám (bekapcsolt, érvényes), vagy `null` (kikapcsolt). Érvénytelen értékre `null`, de azt a `maintenanceCadenceProblem` előbb elutasítja. */
export function maintenanceMonthsToSave(
  field: MaintenanceCadenceField,
): number | null {
  if (!field.enabled) return null;
  const months = Number(field.months);
  return isValidMaintenanceMonths(months) ? months : null;
}

/** Hibaüzenet az első bekapcsolt, de érvénytelen gyakoriságra; `null`, ha rendben van. */
export function maintenanceCadenceProblem(
  form: MaintenanceCadenceForm,
): string | null {
  for (const kind of ASSET_MAINTENANCE_KINDS) {
    const field = form[kind];
    if (!field.enabled) continue;
    if (!isValidMaintenanceMonths(Number(field.months)))
      return `${ASSET_MAINTENANCE_KIND_LABELS[kind]}: a gyakoriság 1 és ${ASSET_MAINTENANCE_MAX_MONTHS} közötti egész hónap legyen.`;
  }
  return null;
}

export interface MaintenanceCadenceRow {
  kind: AssetMaintenanceKind;
  label: string;
  /** "1 hónaponként" */
  frequencyText: string;
  lastDoneAt: string | null;
  dueAt: string;
  /** Igaz, ha az esedékes nap már elérkezett (a még el nem végzett fajta is ide tartozik). */
  due: boolean;
}

/**
 * AZ ESZKÖZ LAPJÁN LÁTSZÓ SOROK: csak a bekapcsolt fajták, a szám és az esedékesség ugyanabból a közös szabályból
 * (`assetMaintenanceNextDue`), amit a lista és a szerver is használ.
 */
export function maintenanceCadenceRows(
  asset: {
    preventiveIntervalMonths?: number | null;
    generalIntervalMonths?: number | null;
    preventiveLastDoneAt?: string | null;
    generalLastDoneAt?: string | null;
  },
  now: Date,
): MaintenanceCadenceRow[] {
  const rows: MaintenanceCadenceRow[] = [];
  for (const kind of ASSET_MAINTENANCE_KINDS) {
    const months =
      kind === "PREVENTIVE"
        ? asset.preventiveIntervalMonths
        : asset.generalIntervalMonths;
    if (!months) continue;
    const lastDoneAt =
      (kind === "PREVENTIVE"
        ? asset.preventiveLastDoneAt
        : asset.generalLastDoneAt) ?? null;
    const dueAt = assetMaintenanceNextDue(
      { intervalMonths: months, lastDoneAt },
      now,
    );
    if (!dueAt) continue;
    rows.push({
      kind,
      label: ASSET_MAINTENANCE_KIND_LABELS[kind],
      frequencyText: `${months} hónaponként`,
      lastDoneAt,
      dueAt: dueAt.toISOString(),
      due: dueAt.getTime() <= now.getTime(),
    });
  }
  return rows;
}

/** A legsürgősebb bekapcsolt fajta (legkorábbi esedékesség; döntetlenkor a megelőző); `null`, ha egyik sincs bekapcsolva. A "Karbantartás indítása" link ezt viszi. */
export function mostUrgentMaintenanceKind(
  rows: readonly MaintenanceCadenceRow[],
): AssetMaintenanceKind | null {
  let best: MaintenanceCadenceRow | null = null;
  for (const row of rows)
    if (best === null || row.dueAt < best.dueAt) best = row;
  return best?.kind ?? null;
}
