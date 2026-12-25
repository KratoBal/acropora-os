import { pageKey } from "../enrichment/enrichment-sources.js";

/**
 * MAY A DOSE ONLY THE RULE ACCEPTED STILL BE SAID (task t-20261225-vitatott-adag)?
 *
 * The accept rule (AUTO_V1) skips a result it cannot accept and leaves the old
 * fact as it is. So when a later run found the sources in conflict, the dose
 * stayed VERIFIED and kept going out. The later results are read here; a dose a
 * person accepted is that person's decision, and stands.
 *
 * The newest result that SAYS something decides, and the dose stands only when
 * that one is VERIFIED with this same dose. Everything else holds it back.
 *
 * A MISSING RESULT IS TWO THINGS. The run writes it when no page gave a dose it
 * could take, whether the page answered 404 or was read and had none (or one
 * the reader could not take: a range, a second dose). The fetches tell the two
 * apart: when none of the dose's pages was read, the run learned nothing, and
 * the result before it counts; when one was, the page does not say this dose
 * any more as far as we can read it. (A NO_DATA is a `dosingMode`, and holds
 * the dose back there.)
 *
 * THE DOSE'S PAGES are those it was accepted from, and those the newest VERIFIED
 * result stands on: a maker moves a page, and the fact keeps the old address
 * until it is accepted again (barracuda, #3726). They are compared by the run's
 * own `pageKey`, so a trailing slash or a `?variant=` is not another page.
 */
export interface AcceptedDose {
  value: string | null;
  /** The rule that accepted it, or `null`: a person did. */
  acceptedByRule: string | null;
  /** The pages it was accepted from. */
  pages: readonly string[];
}

/** One finished check's `dosing` result, with the pages that check read. */
export interface DoseResult {
  status: string;
  value: string | null;
  /** The pages its accepted evidence names. */
  pages: readonly string[];
  /** The pages its check read. */
  read: readonly string[];
}

/** `results`: newest first. */
export function doseStands(
  dose: AcceptedDose,
  results: readonly DoseResult[],
): boolean {
  if (dose.acceptedByRule === null) return true;
  const verified = results.find((result) => result.status === "VERIFIED");
  const itsPages = new Set(
    [...dose.pages, ...(verified?.pages ?? [])].map(pageKey),
  );
  const latest = results.find(
    (result) =>
      result.status !== "MISSING" ||
      result.read.some((url) => itsPages.has(pageKey(url))),
  );
  return latest?.status === "VERIFIED" && latest.value === dose.value;
}

/** The pages of a stored result's accepted evidence (`StoredEvidence`). */
export function acceptedPages(evidence: unknown): string[] {
  if (!Array.isArray(evidence)) return [];
  return (evidence as { accepted?: unknown; sourceRef?: unknown }[]).flatMap(
    (e) =>
      e.accepted === true && typeof e.sourceRef === "string"
        ? [e.sourceRef]
        : [],
  );
}
