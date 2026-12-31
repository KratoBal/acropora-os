import {
  ICP_READ_FAILURE_MESSAGES,
  icpLaboratoryName,
  type IcpLabRating,
  type IcpRangePosition,
  type IcpReadStatus,
  type IcpReportKind,
  type IcpReportListItem,
} from "@acropora/types";

import { formatDayHu } from "@/lib/format/date";

export const ICP_LIST_PATH = "/icp";
export const ICP_LIST_PAGE_SIZE = 25;
export const icpReportPath = (id: string) =>
  `${ICP_LIST_PATH}/${encodeURIComponent(id)}`;

export const ICP_KIND_LABELS: Readonly<Record<IcpReportKind, string>> = {
  INORGANIC: "Szervetlen",
  ORGANIC: "Szerves",
};

export const laboratoryName = (code: string | null) =>
  code === null ? "" : icpLaboratoryName(code);

/** The laboratory's own colour mark, in words. Not the same thing as the position against the limits. */
export const ICP_LAB_RATING_LABELS: Readonly<Record<IcpLabRating, string>> = {
  GREEN: "Rendben",
  YELLOW: "Teendő",
  RED: "Sürgős teendő",
};

export const ICP_STATUS_LABELS: Readonly<Record<IcpReadStatus, string>> = {
  READ: "Kiolvasva",
  UNREADABLE: "Nem olvasható ki",
  CONFLICT: "Nem került be",
  SUPERSEDED: "Újabb váltotta ki",
};

/** The second line under the status: why, where there is a why. */
export function icpStatusDetail(item: IcpReportListItem): string | null {
  if (item.status === "UNREADABLE")
    return item.reasonCode ? ICP_READ_FAILURE_MESSAGES[item.reasonCode] : null;
  if (item.status === "CONFLICT")
    return "Az elemzésszámot másik akvárium jelentése már használja.";
  if (item.status === "SUPERSEDED")
    return "Ugyanennek a jelentésnek újabb dokumentuma van.";
  return null;
}

/** The band words (Balázs 2026-12-11 17:31:35 UTC, Eldöntendő thread, msg 1581000509869924417): the same three wherever a band is named. */
export const ICP_POSITION_LABELS: Readonly<Record<IcpRangePosition, string>> = {
  BELOW: "Alacsony",
  WITHIN: "Megfelelő",
  ABOVE: "Magas",
  DETECTED: "Kimutatható",
};

/** An ISO day in the list form (`2026. 11. 02.`), a dash where the laboratory gave none. */
export const icpDay = (day: string | null) => (day ? formatDayHu(day) : "–");

/** A laboratory value with the Hungarian decimal comma, no thousands separator the laboratory itself does not use ("1296", "7,41"). */
export function icpNumber(value: number | null): string {
  if (value === null) return "–";
  return String(value).replace(".", ",");
}

/** `lower - target - upper` as the laboratory prints it; only the parts there are ("max. 1,9", "min. 1 / max. 10"). */
export function icpLimits(row: {
  minimum: number | null;
  target: number | null;
  maximum: number | null;
}): string {
  const { minimum, target, maximum } = row;
  if (minimum === null && target === null && maximum === null) return "–";
  if (minimum !== null && maximum !== null)
    return `${icpNumber(minimum)} – ${icpNumber(maximum)}${target !== null ? ` (cél: ${icpNumber(target)})` : ""}`;
  if (maximum !== null) return `max. ${icpNumber(maximum)}`;
  if (minimum !== null) return `min. ${icpNumber(minimum)}`;
  return `cél: ${icpNumber(target)}`;
}
