import type { AquariumMeasurementParameterCode } from "./aquarium-management.js";

/**
 * A VÍZMÉRÉSEK ÖSSZESÍTÉSE EGY PARAMÉTERRE (task os-vizmeres-osszesites; a YouTube-epizódok adata, Balázs 2026-12-07: „Mehet” a név nélküli,
 * összesített adatra). CSAK ÖSSZESÍTETT SZÁM jön ki: akváriumra, vevőre, időpontra lebontott sor soha. Az egység EGY VEVŐI AKVÁRIUM = EGY
 * ÉRTÉK: a legutóbbi mérése az ablakban (a gyakran mérők ne számítsanak többször).
 */

/** Legalább ennyi akváriumból áll az összesítés; kevesebbnél a válasz üres (nincs szám, a darabszám sem). */
export const AQUARIUM_AGGREGATE_MIN_AQUARIUMS = 30;

/** Egy cella (sáv, forrás, kiszűrt) ennél kevesebb akváriumnál "<5", nem szám (és az üres cella nem jelenik meg). */
export const AQUARIUM_AGGREGATE_MIN_CELL = 5;

/** Az ablak: az akvárium utolsó mérése az elmúlt ennyi hónapból. */
export const AQUARIUM_AGGREGATE_WINDOW_MONTHS = 12;

/**
 * A MÉRÉS FORRÁSA (barracuda 68413, 13a). `MANUAL`: a vevő saját kezű mérése a ReefClub appból (`source = REEFCLUB_MANUAL`); `SHOP`:
 * minden más, vagyis MUNKATÁRS rögzítette (a bolti pultnál, a helyszíni karbantartó, vagy bárki más; a `source` az űrlapon szabad szöveg, tehát a
 * bolti és a karbantartói mérést NEM választja szét megbízhatóan). `ALL`: mindkettő.
 */
export const AQUARIUM_AGGREGATE_SOURCES = ["ALL", "SHOP", "MANUAL"] as const;
export type AquariumAggregateSource =
  (typeof AQUARIUM_AGGREGATE_SOURCES)[number];

/** A víztípus: a célsáv csak a TENGERI-re van meghatározva, ezért az az alapértelmezés; EDESVIZI-nél nincs célsáv-arány. */
export const AQUARIUM_AGGREGATE_WATER_TYPES = ["TENGERI", "EDESVIZI"] as const;
export type AquariumAggregateWaterType =
  (typeof AQUARIUM_AGGREGATE_WATER_TYPES)[number];

/** Egy szám, vagy "<5": a kis cella nem jelenik meg számként. */
export type AquariumAggregateCount = number | "<5";

export interface AquariumAggregateBin {
  /** A sáv alsó határa (benne van); `null`: nyitott alsó vég (a `tailBelow` alatti értékek). */
  from: number | null;
  /** A sáv felső határa (NINCS benne); `null`: nyitott felső vég (a `tailAbove` és afelettiek). */
  to: number | null;
  akvarium: AquariumAggregateCount;
}

/** Az összesítés, ha elég akvárium van hozzá. */
export interface AquariumMeasurementAggregateReady {
  available: true;
  parameter: AquariumMeasurementParameterCode;
  unit: string;
  waterType: AquariumAggregateWaterType;
  /** A kért forrás-szűrő. */
  source: AquariumAggregateSource;
  /**
   * MELY FORRÁSBÓL ÁLL AZ ÖSSZESÍTÉS (barracuda 68413, 13a): hány akvárium értéke jött a bolt/karbantartó rögzítéséből, hány a vevő
   * appjából. A szűrő a MÉRÉSEKET szűri a legutóbbi kiválasztása ELŐTT, tehát `source: SHOP` mellett a `MANUAL` 0.
   */
  sources: { SHOP: AquariumAggregateCount; MANUAL: AquariumAggregateCount };
  windowMonths: number;
  /** A hihető tartomány (a kérésből): ezen kívüli értékek (elírás, más mértékegység) nem számítanak, csak darabszámként jönnek ki. */
  plausibleRange: { min: number; max: number };
  akvarium: number;
  kiszurtHihetoTartomanyonKivul: AquariumAggregateCount;
  percentiles: {
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
  };
  /** A célsávhoz viszonyítva, százalékban (egész); `null`, ha nincs célsáv (édesvíz, vagy a paraméternek nincs). */
  target: {
    min: number;
    max: number;
    belowPercent: number;
    inPercent: number;
    abovePercent: number;
    /** A célsáv két határa oszlophatárra esik-e (barracuda 68413, 14): ha igen, a sávok pontosan a célsávot rajzolják. */
    onBinEdges: boolean;
  } | null;
  /** A sáv-szélesség (a kérésből). A sávok a szélesség többszöröseitől indulnak. */
  binWidth: number;
  bins: AquariumAggregateBin[];
}

/** Kevés akvárium: semmi szám, a darabszám sem. */
export interface AquariumMeasurementAggregateUnavailable {
  available: false;
  reason: "too_few_aquariums";
  minimumAquariums: number;
}

export type AquariumMeasurementAggregate =
  AquariumMeasurementAggregateReady | AquariumMeasurementAggregateUnavailable;
