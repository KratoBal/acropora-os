import {
  currencyLabel,
  formatMoney,
  type BillingListCurrencyTotal,
} from "@acropora/types";

/**
 * A SZŰRT LISTA ÖSSZESÍTŐ SORA (Luca, 2026-12-04, kártya 3f5291c5; a díjbekérő és a vázlat kimaradása acrobot élő mérése alapján: a D és az ES ugyanazzal az összeggel áll): a kimenő és a bejövő lista alján, a legalsó sorban a szűrés ÖSSZES
 * találatának nettó és bruttó összege, nem csak a látható oldalé. Pénznemenként külön sor (az EUR és a HUF nem adódik össze). Az összeg
 * előjeles, ahogy a sorokon áll: a sztornózott számla és a Számlázz.hu-ból érkező negatív sztornója együtt nullát ad. Az összeget a szerver adja,
 * ugyanazzal a szűrővel, mint a listát: a képernyő nem számol, nem is oldalanként.
 *
 * Egy régebbi szerver-válaszban nincs `totals`: akkor a sor egyszerűen nem jelenik meg (nem nullát mutat).
 */
export function BillingListTotals({
  totals,
  noun,
}: {
  totals: readonly BillingListCurrencyTotal[] | undefined;
  /** A sorok megnevezése a darabszámnál: „bizonylat”, „bejövő számla”. */
  noun: string;
}) {
  if (!totals?.length) return null;
  return (
    <div
      role="group"
      aria-label="A szűrt találatok összesen"
      data-testid="billing-list-totals"
      className="border-t border-pilot-grey-200 bg-pilot-grey-50 px-5 py-3"
    >
      <p className="text-[10px] font-semibold uppercase tracking-wide text-pilot-grey-500">
        Összesen a szűrt találatokra, minden oldalon
      </p>
      <p className="text-xs text-pilot-grey-500">
        Kiállított számlák; díjbekérő, szállítólevél és vázlat nélkül, hacsak a
        szűrő nem azt kéri.
      </p>
      <ul className="mt-1 space-y-1">
        {totals.map((total) => {
          // a pénznem kódja csak azonosító (kulcs, tesztjel), a képernyőre a közös formázón át jut
          const code = total.currency;
          return (
            <li
              key={code}
              data-testid={`billing-list-total-${code}`}
              className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 text-sm"
            >
              <span className="text-pilot-grey-700">
                {total.count.toLocaleString("hu-HU")} {noun} ·{" "}
                <span className="font-medium">
                  {currencyLabel(total.currency)}
                </span>
              </span>
              <span className="flex flex-wrap items-baseline gap-x-6 gap-y-0.5 tabular-nums text-pilot-grey-900">
                <span>
                  Nettó{" "}
                  <strong className="font-semibold">
                    {formatMoney(total.netAmount, total.currency)}
                  </strong>
                  {total.netIncomplete ? (
                    <span
                      className="ml-1 text-xs text-pilot-grey-500"
                      title="Néhány soron nincs nettó összeg: a nettó összeg csak az ismert sorokat tartalmazza."
                    >
                      (részleges)
                    </span>
                  ) : null}
                </span>
                <span>
                  Bruttó{" "}
                  <strong className="font-semibold">
                    {formatMoney(total.grossAmount, total.currency)}
                  </strong>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
