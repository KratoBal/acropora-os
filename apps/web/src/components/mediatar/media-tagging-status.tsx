"use client";
import {
  formatNumber,
  mediaTaggingStopReasonText,
  type MediaTaggingBatchSummary,
  type MediaTaggingProgress,
  type MediaTaggingUsageToday,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { PilotButton } from "@/components/pilot/pilot-ui";
import { MediaTaggingAlbums } from "./media-tagging-albums";

/**
 * A CÍMKÉZÉS ÁLLAPOTA (task mediatar-cimkezes-allapot). Balázs azért kapcsoltatta be az AI-címkézést, hogy „le tudjuk merni milyen
 * hatekonysaggal dolgozik” (OS szál, msg 1579572481528823818); eddig ehhez csak a nyers API volt. Három olvasó végpont: a mai hívások a
 * napi keretből és a tokenek, az ütemezett körök (mit nézett meg, mit küldött, mi lett belőle, miért állt meg), és hány kép van még
 * hátra az albumból (becslés). FORINT NINCS: az OS-ben nincs elfogadott token-ár, és egy kitalált szorzó rosszabb a semminél.
 */
const timeFormatter = new Intl.DateTimeFormat("hu-HU", {
  timeZone: "Europe/Budapest",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

interface StatusData {
  usage: MediaTaggingUsageToday;
  batches: MediaTaggingBatchSummary[];
  progress: MediaTaggingProgress;
}

export function remainingText(progress: MediaTaggingProgress): string {
  if (!progress.albumSet) return "Nincs bekapcsolt album";
  if (progress.remaining === null) return "A fotótár nem válaszolt";
  return `kb. ${formatNumber(progress.remaining, 0)} kép`;
}

export function MediaTaggingStatus({ token }: { token: string }) {
  const [data, setData] = useState<StatusData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [usage, batches, progress] = await Promise.all([
          mediatarApi.taggingUsage(token, signal),
          mediatarApi.taggingBatches(token, signal),
          mediatarApi.taggingProgress(token, signal),
        ]);
        setData({ usage, batches, progress });
      } catch (cause) {
        if (signal?.aborted) return;
        setError(
          cause instanceof ApiError
            ? cause.message
            : "A címkézés állapota nem töltődött be.",
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const summary = data
    ? `ma ${formatNumber(data.usage.calls, 0)} / ${formatNumber(data.usage.limit, 0)} hívás, hátra: ${remainingText(data.progress)}`
    : error
      ? "nem töltődött be"
      : "betöltés…";

  return (
    <details className="rounded-2xl border border-pilot-grey-200 bg-white">
      <summary className="cursor-pointer px-5 py-3 text-sm text-pilot-grey-900">
        <span className="font-medium">Címkézés</span>
        <span className="ml-2 text-pilot-grey-500">{summary}</span>
      </summary>
      <div className="flex flex-col gap-4 border-t border-pilot-grey-100 px-5 py-4">
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
        {data ? <StatusBody data={data} /> : null}
        <MediaTaggingAlbums token={token} />
        <div className="flex flex-wrap items-center gap-3">
          <PilotButton
            variant="secondary"
            disabled={loading}
            onClick={() => void load()}
          >
            Frissítés
          </PilotButton>
          <span className="text-xs text-pilot-grey-500">
            Ár nélkül: az OS-ben nincs elfogadott token-ár, ezért csak a
            tokeneket mutatjuk.
          </span>
        </div>
      </div>
    </details>
  );
}

function StatusBody({ data }: { data: StatusData }) {
  const { usage, batches, progress } = data;
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile
          title="Mai hívások"
          value={`${formatNumber(usage.calls, 0)} / ${formatNumber(usage.limit, 0)}`}
          sub={scheduledText(usage.scheduledDaily)}
        />
        <Tile
          title="Bemeneti token ma"
          value={formatNumber(usage.inputTokens, 0)}
        />
        <Tile
          title="Kimeneti token ma"
          value={formatNumber(usage.outputTokens, 0)}
        />
        <Tile
          title="Hátra a bekapcsolt albumokból"
          value={remainingText(progress)}
          sub={
            progress.albumSet && progress.albumAssetCount !== null
              ? `${formatNumber(progress.albumAssetCount, 0)} képből ${formatNumber(progress.processed, 0)} kész (becslés)`
              : progress.albumSet && progress.libraryError
                ? `hibakód: ${progress.libraryError}`
                : undefined
          }
        />
      </div>

      <div>
        <h3 className="mb-2 text-sm font-medium text-pilot-grey-900">
          Ütemezett körök
        </h3>
        {batches.length === 0 ? (
          <p className="text-sm text-pilot-grey-500">
            Még nem volt ütemezett kör.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-pilot-grey-100 text-left text-xs text-pilot-grey-500">
                  <th className="py-2 pr-3 font-medium">Kezdés</th>
                  <th className="py-2 pr-3 text-right font-medium">
                    Megnézett
                  </th>
                  <th className="py-2 pr-3 text-right font-medium">Küldött</th>
                  <th className="py-2 pr-3 text-right font-medium">Kész</th>
                  <th className="py-2 pr-3 text-right font-medium">
                    Elutasított
                  </th>
                  <th className="py-2 pr-3 text-right font-medium">Hiba</th>
                  <th className="py-2 pr-3 text-right font-medium">
                    Token (be / ki)
                  </th>
                  <th className="py-2 font-medium">Leállás oka</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr
                    key={batch.startedAt}
                    className="border-b border-pilot-grey-50 align-top"
                  >
                    <td className="py-1.5 pr-3 text-pilot-grey-900">
                      {timeFormatter.format(new Date(batch.startedAt))}
                    </td>
                    <Num value={batch.considered} />
                    <Num value={batch.sent} />
                    <Num value={batch.done} />
                    <Num value={batch.refused} />
                    <Num value={batch.failed} />
                    <td className="py-1.5 pr-3 text-right tabular-nums text-pilot-grey-900">
                      {formatNumber(batch.inputTokens, 0)} /{" "}
                      {formatNumber(batch.outputTokens, 0)}
                    </td>
                    <td className="py-1.5 text-pilot-grey-700">
                      {mediaTaggingStopReasonText(batch.stopReason)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

/**
 * A KÉT KERET EGY MONDATBAN (task os-mediatar-cimkezes-albumok): a 200 az összes fizetős hívás napi plafonja, az ütemezett körök napi része
 * ennek a része, nem egy második plafon. Ha a kettő külön állna, ellentmondásnak olvasnák.
 */
export function scheduledText(scheduledDaily: number | null): string {
  return scheduledDaily === null
    ? "a napi fizetős keretből; az ütemezett címkézés ki van kapcsolva"
    : `a napi fizetős keretből; ebből az ütemezett körök legfeljebb ${formatNumber(scheduledDaily, 0)} képet küldenek naponta`;
}

function Num({ value }: { value: number }) {
  return (
    <td className="py-1.5 pr-3 text-right tabular-nums text-pilot-grey-900">
      {formatNumber(value, 0)}
    </td>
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
    <div className="rounded-xl border border-pilot-grey-100 px-4 py-3">
      <div className="text-xs text-pilot-grey-500">{title}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums text-pilot-grey-900">
        {value}
      </div>
      {sub ? (
        <div className="mt-0.5 text-xs text-pilot-grey-500">{sub}</div>
      ) : null}
    </div>
  );
}
