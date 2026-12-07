"use client";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { Alert, PageHeader, PilotSelect, PAGE_GUTTER_X } from "@acropora/ui";
import {
  formatNumber,
  formatPercent,
  hasPermission,
  PERMISSIONS,
  type AquariumAggregateBin,
  type AquariumAggregateCount,
  type AquariumAggregateSource,
  type AquariumMeasurementAggregate,
  type AquariumMeasurementAggregateReady,
} from "@acropora/types";
import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import { useAuth } from "@/components/auth/auth-provider";
import { ApiError } from "@/lib/api/client";
import { aquariumsApi } from "@/lib/api/aquariums";
import {
  PilotCard,
  PilotCardHeader,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import {
  AGGREGATE_PARAMETERS,
  AGGREGATE_SOURCE_OPTIONS,
  aggregateQuery,
  aggregateSetting,
  DEFAULT_AGGREGATE_PARAMETER,
  shownTarget,
  withEmptyBins,
} from "./measurement-aggregate-settings";

/**
 * VÍZMÉRÉSEK ÖSSZESÍTÉSE (task os-vizmeres-osszesito-nezet, acrobot 68534): the screen of `GET /aquariums/measurement-aggregate` (#3293),
 * which until now was a raw JSON link. Only what the route gives comes out: counts, percentiles and the bins, never a row, an aquarium or a
 * customer. The route is `settings.manage`'s, and so is this page (the link on the list as well). Fewer than 30 aquariums: a sentence, no
 * number. The target band is shown only where it is an approved customer band (`shownTarget`): never for phosphate.
 */

/** The decimals the numbers of a parameter are shown with: as many as its bin width has (0.5 -> 1, 0.02 -> 2). */
function decimalsOf(binWidth: number): number {
  const text = String(binWidth);
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

const countText = (count: AquariumAggregateCount) =>
  count === "<5" ? "5-nél kevesebb" : formatNumber(count, 0);

function binLabel(bin: AquariumAggregateBin, decimals: number): string {
  const n = (value: number) => formatNumber(value, decimals);
  if (bin.from === null && bin.to !== null) return `${n(bin.to)} alatt`;
  if (bin.to === null && bin.from !== null) return `${n(bin.from)} felett`;
  return `${n(bin.from ?? 0)}–${n(bin.to ?? 0)}`;
}

/** A bin lies in the band when it starts at or above the band's lower end and ends at or below its upper end (the band's ends included). */
function binInBand(
  bin: AquariumAggregateBin,
  band: { min: number; max: number },
) {
  return (
    bin.from !== null &&
    bin.to !== null &&
    bin.from >= band.min &&
    bin.to <= band.max
  );
}

export function PilotMeasurementAggregatePage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SETTINGS_MANAGE),
  );
  const [parameter, setParameter] = useState<string>(
    DEFAULT_AGGREGATE_PARAMETER.code,
  );
  const [source, setSource] = useState<AquariumAggregateSource>("SHOP");
  const [result, setResult] = useState<AquariumMeasurementAggregate | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setting = aggregateSetting(parameter);

  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    aquariumsApi
      .measurementAggregate(
        token,
        aggregateQuery(setting, source),
        controller.signal,
      )
      .then((answer) => setResult(answer))
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setResult(null);
        setError(
          cause instanceof ApiError
            ? cause.message
            : "Az összesítés nem töltődött be.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [canManage, token, setting, source]);

  if (!canManage)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a vízmérések összesítéséhez"
        description="settings.manage jogosultság szükséges."
      />
    );

  return (
    <PilotThemeRoot
      bleed
      className="flex min-h-screen flex-col bg-pilot-grey-50"
    >
      <div className={`${PAGE_GUTTER_X} pt-6`}>
        <PilotBackLink href="/akvariumok">Akváriumok</PilotBackLink>
        <PageHeader
          title="Vízmérések összesítése"
          description="Vevői tengeri akváriumok: akváriumonként a legutóbbi mérés az elmúlt 12 hónapból. Csak összesített szám látszik, egyedi mérés, akvárium vagy vevő soha."
        />
      </div>

      <div className={`flex flex-1 flex-col gap-5 ${PAGE_GUTTER_X} py-6`}>
        <PilotCard>
          <div className="flex flex-wrap items-end gap-5 px-5 py-4">
            <label className="flex w-full flex-col gap-1.5 sm:w-56">
              <span className="text-xs text-pilot-grey-500">Paraméter</span>
              <PilotSelect
                aria-label="Paraméter"
                value={parameter}
                onChange={setParameter}
              >
                {AGGREGATE_PARAMETERS.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </PilotSelect>
            </label>
            <label className="flex w-full flex-col gap-1.5 sm:w-64">
              <span className="text-xs text-pilot-grey-500">Ki mérte</span>
              <PilotSelect
                aria-label="Ki mérte"
                value={source}
                onChange={(next) => setSource(next as AquariumAggregateSource)}
              >
                {AGGREGATE_SOURCE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </PilotSelect>
            </label>
          </div>
        </PilotCard>

        {error ? (
          <Alert variant="danger" title="Hiba" description={error} />
        ) : null}

        {loading && !result ? (
          <div className="h-80 animate-pulse rounded-lg bg-pilot-grey-100" />
        ) : null}

        {result && !result.available ? (
          <Alert
            variant="info"
            title="Kevés akvárium"
            description={`Ehhez a beállításhoz ${result.minimumAquariums}-nál kevesebb akvárium mérése van, ezért nem mutatunk számot. Ennyi alatt egy-egy vevő medencéje kiolvasható lenne az összesítésből.`}
          />
        ) : null}

        {result && result.available ? (
          <AggregateResult result={result} label={setting.label} />
        ) : null}
      </div>
    </PilotThemeRoot>
  );
}

function AggregateResult({
  result,
  label,
}: {
  result: AquariumMeasurementAggregateReady;
  label: string;
}) {
  const decimals = decimalsOf(result.binWidth);
  const value = (n: number) => `${formatNumber(n, decimals)} ${result.unit}`;
  const band = shownTarget(result);
  const data = useMemo(
    () =>
      withEmptyBins(result.bins, result.binWidth).map((bin) => ({
        label: binLabel(bin, decimals),
        // a masked cell ("<5") has no height: it is drawn as an empty column with its label, never as an invented number
        count: bin.akvarium === "<5" ? 0 : bin.akvarium,
        masked: bin.akvarium === "<5",
        text: bin.akvarium === "<5" ? "<5" : formatNumber(bin.akvarium, 0),
        inBand: band !== null && band.onBinEdges && binInBand(bin, band),
      })),
    [result.bins, result.binWidth, decimals, band],
  );

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile title="Akváriumok" value={formatNumber(result.akvarium, 0)} />
        <Tile title="Medián" value={value(result.percentiles.p50)} />
        <Tile
          title="A középső 80 százalék"
          value={`${formatNumber(result.percentiles.p10, decimals)}–${value(result.percentiles.p90)}`}
        />
        <Tile
          title="Ki mérte"
          value={`Munkatárs: ${countText(result.sources.SHOP)}`}
          sub={`Vevő (ReefClub): ${countText(result.sources.MANUAL)}`}
        />
      </div>

      {band ? (
        <PilotCard>
          <PilotCardHeader
            title={`A jóváhagyott sávhoz mérve (${formatNumber(band.min, decimals)}–${value(band.max)})`}
          />
          <div className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-3">
            <Tile
              title="A sáv alatt"
              value={formatPercent(band.belowPercent, 0)}
            />
            <Tile title="A sávban" value={formatPercent(band.inPercent, 0)} />
            <Tile
              title="A sáv felett"
              value={formatPercent(band.abovePercent, 0)}
            />
          </div>
        </PilotCard>
      ) : result.target ? (
        <p className="text-sm text-pilot-grey-500">
          Ehhez a paraméterhez nincs jóváhagyott vevői sáv, ezért sávot itt sem
          mutatunk.
        </p>
      ) : null}

      <PilotCard>
        <PilotCardHeader title={`${label} eloszlása (${result.unit})`} />
        <div className="px-2 py-4 sm:px-5">
          <div style={{ height: 300 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data}
                margin={{ top: 20, right: 8, left: 0, bottom: 0 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="#e2e5e9"
                  vertical={false}
                />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: "#9ba3ae" }}
                  tickLine={false}
                  axisLine={false}
                  interval="preserveStartEnd"
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 10, fill: "#9ba3ae" }}
                  tickLine={false}
                  axisLine={false}
                  width={32}
                />
                {/* a masked cell gets a stub (its height is not a number) so its "<5" label is drawn above it; a filled-in empty bin gets none, it is a real 0 */}
                <Bar
                  dataKey="count"
                  radius={[3, 3, 0, 0]}
                  minPointSize={(_, index) => (data[index]?.masked ? 3 : 0)}
                  isAnimationActive={false}
                >
                  {data.map((row) => (
                    <Cell
                      key={row.label}
                      fill={row.inBand ? "#1f8a8a" : "#9fc9c9"}
                    />
                  ))}
                  <LabelList
                    dataKey="text"
                    position="top"
                    style={{ fontSize: 10, fill: "#6b7583" }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          {band && band.onBinEdges ? (
            <p className="px-3 pt-2 text-xs text-pilot-grey-500">
              A sötétebb oszlopok esnek a jóváhagyott sávba.
            </p>
          ) : null}
        </div>
      </PilotCard>

      <PilotCard>
        <PilotCardHeader title="Darabszámok sávonként" />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-pilot-grey-100 text-left text-xs text-pilot-grey-500">
                <th className="px-5 py-2 font-medium">Sáv ({result.unit})</th>
                <th className="px-5 py-2 text-right font-medium">Akvárium</th>
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.label} className="border-b border-pilot-grey-50">
                  <td className="px-5 py-1.5 text-pilot-grey-900">
                    {row.label}
                  </td>
                  <td className="px-5 py-1.5 text-right tabular-nums text-pilot-grey-900">
                    {row.text}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="px-5 py-3 text-xs text-pilot-grey-500">
          Hihető tartomány: {formatNumber(result.plausibleRange.min, decimals)}–
          {value(result.plausibleRange.max)}. Ezen kívül{" "}
          {countText(result.kiszurtHihetoTartomanyonKivul)} akvárium értéke
          elírásnak számít, és nincs benne az összesítésben. Az 5-nél kisebb
          cellák szám nélkül jelennek meg.
        </p>
      </PilotCard>
    </>
  );
}

function Tile({
  title,
  value,
  sub,
}: {
  title: string;
  value: string;
  sub?: string;
}) {
  return (
    <PilotCard className="px-4 py-3">
      <div className="text-xs text-pilot-grey-500">{title}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums text-pilot-grey-900">
        {value}
      </div>
      {sub ? (
        <div className="mt-0.5 text-xs text-pilot-grey-500">{sub}</div>
      ) : null}
    </PilotCard>
  );
}
