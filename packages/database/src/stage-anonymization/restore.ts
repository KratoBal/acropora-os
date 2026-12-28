/// PUTTING BACK WHAT THE STAGE NEEDS AFTER AN ANONYMIZATION RUN (card 07b56a1f; runbook: docs/stage-anonymization.md).
///
/// The run removes every credential (register kind `secret`) and pseudonymizes every e-mail, the team's included. On the stage
/// that cuts the test shop and the AI service off from the OS (their service tokens are dropped with the hash), empties the
/// stored Medusa key and leaves nobody able to sign in with the address they know. All of it is still in the pre-run copy of the
/// STAGE database (`stage_pre_anon_...`, step 5 of the runbook renames it, step 6 drops it), so it is copied back from there:
///
///   - ONLY the service tokens the stage API's own configuration names (`ACROPORA_*_TOKEN_ID(S)`, `SUTYERAK_HANDOFF_TOKEN_ID`).
///     Same row, same id, same hash: nothing changes on the shop or the AI side and no raw value is handled. A token nobody
///     names stays removed (a token that came over with a production copy must not come back).
///   - the stored Medusa connection (the test shop's key). The UNAS key only when asked for: without it the stage cannot read
///     the live shop's customers back.
///   - the sign-in address and the names of the team's accounts (`@acropora.hu`). Their password stays the stage password;
///     the fleet smoke accounts also get their own password back, so the smoke scripts keep working.
///
/// Everything is read from the pre-run database and written in one transaction. The result holds counts, slugs and variable
/// names, never a value.
import type { SqlClient } from "./prisma-adapter.js";

/** A stage environment variable that names accepted service tokens by record id. */
const TOKEN_ID_ENV = /^(ACROPORA|SUTYERAK)_[A-Z0-9_]*TOKEN_IDS?$/;
/** A record id (cuid). Anything else in such a variable is not an id, and is never used. */
const RECORD_ID = /^[a-z0-9]{10,40}$/;

export const SOURCE_DATABASE_PREFIX = "stage_pre_anon_";
/** What the anonymization run writes into e-mail columns: its presence marks the database the restore may write into. */
const ANONYMIZED_EMAIL = "%@teszt.acropora.invalid";
const TEAM_EMAIL = "%@acropora.hu";
const SMOKE_PREFIX = "flotta-smoke-";

export interface RestoreClient extends SqlClient {
  $transaction<T>(work: (tx: SqlClient) => Promise<T>): Promise<T>;
}

export interface RestoreInput {
  /** The pre-run copy of the stage database; only read. */
  source: SqlClient;
  /** The stage database the anonymized copy was swapped into. */
  target: RestoreClient;
  /** The stage API's environment: only the `..._TOKEN_ID(S)` variables are read. */
  environment: Record<string, string | undefined>;
  /** `false`: count and report, write nothing. */
  apply: boolean;
  withUnas: boolean;
}

export interface RestoreReport {
  applied: boolean;
  tokens: {
    /** Ids named by the environment. */
    configured: number;
    /** Slugs copied (or, without `apply`, to be copied). */
    restored: string[];
    alreadyThere: string[];
    /** Variables naming an id the pre-run database does not hold: it did not work before the run either. */
    missingInSource: string[];
    /** Variables holding something that is not a record id. */
    notAnId: string[];
    /** Slugs of the pre-run tokens nobody names: they stay removed. */
    leftRemoved: string[];
  };
  connections: { medusa: number; unas: number | "not-asked" };
  accounts: { team: number; smoke: number; reefClub: number };
  /** Every configured token that existed before the run exists now. */
  complete: boolean;
}

/** The ids the environment names, with the variable that names each. */
export function configuredTokenIds(
  environment: Record<string, string | undefined>,
): { ids: Map<string, string>; notAnId: string[] } {
  const ids = new Map<string, string>();
  const notAnId = new Set<string>();
  for (const name of Object.keys(environment).sort()) {
    if (!TOKEN_ID_ENV.test(name)) continue;
    for (const value of (environment[name] ?? "").split(",")) {
      const id = value.trim();
      if (!id) continue;
      if (RECORD_ID.test(id)) ids.set(id, name);
      else notAnId.add(name);
    }
  }
  return { ids, notAnId: [...notAnId] };
}

async function databaseName(client: SqlClient): Promise<string> {
  const [row] = await client.$queryRawUnsafe<{ name: string }[]>(
    "SELECT current_database()::text AS name",
  );
  return row?.name ?? "";
}

async function hasAnonymizedUsers(client: SqlClient): Promise<boolean> {
  const [row] = await client.$queryRawUnsafe<{ found: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM "User" WHERE email LIKE $1) AS found`,
    ANONYMIZED_EMAIL,
  );
  return row?.found === true;
}

/**
 * THE WRONG PAIR OF DATABASES IS REFUSED BEFORE A ROW IS READ: the source must be a pre-run copy of the stage, the target a
 * database an anonymization run has been over (production has no such address), and neither the other one.
 */
async function assertDatabases(
  source: SqlClient,
  target: SqlClient,
): Promise<void> {
  const [from, into] = [await databaseName(source), await databaseName(target)];
  if (!from.startsWith(SOURCE_DATABASE_PREFIX))
    throw new Error(
      `the source database must be a ${SOURCE_DATABASE_PREFIX}... copy`,
    );
  if (from === into || into.startsWith(SOURCE_DATABASE_PREFIX))
    throw new Error(
      "the target must be the stage database, not a pre-run copy",
    );
  if (await hasAnonymizedUsers(source))
    throw new Error(
      "the source is already anonymized: it is not the pre-run copy",
    );
  if (!(await hasAnonymizedUsers(target)))
    throw new Error(
      "the target holds no anonymized account: run this only after the swap",
    );
}

/** Whole rows travel as JSON and are rebuilt by Postgres, so bytes, enums and timestamps arrive as they left. */
const insertRow = (table: string): string =>
  `INSERT INTO "${table}" SELECT * FROM json_populate_record(NULL::"${table}", $1::json)`;

async function rowsAsJson(
  client: SqlClient,
  table: string,
  where: string,
  ...values: unknown[]
): Promise<{ id: string; json: string }[]> {
  return client.$queryRawUnsafe(
    `SELECT t.id AS id, row_to_json(t)::text AS json FROM "${table}" t ${where}`,
    ...values,
  );
}

async function exists(
  client: SqlClient,
  table: string,
  id: string,
): Promise<boolean> {
  const rows = await client.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id FROM "${table}" WHERE id = $1`,
    id,
  );
  return rows.length > 0;
}

export async function restoreStage(
  input: RestoreInput,
): Promise<RestoreReport> {
  const { source, target, apply } = input;
  await assertDatabases(source, target);
  const { ids, notAnId } = configuredTokenIds(input.environment);

  const sourceTokens = await source.$queryRawUnsafe<
    { id: string; slug: string; json: string }[]
  >(
    `SELECT t.id AS id, t.slug AS slug, row_to_json(t)::text AS json FROM "ServiceToken" t ORDER BY t.slug`,
  );
  const wanted = sourceTokens.filter((token) => ids.has(token.id));
  const found = new Set(wanted.map((token) => token.id));
  const missingInSource = [
    ...new Set(
      [...ids].filter(([id]) => !found.has(id)).map(([, name]) => name),
    ),
  ];
  const medusa = await rowsAsJson(source, "MedusaConnectionSetting", "");
  const unas = input.withUnas
    ? await rowsAsJson(source, "UnasConnectionSetting", "")
    : [];
  const team = await source.$queryRawUnsafe<
    { id: string; smoke: boolean; json: string }[]
  >(
    `SELECT t.id AS id, t.email LIKE $2 AS smoke, row_to_json(t)::text AS json FROM "User" t WHERE lower(t.email) LIKE $1`,
    TEAM_EMAIL,
    `${SMOKE_PREFIX}%`,
  );
  const reefClub = await source.$queryRawUnsafe<
    { id: string; email: string }[]
  >(
    `SELECT id, email FROM "ReefClubAccount" WHERE lower(email) LIKE $1`,
    TEAM_EMAIL,
  );

  const restored: string[] = [];
  const alreadyThere: string[] = [];
  const write = async (tx: SqlClient): Promise<void> => {
    for (const token of wanted) {
      if (await exists(tx, "ServiceToken", token.id)) {
        alreadyThere.push(token.slug);
        continue;
      }
      if (apply)
        await tx.$executeRawUnsafe(insertRow("ServiceToken"), token.json);
      restored.push(token.slug);
    }
    if (!apply) return;
    for (const [table, rows] of [
      ["MedusaConnectionSetting", medusa],
      ["UnasConnectionSetting", unas],
    ] as const)
      for (const row of rows) {
        await tx.$executeRawUnsafe(
          `DELETE FROM "${table}" WHERE id = $1`,
          row.id,
        );
        await tx.$executeRawUnsafe(insertRow(table), row.json);
      }
    for (const user of team)
      await tx.$executeRawUnsafe(
        `UPDATE "User" u SET email = r.email, "displayName" = r."displayName", nickname = r.nickname,
           "firstName" = r."firstName", "lastName" = r."lastName",
           "passwordHash" = CASE WHEN $3::boolean THEN r."passwordHash" ELSE u."passwordHash" END
         FROM json_populate_record(NULL::"User", $2::json) r WHERE u.id = $1`,
        user.id,
        user.json,
        user.smoke,
      );
    for (const account of reefClub)
      await tx.$executeRawUnsafe(
        `UPDATE "ReefClubAccount" SET email = $2 WHERE id = $1`,
        account.id,
        account.email,
      );
  };
  if (apply) await target.$transaction(write);
  else await write(target);

  let complete = true;
  for (const token of wanted)
    if (apply && !(await exists(target, "ServiceToken", token.id)))
      complete = false;

  return {
    applied: apply,
    tokens: {
      configured: ids.size,
      restored,
      alreadyThere,
      missingInSource,
      notAnId,
      leftRemoved: sourceTokens
        .filter((token) => !ids.has(token.id))
        .map((token) => token.slug),
    },
    connections: {
      medusa: medusa.length,
      unas: input.withUnas ? unas.length : "not-asked",
    },
    accounts: {
      team: team.filter((user) => !user.smoke).length,
      smoke: team.filter((user) => user.smoke).length,
      reefClub: reefClub.length,
    },
    complete,
  };
}
