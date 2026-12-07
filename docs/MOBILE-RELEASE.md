# Mobile production release path

**Status: prepared, NOT switched on.** The workflow file that does the work is not in this repository yet (the fleet's GitHub App
cannot write `.github/workflows`: the owner adds it, see "Switching it on"). Until the owner has done the steps below, releases go
out exactly as before (`scripts/mobil-frissites.sh --kiadom`, or the fleet's `mobil-ota.sh` / `mobil-build.sh`).

## What it is

A production release (an OTA update on the `production` channel, an iOS build that goes to TestFlight, an Android build) is not started
by whoever holds an Expo token. It is started by ONE file reaching `main`: `apps/mobile/release/kerelem.json`. The workflow
`mobile-release.yml` reacts to a push that changes that file, validates it, waits in the GitHub Environment `mobile-production` for the
owner's approval, and only then runs what the file says, with the release robot's token. That token exists nowhere else.

```
agent: node apps/mobile/release/kerelem.mjs ir --tipus ota --uzenet "<message>" apps/mobile/release/kerelem.json
agent: PR (the request file), review, merge to main
workflow job 1 (no secret): validate the request, check that the commit is on main, print what WOULD run (the approver reads it)
GitHub Environment mobile-production: the owner approves this run (one tap)
workflow job 2 (the secret): kerelem.mjs kiad  ->  eas-cli@24.8.0 ... production
```

## The request file

```json
{
  "verzio": 1,
  "tipus": "ota",
  "uzenet": "What goes out",
  "azonosito": "r-20261206200000",
  "szaraz": false
}
```

- `tipus`: `nincs` (resting state), `ota`, `build-ios` (production profile, submitted to TestFlight, see below), `build-android` (the `production-apk` profile).
- **`build-ios` and the TestFlight key.** With the App Store Connect API key in the Environment (`ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID`) the
  run builds and waits (`eas build --json`), takes the build's id from eas-cli's answer, and submits THAT build (`eas submit --id <it> --wait`), with
  the key from the environment. It never submits "the latest": a build another person made in the meantime cannot go to TestFlight through
  this path. Without the key in the Environment it builds with `--auto-submit`, through the credentials stored on EAS (the path until the owner
  moves the key). The key file is written under the runner's temp directory (mode 0600, removed when the step ends), never into the
  repository. The approver sees both forms in the job summary.
- There is **no channel, platform, profile or branch field**: the channel is always `production`; an unknown key is an error.
- `uzenet`: the OTA message, a closed character set (letters, digits, space and `. , : ; ! ? ( ) _ / # + % -`), at most 200 characters, passed to
  eas-cli as ONE argument (no shell).
- `azonosito`: changes with every request (`ir` makes it from the UTC time).
- `szaraz: true`: the run only prints what would go out. Use it to see the commands before a real request.

`node apps/mobile/release/kerelem.mjs ellenoriz apps/mobile/release/kerelem.json` validates a file and prints what it would run.

## Switching it on (the owner's steps, in this order)

The owner's decision, 2026-12-06 20:55 UTC: the release robot with a one-tap Environment approval, the Code Owners review on the workflow and
the request module, the Apple key moved into the Environment, previews stay free of approval, and the fleet robot is demoted only AFTER the
first successful approved release (until then both paths work, so there is always a way out).

1. **Expo:** create a second robot (for example `eas-release`) with the **Release Manager** role. Copy its token once; it goes into step 2,
   nowhere else.
2. **GitHub, Settings, Environments:** new environment `mobile-production`. Required reviewers: the owner only. Deployment branches
   and tags: `main` only. Environment secret `EXPO_TOKEN`: the token from step 1.
3. **Apple, App Store Connect** (the owner only, because the private key can be downloaded exactly once): Users and Access, Integrations, App Store
   Connect API, Team Keys, add a NEW key named `acropora-release`, access **App Manager**. Download the `AuthKey_<id>.p8` file when Apple offers it
   (it is offered once), and note the **Key ID** and the **Issuer ID** (shown on the same page). Put three Environment secrets into
   `mobile-production`: `ASC_KEY_P8` (the whole text of the .p8 file, including the BEGIN and END lines), `ASC_KEY_ID`, `ASC_ISSUER_ID`. Keep the
   .p8 file nowhere else (delete the download). The existing key that EAS stores stays until step 9.
4. **GitHub, the workflow file:** add `.github/workflows/mobile-release.yml` (the fleet hands it over as a patch file next to the pull
   request; `git apply` it, review it, push it as the owner).
5. **GitHub, the ruleset of `main`:** require a review from Code Owners (`.github/CODEOWNERS` lists the workflow and the request
   module: whoever can change what reaches the secret needs the owner's review).
6. **Merge** the pull request that carries `apps/mobile/release/` and the fleet-side script change.
7. **A first request that proves the path, without a release:** a request with `szaraz: true` (the run prints and approves nothing), then a real one.
   The first real request should be a small OTA (`tipus: ota`): the run waits in the Environment, the owner taps Approve, and eas-cli publishes.
8. **Only after a request went through once (and for iOS, once a `build-ios` request has submitted through the Environment key):** change the
   fleet robot (`eas-submit`) and the `sec-expo` group from Release Manager to Developer. From then on the protected `production` channel
   binds the fleet's token.
9. **Remove the old App Store Connect key from EAS** (Expo, the project, Credentials, iOS, the App Store Connect API key: Remove) and, in
   App Store Connect, revoke the old key (`9YBGSNC2ZD`). After this nobody can submit to TestFlight outside the approved run.

Until step 8 both paths work side by side, on purpose. To go back at any point: promote the fleet robot to Release Manager again (and, before
step 9, nothing else is needed: the old key is still on EAS).

## What runs next to the token (and what is done about it)

An approved release run is not only this repository's request module: the REPOSITORY's code runs in it, next to the release token.
Three places (barracuda, #3262):

1. **The dependencies' install scripts.** `npm ci` runs every dependency's lifecycle script (`postinstall` and the like). The workflow
   runs `npm ci --prefix apps/mobile --ignore-scripts` instead. In the app's lockfile exactly one package carries an install script
   (`unrs-resolver`, a lint resolver the bundler does not use). **Measured on a clean checkout of `main` (2026-12-06):** `npm ci --ignore-scripts` installed 857 packages in 12 s, and `expo export` bundled both `--platform ios` (28 s, a 5.6 MB Hermes bundle) and `--platform android` (18 s) from it: the bundling an OTA does works without the install scripts. (A hosted runner's time and memory are not measured.) That step does not see the secret, but it could write into the runner's
   file system; hence the next point.
2. **Which eas-cli runs.** `npx` prefers a `node_modules/.bin/eas` found in the repository, so a change that put one there would run its
   own code next to the token. The workflow installs `eas-cli@24.8.0` separately, OUTSIDE the repository
   (`npm install --prefix "$RUNNER_TEMP/eas" eas-cli@24.8.0 --ignore-scripts`) and `kerelem.mjs` starts it by its absolute path (`EAS_BIN`).
   A real run REFUSES to start without `EAS_BIN`, or with one inside the repository, and never falls back to `npx`.
3. **The project's own configuration, which eas-cli evaluates with the token in its environment:** `app.config.js`, `eas.json`,
   `metro.config.js` (Metro bundles the OTA), `package.json` and the lockfile. **This part cannot be taken out of the run**: eas-cli
   loads them in the same process that holds the token. It is covered by review, not by isolation: those files are Code Owners'
   (`.github/CODEOWNERS`), and the approver sees, in the validation job's summary, the commits that touched `apps/mobile` since the
   previous request, before approving.

What stays open, said out loud: the app's JavaScript is what an OTA ships to the phones anyway, but stealing the token is more than that
(a lasting right to release without approval). The approval covers a run of the code as it stands on `main`; the Code Owners rule and the
summary exist so that the approver has seen what changed in what runs.

## What it does not close

- **An Android APK link** (`production-apk`, distributed internally): whoever can run a build can produce one; whom the link is given to is
  a process question.
- **The Expo roles do not separate building from releasing** (a Developer can run builds); only the TestFlight submission, the OTA and the
  `production` channel are protected by this path.
- **The workflow can be emptied by changing it**: the required reviewer approves a RUN, not the code. That is what Code Owners review (step 4)
  is for, and why the fleet's App token has no `workflows` write right.

## Tests

`apps/mobile/release/kerelem.test.mjs` (run by `npm test` in `apps/mobile`): the shape of the request, the argument lists (always `production`,
the message is one argument), no shell, no token file, the dry run never calls eas-cli.
