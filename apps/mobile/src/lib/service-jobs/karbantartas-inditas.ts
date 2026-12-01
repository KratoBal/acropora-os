/**
 * A KARBANTARTÁS INDÍTÁSA A TELEFONRÓL (kártya 9b2232d4, Balázs 2026-12-01 07:30 UTC: "igen kellene"): az eszköz lapjáról nyíló új
 * karbantartási lap fajtája. A webes "Karbantartás indítása" mintája (`maintenanceCadenceRows` és `mostUrgentMaintenanceKind` az
 * `apps/web/src/components/service-assets/asset-maintenance-form.ts`-ben, az esedékesség szabálya a `packages/types` `asset-maintenance.ts`-ében),
 * de a telefon app a munkatér csomagjait nem éri el, ezért a másolat itt áll.
 *
 * MIÉRT NEM A `maintenance-start` VÉGPONT: a web abból a partnert és a helyszínt tölti elő, mert ott a SEMMIBŐL kell választani. A telefon
 * gép elől nyit (`originAssetId`), a partnert és a helyszínt a szerver vezeti le, tehát csak a fajta kell -- és az az eszköz adatlapján
 * már ott áll (a négy gyakoriság-mező). Így térerő nélkül, a mentett adatlapból is működik, és nem kell új hívás.
 *
 * RELATÍV ÚT, NEM `@/` ALIAS: ez a modul spec-ből is behúzódik (lásd a `tsconfig.test.json` fejlécét).
 */

/** A szerver enum-értéke (`AssetMaintenanceKind`); a sorrend a döntetlen szabálya is: előbb a megelőző. */
export const KARBANTARTAS_FAJTAK = ["PREVENTIVE", "GENERAL"] as const;
export type KarbantartasFajta = (typeof KARBANTARTAS_FAJTAK)[number];

export const KARBANTARTAS_FAJTA_NEVEK: Record<KarbantartasFajta, string> = {
  PREVENTIVE: "Megelőző karbantartás",
  GENERAL: "Általános karbantartás",
};

export function karbantartasFajtaE(value: unknown): value is KarbantartasFajta {
  return (
    typeof value === "string" &&
    (KARBANTARTAS_FAJTAK as readonly string[]).includes(value)
  );
}

/** Az eszköz adatlapjának gyakoriság-mezői; a mező hiánya = a fajta nincs bekapcsolva. */
export interface KarbantartasGyakorisag {
  preventiveIntervalMonths?: number | null;
  generalIntervalMonths?: number | null;
  preventiveLastDoneAt?: string | null;
  generalLastDoneAt?: string | null;
}

/** Hónap hozzáadása a hó végére igazítva, UTC naptárban (a `packages/types` `addMonthsClamped`-jének másolata). */
function honapotHozzaad(datum: Date, honap: number): Date {
  const eredmeny = new Date(datum.getTime());
  const nap = eredmeny.getUTCDate();
  eredmeny.setUTCDate(1);
  eredmeny.setUTCMonth(eredmeny.getUTCMonth() + honap);
  const utolsoNap = new Date(
    Date.UTC(eredmeny.getUTCFullYear(), eredmeny.getUTCMonth() + 1, 0),
  ).getUTCDate();
  eredmeny.setUTCDate(Math.min(nap, utolsoNap));
  return eredmeny;
}

export interface BekapcsoltFajta {
  fajta: KarbantartasFajta;
  /** A következő esedékes nap: az utolsó elvégzés plusz a gyakoriság, vagy a `most`, ha még nem volt. */
  esedekes: Date;
}

/** Az eszközön bekapcsolt fajták, esedékesség szerint (a legsürgősebb elöl; döntetlenkor a megelőző). */
export function bekapcsoltFajtak(
  eszkoz: KarbantartasGyakorisag,
  most: Date,
): BekapcsoltFajta[] {
  const sorok: BekapcsoltFajta[] = [];
  for (const fajta of KARBANTARTAS_FAJTAK) {
    const honap =
      fajta === "PREVENTIVE"
        ? eszkoz.preventiveIntervalMonths
        : eszkoz.generalIntervalMonths;
    if (!honap) continue;
    const utolso =
      (fajta === "PREVENTIVE"
        ? eszkoz.preventiveLastDoneAt
        : eszkoz.generalLastDoneAt) ?? null;
    sorok.push({
      fajta,
      esedekes: utolso
        ? honapotHozzaad(new Date(utolso), honap)
        : new Date(most.getTime()),
    });
  }
  // stabil rendezés: egyenlő esedékességnél a KARBANTARTAS_FAJTAK sorrendje marad
  return sorok.sort((a, b) => a.esedekes.getTime() - b.esedekes.getTime());
}

/**
 * MIT KÍNÁL A KÉPERNYŐ:
 * - egy bekapcsolt fajta: az, választás nélkül (a fajta az eszközből következik);
 * - két bekapcsolt fajta: választás, a legsürgősebb előre kijelölve;
 * - egyik sincs bekapcsolva: választás, kijelölés nélkül (a szerelő mondja meg, a lap fajta nélkül nem nyílik).
 */
export interface FajtaKinalat {
  valaszthato: KarbantartasFajta[];
  javasolt: KarbantartasFajta | null;
}

export function fajtaKinalat(
  eszkoz: KarbantartasGyakorisag,
  most: Date,
): FajtaKinalat {
  const bekapcsolt = bekapcsoltFajtak(eszkoz, most);
  const legsurgosebb = bekapcsolt[0];
  if (!legsurgosebb)
    return { valaszthato: [...KARBANTARTAS_FAJTAK], javasolt: null };
  return {
    valaszthato: KARBANTARTAS_FAJTAK.filter((fajta) =>
      bekapcsolt.some((sor) => sor.fajta === fajta),
    ),
    javasolt: legsurgosebb.fajta,
  };
}

/** Az előtöltött cím a webes mintára: "Megelőző karbantartás: <eszköz neve>". */
export function karbantartasCime(
  fajta: KarbantartasFajta,
  eszkozNeve: string,
): string {
  return `${KARBANTARTAS_FAJTA_NEVEK[fajta]}: ${eszkozNeve}`;
}
