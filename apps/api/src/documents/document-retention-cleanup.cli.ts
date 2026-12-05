import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import type { DocumentStore } from "../service-assets/document-store/document-store.js";
import {
  createDocumentStore,
  documentStoreEnabled,
} from "../service-assets/document-store/document-store.provider.js";

import {
  describeRetention,
  retentionDryRun,
  type RetentionRow,
} from "./document-retention.js";
import {
  APPLY_ENV,
  applyRetentionCleanup,
  cleanupMode,
} from "./document-retention-cleanup.js";
import { fetchRetentionRows } from "./document-retention-dry-run.cli.js";
import {
  applyAttachmentRetention,
  describeAttachmentCandidates,
  expiredAttachmentCandidates,
  type AttachmentCandidate,
} from "./attachment-retention.js";

/**
 * THE RETENTION CLEANUP, AGAINST A DATABASE (task t-20261205-dokumodell-torlo). DRY BY DEFAULT: without the switch it prints exactly
 * what `documents:retention-dry-run` prints, and removes nothing.
 *
 * It removes only with BOTH the flag and the environment permission (`document-retention-cleanup.ts`, `cleanupMode`):
 *
 *     DOCUMENT_RETENTION_APPLY=1 node dist/documents/document-retention-cleanup.cli.js --apply
 *
 * In the running API container (the production image carries no compiler):
 *
 *     docker exec -u node -e DOCUMENT_RETENTION_APPLY=1 <api-container> node dist/documents/document-retention-cleanup.cli.js --apply
 *
 * SINCE SLICE B (t-20261205-dokumodell-torlo) it also expires the two attachment kinds outside the store (`attachment-retention.ts`):
 * a decided draft's attachment after 90 days, an internal chat attachment after 180. Same switch, same exit codes.
 *
 * NO SCHEDULE runs this. The first removal is started by hand, after the dry run's list was read.
 *
 * EXIT CODES:
 *
 *     dry run   0 nothing would be removed; 1 at least one document would be removed (listed, nothing removed)
 *     apply     0 every listed document was removed or kept on the second look; 1 at least one failed (HIBA) or left an
 *               orphan file (ARVA): read the lines
 *     both      2 the reading itself failed: we do NOT know what would be removed
 *               3 `--apply` without the environment permission: refused, nothing removed
 */

export type Sink = (text: string) => void;

const STDOUT: Sink = (text) => {
  process.stdout.write(text);
};

export async function main(
  argv: readonly string[],
  out: Sink = STDOUT,
  deps: {
    env?: NodeJS.ProcessEnv;
    fetchRows?: () => Promise<RetentionRow[]>;
    now?: () => Date;
    store?: DocumentStore;
    db?: typeof prisma;
    /** The two attachment sources outside the store (slice B); the spec hands in its own. */
    fetchAttachments?: (now: Date) => Promise<AttachmentCandidate[]>;
  } = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const mode = cleanupMode(argv, env);
  if (mode.mode === "refused") {
    process.stderr.write(`${mode.reason}\n`);
    return 3;
  }
  const now = (deps.now ?? (() => new Date()))();
  let rows: RetentionRow[];
  let attachments: AttachmentCandidate[];
  try {
    rows = await (deps.fetchRows ?? fetchRetentionRows)();
    attachments = await (
      deps.fetchAttachments ??
      ((at: Date) => expiredAttachmentCandidates(prisma, at))
    )(now);
  } catch (cause) {
    process.stderr.write(`a lekerdezes elhasalt: ${String(cause)}\n`);
    return 2;
  }

  if (mode.mode === "dry") {
    const report = retentionDryRun(rows, now);
    out(`${describeRetention(report).join("\n")}\n`);
    out(`${describeAttachmentCandidates(attachments).join("\n")}\n`);
    if (report.wouldRemove.length === 0 && attachments.length === 0) {
      out("semmit nem vinne el. (Szaraz futas: semmi nem torlodott.)\n");
      return 0;
    }
    out(
      `van, amit elvinne (kilepesi kod 1). Szaraz futas: semmi nem torlodott. Torleshez: --apply es ${APPLY_ENV}=1 egyutt.\n`,
    );
    return 1;
  }

  const volumeEnabled = documentStoreEnabled(env);
  const store = deps.store ?? createDocumentStore(env);
  const result = await applyRetentionCleanup(rows, {
    db: deps.db ?? prisma,
    store,
    volumeEnabled,
    now,
  });
  out(`${describeRetention(result.report).join("\n")}\n`);
  out(`ELES TORLES (${now.toISOString()}):\n`);
  if (result.lines.length > 0) out(`${result.lines.join("\n")}\n`);
  out(
    `torolve: ${result.removed}, maradt (zar alatt ujraellenorizve): ${result.kept}, hiba: ${result.failed}, arva fajl: ${result.orphaned}\n`,
  );
  const expiry = await applyAttachmentRetention(attachments, {
    db: deps.db ?? prisma,
    store,
    volumeEnabled,
    now,
  });
  out(`${describeAttachmentCandidates(attachments).join("\n")}\n`);
  if (expiry.lines.length > 0) out(`${expiry.lines.join("\n")}\n`);
  out(
    `csatolmany lejart: ${expiry.expired}, maradt: ${expiry.kept}, hiba: ${expiry.failed}, arva fajl: ${expiry.orphaned}\n`,
  );
  return result.failed + result.orphaned + expiry.failed + expiry.orphaned > 0
    ? 1
    : 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((cause) => {
      process.stderr.write(`${String(cause)}\n`);
      process.exitCode = 2;
    })
    .finally(() => {
      void prisma.$disconnect();
    });
}
