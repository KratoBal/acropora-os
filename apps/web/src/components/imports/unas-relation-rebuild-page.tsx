"use client";

import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Skeleton,
  StatCard,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  unasRelationRebuildDrift,
  unasRelationRebuildEmptyReason,
  unasRelationRebuildRunState,
  type UnasRelationRebuildRun,
  type UnasRelationRebuildRunsResponse,
  type UnasRelationRebuildRunState,
  type UnasRelationRebuildSchedulerStatus,
} from "@acropora/types";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { unasRelationRebuildApi } from "@/lib/api/unas-relation-rebuild";

const STATE_LABEL: Record<UnasRelationRebuildRunState, string> = {
  ERROR: "Hiba",
  STOPPED: "Megállt a nagy változás határán",
  APPLIED: "Írt",
  PLANNED: "Tervet készített",
};
const STATE_VARIANT: Record<
  UnasRelationRebuildRunState,
  "danger" | "warning" | "success" | "neutral"
> = {
  ERROR: "danger",
  STOPPED: "warning",
  APPLIED: "success",
  PLANNED: "neutral",
};
/**
 * WHY A STOPPED RUN HAS ITS OWN WORDS. It is `applied: false`, so it looks like a plan, but it only stops when it meant to WRITE: a held-back write,
 * not a careful plan (the table's own rule).
 */
const STATE_HINT: Partial<Record<UnasRelationRebuildRunState, string>> = {
  STOPPED:
    "A futás írni akart, és a nagy változás határán megállt: nem tervet készített, hanem egy visszatartott írás.",
};

const dateTime = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("hu-HU", {
        dateStyle: "short",
        timeStyle: "medium",
      }).format(new Date(value))
    : "—";

/** A run's length in whole seconds, or null while it has no completion time. */
export function durationSeconds(run: UnasRelationRebuildRun): number | null {
  if (!run.completedAt) return null;
  const seconds = Math.round(
    (new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime()) /
      1000,
  );
  return seconds >= 0 ? seconds : null;
}

const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

const hour = (value: number | null) =>
  value === null ? "?" : `${String(value).padStart(2, "0")}:00`;

/** The two different reasons for an empty list, and the opposite to-do of each: wait, or decide (or fix the value). */
function emptyState(scheduler: UnasRelationRebuildSchedulerStatus) {
  const reason = unasRelationRebuildEmptyReason(scheduler);
  if (reason === "CONFIG_INVALID")
    return {
      title: "Az ütemező beállítása érvénytelen",
      description:
        "Az UNAS_RELATION_REBUILD_SCHEDULE_* értékek egyike hibás, ezért az ütemező nem indul el. Az értéket javítani kell.",
    };
  if (reason === "NOT_SWITCHED_ON")
    return {
      title: "Az ütemező nincs bekapcsolva",
      description:
        "Nem késik: fel sem húztuk (UNAS_RELATION_REBUILD_SCHEDULE_ENABLED). Ez nem várakozás kérdése, hanem döntésé.",
    };
  return {
    title: "Még nincs futás",
    description: `Az ütemező BE VAN KAPCSOLVA ebben a környezetben (csendes ablak ${hour(scheduler.windowStartHour)} és ${hour(scheduler.windowEndHour)} között), tehát az ablak még nem jött el, vagy a folyamat nem futott azóta. Várni kell rá.`,
  };
}

const schedulerText = (scheduler: UnasRelationRebuildSchedulerStatus) =>
  scheduler.configInvalid
    ? "Érvénytelen beállítás"
    : scheduler.enabled
      ? `Be van kapcsolva (${hour(scheduler.windowStartHour)}–${hour(scheduler.windowEndHour)})`
      : "Nincs bekapcsolva";

export function UnasRelationRebuildPage() {
  const { session } = useAuth();
  const [data, setData] = useState<UnasRelationRebuildRunsResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_VIEW),
  );
  const token = session?.token ?? "";

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      setError(null);
      try {
        setData(await unasRelationRebuildApi.listRuns(token, 20, signal));
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A kapcsolat-újraépítés futásai nem tölthetők be.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canView, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const runs = data?.runs;
  const latest = runs?.[0] ?? null;
  const drift = useMemo(
    () => (runs ? unasRelationRebuildDrift(runs) : null),
    [runs],
  );

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a kapcsolat-újraépítés futásaihoz"
        description="products.view jogosultság szükséges."
      />
    );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Integráció"
        title="UNAS kapcsolat-újraépítés"
        description="A hasonló és a kiegészítő termékek kapcsolatainak napi újraépítése. Csak olvasható oldal: nem ír semmit, és a webshopot sem éri el."
        actions={
          <Button
            variant="secondary"
            disabled={loading}
            onClick={() => void load()}
          >
            Frissítés
          </Button>
        }
      />

      {error ? (
        <Alert
          variant="danger"
          title="A futások nem tölthetők be"
          description={error}
          action={
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              Újrapróbálás
            </Button>
          }
        />
      ) : null}

      {loading && !data ? (
        <div aria-label="Futások betöltése" className="space-y-3">
          <Skeleton className="h-28" />
          <Skeleton className="h-64" />
        </div>
      ) : null}

      {data && runs ? (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3 xl:grid-cols-5">
            <StatCard
              label="Ütemező"
              value={schedulerText(data.scheduler)}
              changeLabel=""
            />
            <StatCard
              label="Legutóbbi futás"
              value={
                latest
                  ? STATE_LABEL[unasRelationRebuildRunState(latest)]
                  : "Nincs futás"
              }
              change={latest ? dateTime(latest.startedAt) : undefined}
              changeLabel=""
            />
            <StatCard
              label="Eltérés az adatbázistól a legutóbbi terv szerint"
              value={drift ? `${signed(drift.gap.change)} sor` : "—"}
              change={
                drift
                  ? `${drift.gap.rowsBefore} → ${drift.gap.rowsPlanned} sor; a nagy változás határa erre a számra áll`
                  : "Nincs terv-futás"
              }
              changeLabel=""
            />
            <StatCard
              label="Változás két egymás utáni terv között"
              value={
                drift?.movement ? `${signed(drift.movement.average)} sor` : "—"
              }
              change={
                drift?.movement
                  ? `${drift.movement.pairs} terv-párból, a legnagyobb ${drift.movement.largest}; naponta egy futásnál ez a napi mozgás`
                  : "Nincs két egymás utáni terv, amelyek között nem történt írás"
              }
              changeLabel=""
            />
            <StatCard
              label="Feloldatlan hivatkozás a legutóbbin"
              value={
                latest
                  ? String(
                      latest.similarReferencesUnresolved +
                        latest.accessoryReferencesUnresolved,
                    )
                  : "—"
              }
              change={
                latest
                  ? `hasonló: ${latest.similarReferencesUnresolved}, kiegészítő: ${latest.accessoryReferencesUnresolved}`
                  : undefined
              }
              changeLabel=""
            />
          </div>

          {runs.length ? (
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[1000px] text-left text-sm">
                <thead className="border-b bg-dusk-50 text-xs uppercase text-dusk-500">
                  <tr>
                    <th className="p-3">Állapot</th>
                    <th className="px-3 py-3">Kezdés</th>
                    <th className="px-3 py-3">Időtartam</th>
                    <th
                      className="px-3 py-3"
                      title="Az összes UNAS kapcsolat-sor a futás előtt, és ahány a terv szerint utána áll. A különbség az, amin a nagy változás határa áll."
                    >
                      Sorok
                    </th>
                    <th className="px-3 py-3">Hasonló</th>
                    <th className="px-3 py-3">Kiegészítő</th>
                    <th
                      className="px-3 py-3"
                      title="Olvashatatlan pillanatkép és külső azonosító nélküli termék: ezeken a futás nem dolgozott."
                    >
                      Nem dolgozott rajta
                    </th>
                    <th className="px-3 py-3">Hiba</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => {
                    const state = unasRelationRebuildRunState(run);
                    const seconds = durationSeconds(run);
                    return (
                      <tr key={run.id} className="border-b last:border-0">
                        <td className="p-3" title={STATE_HINT[state]}>
                          <Badge variant={STATE_VARIANT[state]}>
                            {STATE_LABEL[state]}
                          </Badge>
                        </td>
                        <td className="px-3 py-2">{dateTime(run.startedAt)}</td>
                        <td className="px-3 py-2">
                          {seconds === null ? "—" : `${seconds} mp`}
                        </td>
                        <td className="px-3 py-2">
                          {run.rowsBefore} → {run.rowsPlanned}{" "}
                          <span className="text-dusk-500">
                            ({signed(run.rowsPlanned - run.rowsBefore)})
                          </span>
                        </td>
                        <td
                          className="px-3 py-2"
                          title="terv / újraírt (csak a változott termékeké) / eltávolított / feloldatlan"
                        >
                          {run.similarRelationsPlanned} /{" "}
                          {run.similarRelationsWritten} /{" "}
                          {run.similarRelationsRemoved} /{" "}
                          <span
                            className={
                              run.similarReferencesUnresolved > 0
                                ? "font-semibold text-amber-700"
                                : "text-dusk-500"
                            }
                          >
                            {run.similarReferencesUnresolved}
                          </span>
                        </td>
                        <td
                          className="px-3 py-2"
                          title="terv / újraírt (csak a változott termékeké) / eltávolított / feloldatlan"
                        >
                          {run.accessoryRelationsPlanned} /{" "}
                          {run.accessoryRelationsWritten} /{" "}
                          {run.accessoryRelationsRemoved} /{" "}
                          <span
                            className={
                              run.accessoryReferencesUnresolved > 0
                                ? "font-semibold text-amber-700"
                                : "text-dusk-500"
                            }
                          >
                            {run.accessoryReferencesUnresolved}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          {run.unreadableSnapshots} olvashatatlan,{" "}
                          {run.withoutExternalId} azonosító nélkül
                        </td>
                        <td className="max-w-64 px-3 py-2 font-mono text-xs text-rose-700">
                          {run.errorCode ?? "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          ) : (
            <EmptyState {...emptyState(data.scheduler)} />
          )}
        </>
      ) : null}
    </div>
  );
}
