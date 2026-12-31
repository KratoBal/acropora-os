"use client";

import {
  Alert,
  Icon,
  Pagination,
  PilotDataTable,
  PilotInput,
  PilotPageHeader,
  PilotSelect,
  Skeleton,
  type PilotTableColumn,
} from "@acropora/ui";
import {
  hasAllPermissions,
  ICP_READ_STATUSES,
  PERMISSIONS,
  type IcpReportListItem,
  type IcpReportListResponse,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { icpReportsApi } from "@/lib/api/icp-reports";
import {
  urlChoice,
  urlPage,
  useUrlQuery,
} from "@/lib/navigation/use-url-query";
import {
  ICP_LIST_PAGE_SIZE,
  ICP_LIST_PATH,
  ICP_STATUS_LABELS,
  icpDay,
  icpStatusDetail,
  laboratoryName,
  ICP_KIND_LABELS,
} from "./icp-labels";

/**
 * AZ ICP MENÜPONT: a kiolvasások listája az akváriumokon át (kártya 8c0f2138). A sorok a KIOLVASÁSI REKORDOK, nem csak a jelentések:
 * a sikertelen kiolvasás is sor, az okával, hogy a hiba ott látsszon, ahol a kolléga keresi. A kiolvasott sor megnyitja a jelentést,
 * a többi az akvárium oldalára visz, ahol az "Újra" gomb van. A szűrők és a lap az URL-ben állnak.
 */
export function IcpListPage() {
  const { session } = useAuth();
  const router = useRouter();
  const token = session?.token ?? "";
  // a jelentés akvárium- és vevőnevet mutat: mindkét jog kell, mint a végpontokon és a menüponton
  const canView = Boolean(
    session &&
    hasAllPermissions(session.user, [
      PERMISSIONS.ICP_VIEW,
      PERMISSIONS.AQUARIUMS_VIEW,
    ]),
  );
  const { params, update } = useUrlQuery();
  const status = urlChoice(params, "status", ["", ...ICP_READ_STATUSES], "");
  const page = urlPage(params);
  const appliedSearch = params.get("q") ?? "";
  const [search, setSearch] = useState(appliedSearch);
  const hasFilters = Boolean(appliedSearch || status);

  const [data, setData] = useState<IcpReportListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(
      () =>
        update({
          q: search.trim() || null,
          ...(search.trim() !== appliedSearch ? { page: null } : {}),
        }),
      300,
    );
    return () => clearTimeout(timer);
  }, [appliedSearch, search, update]);

  const query = useMemo(() => {
    const value = new URLSearchParams();
    value.set("page", String(page));
    value.set("pageSize", String(ICP_LIST_PAGE_SIZE));
    if (appliedSearch) value.set("search", appliedSearch);
    if (status) value.set("status", status);
    return value;
  }, [appliedSearch, page, status]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      setError(null);
      try {
        setData(await icpReportsApi.list(token, query, signal));
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "Az ICP-lista nem tölthető be.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canView, query, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const clearFilters = () => {
    setSearch("");
    update({ q: null, status: null, page: null });
  };

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed az ICP-jelentésekhez"
        description="Az icp.view és az aquariums.view jogosultság is szükséges."
      />
    );

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotPageHeader
        title="ICP"
        description="A feltöltött laborjelentések kiolvasása akváriumonként. A feltöltés az akvárium oldalán, az ICP-eredmény fajtával történik."
      />

      <section className="rounded-2xl border border-pilot-grey-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[240px] flex-[2_1_320px]">
            <PilotInput
              aria-label="Keresés akvárium, elemzésszám vagy mintaszám alapján"
              value={search}
              onChange={setSearch}
              leadingIcon={<Icon name="search" size={17} />}
              placeholder="Akvárium, elemzésszám vagy mintaszám…"
              className="h-10"
            />
          </div>
          <PilotSelect
            chevron
            aria-label="Állapot"
            value={status}
            onChange={(value) => update({ status: value || null, page: null })}
            className="min-w-[180px] flex-[1_1_200px] [&_select]:h-10"
          >
            <option value="">Minden állapot</option>
            {ICP_READ_STATUSES.map((value) => (
              <option key={value} value={value}>
                {ICP_STATUS_LABELS[value]}
              </option>
            ))}
          </PilotSelect>
          {hasFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="ml-auto cursor-pointer whitespace-nowrap text-xs text-pilot-accent-warm-text hover:underline"
            >
              Szűrők törlése
            </button>
          ) : null}
        </div>
      </section>

      {error ? (
        <Alert variant="danger" title="Betöltési hiba" description={error} />
      ) : null}
      {loading && !data ? (
        <div aria-label="ICP-lista betöltése" className="space-y-3">
          <Skeleton className="h-64" />
        </div>
      ) : null}

      {data && !error ? (
        data.items.length ? (
          <section className="overflow-hidden rounded-2xl border border-pilot-grey-200 bg-white">
            <PilotDataTable
              columns={COLUMNS}
              rows={data.items}
              rowKey={(row) => row.documentId}
              rowLabel={(row) =>
                `${row.aquariumName}, ${row.reportNumber ?? row.documentName}`
              }
              onRowActivate={(row) =>
                router.push(
                  row.reportId
                    ? `${ICP_LIST_PATH}/${encodeURIComponent(row.reportId)}`
                    : `/akvariumok/${encodeURIComponent(row.aquariumId)}`,
                )
              }
              minWidth={900}
            />
            <div className="flex flex-col gap-3 border-t border-pilot-grey-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-pilot-grey-500">
                {data.pagination.totalItems.toLocaleString("hu-HU")} kiolvasás
              </p>
              <Pagination
                position="bottom"
                page={data.pagination.page}
                totalPages={data.pagination.totalPages}
                onPageChange={(next) =>
                  update({ page: next === 1 ? null : String(next) })
                }
              />
            </div>
          </section>
        ) : (
          <section className="flex flex-col items-center gap-3 rounded-2xl border border-pilot-grey-200 bg-white px-5 py-16 text-center">
            <Icon name="aquarium" size={24} className="text-pilot-grey-400" />
            <p className="text-base font-semibold text-pilot-grey-700">
              {hasFilters
                ? "Nincs találat"
                : "Még nincs kiolvasott ICP-jelentés"}
            </p>
          </section>
        )
      ) : null}
    </PilotThemeRoot>
  );
}

const COLUMNS: readonly PilotTableColumn<IcpReportListItem>[] = [
  {
    id: "aquarium",
    header: "Akvárium",
    cell: (row) => (
      <div>
        <Link
          href={`/akvariumok/${encodeURIComponent(row.aquariumId)}`}
          className="font-medium text-pilot-grey-900 hover:underline"
          onClick={(event) => event.stopPropagation()}
        >
          {row.aquariumName}
        </Link>
        {row.customerName ? (
          <div className="text-xs text-pilot-grey-500">{row.customerName}</div>
        ) : null}
        {row.reefClubShared ? (
          <div className="text-xs text-pilot-grey-500">
            Megosztott ReefClub akvárium
          </div>
        ) : null}
      </div>
    ),
  },
  {
    id: "laboratory",
    header: "Labor",
    cell: (row) => laboratoryName(row.laboratoryCode) || "–",
  },
  {
    id: "kind",
    header: "Típus",
    cell: (row) => (row.kind ? ICP_KIND_LABELS[row.kind] : "–"),
  },
  {
    id: "reportNumber",
    header: "Elemzésszám",
    cell: (row) => (
      <div>
        <div className="tabular-nums">{row.reportNumber ?? "–"}</div>
        {row.sampleNumber ? (
          <div className="text-xs text-pilot-grey-500">
            mintaszám: {row.sampleNumber}
          </div>
        ) : null}
      </div>
    ),
  },
  {
    id: "sampledAt",
    header: "Mintavétel",
    cell: (row) => (
      <span className="tabular-nums">{icpDay(row.sampledAt)}</span>
    ),
  },
  {
    id: "status",
    header: "Állapot",
    cell: (row) => (
      <div>
        <div
          className={
            row.status === "READ"
              ? "text-pilot-grey-900"
              : "font-medium text-red-700"
          }
        >
          {ICP_STATUS_LABELS[row.status]}
        </div>
        {icpStatusDetail(row) ? (
          <div className="max-w-[360px] text-xs text-pilot-grey-500">
            {icpStatusDetail(row)}
          </div>
        ) : null}
        <div className="text-xs text-pilot-grey-500">{row.documentName}</div>
      </div>
    ),
  },
];
