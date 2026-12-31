"use client";

import {
  Alert,
  PilotBadge,
  PilotDataGrid,
  PilotDataItem,
  PilotDataTable,
  PilotPageHeader,
  PilotSection,
  Skeleton,
  type PilotBadgeVariant,
  type PilotTableColumn,
} from "@acropora/ui";
import {
  hasAllPermissions,
  icpElementLabel,
  icpRowRank,
  icpReportNote,
  PERMISSIONS,
  type IcpReportDetail,
  type IcpReportResultRow,
} from "@acropora/types";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { icpReportsApi } from "@/lib/api/icp-reports";
import {
  ICP_LAB_RATING_LABELS,
  ICP_LIST_PATH,
  ICP_POSITION_LABELS,
  icpDay,
  icpLimits,
  icpNumber,
  laboratoryName,
} from "./icp-labels";
import { IcpOrganicReport } from "./icp-organic-report";
import { IcpReportTabs } from "./icp-report-tabs";

const RATING_BADGE = {
  GREEN: "success",
  YELLOW: "amber",
  RED: "danger",
} as const satisfies Record<string, PilotBadgeVariant>;

/** By `icpRowRank`; within each part the laboratory's order (the list's) stays. */
const ranked = (rows: IcpReportResultRow[]) =>
  [...rows].sort((a, b) => icpRowRank(a) - icpRowRank(b));

const POSITION_BADGE = {
  BELOW: "danger",
  WITHIN: "success",
  ABOVE: "danger",
  DETECTED: "grey",
} as const satisfies Record<string, PilotBadgeVariant>;

/**
 * EGY ICP-JELENTÉS (kártya 8c0f2138): az elem-sorok a labor saját határaival, alatta / benne / felette jelöléssel. A medence és az
 * ozmózisvíz két külön táblában áll (az ozmózisvíznek nincs határa, ott jelölés sincs). A kimutathatatlan ("n.d.") sor értéke
 * üres; "Alacsony" jelölést kap, ha a labor nullánál nagyobb alsó határt ad hozzá és az elem nem szennyező (a szabály:
 * `icpRangePosition`), különben jelölés nélkül marad.
 */
export function IcpDetailPage({ reportId }: { reportId: string }) {
  const { session } = useAuth();
  const token = session?.token ?? "";
  // a jelentés akvárium- és vevőnevet mutat: mindkét jog kell, mint a végpontokon és a menüponton
  const canView = Boolean(
    session &&
    hasAllPermissions(session.user, [
      PERMISSIONS.ICP_VIEW,
      PERMISSIONS.AQUARIUMS_VIEW,
    ]),
  );
  const [report, setReport] = useState<IcpReportDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      try {
        setReport(await icpReportsApi.detail(token, reportId, signal));
        setError(null);
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "Az ICP-jelentés nem tölthető be.",
          );
      }
    },
    [canView, reportId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed az ICP-jelentésekhez"
        description="Az icp.view és az aquariums.view jogosultság is szükséges."
      />
    );
  if (error)
    return (
      <Alert variant="danger" title="Betöltési hiba" description={error} />
    );
  if (!report)
    return (
      <div aria-label="ICP-jelentés betöltése" className="space-y-3">
        <Skeleton className="h-16" />
        <Skeleton className="h-96" />
      </div>
    );

  if (report.kind === "ORGANIC")
    return (
      <IcpOrganicReport
        token={token}
        report={report}
        data={<ReportData report={report} />}
      />
    );

  const tank = ranked(report.results.filter((r) => r.sampleKind === "TANK"));
  const osmosis = ranked(
    report.results.filter((r) => r.sampleKind === "RO_WATER"),
  );
  // the laboratory's own "something to do", which may differ from the limits
  const flagged = report.results.filter(
    (r) => r.labRating === "YELLOW" || r.labRating === "RED",
  ).length;
  const high = tank.filter((r) => r.position === "ABOVE").length;
  const low = tank.filter((r) => r.position === "BELOW").length;
  const deviations = high + low;
  // "everything is fine" may only be said of rows that were actually judged, and not over the laboratory's "something to do"
  const judged = tank.some(
    (r) => r.position !== null && r.position !== "DETECTED",
  );
  const flaggedTank = tank.some(
    (r) => r.labRating === "YELLOW" || r.labRating === "RED",
  );

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotBackLink href={ICP_LIST_PATH}>ICP</PilotBackLink>
      <PilotPageHeader
        eyebrow={laboratoryName(report.laboratoryCode)}
        title={`ICP-jelentés ${report.reportNumber}`}
        description={`${report.aquariumName}${report.customerName ? ` · ${report.customerName}` : ""}`}
        meta={
          <>
            <PilotBadge variant="grey">
              Mintavétel: {icpDay(report.sampledAt)}
            </PilotBadge>
            {judged && (deviations || !flaggedTank) ? (
              <PilotBadge variant={deviations ? "danger" : "success"}>
                {deviations
                  ? `${deviations} elem nem megfelelő: ${[
                      high
                        ? `${high} ${ICP_POSITION_LABELS.ABOVE.toLowerCase()}`
                        : null,
                      low
                        ? `${low} ${ICP_POSITION_LABELS.BELOW.toLowerCase()}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(", ")}`
                  : "Minden határral rendelkező elem megfelelő"}
              </PilotBadge>
            ) : null}
            {flagged ? (
              <PilotBadge variant="amber">
                A labor {flagged} sornál jelez teendőt
              </PilotBadge>
            ) : null}
          </>
        }
      />
      <IcpReportTabs report={report} />

      <ReportData report={report} />

      <PilotSection title="Medence">
        {icpReportNote(report.laboratoryCode) ? (
          <p className="mb-3 text-sm text-pilot-grey-500">
            {icpReportNote(report.laboratoryCode)}
          </p>
        ) : null}
        <ResultsTable rows={tank} label="Medence elemei" />
      </PilotSection>

      {osmosis.length ? (
        <PilotSection title="Ozmózisvíz">
          <ResultsTable rows={osmosis} label="Ozmózisvíz elemei" />
        </PilotSection>
      ) : null}
    </PilotThemeRoot>
  );
}

function ReportData({ report }: { report: IcpReportDetail }) {
  return (
    <PilotSection title="A jelentés adatai">
      <PilotDataGrid columns={2}>
        <PilotDataItem label="Akvárium">
          <Link
            href={`/akvariumok/${encodeURIComponent(report.aquariumId)}`}
            className="hover:underline"
          >
            {report.aquariumName}
          </Link>
        </PilotDataItem>
        <PilotDataItem label="Labor">
          {laboratoryName(report.laboratoryCode)}
        </PilotDataItem>
        <PilotDataItem label="Elemzésszám">{report.reportNumber}</PilotDataItem>
        <PilotDataItem label="Mintaszám">
          {report.sampleNumber ?? "–"}
        </PilotDataItem>
        <PilotDataItem label="Mintavétel napja">
          {icpDay(report.sampledAt)}
        </PilotDataItem>
        <PilotDataItem label="Forrásfájl">
          {report.documentName ?? "–"}
        </PilotDataItem>
      </PilotDataGrid>
    </PilotSection>
  );
}

function ResultsTable({
  rows,
  label,
}: {
  rows: IcpReportResultRow[];
  label: string;
}) {
  // the column stands only where the report carries marks at all
  const columns = rows.some((row) => row.labRating)
    ? [...COLUMNS, RATING_COLUMN]
    : COLUMNS;
  return (
    <div aria-label={label}>
      <PilotDataTable
        columns={columns}
        rows={rows}
        rowKey={(row) => `${row.sampleKind}-${row.elementCode}`}
        rowLabel={(row) => icpElementLabel(row.elementCode)}
        minWidth={640}
      />
    </div>
  );
}

const COLUMNS: readonly PilotTableColumn<IcpReportResultRow>[] = [
  {
    id: "element",
    header: "Elem",
    cell: (row) => (
      <span className="font-medium">{icpElementLabel(row.elementCode)}</span>
    ),
  },
  {
    id: "value",
    header: "Érték",
    align: "right",
    cell: (row) => (
      <span className="tabular-nums">
        {row.notDetected ? "n.d." : icpNumber(row.value)}
      </span>
    ),
  },
  { id: "unit", header: "Egység", cell: (row) => row.unit },
  {
    id: "limits",
    header: "Labor határai",
    cell: (row) => <span className="tabular-nums">{icpLimits(row)}</span>,
  },
  {
    id: "position",
    header: "Helyzet",
    cell: (row) =>
      row.position ? (
        <PilotBadge variant={POSITION_BADGE[row.position]}>
          {ICP_POSITION_LABELS[row.position]}
        </PilotBadge>
      ) : (
        <span className="text-pilot-grey-400">–</span>
      ),
  },
];

const RATING_COLUMN: PilotTableColumn<IcpReportResultRow> = {
  id: "labRating",
  header: "Labor jelzése",
  cell: (row) =>
    row.labRating ? (
      <PilotBadge variant={RATING_BADGE[row.labRating]}>
        {ICP_LAB_RATING_LABELS[row.labRating]}
      </PilotBadge>
    ) : (
      <span className="text-pilot-grey-400">–</span>
    ),
};
