"use client";

import {
  icpLetterMentions,
  icpOrganicDirection,
  icpOrganicName,
  icpOrganicSections,
  ICP_ORGANIC_GROUP_LABELS,
  ICP_SCREENING_CATEGORY_LABELS,
  type IcpOrganicResultRow,
  type IcpReportDetail,
  type IcpScreeningHitRow,
} from "@acropora/types";
import {
  PilotBadge,
  PilotDataTable,
  PilotPageHeader,
  PilotSection,
  type PilotTableColumn,
} from "@acropora/ui";
import type { ReactNode } from "react";

import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import {
  ICP_LAB_RATING_LABELS,
  ICP_LIST_PATH,
  ICP_POSITION_LABELS,
  icpDay,
  icpNumber,
  laboratoryName,
} from "./icp-labels";
import { IcpLetterCard } from "./icp-letter-card";
import { IcpReportTabs } from "./icp-report-tabs";

/**
 * AN ORGANIC REPORT'S PAGE (card d9f9761f), in the approved order: what the laboratory flags, what was found although it should not be
 * there, the other found values, what was not found (folded by group), and the wider search. NOTHING IS GRADED HERE: the only verdicts
 * are the laboratory's own marks, and no page line says that everything is fine.
 */
export function IcpOrganicReport({
  token,
  report,
  data,
}: {
  token: string;
  report: IcpReportDetail;
  /** the report's own data block, shared with the inorganic page */
  data: ReactNode;
}) {
  const rows = report.organicResults;
  const sections = icpOrganicSections(rows);
  // the marks are read row by row: any of them can be missing, and a missing one is not "nothing flagged"
  const unmarked = rows.filter((row) => !row.labRating);
  const marked = unmarked.length < rows.length;
  const absent = sections.absent.reduce((n, g) => n + g.rows.length, 0);
  const hits = report.screeningHits;
  const flaggedCounts = [
    sections.red.length ? `${sections.red.length} sürgős` : null,
    sections.yellow.length ? `${sections.yellow.length} teendő` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotBackLink href={ICP_LIST_PATH}>ICP</PilotBackLink>
      <PilotPageHeader
        eyebrow={laboratoryName(report.laboratoryCode)}
        title={`Szerves vízanalízis ${report.reportNumber}`}
        description={`${report.aquariumName}${report.customerName ? ` · ${report.customerName}` : ""}`}
        meta={
          <>
            <PilotBadge variant="grey">
              Mintavétel: {icpDay(report.sampledAt)}
            </PilotBadge>
            {sections.red.length ? (
              <PilotBadge variant="danger">
                {sections.red.length} sürgős teendő
              </PilotBadge>
            ) : null}
            {sections.yellow.length ? (
              <PilotBadge variant="amber">
                {sections.yellow.length} teendő
              </PilotBadge>
            ) : null}
            {marked && unmarked.length ? (
              <PilotBadge variant="amber">
                {unmarked.length} sor jelzése nem olvasható
              </PilotBadge>
            ) : null}
            {hits.length ? (
              <PilotBadge variant="grey">
                {hits.length} anyag a szélesebb szűrésben
              </PilotBadge>
            ) : null}
          </>
        }
      />
      <IcpReportTabs report={report} />

      {report.letter ? (
        <IcpLetterCard
          key={report.id}
          token={token}
          reportId={report.id}
          initial={report.letter}
        />
      ) : null}

      {/* no marks read is not the same as nothing flagged, and must not look like it */}
      {!marked ? (
        <PilotSection title="A labor jelzései">
          <p className="text-sm text-pilot-grey-600">
            A labor jelzéseit nem sikerült kiolvasni ebből a PDF-ből; az eredeti
            dokumentumban láthatók.
          </p>
        </PilotSection>
      ) : flaggedCounts || unmarked.length ? (
        <PilotSection
          title="A labor jelzései"
          subtitle={flaggedCounts || undefined}
        >
          <div className="space-y-3">
            {unmarked.length ? (
              <p className="break-words text-sm font-medium text-pilot-grey-900">
                {unmarked.length} sornál nem sikerült kiolvasni a labor
                jelzését, ezek az eredeti dokumentumban láthatók:{" "}
                {unmarked.map((row) => row.name).join(", ")}.
              </p>
            ) : null}
            {sections.red.length ? (
              <OrganicTable
                label="Sürgős teendők"
                columns={FLAGGED_COLUMNS}
                rows={sections.red}
              />
            ) : null}
            {sections.yellow.length ? (
              <Folded
                title={
                  sections.yellow.every((r) => r.groupCode === "AMINO_ACIDS")
                    ? `${sections.yellow.length} teendő, mind aminosav`
                    : `${sections.yellow.length} teendő`
                }
              >
                <OrganicTable
                  label="Teendők"
                  columns={FLAGGED_COLUMNS}
                  rows={sections.yellow}
                />
              </Folded>
            ) : null}
          </div>
        </PilotSection>
      ) : null}

      {sections.unwanted.length ? (
        <PilotSection title="Kimutatva, bár a labor ideális értéke „nem kimutatható”">
          <p className="mb-3 text-sm text-pilot-grey-500">
            {sections.unwanted.every((r) => r.labRating === "GREEN")
              ? "A labor ezeket rendben jelöli; nem számítjuk eltérésnek, de nem is rejtjük el."
              : "A labor jelzése ezek közül nem mindegyiknél ismert."}
          </p>
          <OrganicTable
            label="Kimutatva, bár a labor ideális értéke „nem kimutatható”"
            columns={UNWANTED_COLUMNS}
            rows={sections.unwanted}
          />
        </PilotSection>
      ) : null}

      {sections.found.length ? (
        <PilotSection title="További kimutatott értékek">
          <OrganicTable
            label="További kimutatott értékek"
            columns={FOUND_COLUMNS}
            rows={sections.found}
          />
        </PilotSection>
      ) : null}

      {absent ? (
        <PilotSection
          title="Nem kimutatható"
          subtitle={`${absent} sor, csoportonként összecsukva`}
        >
          <div className="space-y-2">
            {sections.absent.map((group) => (
              <Folded
                key={group.groupCode}
                title={ICP_ORGANIC_GROUP_LABELS[group.groupCode]}
                aside={`${group.rows.length} nem kimutatható (${group.tested} vizsgált)`}
              >
                <ul className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  {group.rows.map((row) => (
                    <li key={row.name} className="break-words">
                      {row.name}
                      {icpOrganicName(row.name) ? (
                        <span className="text-pilot-grey-500">
                          {" "}
                          {icpOrganicName(row.name)}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Folded>
            ))}
          </div>
        </PilotSection>
      ) : null}

      {hits.length ? (
        <PilotSection
          title="Szélesebb szűrés (csak jelerősség)"
          subtitle={`${hits.length} anyag`}
        >
          <p className="mb-3 text-sm text-pilot-grey-500">
            A szám a műszer jelerőssége, nem koncentráció: anyagok között nem
            hasonlítható össze. Nincs határérték és nincs grafikon.
          </p>
          <div aria-label="Szélesebb szűrés">
            <PilotDataTable
              columns={
                report.letter
                  ? [...SCREENING_COLUMNS, letterColumn(report.letter.original)]
                  : SCREENING_COLUMNS
              }
              rows={hits}
              rowKey={(row) => row.name}
              rowLabel={(row) => row.name}
              minWidth={560}
              dense
            />
          </div>
        </PilotSection>
      ) : null}

      {report.unmeasuredRows ? (
        <p className="text-sm text-pilot-grey-600">
          A labor {report.unmeasuredRows} sort nem mért meg („n.b” a
          jelentésben): ezek itt nem szerepelnek.
        </p>
      ) : null}

      {data}
    </PilotThemeRoot>
  );
}

function Folded({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: string;
  children: ReactNode;
}) {
  return (
    <details className="rounded-lg border border-pilot-grey-200">
      <summary className="cursor-pointer rounded-lg px-4 py-2.5 text-sm font-medium text-pilot-grey-900 outline-none focus-visible:ring-2 focus-visible:ring-pilot-aqua-700">
        {title}
        {aside ? (
          <span className="ml-2 font-normal text-pilot-grey-500">{aside}</span>
        ) : null}
      </summary>
      <div className="px-4 pb-3 pt-1">{children}</div>
    </details>
  );
}

function OrganicTable({
  label,
  columns,
  rows,
}: {
  label: string;
  columns: readonly PilotTableColumn<IcpOrganicResultRow>[];
  rows: IcpOrganicResultRow[];
}) {
  return (
    <div aria-label={label}>
      <PilotDataTable
        columns={columns}
        rows={rows}
        rowKey={(row) => row.name}
        rowLabel={(row) => row.name}
        minWidth={640}
        dense
      />
    </div>
  );
}

const amount = (value: number, unit: string) => `${icpNumber(value)} ${unit}`;

const NAME: PilotTableColumn<IcpOrganicResultRow> = {
  id: "substance",
  header: "Anyag",
  cell: (row) => (
    <div>
      <span className="break-words font-medium">{row.name}</span>
      {icpOrganicName(row.name) ? (
        <div className="text-xs text-pilot-grey-500">
          {icpOrganicName(row.name)}
        </div>
      ) : null}
    </div>
  ),
};
const MEASURED: PilotTableColumn<IcpOrganicResultRow> = {
  id: "value",
  header: "Mért",
  cell: (row) => (
    <span className="tabular-nums">
      {row.value === null ? "nem kimutatható" : amount(row.value, row.unit)}
    </span>
  ),
};
const IDEAL: PilotTableColumn<IcpOrganicResultRow> = {
  id: "ideal",
  header: "Labor ideális értéke",
  cell: (row) => (
    <span className="tabular-nums">
      {row.idealNotDetected
        ? "nem kimutatható"
        : row.ideal === null
          ? "–"
          : amount(row.ideal, row.unit)}
    </span>
  ),
};
const GROUP: PilotTableColumn<IcpOrganicResultRow> = {
  id: "group",
  header: "Csoport",
  cell: (row) => ICP_ORGANIC_GROUP_LABELS[row.groupCode],
};

const DIRECTIONS = {
  UP: { arrow: "↑", words: "az ideálisnál több" },
  DOWN: { arrow: "↓", words: "az ideálisnál kevesebb" },
} as const;

const FLAGGED_COLUMNS: readonly PilotTableColumn<IcpOrganicResultRow>[] = [
  NAME,
  MEASURED,
  IDEAL,
  {
    id: "rating",
    header: "Jelzés",
    cell: (row) => {
      const direction = icpOrganicDirection(row);
      return (
        <PilotBadge variant={row.labRating === "RED" ? "danger" : "amber"}>
          {direction ? (
            <>
              <span aria-hidden="true" className="mr-1">
                {DIRECTIONS[direction].arrow}
              </span>
              <span className="sr-only">{DIRECTIONS[direction].words}, </span>
            </>
          ) : null}
          {ICP_LAB_RATING_LABELS[row.labRating!]}
        </PilotBadge>
      );
    },
  },
];

const UNWANTED_COLUMNS: readonly PilotTableColumn<IcpOrganicResultRow>[] = [
  NAME,
  MEASURED,
  GROUP,
  {
    id: "mark",
    header: "Jelölés",
    cell: () => (
      <PilotBadge variant="grey">{ICP_POSITION_LABELS.DETECTED}</PilotBadge>
    ),
  },
];

const FOUND_COLUMNS: readonly PilotTableColumn<IcpOrganicResultRow>[] = [
  NAME,
  MEASURED,
  IDEAL,
  GROUP,
];

// the laboratory's own number, its decimals included
const signalFormat = new Intl.NumberFormat("hu-HU", {
  maximumFractionDigits: 3,
});

const SCREENING_COLUMNS: readonly PilotTableColumn<IcpScreeningHitRow>[] = [
  {
    id: "substance",
    header: "Anyag",
    cell: (row) => <span className="break-words font-medium">{row.name}</span>,
  },
  {
    id: "category",
    header: "Labor szerinti csoport",
    cell: (row) =>
      row.category
        ? (ICP_SCREENING_CATEGORY_LABELS[row.category] ?? row.category)
        : "–",
  },
  {
    id: "signal",
    header: "Jelerősség",
    cell: (row) => (
      <span className="tabular-nums">{signalFormat.format(row.signal)}</span>
    ),
  },
];

/** Whether the laboratory names the substance in its letter; without a letter there is no such column. */
const letterColumn = (
  letter: string,
): PilotTableColumn<IcpScreeningHitRow> => ({
  id: "letter",
  header: "A levélben",
  cell: (row) =>
    icpLetterMentions(letter, row.name) ? (
      <PilotBadge variant="grey">kiemeli</PilotBadge>
    ) : (
      "–"
    ),
});
