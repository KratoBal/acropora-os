import {
  ICP_READ_FAILURE_MESSAGES,
  type AquariumDocumentSummary,
} from "@acropora/types";

import { formatDayHu } from "@/lib/format/date";

/**
 * WHAT AN ICP_RESULT DOCUMENT SAYS ABOUT ITS READING (task os-icp-faunamarin, slice 3). The document is always kept; this line is the
 * answer to "did the values come out of it?", so a failed reading is never an empty box. Only a PDF of the ICP role is ever read.
 * `retry` is true where reading again can change the outcome: never read, unreadable, and SUPERSEDED (its newer document may be gone
 * by now, and the re-read then brings the values back). A CONFLICT is another aquarium's matter: the same bytes would only conflict again.
 */
export interface IcpReadLine {
  tone: "ok" | "warning" | "neutral";
  headline: string;
  /** the reason, in a second line; null when there is nothing more to say */
  detail: string | null;
  retry: boolean;
  /** the report prints no sampling day: reading again needs one from the person */
  needsSamplingDay?: boolean;
}

export function icpReadLine(item: AquariumDocumentSummary): IcpReadLine | null {
  if (item.role !== "ICP_RESULT" || item.contentType !== "application/pdf")
    return null;
  const read = item.icpRead;
  if (read === undefined) return null;
  if (read === null)
    return {
      tone: "neutral",
      headline: "Az értékek még nincsenek kiolvasva.",
      detail: null,
      retry: true,
    };
  switch (read.status) {
    case "READ": {
      const report = read.report;
      return {
        tone: "ok",
        headline: "Az értékek kiolvasva.",
        detail: report
          ? `Elemzésszám: ${report.reportNumber}${report.sampledAt ? `, mintavétel: ${formatDayHu(report.sampledAt)}` : ""}`
          : null,
        retry: false,
      };
    }
    case "UNREADABLE":
      // nothing is wrong with the report: only its day is missing, so it is asked, not reported as a failure
      if (read.reasonCode === "SAMPLING_DATE_NEEDED")
        return {
          tone: "neutral",
          headline: "Add meg a mintavétel napját",
          detail: ICP_READ_FAILURE_MESSAGES.SAMPLING_DATE_NEEDED,
          retry: true,
          needsSamplingDay: true,
        };
      return {
        tone: "warning",
        headline: "Az értékek nem olvashatók ki.",
        detail: read.reasonCode
          ? ICP_READ_FAILURE_MESSAGES[read.reasonCode]
          : null,
        retry: true,
      };
    case "CONFLICT":
      return {
        tone: "warning",
        headline: "Az értékek nem kerültek be.",
        detail:
          "Ezt az elemzésszámot egy másik akvárium jelentése már használja, ezért itt nem írtuk felül.",
        retry: false,
      };
    case "SUPERSEDED":
      return {
        tone: "neutral",
        headline: "Újabb feltöltés váltotta ki.",
        detail:
          "Az értékek ugyanannak a jelentésnek a frissebb dokumentumából jönnek. Ha az már nincs meg, az Újra gomb visszahozza őket innen.",
        retry: true,
      };
  }
}
