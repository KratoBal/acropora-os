# Coolify Configuration Reference

Field-by-field Coolify setup for Acropora OS's two applications (`web`,
`api`) plus the Postgres/Redis resources they depend on. For the reasoning
and the end-to-end process this plugs into, see
[`docs/DEPLOYMENT.md`](./DEPLOYMENT.md).

> **From 2026-11-17 the images are built on GitHub and only pulled by Coolify** (an application of the "Docker Image" type): see
> [`docs/GHCR-IMAGES.md`](./GHCR-IMAGES.md). The build-pack settings below describe the build that image replaces; they stay as the rollback
> reference, together with `exchange/ghcr/coolify-beallitas-elotte-2026-11-17.json`.

This assumes Coolify's GitHub App integration, connected to
`KratoBal/acropora-os`, and Coolify's own Docker Engine on a Hetzner Cloud
server.

---

## Applications

Create **two separate Coolify applications** from the same GitHub
repository — do not try to deploy both from one application definition,
since they have different Dockerfiles, ports, and health checks.

### `acropora-api`

| Setting                 | Value                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source                  | `KratoBal/acropora-os`, branch `main` (or your chosen deploy branch)                                                                                                                                                                                                                                                                                                                                    |
| Build pack              | Dockerfile                                                                                                                                                                                                                                                                                                                                                                                              |
| **Build context**       | Repository root (`/`) — required, not `apps/api/`. The Dockerfile does `turbo prune` against the whole monorepo and needs the full workspace as its build context.                                                                                                                                                                                                                                      |
| **Dockerfile path**     | `apps/api/Dockerfile`                                                                                                                                                                                                                                                                                                                                                                                   |
| Dockerfile build target | _(default — last stage, `runner`)_. Do not set this to `builder`; that's the separate migration image, see "Pre-deployment command" below.                                                                                                                                                                                                                                                              |
| **Port**                | Container port `3001`. Map to whatever public/internal port your setup needs; if `api` isn't meant to be publicly reachable, don't attach a domain — only `web`'s rewrite and any direct integration/webhook callers need it.                                                                                                                                                                           |
| **Health check**        | HTTP `GET /health` on port `3001`. A Dockerfile `HEALTHCHECK` already exists; also configure Coolify's own health check to the same path so Coolify's rolling-deploy gate uses it too. Expect `200` when Postgres and Redis are both reachable, `503` otherwise — treat 503 as unhealthy, not as "starting up" (the response body distinguishes real outages from startup timing if you need to debug). |

### `acropora-web`

| Setting                 | Value                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source                  | Same repository, same branch                                                                                                                                                                                                                                                                                                                                                                                 |
| Build pack              | Dockerfile                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Build context**       | Repository root (`/`)                                                                                                                                                                                                                                                                                                                                                                                        |
| **Dockerfile path**     | `apps/web/Dockerfile`                                                                                                                                                                                                                                                                                                                                                                                        |
| Dockerfile build target | _(default — last stage, `runner`)_                                                                                                                                                                                                                                                                                                                                                                           |
| **Port**                | Container port `3000`                                                                                                                                                                                                                                                                                                                                                                                        |
| **Health check**        | HTTP `GET /` on port `3000`. This is liveness only (does the Next.js server respond at all), not a real dependency check — `api`'s `/health` is where actual Postgres/Redis status lives. A future improvement worth scheduling: a dedicated `/api/health` route in the web app that also checks `API_URL` reachability (a small code addition, not something to add unreviewed as part of this infra work). |

---

## Environment variables

Set these as Coolify environment variables on each application (not as a
committed file). Full documentation of every variable, with
Required/Optional/Secret/Reserved categorization, is in
[`.env.production.example`](../.env.production.example) — this section
only covers where each group of variables goes.

- **`acropora-api`** gets essentially everything in
  `.env.production.example`: `NODE_ENV`, `DATABASE_URL`, `REDIS_URL`,
  `PORT`, `WEB_URL`, all `UNAS_*`, all `NAV_*`, `VIES_API_URL`,
  `MNB_API_URL`.
- **`acropora-web`** only needs `NODE_ENV=production` and `API_URL`
  (pointed at `acropora-api`'s internal Docker network address, e.g.
  `http://acropora-api:3001` — not the public domain, and not through
  TLS internally).
- Mark every credential (`UNAS_API_KEY`, `UNAS_CREDENTIAL_MASTER_KEY_V*`,
  `NAV_CREDENTIAL_MASTER_KEY_V*`, `AQUAWIZ_CREDENTIAL_MASTER_KEY_V*`, all `NAV_TECHNICAL_USER_*`,
  `NAV_SOFTWARE_DEV_TAX_NUMBER`) as a Coolify **secret**, not a plain
  environment variable, so it's masked in the UI and build logs.
- If `web` ever gains `NEXT_PUBLIC_*` variables, they must be passed as
  Docker **build arguments**, not runtime environment variables — Next.js
  inlines them into the client bundle at build time. `apps/web/Dockerfile`
  has a comment marking where that plumbing would go; none exist yet, so
  there's nothing to configure today.

### `RELEASE_COMMIT_SHA` — how the running image reports its own commit

`GET /health` returns a `commit` field so a deploy can be identified without
guessing. It is empty unless this one variable is set:

| Variable             | Value              | Kind                      |
| -------------------- | ------------------ | ------------------------- |
| `RELEASE_COMMIT_SHA` | `${SOURCE_COMMIT}` | runtime, **not** a secret |

`SOURCE_COMMIT` is substituted by Coolify at deploy time with the full
40-character commit the deploy was built from. **No Docker build argument is
needed.** `apps/api/Dockerfile` also accepts `RELEASE_COMMIT_SHA` as a build
arg and bakes it in as a default `ENV`, but a runtime variable overrides that,
so the runtime route is the simpler one and the only one configured here.

Measured on the staging stack on 2026-08-29, because none of this is obvious
from the outside:

- **Both `${SOURCE_COMMIT}` and `$SOURCE_COMMIT` work** — the substitution is
  shell-shaped, not template-shaped.
- **An unknown name resolves to EMPTY, not to the literal text.** A typo here
  therefore leaves no visible trace in the container's environment: nothing
  says `${SOMETHING}`, there is simply no value. Do not expect a mistake to
  announce itself.
- The empty case is nevertheless the **safe** direction:
  `currentReleaseCommitSha()` treats an empty value exactly like an unset one
  and returns `null`, so `/health` reports "not configured" rather than
  validating a release against a wrong hash.

**Never type a commit here by hand.** A stale 40-character hash is worse than
no value at all: `null` means "cannot be verified", while a wrong hash means
"verified" — against the wrong release. Only a value the platform substitutes
per deploy is acceptable.

**Scope:** this is configured on **staging**, and since **2026-09-09 on
production as well**. Measured that day on both stacks: `/health` returns a
40-character `runtimeCommit`, equal to the commit the deploy was made from.

Until then this section recorded the opposite, and the record was wrong in the
reassuring direction: it said production answered `"commit": null`, so a reader
would have gone looking for a hole that was already closed. The variable was
added on the production application at some point between 2026-08-31 and
2026-09-09; the repository cannot say when, because nothing here observes it.

**What stays null is `imageCommit`, and that is the design, not a gap.** The
build argument is deliberately not passed here -- the runtime route above is the
only one configured -- so `RELEASE_IMAGE_COMMIT_SHA` never enters a
Coolify-built image and `commitSourceState` reports `image-missing` on every
environment. `apps/api/Dockerfile` and CI both handle the build arg correctly
(checkpoint 8 proves it is baked into the CI image), but Coolify builds its own
image and is not given the argument.

The consequence is worth stating, because the field looks like a check and
currently cannot be one: `commitSourceState` can never return `match` or
`mismatch` as configured, so the disagreement it exists to catch -- a running
process reporting a different commit than the image it came from -- is not
observable today. Passing the build argument in Coolify would make it work, at
the cost of both values deriving from the same `${SOURCE_COMMIT}`, which makes
`match` close to tautological. It would still catch a runtime variable that was
overridden later, or an image reused across deploys.

**And the test for it is NOT that the field stops being null.** A non-null value
only proves that _something_ was set. The measure is that the returned hash
**equals the commit the running image was built from** -- otherwise a release can
be "verified" against the wrong code. From inside the repository that equality
cannot be checked for production at all; it needs the deploy's own commit, which
lives in Coolify.

---

## Health checks

Both Dockerfiles already define a `HEALTHCHECK` instruction
(`docker inspect` will show container-level health independent of
Coolify). Configure Coolify's application-level health check to match, so
Coolify's own rolling-deploy gate — not just Docker's — waits for a real
green signal before cutting traffic over:

- `acropora-api`: `GET http://localhost:3001/health`, expect `200`.
- `acropora-web`: `GET http://localhost:3000/`, expect `200`.

---

## Deployment order

1. **Postgres and Redis resources** must exist and be healthy before the
   first `api` deploy. Provision these as Coolify-managed resources (see
   "Persistent volumes" below) or point at externally-managed instances.
2. **`prisma migrate deploy` now runs automatically**, as part of the
   `api` container's own startup (its entrypoint), before the new
   container starts receiving traffic, every time, not just on first
   boot — no Coolify configuration required for this to happen. The
   optional pre-deployment command below is an extra, earlier gate if you
   want one, not a prerequisite.
3. **Deploy `acropora-api`**, confirm `GET /health` is green.
4. **Deploy `acropora-web`** only after `api` is healthy and reachable at
   the `API_URL` you configured.
5. For routine subsequent deploys, both applications can redeploy
   independently — `web` has no dependency ordering requirement on `api`
   beyond "api should already exist," since `web`'s rewrite just proxies
   requests at request time.

### Pre-deployment command (api only, optional)

`acropora-api`'s container now runs `prisma migrate deploy` itself, via
its own entrypoint, before starting the API — see `docs/DEPLOYMENT.md`
Section 5. **No Coolify configuration is required for that.** This
section is only for teams who additionally want migrations to run _before_
the new image even starts building/booting, as an earlier gate.

If you want that extra gate, configure `acropora-api`'s **pre-deployment
command** (Coolify's hook that runs before the new container takes
traffic) to run migrations against the _build_-stage image:

```bash
docker build -f apps/api/Dockerfile --target builder -t acropora-api:migrate .
docker run --rm --env-file .env.production \
  acropora-api:migrate \
  pnpm --filter @acropora/database exec prisma migrate deploy
```

If Coolify's pre-deployment command runs inside the already-built image
for that deploy rather than needing its own separate `docker build`,
adjust accordingly. Either way, do not treat this command as your only
protection against a missing migration — the entrypoint is what actually
guarantees it, since this command being missing, misconfigured, or not
actually blocking a failed deploy is the suspected root cause of the
2026-07-27 `P2022` incident this change fixes.

### Verifying the runtime image directly

Two read-only, non-mutating checks worth running against any freshly
built `acropora-api` image before trusting it, in addition to whatever
Coolify's own health check reports:

`--entrypoint node` is required on both, see the note below the block.

```bash
# No database needed - confirms schema.prisma, migrations/, and the
# Prisma CLI all resolve correctly inside this exact image.
docker run --rm --entrypoint node acropora-api \
  docker-entrypoint-migrate.cjs --check

# Needs a reachable DATABASE_URL (staging is fine) - read-only, never
# mutates the database.
docker run --rm --entrypoint node --env DATABASE_URL=<staging_url> acropora-api \
  docker-entrypoint-migrate.cjs --status
```

> **Why `--entrypoint node`.** The runner image's entrypoint is
> `docker-entrypoint.sh`, which **discards whatever command the container is
> given**: it applies migrations and then runs `exec node dist/main.js`, never
> referencing `"$@"`. Without the override these commands do not fail — they
> migrate and start the API, while the check you asked for never runs. The
> pre-deployment command further up needs no override because it uses the
> `acropora-api:migrate` **builder** image, which declares no entrypoint. Do not
> carry that form over to the runner image.
>
> Worth stating plainly, because the previous wording actively misled: these two
> are introduced as "read-only, non-mutating", and the second says "never mutates
> the database". Without `--entrypoint node` that is inverted — the entrypoint
> runs `prisma migrate deploy` against whatever `DATABASE_URL` was handed in. The
> commands did not merely fail to check anything; they did the opposite of what
> their own label promised.

---

## Persistent volumes

| Volume                                  | Attached to       | Notes                                                                                                                                                                           |
| --------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Postgres data directory                 | Postgres resource | Use Coolify's managed Postgres resource type for this rather than a hand-rolled volume where practical — it comes with built-in scheduled backups and simpler upgrade handling. |
| Redis data directory (`appendonly yes`) | Redis resource    | Low priority today (cache/health-check only — see `docs/DEPLOYMENT.md` Section 6); becomes important if Redis is later used for session storage.                                |

**`web` needs no persistent volume**, and `api` needs none **as long as the
document store is switched off** — which is where it stands today. `web` serves
only its build output; `api` holds no local state outside the database and
(currently) in-memory session storage, which is itself a documented limitation,
not something a volume would fix (see the architecture review, Section 2A/2B).

> **This paragraph said "neither needs a volume" without a condition until the
> document store landed, and the condition is the whole point.** `api` reads
> `DOCUMENT_STORE_ROOT`: unset, it keeps every document's bytes in the database
> exactly as before, and no volume is involved. Set, it writes files to that
> path — and without a persistent volume behind it, those files live on the
> container's own layer and are gone at the next redeploy.
>
> **Nothing warns about this at write time, and that is deliberate on the other
> side:** the store treats a directory as configured only when a marker file is
> present inside it, and the application NEVER creates that marker. A missing
> marker answers `not-configured`, so an unmounted path cannot quietly pass for
> a mounted one. The marker is placed by deployment, inside the volume — which
> is exactly why it must not be created by anything else.
>
> **What this means for the checklist:** turning the document store on is one
> variable plus one volume plus one marker file, and skipping either of the last
> two is silent data loss rather than an error.

**The video upload's temp folder is a volume too (2026-12-10).** `api` writes the chunks of an upload in progress to `MEDIATAR_VIDEO_TEMP_DIR`
(`/data/mediatar-video-tmp`, the folder the image creates with the application's owner). Without a named volume mounted THERE, the chunks live on the
container's own layer and **every redeploy deletes them**: the upload's row stays `UPLOADING` while its folder is empty, and the person must send the file
again. Nothing fails at the write: the image has the folder, so the start's write check passes with no volume. Measured on 2026-12-10: the stage had NO
such volume (only the document store's), and a stage deploy took an upload from 19 chunks to 0; the volume was then added on the stage, and a redeploy STILL
took a test upload from 19 chunks to 0 (twice), so a volume listed in Coolify is not proof that the folder the API writes to is on it. Production has the
volume listed (`/data/mediatar-video-tmp`, next to `/data/document-store` and the wallet file store); that it is the folder the running API uses was not
measured. **The API now checks at its start whether the folder is on a mounted volume** (`/proc/self/mountinfo`) and logs an **error** naming the ACTUAL
folder when it is not: the upload stays on, and the log says why a redeploy would cost the half uploads. Look for `is NOT on a mounted volume` in the API's
start log after any change of the storage settings. The value of `MEDIATAR_VIDEO_TEMP_DIR` is not in the image (the Dockerfile only creates the folder) and
the Coolify variable list shows it empty on both machines, so where the running process gets it is the first thing to find out. **One request answers it, with no login and no access to this panel:** `GET /health` carries `videoUploadTemp` (`enabled`, `dir`: the folder the variable names, `storage`: `mounted` / `layer` / `unknown`, and `writableAtStart`: what the start's write probe found, `true` / `false` / `null`; `enabled` is ONLY the switch, so a volume the process can read but not write still shows `enabled: true` and `writableAtStart: false`). `layer` means a redeploy deletes the half uploads; `dir: null` means the variable is unset or not an absolute path (the code has NO default folder: the upload is then off).

| Volume                   | Attached to | Mount path                 | Notes                                                                                                                                                            |
| ------------------------ | ----------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Video upload temp folder | `api`       | `/data/mediatar-video-tmp` | Only when `MEDIATAR_VIDEO_UPLOAD_ENABLED=true`. One shared volume if the API ever runs in more than one instance; free space for 3x the largest video in flight. |
| Document store           | `api`       | `/data/document-store`     | Only when `DOCUMENT_STORE_ROOT` is set (above): volume AND marker file.                                                                                          |

Postgres and Redis must **not** be exposed on public ports — the local
`docker-compose.yml` does this (`5432`/`6379` published to the host) for
development convenience only; do not replicate that in Coolify's network
configuration for either resource.

---

## Rollback strategy

- **Application-code-only deploy:** Coolify retains the previous image;
  redeploying it rolls back cleanly, no database involvement needed.
- **Deploy that included a schema migration:** Prisma migrations are
  forward-only — there is no automatic `migrate undo`. Rolling the
  container image back does **not** roll the schema back. Either:
  1. Ship a new, forward migration that reverses the problematic change, or
  2. Restore the database from the pre-migration backup (see
     `docs/DEPLOYMENT.md` Section 6) — appropriate for genuinely
     destructive migrations, not routine ones.
- **Before any migration you're not fully confident in**, take an
  on-demand backup immediately beforehand, in addition to the regular
  nightly schedule — cheap insurance against the one case where rollback
  isn't just "redeploy the old image."
- **`web` rollback** is always just a redeploy of the previous image — it
  holds no state, so there's no equivalent complication.

## Which machine deploys itself, measured 2026-09-01

Two Coolify instances, and they do NOT behave the same. Measured from both APIs at 14:52 and
again at 15:10.

- **coolify.acropora.hu is production.** `api.acropora.hu`, `app.acropora.hu` and
  `commerce.acropora.hu` are **manual only**: a merge to `main` deploys nothing here, someone
  triggers it. That is deliberate.
- **coolify2.acropora.hu is staging**, and it is a **different machine**. The `*-staging`
  entries that used to sit on the production instance were deleted on 2026-09-01, after
  measuring that no running application referenced them.
- **Staging did not redeploy itself.** A merge landed on `main` at 15:05:20; at 15:10:01 the
  staging API still served the previous commit and its container age kept climbing. The
  push-to-deploy path is not working there yet, whatever the UI says.
- **Traffic reaches staging through Caddy, not through the Coolify proxy.** Both staging
  hostnames answer with `via: 1.1 Caddy`; production carries no such header. This is why the
  Coolify proxy being stopped on that machine took nothing down: it is not in the path. Before
  making the two machines match, find out what else sits behind that Caddy, because the live
  AI agent runs on the same machine.

**Why this paragraph exists.** On 2026-09-01 the same three facts were asked three times in one
afternoon, and all three had been written down the evening before. A document nobody opens is
not an answer. `scripts/infra-allapot.sh` in the Acrobot repo prints the live state of both
machines together with these deploy modes, so the state and its meaning arrive in one output
and cannot drift apart in the reader's head.
