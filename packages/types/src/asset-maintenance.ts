/**
 * AZ ESZKÖZ KARBANTARTÁSI GYAKORISÁGA (kártya c8f4ec0c, Balázs 2026-11-30 21:19 és 21:20 UTC): két fajta
 * karbantartás van, és a gyakoriság az ESZKÖZHÖZ tartozik, nem a szerződéshez (a szerződés marad a keret és az ár).
 *
 * - Megelőző karbantartás: alap gyakoriság 1 hónap.
 * - Általános karbantartás: alap gyakoriság 12 hónap (szabadon 3, 6 stb. is lehet).
 *
 * A fajta bekapcsolt állapota az intervallum megléte: `null` = nincs bekapcsolva. Külön logikai kapcsoló nem
 * kell, és így nem létezhet "bekapcsolva, de gyakoriság nélkül" állapot.
 *
 * AZ ESEDÉKESSÉG SZABÁLYA (Balázs): a következő esedékes nap = az utolsó ELVÉGZETT (aláírt) ilyen fajtájú
 * karbantartás napja plusz a gyakoriság; ha még nem volt, AZONNAL esedékes. A számítás egy helyen áll, hogy a
 * lap, a lista és az eszközlista ne tudjon eltérni egymástól.
 */

/** A szerver enum-értéke (`AssetMaintenanceKind`), egy helyen nevesítve. */
export const ASSET_MAINTENANCE_KINDS = ["PREVENTIVE", "GENERAL"] as const;
export type AssetMaintenanceKind = (typeof ASSET_MAINTENANCE_KINDS)[number];

export const ASSET_MAINTENANCE_KIND_LABELS: Record<
  AssetMaintenanceKind,
  string
> = {
  PREVENTIVE: "Megelőző karbantartás",
  GENERAL: "Általános karbantartás",
};

/** A kapcsoló bekapcsolásakor felkínált gyakoriság, hónapban. */
export const ASSET_MAINTENANCE_DEFAULT_MONTHS: Record<
  AssetMaintenanceKind,
  number
> = {
  PREVENTIVE: 1,
  GENERAL: 12,
};

/** A gyakoriság felső határa, hónapban (tíz év): egy elgépelt érték ne tolja ki az esedékességet a végtelenbe. */
export const ASSET_MAINTENANCE_MAX_MONTHS = 120;

export function isAssetMaintenanceKind(
  value: unknown,
): value is AssetMaintenanceKind {
  return (
    typeof value === "string" &&
    (ASSET_MAINTENANCE_KINDS as readonly string[]).includes(value)
  );
}

/** Érvényes gyakoriság: 1 és 120 közötti egész hónap. */
export function isValidMaintenanceMonths(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= ASSET_MAINTENANCE_MAX_MONTHS
  );
}

/**
 * HÓNAP HOZZÁADÁSA, A HÓ VÉGÉRE IGAZÍTVA: január 31. + 1 hónap február 28. (vagy 29.), nem március 3. A
 * számítás UTC naptárban megy, mert az esedékesség napra szól, nem órára.
 */
export function addMonthsClamped(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export interface AssetMaintenanceCadence {
  /** Gyakoriság hónapban; `null` = ez a fajta nincs bekapcsolva az eszközön. */
  intervalMonths: number | null;
  /** Az utolsó elvégzett (aláírt) ilyen karbantartás ideje; `null` = még nem volt. */
  lastDoneAt: Date | string | null;
}

/**
 * EGY FAJTA KÖVETKEZŐ ESEDÉKES NAPJA. `null`, ha a fajta nincs bekapcsolva (nincs mit esedékesnek mondani);
 * ha be van kapcsolva és még nem volt elvégezve, a `now` (azonnal esedékes).
 */
export function assetMaintenanceNextDue(
  cadence: AssetMaintenanceCadence,
  now: Date,
): Date | null {
  if (cadence.intervalMonths === null) return null;
  if (cadence.lastDoneAt === null) return new Date(now.getTime());
  return addMonthsClamped(new Date(cadence.lastDoneAt), cadence.intervalMonths);
}

/**
 * AZ ESZKÖZ EGYESÍTETT KÖVETKEZŐ ESEDÉKESSÉGE: a bekapcsolt fajták közül a legkorábbi. Ezt tárolja az
 * `Asset.nextServiceAt`, amit az eszközlista szűrője és a vezérlőpult widgetje már ma is olvas, tehát ezek
 * változatlanul működnek tovább. `null`, ha egyik fajta sincs bekapcsolva (akkor a régi napos szabály marad).
 */
export function assetCombinedNextDue(
  cadences: readonly AssetMaintenanceCadence[],
  now: Date,
): Date | null {
  let earliest: Date | null = null;
  for (const cadence of cadences) {
    const due = assetMaintenanceNextDue(cadence, now);
    if (due !== null && (earliest === null || due < earliest)) earliest = due;
  }
  return earliest;
}

/**
 * AZ "ESEDÉKES KARBANTARTÁSOK" LISTA SORA (kártya c8f4ec0c, 2. PR): egy eszköz egy bekapcsolt fajtája. Egy eszköz két sort is adhat
 * (megelőző és általános), mert a két fajta külön esedékes, és külön indítható.
 */
export interface AssetMaintenanceDueItem {
  assetId: string;
  assetNumber: string;
  assetName: string;
  kind: AssetMaintenanceKind;
  intervalMonths: number;
  /** Az utolsó elvégzett (aláírt) ilyen karbantartás ideje; `null` = még nem volt. */
  lastDoneAt: string | null;
  dueAt: string;
  /** Igaz, ha az esedékes nap már elérkezett (a még el nem végzett fajta is ide tartozik). */
  due: boolean;
  /** A partner (munkalap-partner) azonosítója és neve; `null`, ha az eszköz tulajdonosa nem munkalap-partner. */
  customerId: string | null;
  customerName: string | null;
  departmentId: string | null;
  /** A helyszín teljes útja a gyökértől. */
  departmentPath: string[] | null;
  /** A már nyitott, ugyanilyen fajtájú karbantartási lap: ilyenkor nem indítunk másodikat. */
  openJob: { id: string; jobNumber: string } | null;
}

export interface AssetMaintenanceDueResponse {
  items: AssetMaintenanceDueItem[];
  /** Igaz, ha a lista a határnál csonkult: a szűrők szűkítsenek, a lista nem hallgatja el. */
  truncated: boolean;
}

/**
 * AMIT A "KARBANTARTÁS INDÍTÁSA" ELŐTÖLT AZ ESZKÖZBŐL (kártya c8f4ec0c): a partner és a helyszín a munkalap-szerkesztő saját azonosítóival
 * (a szerver oldja fel, mert a szállítói eszköz partnere egy tükör-sor), és a legsürgősebb bekapcsolt fajta javaslata.
 */
export interface AssetMaintenanceStart {
  assetId: string;
  assetNumber: string;
  assetName: string;
  /** `null`, ha az eszköz tulajdonosa nem választható munkalap-partner: ilyenkor a partnert kézzel kell megadni. */
  partner: { customerId: string; name: string; partnerCode: string } | null;
  departmentId: string | null;
  suggestedKind: AssetMaintenanceKind | null;
}
