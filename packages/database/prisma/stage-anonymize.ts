/// Command line for the stage anonymization run (chain slice S6; card 07b56a1f; runbook: docs/stage-anonymization.md).
///
/// Invoked by the stage operator, never by the API: `pnpm --filter @acropora/database stage:anonymize`. Everything comes from
/// the environment (no flags, no shell quoting):
///
///   DATABASE_URL                     the TEMPORARY database the dump was restored into (its name must be stage_anon_tmp_...)
///   STAGE_ANON_PSEUDONYM_KEY         at least 32 bytes; the fakes of this run
///   STAGE_ANON_SCAN_KEY              at least 32 bytes; the residual-scan dictionary key, for this run only
///   STAGE_ANON_PASSWORD_HASH         the hash of the stage-only password that replaces every password hash
///   STAGE_TRIAL_PASSWORD             the PLAIN stage password (the one STAGE_ANON_PASSWORD_HASH was made from). With it and no
///                                    STAGE_ANON_TRIAL_COMMAND, the built-in working trial runs (`stage:trial`).
///   STAGE_ANON_TRIAL_COMMAND         optional; a JSON array of strings (program and arguments) to run INSTEAD of the built-in trial,
///                                    WITHOUT a shell, after the transform and BEFORE any swap. It runs on a throwaway COPY of the
///                                    temporary database (made and dropped here), with a small environment: DATABASE_URL (the copy),
///                                    STAGE_TRIAL_PASSWORD, REDIS_URL, STAGE_TRIAL_API_MAIN, PATH, HOME. Its last stdout line must be
///                                    {"checks":[{"name":"...","passed":true}]} and its exit code 0; no trial, or no named check:
///                                    the gate fails.
///   STAGE_TRIAL_API_MAIN             optional; the built API entry point for the trial (default apps/api/dist/main.js)
///   REDIS_URL                        optional; the Redis the trial instance's health check pings
///
/// The run never swaps anything. It prints the gate report as JSON on stdout (counts and column names only, never a value) and
/// exits 0 only when the gate passed, so a host script can chain the swap on the exit code. Production and the stage database
/// are refused by the runner's name guard before a row is read.
/// The code lives in src/stage-anonymization/cli/anonymize.ts so that it is also compiled into dist (the API image runs the compiled one).
import "../src/stage-anonymization/cli/anonymize.js";
