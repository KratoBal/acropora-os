/**
 * THE COUNT OF THE RETIRED `powerConsumption` KEY'S DROPS, READ FROM THE APP (kanban b9191d3a; acrobot 69641, 2026-12-09).
 *
 * WHY THIS EXISTS: the count lives in `AuditLog` (OS #1816, action `asset.legacy-power-consumption-dropped`), and the only reader the fleet had was the
 * read-only view `fleet_ro_views.audit_log`. Measured 2026-12-09 on the live database through the read-only gate: that view holds ZERO rows in total. So the
 * earlier "0 rows" (2026-11-16, 11-20) were an empty view's zero, not the table's: a count with no control is a zero of the question. This reads the TABLE, through the app.
 *
 * WHAT IT GIVES: the drops in the window (rows, first, last, by week and branch and client, distinct asset-and-branch pairs, distinct users) AND THE CONTROL beside
 * them: how many audit rows of ANY action, and of the `asset.` family, the same window holds. A zero drop count means something only where the control is not zero.
 * Pure functions, so the summary is tested without a database; the controller reads the rows.
 */
export const LEGACY_POWER_CONSUMPTION_DROPPED =
  "asset.legacy-power-consumption-dropped";
export const COUNT_WINDOW_DAYS_DEFAULT = 30;
export const COUNT_WINDOW_DAYS_MAX = 400;
/** Rows read at most: a count of a retired key that grows past this is not a retired key. */
export const COUNT_ROWS_LIMIT = 20_000;

export interface DropRow {
  createdAt: Date;
  entityId: string | null;
  userId: string | null;
  metadata: unknown;
}

export interface LegacyPowerConsumptionCount {
  action: string;
  windowDays: number;
  since: string;
  drops: {
    inWindow: number;
    first: string | null;
    last: string | null;
    /** True when the row limit cut the read: the numbers below are a lower bound. */
    truncated: boolean;
    distinctAssetBranchPairs: number;
    distinctUsers: number;
    byWeek: Array<{
      week: string;
      branch: string;
      userAgent: string;
      count: number;
    }>;
  };
  /** The control: what the same window holds besides the drops. A drop count of zero proves something only where `assetFamilyRowsInWindow` is above zero. */
  control: {
    allActionRowsInWindow: number;
    assetFamilyRowsInWindow: number;
    newestAuditRowAt: string | null;
  };
  reading: string;
}

const text = (value: unknown, max = 160): string =>
  typeof value === "string" ? value.slice(0, max) : "";

/** Monday of the UTC week of `at`, as YYYY-MM-DD. */
export function weekOf(at: Date): string {
  const day = (at.getUTCDay() + 6) % 7;
  const monday = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() - day),
  );
  return monday.toISOString().slice(0, 10);
}

export function summarizeLegacyPowerConsumption(input: {
  rows: readonly DropRow[];
  windowDays: number;
  now: Date;
  truncated: boolean;
  allActionRowsInWindow: number;
  assetFamilyRowsInWindow: number;
  newestAuditRowAt: Date | null;
}): LegacyPowerConsumptionCount {
  const since = new Date(input.now.getTime() - input.windowDays * 86_400_000);
  const rows = input.rows.filter((row) => row.createdAt >= since);
  const times = rows.map((row) => row.createdAt.getTime());
  const pairs = new Set<string>();
  const users = new Set<string>();
  const weeks = new Map<
    string,
    { week: string; branch: string; userAgent: string; count: number }
  >();
  for (const row of rows) {
    const meta = (row.metadata ?? {}) as {
      branch?: unknown;
      userAgent?: unknown;
    };
    const branch = text(meta.branch, 20) || "?";
    const userAgent = text(meta.userAgent) || "(nincs)";
    pairs.add(`${row.entityId ?? "?"}|${branch}`);
    if (row.userId) users.add(row.userId);
    const week = weekOf(row.createdAt);
    const key = `${week}|${branch}|${userAgent}`;
    const entry = weeks.get(key) ?? { week, branch, userAgent, count: 0 };
    entry.count += 1;
    weeks.set(key, entry);
  }
  const controlOk = input.assetFamilyRowsInWindow > 0;
  const reading =
    rows.length > 0
      ? `${rows.length} eldobas az elmult ${input.windowDays} napban: a regi kulcsot MEG kuldi valaki (lasd byWeek: az agat es a klienset); a kivezetes (400) ezeket elutasitana.`
      : controlOk
        ? `0 eldobas az elmult ${input.windowDays} napban, es a kontroll el (${input.assetFamilyRowsInWindow} asset.* naplosor ugyanebben az ablakban): a nulla ERVENYES.`
        : `0 eldobas, DE a kontroll ures (nincs asset.* naplosor az ablakban): a nulla NEM bizonyit semmit.`;
  return {
    action: LEGACY_POWER_CONSUMPTION_DROPPED,
    windowDays: input.windowDays,
    since: since.toISOString(),
    drops: {
      inWindow: rows.length,
      first: times.length ? new Date(Math.min(...times)).toISOString() : null,
      last: times.length ? new Date(Math.max(...times)).toISOString() : null,
      truncated: input.truncated,
      distinctAssetBranchPairs: pairs.size,
      distinctUsers: users.size,
      byWeek: [...weeks.values()].sort(
        (a, b) =>
          a.week.localeCompare(b.week) ||
          a.branch.localeCompare(b.branch) ||
          a.userAgent.localeCompare(b.userAgent),
      ),
    },
    control: {
      allActionRowsInWindow: input.allActionRowsInWindow,
      assetFamilyRowsInWindow: input.assetFamilyRowsInWindow,
      newestAuditRowAt: input.newestAuditRowAt
        ? input.newestAuditRowAt.toISOString()
        : null,
    },
    reading,
  };
}
