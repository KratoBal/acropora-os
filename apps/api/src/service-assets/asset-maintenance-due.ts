import {
  ASSET_MAINTENANCE_KINDS,
  assetMaintenanceNextDue,
  type AssetMaintenanceDueItem,
  type AssetMaintenanceKind,
  type AssetMaintenanceStart,
} from "@acropora/types";

/**
 * AZ "ESEDÉKES KARBANTARTÁSOK" LISTA SORAI ÉS AZ INDÍTÁS ELŐTÖLTÉSE (kártya c8f4ec0c, 2. PR), adatbázis nélkül, hogy a szabály tesztelhető legyen.
 * Az esedékesség egyetlen szabályát (`assetMaintenanceNextDue`: utolsó elvégzett plusz gyakoriság, ha még nem volt: azonnal) a types csomag adja,
 * ugyanazt, amit az eszköz lapja és az aláírás léptetése is használ.
 */

export interface MaintenanceDueAssetRow {
  id: string;
  assetNumber: string;
  name: string;
  /** A munkalap-partner azonosítója: a tulajdonos vevő, vagy a szállítói tulajdonos tükör-sora. */
  customerId: string | null;
  customerName: string | null;
  departmentId: string | null;
  preventiveIntervalMonths: number | null;
  generalIntervalMonths: number | null;
  preventiveLastDoneAt: Date | null;
  generalLastDoneAt: Date | null;
}

const DAY_MS = 86_400_000;

function cadenceOf(row: MaintenanceDueAssetRow, kind: AssetMaintenanceKind) {
  return kind === "PREVENTIVE"
    ? {
        intervalMonths: row.preventiveIntervalMonths,
        lastDoneAt: row.preventiveLastDoneAt,
      }
    : {
        intervalMonths: row.generalIntervalMonths,
        lastDoneAt: row.generalLastDoneAt,
      };
}

/**
 * A SOROK: eszközönként és bekapcsolt fajtánként egy, csak az esedékesek (a `withinDays` napon belül is: 0 = mára és a lejártak), a legrégebben
 * esedékes elöl. Az ugyanilyen fajtájú NYITOTT karbantartási lap a sorra kerül, hogy a lista ne kínáljon másodikat.
 */
export function buildMaintenanceDueItems(input: {
  rows: readonly MaintenanceDueAssetRow[];
  now: Date;
  kind?: AssetMaintenanceKind;
  withinDays: number;
  paths: ReadonlyMap<string, string[]>;
  openJobs: ReadonlyMap<string, { id: string; jobNumber: string }>;
}): AssetMaintenanceDueItem[] {
  const horizon = input.now.getTime() + input.withinDays * DAY_MS;
  const items: AssetMaintenanceDueItem[] = [];
  for (const row of input.rows) {
    for (const kind of ASSET_MAINTENANCE_KINDS) {
      if (input.kind && input.kind !== kind) continue;
      const cadence = cadenceOf(row, kind);
      const dueAt = assetMaintenanceNextDue(cadence, input.now);
      if (!dueAt || cadence.intervalMonths === null) continue;
      if (dueAt.getTime() > horizon) continue;
      items.push({
        assetId: row.id,
        assetNumber: row.assetNumber,
        assetName: row.name,
        kind,
        intervalMonths: cadence.intervalMonths,
        lastDoneAt: cadence.lastDoneAt
          ? new Date(cadence.lastDoneAt).toISOString()
          : null,
        dueAt: dueAt.toISOString(),
        due: dueAt.getTime() <= input.now.getTime(),
        customerId: row.customerId,
        customerName: row.customerName,
        departmentId: row.departmentId,
        departmentPath: row.departmentId
          ? (input.paths.get(row.departmentId) ?? null)
          : null,
        openJob: input.openJobs.get(`${row.id}:${kind}`) ?? null,
      });
    }
  }
  return items.sort(
    (a, b) =>
      a.dueAt.localeCompare(b.dueAt) ||
      a.assetNumber.localeCompare(b.assetNumber, "hu") ||
      a.kind.localeCompare(b.kind),
  );
}

/** A legsürgősebb bekapcsolt fajta (a legkorábbi esedékesség; döntetlenkor a megelőző); `null`, ha egyik sincs bekapcsolva. */
export function suggestedMaintenanceKind(
  row: MaintenanceDueAssetRow,
  now: Date,
): AssetMaintenanceKind | null {
  let best: { kind: AssetMaintenanceKind; dueAt: Date } | null = null;
  for (const kind of ASSET_MAINTENANCE_KINDS) {
    const dueAt = assetMaintenanceNextDue(cadenceOf(row, kind), now);
    if (dueAt && (best === null || dueAt < best.dueAt)) best = { kind, dueAt };
  }
  return best?.kind ?? null;
}

export function buildMaintenanceStart(input: {
  row: MaintenanceDueAssetRow;
  partner: AssetMaintenanceStart["partner"];
  now: Date;
}): AssetMaintenanceStart {
  return {
    assetId: input.row.id,
    assetNumber: input.row.assetNumber,
    assetName: input.row.name,
    partner: input.partner,
    departmentId: input.row.departmentId,
    suggestedKind: suggestedMaintenanceKind(input.row, input.now),
  };
}
