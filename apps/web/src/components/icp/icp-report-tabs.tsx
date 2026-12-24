"use client";

import type { IcpReportDetail, IcpReportKind } from "@acropora/types";
import { PilotLinkTabs } from "@acropora/ui";
import Link from "next/link";

import { ICP_KIND_LABELS, icpReportPath } from "./icp-labels";

const TAB_LABELS: Readonly<Record<IcpReportKind, string>> = {
  INORGANIC: `${ICP_KIND_LABELS.INORGANIC} ICP`,
  ORGANIC: ICP_KIND_LABELS.ORGANIC,
};

/** The two reports of one sampling, side by side as tabs: their rows cannot be compared, so they are not merged. */
export function IcpReportTabs({ report }: { report: IcpReportDetail }) {
  if (!report.companionReportId) return null;
  const other = report.kind === "ORGANIC" ? "INORGANIC" : "ORGANIC";
  const idOf = (kind: IcpReportKind) =>
    kind === other ? report.companionReportId! : report.id;
  return (
    <PilotLinkTabs
      label="A mintavétel jelentései"
      variant="solid"
      tabs={(["INORGANIC", "ORGANIC"] as const).map((kind) => ({
        href: icpReportPath(idOf(kind)),
        label: TAB_LABELS[kind],
        active: kind === report.kind,
      }))}
      renderLink={(tab) => <Link {...tab} />}
    />
  );
}
