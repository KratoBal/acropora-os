/**
 * A KÖNYVELŐI CSOMAG ADATFORRÁSAI A HÓNAP LAPJÁNAK TESZTJÉHEZ (Balázs, 2026-12-01: a „PDF hiányzik” állapotot a hónap lapja a csomag-ellenőrzésből képezi, tehát minden
 * `month()`/`item()` hívás olvassa ezeket). Alapértelmezés: MINDEN dokumentumnak van PDF-je, nincs bejövő számla-sor és nincs levonás, vagyis egy Megvan tétel Megvan marad: az az
 * állapot-tesztek tárgya, nem a fájl. A PDF-hiány tesztje a saját fájl-térképét adja (`missing-invoices-exports.spec.ts`).
 */
const PDF_HEAD = new TextEncoder().encode("%PDF-");

export function packageRepositoryFake() {
  return {
    packageReadings: async () => ({ feed: [], readings: new Map() }),
    settledByDeduction: async () => ({
      foxpost: new Set<string>(),
      gls: new Set<string>(),
    }),
    packageBillingRows: async () => ({ rows: [], refs: [] }),
    originalHeads: async (ids: readonly string[]) =>
      new Map(
        ids.map((id) => [id, { fileName: `${id}.pdf`, content: PDF_HEAD }]),
      ),
  };
}
