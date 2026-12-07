/**
 * A RUNTIMEVERSION-MÉRŐ: az android érték ne függjön a google-services.json meglététől vagy tartalmától (task
 * t-20261206-android-runtime-fingerprint). Háromszor számolja az android értéket (nincs fájl, EAS-szerű titok-fájl,
 * más tartalmú titok-fájl), és csak akkor lép ki 0-val, ha mind a három ugyanaz. Az iOS értéket kiírja, hogy a PR-ban
 * a mai main értékével össze lehessen vetni.
 *
 *   cd apps/mobile && node release/check-runtime-version.mjs
 *
 * Az ideiglenes fájlt ott hozza létre, ahová az EAS teszi (a projekt gyökere fölött három szinttel), és a végén törli.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// the secret file as the EAS build machine has it (measured in the log of build 44fd0e18): three levels ABOVE the project root, in a
// folder named by a hash, with a hash as the file name (no extension)
const secretRoot = join(root, "..", "..", "..", "eas-environment-secrets");
const secretDir = join(secretRoot, "f2d0d53e00000000417b211");
const secretFile = join(secretDir, "f2d0d53e00000000417b211");

function runtimeVersion(platform, extraEnv = {}) {
  const run = spawnSync(
    "npx",
    ["expo-updates", "runtimeversion:resolve", "--platform", platform],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        EXPO_NO_TELEMETRY: "1",
        CI: "1",
        APP_VARIANT: "production",
        EXPO_PUBLIC_API_URL: "https://example.invalid",
        EXPO_PUBLIC_APP_ENV: "production",
        ...extraEnv,
      },
    },
  );
  if (run.status !== 0)
    throw new Error(
      `runtimeversion:resolve ${platform} failed: ${run.stderr.slice(0, 300)}`,
    );
  return JSON.parse(run.stdout).runtimeVersion;
}

try {
  const bare = runtimeVersion("android");
  mkdirSync(secretDir, { recursive: true });
  writeFileSync(secretFile, '{"project_info":{"project_id":"a"},"client":[]}');
  const withSecret = runtimeVersion("android", {
    GOOGLE_SERVICES_JSON: secretFile,
  });
  writeFileSync(
    secretFile,
    '{"project_info":{"project_id":"other"},"client":[]}',
  );
  const otherSecret = runtimeVersion("android", {
    GOOGLE_SERVICES_JSON: secretFile,
  });
  const ios = runtimeVersion("ios");
  console.log(
    JSON.stringify({ android: { bare, withSecret, otherSecret }, ios }),
  );
  if (bare !== withSecret || bare !== otherSecret) {
    console.error(
      "FAIL: the android runtimeVersion depends on the google-services.json file",
    );
    process.exitCode = 1;
  }
} finally {
  // only the folder this script made: a developer's clone may hold real content next to it
  rmSync(secretDir, { recursive: true, force: true });
  try {
    rmdirSync(secretRoot); // removes the parent only when it is empty now
  } catch {
    /* not empty, or not there: leave it */
  }
}
