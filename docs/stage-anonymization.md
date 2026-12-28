# Stage anonymization: what is built, how a run goes, what is still open

Card 07b56a1f, plan `exchange/acroveliq-stage-vedelem-es-anonimizalas-terv-2026-10-12.md` (sections 3.1, 3.2, 3.5). The code is in
`packages/database/src/stage-anonymization/` and `anonymization-register*.ts`. Nothing here reads production, and nothing in the
code touches a database yet: the runner works on an adapter (`RunnerDatabase`), and the adapter is the next slice (S6).

## The modules (each a pure function set with its own tests)

| Slice    | File                                                           | What it does                                                                                                                                                             |
| -------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| register | `anonymization-register.ts`, `anonymization-register-check.ts` | one decision per text, JSON and binary column; the CI test fails on a new column without one                                                                             |
| S1       | `pseudonymizer.ts`                                             | keyed, deterministic, format-valid fakes (e-mail, names, phone, tax numbers, IBAN, account numbers, street, parcel number, IP); no real character survives a fallback    |
| S2       | `text-scrubber.ts`, `json-scrubber.ts`                         | patterns and a real-name dictionary in free text; key-name rules in JSON; credential and network keys deleted by a part of the name                                      |
| S3       | `row-transformer.ts`                                           | the register applied to one row: keep, pseudonymize, replace, delete (or drop the row); natural-person rows recognised; fail closed                                      |
| S4       | `residual-scan.ts`, `verification-gate.ts`                     | a keyed-digest dictionary of the real values scans the anonymized rows; the eight-section gate (the seven of plan 3.5 plus a check that the transform visited every row) |
| S5       | `runner.ts`                                                    | the orchestration over an abstract database, behind a guard that accepts only a temporary database name                                                                  |

## How a run goes (plan 3.1), and who does each step

1. **Dump of production, read only** (HOST: touches the production dump; not done by the runner or by an agent).
2. **Restore into a temporary database named `stage_anon_tmp_<letters, digits, underscores>`** on the stage host (HOST). The runner
   refuses any other name, so production, the stage database and a developer's database cannot be hit by a wrong argument.
3. **`runAnonymization`** (the runner; needs the S6 adapter to run against a real database): measures the source, builds the
   residual dictionary from the natural persons' values, transforms every row in the temporary database, measures again, scans
   for residual personal data, runs the working trial, runs the gate, and returns the report with `swapAllowed`.
4. **Swap** the temporary database in as the stage database (HOST), only when `swapAllowed` is true. The runner never swaps.

   **The working trial runs BEFORE the swap, on the temporary database** (owner's operating decision, 2026-11-09; it fits the
   plan's "everything happens during the copy"). The caller starts an application instance bound to the temporary database, runs
   a stub invoice, an order flow, a work sheet and a ticket against it, and hands the runner a result with NAMED checks
   (`{ passed, checks: [{ name, passed }] }`). The gate does not accept a trial that was skipped, failed, or reported no
   checks: a bare `passed: true` cannot be told from a stub, so it fails and the report says so. There is no trial after the
   swap, and so nothing to roll back after it.

   **The gate requires its checks, not only the ones it was handed.** The eight sections (rowCounts, transformCoverage, referentialIntegrity,
   residualPersonalData, formats, invariants, correlations, workingTrial) must each be present exactly once, and a missing or
   repeated one fails the gate in a `gateStructure` section that names it. The format check needs a sample of fake e-mail,
   phone, IBAN and personal tax id on every run (a source that has none of one of them is a run that did not look). A company
   tax number sample is required only while the kinds table makes company fakes: the company data is ANONYMIZED since
   2026-12-06 (see the decisions below), so a company fake exists and the sample is required; a table that keeps the company
   data makes no fake and needs none.

## What the run needs

- A pseudonymization key and a scan key, each at least 32 bytes, made for the run and kept only in the stage process. Never in the
  repository, never in a log. A new pseudonymization key gives different fakes (the stage's names change); keep it if the stage's
  fakes should stay stable between copies.
- The stage-only password hash (the hash of the password the owner hands out), made on the host with the application's own scheme:
  `cd <the repository root> && STAGE_ANON_PASSWORD=<the password> pnpm --filter @acropora/database stage:hash-password`. The
  password comes from the environment (never an argument: it would stay in the shell history), only the hash is printed, and a
  password under 10 characters is refused (every account shares it). A test in the API package makes the application's own check
  accept the hash, in both directions. Every password hash field gets it, except a
  `@unique` one (it gets a fresh token per row).
- The adapter (`prisma-adapter.ts`, S6): row streaming per model, a write-back by key, the orphan counts per foreign key, the
  business aggregates and pairings, the migration state, the health check, all as raw SQL over the Prisma client, read from the
  schema text. It measures per enum column the row count per value, per numeric column the exact sum, and per relation the
  non-null and distinct counts (columns the transform never touches); a model whose rows the transform drops is left out of the
  aggregates, since its numbers move on purpose. Its database name is what the SERVER says (`current_database()`), and the runner's
  guard refuses anything that is not a `stage_anon_tmp_...` name before a row is read.

## The command (S6)

```
cd <the repository root>
DATABASE_URL=<the temporary database> STAGE_ANON_PSEUDONYM_KEY=... STAGE_ANON_SCAN_KEY=... \
STAGE_ANON_PASSWORD_HASH=... [STAGE_ANON_TRIAL_COMMAND='["program","arg"]'] \
pnpm --filter @acropora/database stage:anonymize
```

It is run by the stage operator on the HOST, never by the API. Everything comes from the environment (no flags). The trial
command is a JSON array run without a shell after the transform and BEFORE any swap, against an application instance bound to the
temporary database. Its last stdout line must be `{"checks":[{"name":"...","passed":true}]}` and its exit code 0 (`parseTrialResult`);
without one, or with no named check, the gate fails.
The report is printed as JSON (table and column names and counts, never a value) and the exit code is 0 only when the gate passed,
so the swap step can chain on it. The command never swaps and never dumps; those stay host steps. `runStageAnonymization`
(`stage-run.ts`) is the same thing as a function: it checks the register against the schema first, hands the models that lose rows
to the adapter, and calls the runner.

The first run against a real Postgres is the CI integration spec
(`apps/api/src/stage-anonymization/stage-anonymization.integration.spec.ts`): it creates a scratch `stage_anon_tmp_ci_...`
database on the CI service, applies every real migration, seeds invented rows, runs the whole chain and drops the database.

## The working trial's guards (task stage-anonim-proba)

The trial starts an API instance on the TEMPORARY database. A real provider is never touched, and the trial measures that FIRST:

- **The instance gets an environment built from nothing** (`buildTrialEnvironment`), not a copy of the operator's shell (the
  anonymization command passes its whole environment to the trial command, so a copy would carry any live key the shell holds).
  It refuses a database whose name is not `stage_anon_tmp_...`. `NODE_ENV=staging` (the production validators would demand the
  UNAS master key and decryptable settings rows, which an anonymized database does not have), the stub modes for invoicing (a
  `TESZT-` invoice number, no call to Számlázz.hu), GLS, Foxpost and the ticket mail, four default-on schedulers switched off.
- **Two kinds of live reach exist, and the measurement treats them differently.** A client with a CREDENTIAL refuses before any
  network call, so its variable must be ABSENT (Gmail, APNs, FCM, NAV, UNAS, Medusa, GLS, Foxpost, the Brevo SMTP relays, TypeSafe,
  OTP eBIZ, the assistant gateway). A host that falls back to the LIVE address when its variable is unset (NAV, UNAS, VIES;
  the Gmail API, Google OAuth and the MNB service even when it is EMPTY) must be SET, to a closed address (loopback or `.invalid`).
  Számlázz.hu, the NAV cash-register client, OTP eBIZ, FCM, TypeSafe and the Google read-only client have the host written into
  the code: for them the missing credential (and, for invoicing, the stub mode) is the only protection, and the measurement says so.
- **One named check per integration** (`assessTrialIntegrations`): mail, push, invoicing, payment, NAV, GLS and Foxpost, Brevo,
  UNAS, Medusa, AI and the others, public lookups. A failed check carries the integration's name and the variable NAMES that are
  wrong, never a value; the gate then fails with that name. The check also reads the four stored connection settings and the device
  token table of the temporary database: a stored credential column that survived the anonymization, or a settings row that was not
  read, fails it.
- **The four flows** (`runTrialFlows`), as an owner or admin who logs in with the stage password (`POST /auth/mobile/login/password`,
  a Bearer token): a person customer with a billing address, a stub invoice (a draft, then issued: the document number must be a
  `TESZT-...` one, which also proves Számlázz.hu was not called), a POS sale with a manual line (the only order flow that is local;
  the webshop orders go through Medusa and cannot run), a work sheet (partner code, department, sheet) and a ticket (created,
  NEW, moved to TRIAGED). One named check per step; a step that needs an earlier one that failed is reported as failed ("skipped"),
  never left out. A failed step says its HTTP status and, for a 4xx, the API's own message; never the body of a 5xx, a token or the
  password.
- **The trial runs on a throwaway COPY of the temporary database** (`withTrialCopy`: `CREATE DATABASE ... TEMPLATE ...`, named
  `<temporary name>_trial`, dropped afterwards whatever happens), because the trial writes rows (a customer, a TESZT invoice, a
  sale, a work sheet, a ticket) and the temporary database IS the swap candidate: the stage never receives them. The anonymization
  command closes its own connections to the temporary database first (Postgres refuses to copy a database somebody is connected
  to), and the trial command gets a SMALL environment: the copy as `DATABASE_URL`, `STAGE_TRIAL_PASSWORD`, `REDIS_URL`,
  `STAGE_TRIAL_API_MAIN`, `PATH` and `HOME`, not the operator's shell with its keys.
- **What the trial needs on the host:** the API built (`pnpm --filter @acropora/api build`, the trial starts
  `apps/api/dist/main.js`), a Redis the health check can ping, a user with the right to create a database, and an active owner or
  admin in the data (an anonymized account keeps its password hash, so the stage password logs in). The measurement of the
  integrations decides whether the instance starts at all.
- **A trial under a running application is not tested here:** the unit tests start a real child process as a stand-in for the API
  (the start, the health wait, the stop, the environment it gets), and a CI integration spec
  (`apps/api/src/stage-anonymization/stage-trial.integration.spec.ts`) runs the measurement and the four flows against the REAL
  application on a scratch Postgres database, through the real copy.
- **The measurement is checked against the code:** a test fails if a rule names a variable the code never reads (a typo would
  protect nothing).

## Running it on the stage test machine (task b7b-teszt-anonimizalas, owner's approval 2026-12-06 20:36 UTC)

The owner approved anonymizing the real customer data that sits in the TEST (stage) OS database. Everything below is a HOST step
(root or the Docker user on the stage machine `acropora-ai-stage-01`); the order is the owner's: backup, re-measure what could
refill the real data, run on a copy (the counts), swap, post-check. **Not run on the host yet.** The names that only the host knows
are measured from the Coolify API (read only, 2026-12-06 22:10, acrobot) or read by one `docker ps` line in step 0: the Postgres
container is named by its Coolify uuid, the API container is `<uuid>-<timestamp>` and only the host can say the exact name.

**Step 0, once: the names.** Measured: the stage OS Postgres is the container `dbpcyjbsbl2gfwtpn1ppw4vc` (Coolify resource
`acropora-staging-postgres`, user `acropora`, database `acropora_staging`); the stage API is the Coolify application
`acropora-stage-api` (uuid `vrjxxwffsxytstq8oepgbhii`). The one name only the host knows is the API container; the other two
lines are read-only checks:

```
docker ps --format '{{.Names}}' | grep vrjxxwffsxytstq8oepgbhii      # the stage API container: exactly one line expected
docker exec dbpcyjbsbl2gfwtpn1ppw4vc psql -U acropora -d acropora_staging -Atc 'select current_database()'      # must print acropora_staging
ls -la /var/backups /root 2>/dev/null | grep -i 'stage\|staging\|\.dump\|\.sql'      # hand-made dumps of the old data: each one is real data too
```

```
export PG=dbpcyjbsbl2gfwtpn1ppw4vc API=<the line the first command printed> PGUSER=acropora STAGEDB=acropora_staging D=$(date +%Y%m%d)
umask 077 && mkdir -p /var/backups/stage-anon && cd /var/backups/stage-anon      # root-only: the files below hold REAL data
```

**Step 1, backup of the stage database BEFORE anything else** (the rollback, and the "before" side of the post-check):

```
cd /var/backups/stage-anon && docker exec $PG pg_dump -U $PGUSER -d $STAGEDB -Fc > stage-pre-anon-$D.dump && docker exec -i $PG pg_restore --list < stage-pre-anon-$D.dump | grep -c '^'
```

The count must be more than 0 (a dump that does not list is not a backup). This file is a COPY OF THE REAL DATA: mode 0600, in a 0700
directory, never copied off the machine; it is deleted when the owner says the stage is good (default: seven days).

**Step 2, re-measure that nothing refills the real data** (the owner's order; B33 measured on 2026-12-06 that the scheduled UNAS
sync does not run and the stock-outbox worker is off). Re-check from the stage API container, names only, never values:

```
docker exec $API sh -c 'env | grep -E "^(UNAS_[A-Z_]*(SYNC|WORKER)[A-Z_]*_ENABLED|GMAIL_TICKET_INTAKE_ENABLED|TICKET_MAIL_REDIRECT_TO|PUSH_REDIRECT_TO_USER_IDS)="'
docker exec $API sh -c 'env | sed "s/=.*//" | grep -Ei "UNAS|MAIL|IMAP|GMAIL|SZAMLAZZ|NAV_|FOXPOST|GLS|OUTBOX|WORKER|CRON|SYNC" | sort'
```

The first line prints the switches as `key=value` (no secret among them). An empty value in the Coolify API is NOT proof of "off" (its
token shows every value empty), so only this command on the host can say; a sync or worker flag must be `false` or absent. The second
lists every integration key by name: each must be off or without a credential on the stage. Vectors that are not in the API: Coolify's
**scheduled backups of the stage Postgres** (measured 2026-12-06 22:10: none, `GET /databases/<uuid>/backups` returns `[]`),
hand-made dump files on the host (the `ls` in step 0: each one holds the pre-run data), and a manual UNAS or mailbox import by a
person. Writing down the answer for each, with the date, is the gate for step 3: a refilled stage makes the rest pointless.

**Step 3, restore the copy into a temporary database** (the runner refuses any other name):

```
cd /var/backups/stage-anon && docker exec $PG createdb -U $PGUSER stage_anon_tmp_$D && docker exec -i $PG pg_restore -U $PGUSER -d stage_anon_tmp_$D --no-owner < stage-pre-anon-$D.dump
```

**Step 4, the run on the copy: this IS the dry run, with the counts.** It changes only the temporary database; nothing is swapped.
It runs INSIDE the stage API container: the image carries the compiled command (`node_modules/@acropora/database/dist/stage-anonymization/cli/`),
the built API (`/app/dist/main.js`, which the working trial starts on the copy), the stage's own Redis URL and the network of the
Postgres, so no checkout, no pnpm and no tsx are needed on the host. The image must be built from a main that already carries the
compiled command (the first command checks that).

```
docker exec $API ls /app/node_modules/@acropora/database/dist/stage-anonymization/cli/
```

It must list `anonymize.js`, `hash-password.js`, `restore.js` and `trial.js`. Then the stage-only password (the one the owner hands out; typed,
never an argument), the hash made by the application's own scheme, and a 0600 file for this run's variables (the keys are for this
run only; the file is shredded after it):

```
umask 077 && cd /var/backups/stage-anon && read -rs -p 'stage password (at least 10 characters): ' PW; echo
HASH=$(docker exec -u nestjs -w /app -e STAGE_ANON_PASSWORD="$PW" $API node node_modules/@acropora/database/dist/stage-anonymization/cli/hash-password.js)
printf '%s\n' "STAGE_ANON_PSEUDONYM_KEY=$(openssl rand -hex 32)" "STAGE_ANON_SCAN_KEY=$(openssl rand -hex 32)" "STAGE_ANON_PASSWORD_HASH=$HASH" "STAGE_TRIAL_PASSWORD=$PW" "STAGE_ANON_DATABASE_NAME=stage_anon_tmp_$D" 'STAGE_TRIAL_REDIS_DB=15' 'STAGE_TRIAL_API_MAIN=/app/dist/main.js' > run-$D.env; unset PW
cd /var/backups/stage-anon && docker exec -u nestjs -w /app --env-file run-$D.env $API node node_modules/@acropora/database/dist/stage-anonymization/cli/anonymize.js > report-$D.json; echo "gate exit code: $?"; shred -u run-$D.env
```

`STAGE_ANON_DATABASE_NAME` swaps the database name of the container's own `DATABASE_URL` for the temporary one (the runner still refuses
any name that is not `stage_anon_tmp_...`), and `STAGE_TRIAL_REDIS_DB=15` puts the trial's Redis health check on a logical database of the
stage Redis that nothing else uses. The working trial starts a second API process inside the container on a free port, for a few
minutes, and needs room for a throwaway copy of the temporary database: check the free disk first (`df -h /var/lib/docker`; the copy
is the size of the database).

**Measure the memory BEFORE the run, one line:** `docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' $API`. The working trial is
a second Nest process inside the same container, and an out-of-memory kill at the container's limit takes the stage API down with it.
If the usage is close to the limit, run the SAME command in a separate, temporary container from the same image instead (the
database copy, the trial and the report are the same; only the process is not inside the stage container). The image's entrypoint runs
the migrations, so it MUST be replaced by `node`:

```
(umask 077; cd /var/backups/stage-anon && { docker exec $API sh -c 'echo "DATABASE_URL=$DATABASE_URL"; echo "REDIS_URL=$REDIS_URL"'; cat run-$D.env; } > run2-$D.env)
docker run --rm --user nestjs --workdir /app --network "$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' $API | cut -d' ' -f1)" --env-file run2-$D.env --entrypoint node "$(docker inspect -f '{{.Config.Image}}' $API)" node_modules/@acropora/database/dist/stage-anonymization/cli/anonymize.js > report-$D.json; echo "gate exit code: $?"; shred -u run2-$D.env run-$D.env
```

(Make `run-$D.env` first, as above; the exec line of the stage container is replaced by this one, not run after it.)

Read the report before anything else: the exit code must be 0 (the gate passed), every section passed, `rowCounts` equal. The report
holds counts and column names only. A non-zero exit code: stop here, drop the temporary database, tell the developer; nothing was touched.

**Step 5, the swap, only after step 4 passed** (a short stage downtime):

```
docker stop $API && docker exec $PG psql -U $PGUSER -d postgres -v ON_ERROR_STOP=1 -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$STAGEDB','stage_anon_tmp_$D') AND pid <> pg_backend_pid()" -c "ALTER DATABASE \"$STAGEDB\" RENAME TO stage_pre_anon_$D" -c "ALTER DATABASE stage_anon_tmp_$D RENAME TO \"$STAGEDB\"" && docker start $API
```

Stop any other container that uses the stage database (a worker) the same way first, and start it after. Wait for the API's
`/api/health`; then the working trial's checks have already passed on a copy (step 4), so nothing is rolled back after this point.

**Step 6, the post-check: the real values are gone, and the counts are equal.** Independent of the runner's own scan, it asks the
old and the new database the same question: for every customer, order and address, is any personal value still the one it was? The
query is `packages/database/sql/stage-anonymize-postcheck-values.sql` (hashes only; tested on a local Postgres with a planted leak).

```
cd <the repository root> && docker exec -i $PG psql -U $PGUSER -d stage_pre_anon_$D -At -F, < packages/database/sql/stage-anonymize-postcheck-values.sql > /var/backups/stage-anon/pre-hashes-$D.csv
{ printf '%s\n' 'CREATE TEMP TABLE pre(tbl text, col text, id text, h text);' 'COPY pre FROM STDIN WITH (FORMAT csv);'; cat /var/backups/stage-anon/pre-hashes-$D.csv; printf '%s\n' '\.' 'CREATE TEMP TABLE cur AS'; cat packages/database/sql/stage-anonymize-postcheck-values.sql; printf '%s\n' 'SELECT pre.tbl, pre.col, count(*) AS compared, count(*) FILTER (WHERE pre.h = cur.h) AS unchanged FROM pre JOIN cur USING (tbl, col, id) GROUP BY 1, 2 ORDER BY 1, 2;'; } | docker exec -i $PG psql -U $PGUSER -d $STAGEDB -v ON_ERROR_STOP=1 -At -F' '
```

Pass: every line has `unchanged` 0 and `compared` above 0, and `rowCounts` in the report was equal. A line with `unchanged` above 0 is a
leak: restore the old database (`stage_pre_anon_$D`) by the reverse rename and report. The hash file is as sensitive as the real data.
**Do not drop anything yet:** step 7 reads the pre-run database.

**Step 7, put back what the stage needs.** The run removed every credential and faked every e-mail address, the team's too: the test
shop and the AI service are refused by the OS, the stored Medusa key is empty, and nobody can sign in with the address they know. The
command `restore.js` copies exactly these back from the pre-run database. It runs in the stage API container (which holds the stage
database address and the token ids), writes in one transaction, and prints counts, token slugs and variable names, never a value.
If someone made a new token with the slug of a removed one since the swap, the whole restore rolls back and only the database's
error code is printed: revoke and remove the new one, or leave the old one out. The dry run first:

```
docker exec -u nestjs -w /app -e STAGE_RESTORE_FROM_DATABASE=stage_pre_anon_$D $API node node_modules/@acropora/database/dist/stage-anonymization/cli/restore.js
```

Then the same line with the write switch:

```
docker exec -u nestjs -w /app -e STAGE_RESTORE_FROM_DATABASE=stage_pre_anon_$D -e STAGE_RESTORE_APPLY=true $API node node_modules/@acropora/database/dist/stage-anonymization/cli/restore.js
```

Pass: exit code 0, `"complete": true`, `connections.medusa` is 1 (`complete` speaks of the tokens only), and `missingInSource` and
`notAnId` empty (a variable named there did not work before the run
either). `-e STAGE_RESTORE_UNAS=true` also puts the stored UNAS key back; leave it off unless the stage must read the live shop again,
because with that key the next import brings the real customers back.

What the command puts back, and how each is checked (the raw values stay where they are: the token row comes back with its own id and
hash, so nothing changes on the other side):

| Stage API variable                     | Who holds the raw token                   | Check on the test system                                |
| -------------------------------------- | ----------------------------------------- | ------------------------------------------------------- |
| `ACROPORA_WEBSHOP_MAIL_TOKEN_ID`       | test shop, `ACROPORA_OS_MAIL_TOKEN`       | a password reset on the test shop sends its letter      |
| `ACROPORA_WEBSHOP_TAX_TOKEN_ID`        | test shop, `ACROPORA_OS_TAX_TOKEN`        | a company tax number at checkout fills in the name      |
| `ACROPORA_WEBSHOP_WALLET_TOKEN_ID`     | test shop, `ACROPORA_OS_WALLET_TOKEN`     | the account page shows the loyalty card link            |
| `ACROPORA_WEBSHOP_UNAS_LOGIN_TOKEN_ID` | test shop, `ACROPORA_OS_UNAS_LOGIN_TOKEN` | in the restore report (needs the UNAS key to be used)   |
| `ACROPORA_AI_USER_CONTEXT_TOKEN_ID`    | Acropora AI                               | the chat answers a signed-in customer                   |
| `ACROPORA_AI_PRODUCT_SEARCH_TOKEN_ID`  | Acropora AI                               | the chat recommends a product                           |
| `ACROPORA_AI_CHAT_SETTINGS_TOKEN_ID`   | Acropora AI                               | the chat opens with its offer                           |
| `ACROPORA_AI_CONTACT_TOKEN_ID`         | Acropora AI                               | a contact request left in the chat shows up in the OS   |
| `ACROPORA_CONTENT_AGENT_TOKEN_IDS`     | the content agent                         | its next call succeeds                                  |
| `ACROPORA_CONTENT_MIRROR_TOKEN_IDS`    | the content mirror job                    | its next run succeeds                                   |
| `SUTYERAK_HANDOFF_TOKEN_ID`            | the Sutyerák handoff                      | the next handoff arrives                                |
| (the `MedusaConnectionSetting` row)    | the OS itself                             | Settings, Medusa connection: the connection test passes |

A variable that is empty on the stage has nothing to restore.

The command also gives the `@acropora.hu` accounts their address and names back (ReefClub accounts too). Their password stays the
stage password of step 4; the `flotta-smoke-` accounts also get their own password back, so the smoke scripts keep working. An account
on any other domain stays anonymized.

**Not put back on purpose**, and how to get each again if the stage needs it:

- **A service token no variable names** (`leftRemoved` in the report, by slug), for example one used only for task ingest: make a new
  one with `service-token create` and give it to its holder.
- Sessions and device tokens: sign in again; the app registers its device at the next sign-in.
- The stored NAV, Számlázz.hu and AquaWiz credentials: enter them again in Settings (a test key, not the live one).
- GameStudio keys, media share links, Apple Wallet registrations, quote acceptance links, ReefClub sessions and codes: issue new ones.

**Step 8, the test Medusa: count first, then decide.** The run changes the OS database only. The test shop has its own database, and
the customer import is not to be run there with real addresses (decided 2026-12-15), so it may hold test accounts only; this is
**not measured yet**. `MAPI` is the test Medusa backend's container (`docker ps --format '{{.Names}} {{.Image}}'`); the address of its
database is read from it and passed on without being printed. The block counts only, one line per place an e-mail address is stored:
place, rows, rows whose address is not a test domain.

```
MAPI=<the test Medusa backend container>
MPG=$(docker exec $MAPI printenv DATABASE_URL | sed -E 's#.*@([^:/?]+).*#\1#')
docker exec -i $MPG psql "$(docker exec $MAPI printenv DATABASE_URL)" -At -F' ' <<'SQL'
SELECT 'customer', count(*), count(*) FILTER (WHERE NOT email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM customer;
SELECT 'order', count(*), count(*) FILTER (WHERE NOT email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM "order";
SELECT 'cart', count(*), count(*) FILTER (WHERE NOT email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM cart;
SELECT 'provider_identity.entity_id', count(*), count(*) FILTER (WHERE NOT entity_id ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM provider_identity WHERE provider = 'emailpass';
SELECT 'provider_identity.user_metadata', count(*), count(*) FILTER (WHERE NOT user_metadata ->> 'email' ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM provider_identity WHERE user_metadata ->> 'email' IS NOT NULL;
SELECT 'user', count(*), count(*) FILTER (WHERE NOT email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM "user";
SELECT 'invite', count(*), count(*) FILTER (WHERE NOT email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM invite;
SELECT 'newsletter_subscriber', count(*), count(*) FILTER (WHERE NOT email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM newsletter_subscriber;
SELECT 'stock_alert_subscription', count(*), count(*) FILTER (WHERE NOT email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM stock_alert_subscription;
SELECT 'gift_card', count(*), count(*) FILTER (WHERE NOT recipient_email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM gift_card;
SELECT 'gift_card_purchase.buyer_email', count(*), count(*) FILTER (WHERE NOT buyer_email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM gift_card_purchase;
SELECT 'gift_card_purchase.recipient_email', count(*), count(*) FILTER (WHERE NOT recipient_email ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM gift_card_purchase;
SELECT 'webshop_mail_outbox', count(*), count(*) FILTER (WHERE NOT "to" ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM webshop_mail_outbox;
SELECT 'test_mail', count(*), count(*) FILTER (WHERE NOT "to" ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM test_mail;
SELECT 'notification', count(*), count(*) FILTER (WHERE NOT "to" ~* '@(acropora[.]hu|([a-z0-9-]+[.])*invalid|example[.](com|org|net))$') FROM notification WHERE "to" LIKE '%@%';
SQL
```

There must be 15 result lines. An `ERROR` in place of a line is not a zero (the table is missing or renamed): tell the developer.

**0 in the last column of every line means: no outside address in these e-mail columns, nothing more.** It says nothing about names,
phone numbers and postal addresses (`order_address`, `cart_address`, `customer_address`, `order_withdrawal.customer_name`,
`order_problem_report.phone`, `gift_card_purchase.from_name`, the facts and the text of the stored letters). Above 0: the developer
looks at where those came from before anything is changed (a team member's private address used for a test order counts here too);
if they are real customers, the proposal is a separate step that renames the addresses, sign-in rows included, the same way the OS
fakes them. That step is not written: it is only needed if this count says so.

**Step 9, sign in for real, then drop the pre-run copy.** Each team member who was restored signs in on the test OS with their own
address and the stage password, and checks: their own name shows, and the menu is the one their role has (an owner or admin sees the
Users page and it lists the team's real `@acropora.hu` addresses; other roles do not see it). The fleet signs in with the smoke admin
account and checks `GET /api/auth/me` for the `ADMIN` role. **Only after this passes**, drop the pre-run copy of the DATABASE (not the
dump) and the hash file:

```
docker exec $PG dropdb -U $PGUSER stage_pre_anon_$D && rm /var/backups/stage-anon/pre-hashes-$D.csv
```

## Decisions and limits, said plainly

- **The visited-row count has one blind spot** (barracuda, #2328): `transformCoverage` compares the number of rows the transform
  visited with the source count, so a row that is skipped AND a row that is read twice in the same model cancel out and the number
  matches. Keyset paging (the adapter reads `WHERE (key) > (last key) ORDER BY key`, so a delete or an update between pages moves
  nothing) rules out both; a different reader must do the same.

- **Decided 2026-12-06 (task b7b-teszt-anonimizalas): company names and tax numbers are anonymized too.** The owner approved
  anonymizing the real customer data on the test machine (20:36 UTC, "b mehet") and left the two open points to the developer, in
  the cautious direction. `COMPANY_DATA_ACTION` in the register is `pseudonymize`: a company gets a fake `<family> <given> Kft.`
  name and a format-valid fake company tax number, the same real value always gets the same fake, and the JSON scrubber and the
  residual dictionary follow the register (a company's real name and tax numbers are hunted for after the run, like a person's).
  A sole trader and a private person were always pseudonymized. The register fields this reaches: 16 name fields and 16 tax
  number fields (customers, suppliers, orders, invoices, NAV and incoming documents, bank counterparties, contracts).
  **Limit, to watch in the working trial:** a supplier's or partner's fake no longer says who it is, so a flow that matches a
  document to a supplier by a REAL tax number typed by hand, or that compares a stored tax number with our OWN company's one,
  stops matching on the stage. Matches between stored values stay consistent (the fake is deterministic per value).
  Another limit: the JSON scrubber fakes a company's name with a person-like name (no `Kft.`), unlike a column, so the same
  company can read differently in a column and in a JSON payload.
- **Decided 2026-12-06: typo duplicates stay as they are, and this is the privacy-safe side.** The fakes are deterministic per
  exact value (folded for case and spacing), so two spellings of one customer stay two fakes. That never keeps a real value; it
  only means a duplicate pair a person would merge by eye stays a pair on the stage. A character-wise scheme would cost a
  weaker guarantee (a fake derived from similar text can resemble the real one), so it is not built.
- **A name written alone** (a bare surname) is not found or replaced: only full names (two words or more) are in the dictionary.
- **A phone number written without a prefix** is not replaced by the text scrubber (nothing says it is a phone); the residual scan
  finds it by its national digits and fails the gate.
- **Unique columns:** 18 fields with a `@unique` are changed by the register (see the S3 pull request). A pseudonymized one stays
  unique as long as distinct real values get distinct fakes; the runner records every new value and FAILS the run on a repeat.
- **The tax-number checks:** the company tax core's check digit was measured on four public numbers; the personal tax id's check
  digit is from secondary articles and was not confirmed against the law (1996. evi XX. torveny, annex 1).
- **Dates, numbers and enums** are outside the register's scope by type (its header says so); a future birth date or coordinate
  column needs the scope widened, not just a row.
