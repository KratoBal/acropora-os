/// Command line for putting back what the stage needs after an anonymization run (card 07b56a1f; runbook:
/// docs/stage-anonymization.md, step 6b). It runs inside the stage API container, whose environment already holds the stage
/// database address and the token ids. Everything comes from the environment:
///
///   DATABASE_URL                  the stage database, after the swap
///   STAGE_RESTORE_FROM_DATABASE   the pre-run copy on the same server (stage_pre_anon_...), only read
///   STAGE_RESTORE_APPLY           `true` writes; anything else only reports what it would do
///   STAGE_RESTORE_UNAS            `true` also puts the stored UNAS key back (the stage can then read the live shop again)
///
/// It prints one JSON report (counts, slugs, variable names; never a value). Exit 0: done, or a clean dry run; 1: something
/// failed or a configured token is still missing; 2: not configured.
import { PrismaClient } from "@prisma/client";

import { restoreStage } from "../restore.js";
import { describeRunFailure } from "../stage-run.js";
import { withDatabaseName } from "../trial-environment.js";

const REQUIRED = ["DATABASE_URL", "STAGE_RESTORE_FROM_DATABASE"] as const;

async function main(): Promise<void> {
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    console.error(`missing environment variable(s): ${missing.join(", ")}`);
    process.exit(2);
  }
  const url = process.env.DATABASE_URL as string;
  const source = new PrismaClient({
    datasources: {
      db: {
        url: withDatabaseName(
          url,
          process.env.STAGE_RESTORE_FROM_DATABASE as string,
        ),
      },
    },
  });
  const target = new PrismaClient({ datasources: { db: { url } } });
  try {
    const report = await restoreStage({
      source,
      target,
      environment: process.env,
      apply: process.env.STAGE_RESTORE_APPLY === "true",
      withUnas: process.env.STAGE_RESTORE_UNAS === "true",
    });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.complete ? 0 : 1;
  } finally {
    await source.$disconnect();
    await target.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(describeRunFailure(error));
  process.exit(1);
});
