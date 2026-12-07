/// Makes the stage-only password hash for `STAGE_ANON_PASSWORD_HASH` (task stage-anonim-proba; runbook: docs/stage-anonymization.md).
///
/// Run by the stage operator on the HOST: `STAGE_ANON_PASSWORD=<the password> pnpm --filter @acropora/database stage:hash-password`.
/// The password comes from the ENVIRONMENT (never from an argument, which would stay in the shell history and in the process
/// list), and only the HASH is printed, on one line, so it can be captured: `STAGE_ANON_PASSWORD_HASH=$(...)`. The hash uses the
/// application's own scheme, so the trial can log in with the password after the anonymization put this hash on every account.
/// The code lives in src/stage-anonymization/cli/hash-password.ts so that it is also compiled into dist (the API image runs the compiled one).
import "../src/stage-anonymization/cli/hash-password.js";
