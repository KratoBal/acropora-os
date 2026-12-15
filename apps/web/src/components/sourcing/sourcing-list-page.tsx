"use client";
import {
  Alert,
  Icon,
  PAGE_GUTTER_X,
  PageHeader,
  PilotDataTable,
  ServiceListTabs,
  Skeleton,
  type PilotTableColumn,
} from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  PERMISSIONS,
  SOURCING_ITEM_STATUS_LABELS,
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_REQUEST_CHANNELS,
  SOURCING_TURN_LABELS,
  SOURCING_TURNS,
  type SourcingRequestChannel,
  type SourcingRequestListQuery,
  type SourcingRequestSummary,
  type SourcingTurn,
  type SourcingTurnCounts,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { menuEyebrow } from "@/components/navigation";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { sourcingRequestsApi } from "@/lib/api/sourcing-requests";
import { urlChoice, useUrlQuery } from "@/lib/navigation/use-url-query";
import {
  formatDaysAgo,
  sourcingCustomerName,
  sourcingDelay,
  sourcingItemSubject,
  sourcingLastMove,
  sourcingLeadItem,
  sourcingNextStepText,
  sourcingQuotedTotal,
  SOURCING_STATUS_BADGE,
} from "./sourcing-view";

/**
 * VEVŐI MEGKERESÉSEK, THE LIST (beszerzes-s2; Picasso's plan, exchange/beszerzestamogatas/design-s2/TERV.md).
 *
 * Not sorted by the eight statuses but by WHOSE TURN it is: "Rám vár" (the default), "Vevőre vár", "Úton", "Lezárt",
 * "Mind", each with the server's count. Under "Rám vár" the late and the still requests stand first (the server's
 * `attention` filter: the reminders made visible), then the rest. A row is one customer; it shows its most urgent
 * item, the badge as text, and under it what to do next.
 *
 * A failed load is never an empty list: the counts say "?" and the page says the load failed (Picasso: Luca would
 * think she has nothing to do).
 */
export const SOURCING_LIST_PATH = "/beszerzes/vevoi-megkeresesek";
export const SOURCING_TABLE_MIN_WIDTH = 900;

type Tab = SourcingTurn | "ALL";
const TABS: readonly Tab[] = [...SOURCING_TURNS, "ALL"];
const TAB_LABELS: Record<Tab, string> = {
  ...SOURCING_TURN_LABELS,
  ALL: "Mind",
};

/** The pages a tab reads, in order: under "Rám vár" first the late and still ones, then the others. */
export function sourcingTabSources(tab: Tab): SourcingRequestListQuery[] {
  if (tab === "MINE")
    return [
      { turn: "MINE", attention: true },
      { turn: "MINE", attention: false },
    ];
  return [tab === "ALL" ? {} : { turn: tab }];
}

/** The red line of a row: its first late or still item's, from the server's flags; `null` when none. */
function rowDelay(request: SourcingRequestSummary, now: Date) {
  return request.attention
    ? (request.items
        .map((item) => sourcingDelay(item, now))
        .find((found) => found !== null) ?? null)
    : null;
}

/**
 * THE COLUMNS, AND THE PHONE CARD IN THE FIRST ONE (Picasso on #3497, 2026-12-15): four "LABEL  value" rows made a card
 * about 240 px tall, two to a screen. On the phone the first cell carries the whole card, the way the plan drew it: the name
 * and the badge on one line, the request, the next step with the channel in grey, then the price and the time (or the red
 * delay) on one line, about 130 px. The other columns are hidden there; on the desktop the extra lines are.
 */
export function sourcingColumns(
  now: Date,
): PilotTableColumn<SourcingRequestSummary>[] {
  return [
    {
      id: "customer",
      header: "Vevő és kérés",
      phone: "title",
      cell: (request) => {
        const lead = sourcingLeadItem(request);
        const more = request.items.length - 1;
        const delay = rowDelay(request, now);
        const total = sourcingQuotedTotal(request.items);
        return (
          <>
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 break-words font-semibold text-pilot-grey-900">
                {sourcingCustomerName(request)}
              </p>
              <span className="shrink-0 md:hidden">
                <PilotBadge variant={SOURCING_STATUS_BADGE[lead.status]}>
                  {SOURCING_ITEM_STATUS_LABELS[lead.status]}
                </PilotBadge>
              </span>
            </div>
            <p className="mt-1 break-words text-sm text-pilot-grey-700">
              {sourcingItemSubject(lead)}
              {more > 0 ? (
                <span className="ml-2 text-xs text-pilot-grey-600">
                  +{more} tétel
                </span>
              ) : null}
            </p>
            <p className="mt-1 text-xs text-pilot-grey-600 md:hidden">
              {sourcingNextStepText(lead)}
              {" · "}
              {SOURCING_REQUEST_CHANNEL_LABELS[request.channel]}
            </p>
            <p className="mt-1 flex items-baseline justify-between gap-3 text-sm md:hidden">
              {delay ? (
                <span className="font-semibold text-pilot-red-700">
                  {delay.text}: {delay.action.toLowerCase()}
                </span>
              ) : (
                <span className="text-pilot-grey-600">
                  {formatDaysAgo(sourcingLastMove(request), now)}
                </span>
              )}
              {total !== null ? (
                <span className="shrink-0 font-semibold text-pilot-grey-900">
                  {formatMoney(total, "HUF")}
                </span>
              ) : null}
            </p>
          </>
        );
      },
    },
    {
      id: "status",
      header: "Állapot",
      width: "230px",
      phone: "hide",
      cell: (request) => {
        const lead = sourcingLeadItem(request);
        return (
          <>
            <PilotBadge variant={SOURCING_STATUS_BADGE[lead.status]}>
              {SOURCING_ITEM_STATUS_LABELS[lead.status]}
            </PilotBadge>
            <p className="mt-1 text-xs text-pilot-grey-600">
              {sourcingNextStepText(lead)}
            </p>
          </>
        );
      },
    },
    {
      id: "channel",
      header: "Csatorna",
      width: "170px",
      phone: "hide",
      cell: (request) => (
        <span className="text-sm text-pilot-grey-600">
          {SOURCING_REQUEST_CHANNEL_LABELS[request.channel]}
        </span>
      ),
    },
    {
      id: "price",
      header: "Ár",
      width: "120px",
      nowrap: true,
      phone: "hide",
      cell: (request) => (
        <span className="font-semibold text-pilot-grey-900">
          {formatMoney(sourcingQuotedTotal(request.items), "HUF")}
        </span>
      ),
    },
    {
      id: "moved",
      header: "Utolsó mozdulat",
      width: "190px",
      phone: "hide",
      cell: (request) => {
        const delay = rowDelay(request, now);
        return delay ? (
          <>
            <p className="text-sm font-semibold text-pilot-red-700">
              {delay.text}
            </p>
            <p className="mt-1 text-xs text-pilot-grey-600">{delay.action}</p>
          </>
        ) : (
          <span className="text-sm text-pilot-grey-600">
            {formatDaysAgo(sourcingLastMove(request), now)}
          </span>
        );
      },
    },
  ];
}

export function SourcingListPage() {
  const { session } = useAuth();
  const router = useRouter();
  const { params, update } = useUrlQuery();
  const tab = urlChoice<Tab>(params, "turn", TABS, "MINE");
  const appliedSearch = params.get("q") ?? "";
  const channel = urlChoice<SourcingRequestChannel | "">(
    params,
    "channel",
    SOURCING_REQUEST_CHANNELS,
    "",
  );
  const [search, setSearch] = useState(appliedSearch);
  const [rows, setRows] = useState<SourcingRequestSummary[] | null>(null);
  const [counts, setCounts] = useState<SourcingTurnCounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // where the next page comes from: the index of the tab's source and its cursor; null: the list is complete
  const [more, setMore] = useState<{ source: number; cursor: string } | null>(
    null,
  );
  const [now] = useState(() => new Date());
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SOURCING_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SOURCING_MANAGE),
  );
  const generation = useRef(0);

  // the typed text reaches the URL (and the server) after a pause
  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === appliedSearch) return;
    const timer = setTimeout(() => update({ q: trimmed || null }), 250);
    return () => clearTimeout(timer);
  }, [appliedSearch, search, update]);

  /** Reads from `source` on, until a page has rows or the sources end; returns the rows and where to go on. */
  const read = useCallback(
    async (source: number, cursor: string | null, signal?: AbortSignal) => {
      const sources = sourcingTabSources(tab);
      const found: SourcingRequestSummary[] = [];
      for (let at = source; at < sources.length; at += 1) {
        const page = await sourcingRequestsApi.list(
          token,
          {
            ...sources[at],
            channel: channel || undefined,
            q: appliedSearch || undefined,
            cursor: at === source ? (cursor ?? undefined) : undefined,
          },
          signal,
        );
        found.push(...page.items);
        if (page.nextCursor)
          return { found, next: { source: at, cursor: page.nextCursor } };
      }
      return { found, next: null };
    },
    [appliedSearch, channel, tab, token],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      const mine = ++generation.current;
      setLoading(true);
      setError(null);
      try {
        const [page, counted] = await Promise.all([
          read(0, null, signal),
          sourcingRequestsApi.turnCounts(
            token,
            { channel: channel || undefined, q: appliedSearch || undefined },
            signal,
          ),
        ]);
        if (mine !== generation.current) return;
        setRows(page.found);
        setMore(page.next);
        setCounts(counted);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        if (mine !== generation.current) return;
        setRows(null);
        setCounts(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (mine === generation.current && !signal?.aborted) setLoading(false);
      }
    },
    [appliedSearch, canView, channel, read, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const loadMore = async () => {
    if (!more) return;
    setLoading(true);
    try {
      const page = await read(more.source, more.cursor);
      setRows((current) => [...(current ?? []), ...page.found]);
      setMore(page.next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  };

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a vevői megkeresésekhez"
        description="sourcing.view jogosultság szükséges."
      />
    );

  const attention = tab === "MINE" ? (counts?.ATTENTION ?? 0) : 0;

  return (
    <PilotThemeRoot
      bleed
      className={`flex min-h-screen flex-col gap-6 bg-pilot-grey-50 ${PAGE_GUTTER_X} py-8 pb-28 md:pb-8`}
    >
      <PageHeader
        eyebrow={menuEyebrow(SOURCING_LIST_PATH) ?? undefined}
        title="Vevői megkeresések"
        description="Amit a vevő kért, és nincs raktáron. Egy sor egy vevő."
        actions={
          canManage ? (
            <span className="max-md:hidden">
              <Link href={`${SOURCING_LIST_PATH}/uj`}>
                <PilotButton variant="primary" size="regular">
                  <Icon name="plus" size={14} />
                  Új megkeresés
                </PilotButton>
              </Link>
            </span>
          ) : undefined
        }
      />

      <ServiceListTabs
        variant="pill"
        label="Kinek van sora"
        className="flex flex-wrap gap-0.5 sm:gap-1"
        idPrefix="megkereses-ful"
        panelId="megkereses-lista"
        active={tab}
        onSelect={(key) => update({ turn: key === "MINE" ? null : key })}
        tabs={TABS.map((key) => ({
          key,
          label: TAB_LABELS[key],
          // a failed load is not zero: the number is unknown
          count: error ? "?" : counts ? counts[key] : undefined,
        }))}
      />

      <PilotCard className="flex flex-wrap items-center gap-3 p-4">
        <input
          type="search"
          aria-label="Keresés vevőre, termékre vagy fajra"
          placeholder="Vevő, termék vagy faj"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="min-h-11 min-w-0 flex-[2_1_14rem] rounded-md bg-white px-3 py-2.5 text-sm text-pilot-grey-900 ring-1 ring-pilot-grey-500 placeholder:text-pilot-grey-500 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500"
        />
        <span className="min-w-0 flex-[1_1_12rem]">
          <PilotSelect
            aria-label="Csatorna"
            value={channel}
            onChange={(value) => update({ channel: value || null })}
          >
            <option value="">Minden csatorna</option>
            {SOURCING_REQUEST_CHANNELS.map((key) => (
              <option key={key} value={key}>
                {SOURCING_REQUEST_CHANNEL_LABELS[key]}
              </option>
            ))}
          </PilotSelect>
        </span>
      </PilotCard>

      {error ? (
        <Alert
          variant="danger"
          title="A megkeresések nem töltődtek be."
          description={`Ez nem azt jelenti, hogy nincs teendőd. (${error})`}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újra
            </PilotButton>
          }
        />
      ) : null}

      {!error && attention > 0 ? (
        <div
          role="status"
          className="rounded-lg bg-pilot-red-50 px-4 py-3 text-sm font-medium text-pilot-red-700 ring-1 ring-pilot-red-100"
        >
          {attention} megkeresés áll vagy késik: elöl állnak a listában.
        </div>
      ) : null}

      <div
        id="megkereses-lista"
        role="tabpanel"
        aria-labelledby={`megkereses-ful-${tab}`}
        className="empty:hidden"
      >
        {loading && rows === null && !error ? (
          <div
            className="flex flex-col gap-3"
            aria-label="Megkeresések betöltése..."
          >
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} className="h-20" />
            ))}
          </div>
        ) : null}

        {!error && rows && rows.length === 0 ? (
          <PilotCard className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            {appliedSearch || channel ? (
              <>
                <p className="text-sm font-semibold text-pilot-grey-700">
                  Nincs találat
                </p>
                <p className="max-w-xs text-xs text-pilot-grey-500">
                  Erre a szűrésre nincs megkeresés ezen a fülön.
                </p>
              </>
            ) : (
              <>
                {/* the icon set has no tick: the design's green tick as a glyph */}
                <span
                  aria-hidden="true"
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-pilot-aqua-50 text-2xl font-semibold text-pilot-aqua-700"
                >
                  ✓
                </span>
                <p className="text-sm font-semibold text-pilot-grey-700">
                  {tab === "MINE"
                    ? "Nincs teendőd."
                    : "Ezen a fülön most nincs megkeresés."}
                </p>
                {tab === "MINE" ? (
                  <p className="max-w-sm text-xs text-pilot-grey-500">
                    Minden nyitott megkeresés a vevőre vagy az árura vár.
                    {canManage
                      ? " Új megkeresést a + gombbal veszel fel."
                      : null}
                  </p>
                ) : null}
                {canManage && tab === "MINE" ? (
                  <Link href={`${SOURCING_LIST_PATH}/uj`}>
                    <PilotButton variant="primary" size="regular">
                      <Icon name="plus" size={14} />
                      Új megkeresés
                    </PilotButton>
                  </Link>
                ) : null}
              </>
            )}
          </PilotCard>
        ) : null}

        {!error && rows && rows.length > 0 ? (
          <PilotCard className="overflow-hidden">
            <PilotDataTable
              columns={sourcingColumns(now)}
              rows={rows}
              rowKey={(request) => request.id}
              rowTestId="sourcing-request-row"
              minWidth={SOURCING_TABLE_MIN_WIDTH}
              onRowActivate={(request) =>
                router.push(`${SOURCING_LIST_PATH}/${request.id}`)
              }
              rowLabel={(request) =>
                `${sourcingCustomerName(request)} megkeresésének megnyitása`
              }
              rowClassName={(request) =>
                request.attention
                  ? "bg-pilot-red-50 shadow-[inset_3px_0_0_var(--color-pilot-red-500)]"
                  : ""
              }
            />
            {more ? (
              <div className="flex justify-center border-t border-pilot-grey-100 px-4 py-3">
                <PilotButton
                  variant="secondary"
                  size="regular"
                  disabled={loading}
                  onClick={() => void loadMore()}
                >
                  Továbbiak betöltése
                </PilotButton>
              </div>
            ) : null}
          </PilotCard>
        ) : null}
      </div>

      {canManage ? (
        <Link
          href={`${SOURCING_LIST_PATH}/uj`}
          aria-label="Új megkeresés"
          className="fixed bottom-6 right-4 z-30 flex h-14 min-w-14 items-center justify-center gap-1 rounded-full bg-pilot-aqua-600 px-5 text-base font-semibold text-white shadow-lg focus:outline-none focus-visible:ring-4 focus-visible:ring-pilot-aqua-200 md:hidden"
        >
          <Icon name="plus" size={18} />
          Új
        </Link>
      ) : null}
    </PilotThemeRoot>
  );
}
