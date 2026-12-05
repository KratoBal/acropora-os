import {
  CHAT_ATTACHMENT_DAYS,
  DRAFT_ATTACHMENT_DAYS,
  type AttachmentCandidate,
} from "./attachment-retention.js";
import {
  retentionDryRun,
  retentionVerdict,
  type RetentionDecision,
  type RetentionRow,
} from "./document-retention.js";

/**
 * THE RETENTION DRY RUN, AS A SUMMARY THAT CAN BE READ (task t-20261205-dokumodell-torlo; acrobot 66450).
 *
 * `documents:retention-cleanup` prints its dry run to the terminal, and on the servers the command runs as a Coolify task whose output
 * nobody can read back. This is the same dry run, the same functions (`retentionDryRun`, `expiredAttachmentCandidates`), returned as
 * JSON by a read-only endpoint (`document-retention-summary.controller.ts`). It removes nothing and has no switch: there is no path
 * from here to a removal.
 *
 * What it says, per source:
 *
 *   documents     every Document row per class (count, bytes), the decisions, and what WOULD go, per class, with the earliest and
 *                 latest expiry among them
 *   attachments   the decided draft attachments past 90 days and the internal chat attachments past 180 days, with the same figures
 *   samples       up to ten rows that would go, by id (never a file name: it is free text and may hold a person's name)
 *   lookup        for the ids asked (`?ids=`), each document's decision and reason, so a single row can be checked
 */

export interface Span {
  count: number;
  bytes: number;
  /** The earliest and the latest expiry among them; null when there are none. */
  earliestExpiry: string | null;
  latestExpiry: string | null;
}

export interface RetentionSample {
  source: "document" | "draft" | "chat";
  id: string;
  retentionClass: string | null;
  sizeBytes: number;
  expiresAt: string;
  /** For a document, its links as `OWNER:ownerId:role`; empty for an attachment. */
  links: string[];
}

export interface RetentionLookup {
  id: string;
  found: boolean;
  decision: RetentionDecision | null;
  reason: string | null;
  retentionClass: string | null;
  retentionUntil: string | null;
  links: string[];
}

export interface RetentionSummary {
  generatedAt: string;
  removesNothing: true;
  documents: {
    total: number;
    byClass: Record<string, { count: number; bytes: number }>;
    byDecision: Record<RetentionDecision, number>;
    wouldRemove: Span & { byClass: Record<string, Span> };
    heldButExpired: number;
    unknownClass: number;
  };
  attachments: {
    draft: Span & { days: number };
    chat: Span & { days: number };
  };
  samples: RetentionSample[];
  lookup: RetentionLookup[];
}

const SAMPLES = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

function span(expiries: readonly { bytes: number; at: Date }[]): Span {
  const times = expiries.map((e) => e.at.getTime()).sort((a, b) => a - b);
  return {
    count: expiries.length,
    bytes: expiries.reduce((total, e) => total + e.bytes, 0),
    earliestExpiry: times.length ? new Date(times[0]!).toISOString() : null,
    latestExpiry: times.length
      ? new Date(times[times.length - 1]!).toISOString()
      : null,
  };
}

const linksOf = (row: RetentionRow) =>
  row.links.map((l) => `${l.ownerType}:${l.ownerId}:${l.role}`);

const attachmentExpiry = (candidate: AttachmentCandidate) =>
  new Date(
    candidate.since.getTime() +
      (candidate.source === "draft"
        ? DRAFT_ATTACHMENT_DAYS
        : CHAT_ATTACHMENT_DAYS) *
        DAY_MS,
  );

/** The summary of one dry run. Pure: the rows and the candidates are the caller's. */
export function retentionSummary(
  rows: readonly RetentionRow[],
  attachments: readonly AttachmentCandidate[],
  now: Date,
  lookupIds: readonly string[] = [],
): RetentionSummary {
  const report = retentionDryRun(rows, now);
  const byClass: Record<string, { count: number; bytes: number }> = {};
  for (const row of rows) {
    const key = row.retentionClass ?? "(none)";
    const entry = (byClass[key] ??= { count: 0, bytes: 0 });
    entry.count += 1;
    entry.bytes += row.sizeBytes;
  }
  const goingByClass = new Map<string, { bytes: number; at: Date }[]>();
  for (const { row } of report.wouldRemove) {
    const key = row.retentionClass ?? "(none)";
    const list = goingByClass.get(key) ?? [];
    // a named row has a dated class and a date (step 7 of the verdict)
    list.push({ bytes: row.sizeBytes, at: row.retentionUntil! });
    goingByClass.set(key, list);
  }
  const going = report.wouldRemove.map(({ row }) => ({
    bytes: row.sizeBytes,
    at: row.retentionUntil!,
  }));
  const ofSource = (source: "draft" | "chat") =>
    span(
      attachments
        .filter((a) => a.source === source)
        .map((a) => ({ bytes: a.sizeBytes, at: attachmentExpiry(a) })),
    );

  const samples: RetentionSample[] = [
    ...report.wouldRemove.map(({ row }) => ({
      source: "document" as const,
      id: row.id,
      retentionClass: row.retentionClass,
      sizeBytes: row.sizeBytes,
      expiresAt: row.retentionUntil!.toISOString(),
      links: linksOf(row),
    })),
    ...attachments.map((a) => ({
      source: a.source,
      id: a.id,
      retentionClass: null,
      sizeBytes: a.sizeBytes,
      expiresAt: attachmentExpiry(a).toISOString(),
      links: [],
    })),
  ].slice(0, SAMPLES);

  const byId = new Map(rows.map((row) => [row.id, row]));
  const lookup = lookupIds.map((id): RetentionLookup => {
    const row = byId.get(id);
    if (!row)
      return {
        id,
        found: false,
        decision: null,
        reason: null,
        retentionClass: null,
        retentionUntil: null,
        links: [],
      };
    const verdict = retentionVerdict(row, now);
    return {
      id,
      found: true,
      decision: verdict.decision,
      reason: verdict.reason,
      retentionClass: row.retentionClass,
      retentionUntil: row.retentionUntil?.toISOString() ?? null,
      links: linksOf(row),
    };
  });

  return {
    generatedAt: now.toISOString(),
    removesNothing: true,
    documents: {
      total: report.total,
      byClass,
      byDecision: report.byDecision,
      wouldRemove: {
        ...span(going),
        byClass: Object.fromEntries(
          [...goingByClass].map(([key, list]) => [key, span(list)]),
        ),
      },
      heldButExpired: report.heldButExpired.length,
      unknownClass: report.unknownClass.length,
    },
    attachments: {
      draft: { ...ofSource("draft"), days: DRAFT_ATTACHMENT_DAYS },
      chat: { ...ofSource("chat"), days: CHAT_ATTACHMENT_DAYS },
    },
    samples,
    lookup,
  };
}
