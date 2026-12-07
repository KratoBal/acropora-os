// The production release REQUEST (Security Baseline B49, task b49-kiadasi-ut-elokeszites).
//
// A production release (an OTA update, an iOS build that goes to TestFlight, an Android build) is no longer started by whoever holds an
// Expo token. It is started by ONE file, `kerelem.json`, reaching `main`; the workflow `.github/workflows/mobile-release.yml` reacts to
// that push, waits in the GitHub Environment `mobile-production` for the OWNER's approval, and only then runs what this file says,
// with the release robot's token, which exists nowhere else (docs/MOBILE-RELEASE.md).
//
// This module is what both the dev scripts (they WRITE a request) and the workflow (it validates and RUNS one) share, so the shape
// has one definition:
//
//   { "verzio": 1, "tipus": "nincs" | "ota" | "build-ios" | "build-android", "uzenet": "<text>", "szaraz": true | false, "azonosito": "<id>" }
//
//   - there is NO `csatorna` field: the channel is always production (a field could be set to anything);
//   - `uzenet` is the OTA message (the thing that tells, two weeks later, WHAT was sent out), a closed character set: letters, digits,
//     space and . , : ; ! ? ( ) _ / # + % -  (no quote, no backtick, no `$`, no backslash, no angle bracket, no line break), at most 200
//     characters, not starting with a dash. It is handed to eas-cli as ONE argument (never through a shell), so this is a second line
//     of defence, not the only one;
//   - `azonosito` changes with every request (a push that does not change the file does not start the workflow);
//   - `szaraz: true` only prints what would run; nothing is released;
//   - `tipus: "nincs"` is the resting state: nothing to do.
//
// Unknown keys are an ERROR (a `platform`, a `profile`, a `branch` the workflow was never meant to take).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The eas-cli version, in ONE place (the OTA script on the fleet side pins the same one). */
export const EAS_CLI = "eas-cli@24.8.0";
export const TIPUSOK = ["nincs", "ota", "build-ios", "build-android"];
const MEZOK = ["verzio", "tipus", "uzenet", "azonosito", "szaraz"];
const UZENET = /^[\p{L}\p{N} .,:;!?()_/#+%-]{1,200}$/u;
const AZONOSITO = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** @returns {{ ok: boolean, hibak: string[], kerelem: object | null }} */
export function ellenoriz(obj) {
  const hibak = [];
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      ok: false,
      hibak: ["a kérelem egy JSON objektum legyen"],
      kerelem: null,
    };
  }
  for (const kulcs of Object.keys(obj)) {
    if (!MEZOK.includes(kulcs))
      hibak.push(
        `ismeretlen mező: ${kulcs} (csatorna, platform, profil és ág nem mező: a csatorna mindig production)`,
      );
  }
  if (obj.verzio !== 1) hibak.push("verzio: 1 kell");
  if (!TIPUSOK.includes(obj.tipus)) hibak.push(`tipus: ${TIPUSOK.join(" | ")}`);
  if (typeof obj.azonosito !== "string" || !AZONOSITO.test(obj.azonosito))
    hibak.push("azonosito: kisbetű, szám és kötőjel, legfeljebb 40 karakter");
  if (typeof obj.szaraz !== "boolean") hibak.push("szaraz: true vagy false");
  if (typeof obj.uzenet !== "string") {
    hibak.push("uzenet: szöveg kell (üres is lehet, ha nem ota)");
  } else if (obj.uzenet !== "") {
    if (!UZENET.test(obj.uzenet))
      hibak.push(
        "uzenet: csak betű, szám, szóköz és . , : ; ! ? ( ) _ / # + % - lehet, legfeljebb 200 karakter",
      );
    else if (obj.uzenet.startsWith("-") || obj.uzenet !== obj.uzenet.trim())
      hibak.push(
        "uzenet: nem kezdődhet kötőjellel, és nincs szóköz az elején vagy a végén",
      );
  } else if (obj.tipus === "ota") {
    hibak.push("uzenet: az ota kiadáshoz üzenet kell");
  }
  return {
    ok: hibak.length === 0,
    hibak,
    kerelem: hibak.length === 0 ? obj : null,
  };
}

/** In the submit command's argument list until the build's id is known (it is replaced by the id the build printed). */
export const BUILD_ID_JELOLO = "{{build-id}}";

/** The id of the build `eas build --json` printed: the first `id` that looks like an EAS build id, or null. */
export function buildAzonosito(kimenet) {
  let adat;
  try {
    adat = JSON.parse(String(kimenet).trim());
  } catch {
    return null;
  }
  const lista = Array.isArray(adat) ? adat : [adat];
  for (const b of lista) {
    if (
      b &&
      typeof b.id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        b.id,
      )
    )
      return b.id;
  }
  return null;
}

/**
 * The App Store Connect API key in the environment (the owner moves it from EAS into the release Environment, plan step 6): the three
 * variables eas-cli reads, `EXPO_ASC_API_KEY_PATH` (an absolute path to the .p8 file, which the job wrote OUTSIDE the repository),
 * `EXPO_ASC_KEY_ID` and `EXPO_ASC_ISSUER_ID`. `nincs`: none of them (the EAS-stored credentials path). `teljes`: all three, well formed.
 * `hiba`: some but not all, or a malformed value: a release must not guess which path was meant.
 */
export function ascKornyezet(env = process.env, repo = process.cwd()) {
  const ut = env.EXPO_ASC_API_KEY_PATH ?? "";
  const kid = env.EXPO_ASC_KEY_ID ?? "";
  const iss = env.EXPO_ASC_ISSUER_ID ?? "";
  if (!ut && !kid && !iss) return { allapot: "nincs" };
  if (!ut || !kid || !iss)
    return {
      allapot: "hiba",
      hiba: "az App Store Connect kulcs félig van megadva (az EXPO_ASC_API_KEY_PATH, az EXPO_ASC_KEY_ID és az EXPO_ASC_ISSUER_ID együtt kell)",
    };
  if (!isAbsolute(ut) || !existsSync(ut))
    return {
      allapot: "hiba",
      hiba: "az EXPO_ASC_API_KEY_PATH abszolút, létező fájl kell legyen",
    };
  if (resolve(ut).startsWith(resolve(repo) + sep))
    return {
      allapot: "hiba",
      hiba: "az EXPO_ASC_API_KEY_PATH nem lehet a repón belül",
    };
  if (!/^[A-Z0-9]{10}$/.test(kid))
    return {
      allapot: "hiba",
      hiba: "az EXPO_ASC_KEY_ID alakja nem 10 nagybetű vagy számjegy",
    };
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(iss)
  )
    return { allapot: "hiba", hiba: "az EXPO_ASC_ISSUER_ID alakja nem UUID" };
  return { allapot: "teljes" };
}

/** How the dry run and the summary name the eas-cli; a REAL run uses the binary EAS_BIN points to (see `easBin`), never npx. */
export const EAS_NEV = ["npx", "--yes", EAS_CLI];

/**
 * The commands a request runs, as ARGUMENT LISTS (no shell, no string to split). cwd is relative to the repository root.
 * `eas` is the command that starts eas-cli: the dry run and the summary pass the npx form, a real run passes [EAS_BIN].
 * `kulcs` (build-ios only): the App Store Connect API key is in the environment (see `ascKornyezet`). Then the build is waited for and its
 * id is captured, and the submission is a separate `eas submit --id <that build>` with the key from the environment: the build that goes
 * to TestFlight is the one THIS request made, never "the latest". Without the key: the build with `--auto-submit`, through the
 * credentials stored on EAS (the path until the owner moves the key).
 */
export function parancsok(kerelem, eas = EAS_NEV, kulcs = false) {
  switch (kerelem.tipus) {
    case "ota":
      return [
        {
          nev: "OTA frissítés a production csatornára",
          cwd: "apps/mobile",
          argv: [
            ...eas,
            "update",
            "--branch",
            "production",
            "--environment",
            "production",
            "--platform",
            "all",
            `--message=${kerelem.uzenet}`,
            "--non-interactive",
          ],
        },
      ];
    case "build-ios":
      if (kulcs)
        return [
          {
            nev: "iOS build (megvárja, a build azonosítóját megjegyzi)",
            cwd: "apps/mobile",
            fogd: "build-id",
            argv: [
              ...eas,
              "build",
              "--platform",
              "ios",
              "--profile",
              "production",
              "--non-interactive",
              "--json",
            ],
          },
          {
            nev: "TestFlight beküldés ugyanennek a buildnek, az Environment App Store Connect kulcsával",
            cwd: "apps/mobile",
            argv: [
              ...eas,
              "submit",
              "--platform",
              "ios",
              "--profile",
              "production",
              "--id",
              BUILD_ID_JELOLO,
              "--non-interactive",
              "--wait",
            ],
          },
        ];
      return [
        {
          nev: "iOS build, TestFlight beküldéssel",
          cwd: "apps/mobile",
          argv: [
            ...eas,
            "build",
            "--platform",
            "ios",
            "--profile",
            "production",
            "--non-interactive",
            "--no-wait",
            "--auto-submit",
          ],
        },
      ];
    case "build-android":
      return [
        {
          nev: "Android build (közvetlenül telepíthető APK)",
          cwd: "apps/mobile",
          argv: [
            ...eas,
            "build",
            "--platform",
            "android",
            "--profile",
            "production-apk",
            "--non-interactive",
            "--no-wait",
          ],
        },
      ];
    default:
      return [];
  }
}

/** Text lines for a reader (and for the job summary the approver sees before approving). */
export function osszefoglalo(kerelem) {
  const sorok = [
    `tipus: ${kerelem.tipus}`,
    `uzenet: ${kerelem.uzenet || "-"}`,
    `szaraz: ${kerelem.szaraz}`,
    `azonosito: ${kerelem.azonosito}`,
  ];
  for (const p of parancsok(kerelem))
    sorok.push(`futna: ${p.argv.join(" ")}   (cwd ${p.cwd})`);
  if (kerelem.tipus === "build-ios") {
    // the approver sees both: which one runs depends on the Environment (the App Store Connect key moved there or not)
    sorok.push(
      "ha az App Store Connect kulcs az Environmentben van (EXPO_ASC_API_KEY_PATH, EXPO_ASC_KEY_ID, EXPO_ASC_ISSUER_ID), az előző sor HELYETT:",
    );
    for (const p of parancsok(kerelem, EAS_NEV, true))
      sorok.push(`futna: ${p.argv.join(" ")}   (cwd ${p.cwd})`);
  }
  if (parancsok(kerelem).length === 0) sorok.push("futna: semmi");
  return sorok;
}

/**
 * Runs one command. A command with `fogd` has its stdout captured (and echoed to the log, which holds no secret: it is eas-cli's
 * build JSON) and returned as `{ kod, kimenet }`; the others inherit the streams and return the exit code.
 */
function alapFuttato({ argv, cwd, env, fogd }) {
  if (fogd) {
    const r = spawnSync(argv[0], argv.slice(1), {
      cwd,
      env,
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
    });
    process.stdout.write(r.stdout ?? "");
    return { kod: r.status ?? 1, kimenet: r.stdout ?? "" };
  }
  const r = spawnSync(argv[0], argv.slice(1), { cwd, env, stdio: "inherit" });
  return r.status ?? 1;
}

/**
 * The eas-cli binary of a REAL run: EAS_BIN, an absolute path to an existing file OUTSIDE the repository. The release job installs
 * eas-cli there with `--ignore-scripts`; a run never resolves it through npx, because npx prefers a `node_modules/.bin/eas` of the
 * repository, and a main that carries one would then run its own code next to the token (barracuda, #3262). Returns { bin } or { hiba }.
 */
export function easBin(env = process.env, repo = process.cwd()) {
  const bin = env.EAS_BIN;
  if (!bin || !isAbsolute(bin))
    return {
      hiba: "az EAS_BIN egy abszolút út kell legyen (az eas-cli a repón kívül, --ignore-scripts mellett telepítve)",
    };
  const rel = relative(resolve(repo), resolve(bin));
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)))
    return {
      hiba: "az EAS_BIN nem lehet a repón belül (egy main-nel érkező fájl nem futhat a token mellett)",
    };
  if (!existsSync(bin)) return { hiba: `az EAS_BIN nem létezik: ${bin}` };
  return { bin };
}

/**
 * Runs a (validated) request. `szaraz` prints and returns 0. A real run needs EXPO_TOKEN in the environment (the job gives it to this
 * step only) and EAS_BIN (see `easBin`), and stops at the first failing command, returning its code. The runner is injected so a
 * test never starts eas-cli.
 */
export function futtat(
  kerelem,
  {
    runner = alapFuttato,
    env = process.env,
    ir = (s) => console.log(s),
    repo = process.cwd(),
  } = {},
) {
  const lista = parancsok(kerelem);
  if (lista.length === 0) {
    ir("Nincs mit kiadni (tipus: nincs).");
    return { kod: 0, futott: false };
  }
  if (kerelem.szaraz) {
    for (const sor of osszefoglalo(kerelem)) ir(sor);
    ir("SZÁRAZ FUTÁS: semmi nem ment ki.");
    return { kod: 0, futott: false };
  }
  if (!env.EXPO_TOKEN) {
    ir(
      "MEGÁLLOK: nincs EXPO_TOKEN a környezetben (a kiadó robot tokenje a mobile-production Environment titka).",
    );
    return { kod: 2, futott: false };
  }
  const b = easBin(env, repo);
  if (b.hiba) {
    ir(`MEGÁLLOK: ${b.hiba}.`);
    return { kod: 2, futott: false };
  }
  const asc =
    kerelem.tipus === "build-ios"
      ? ascKornyezet(env, repo)
      : { allapot: "nincs" };
  if (asc.allapot === "hiba") {
    ir(`MEGÁLLOK: ${asc.hiba}.`);
    return { kod: 2, futott: false };
  }
  let buildId = null;
  for (const p of parancsok(kerelem, [b.bin], asc.allapot === "teljes")) {
    ir(`=== ${p.nev} ===`);
    if (p.argv.includes(BUILD_ID_JELOLO)) {
      if (!buildId) {
        ir(
          "MEGÁLLOK: a beküldéshez nincs build azonosító (az előző lépés nem adott).",
        );
        return { kod: 3, futott: true };
      }
      p.argv = p.argv.map((a) => (a === BUILD_ID_JELOLO ? buildId : a));
    }
    const vissza = runner({ argv: p.argv, cwd: p.cwd, env, fogd: p.fogd });
    const kod = typeof vissza === "number" ? vissza : vissza.kod;
    if (kod !== 0) return { kod, futott: true };
    if (p.fogd === "build-id") {
      buildId = buildAzonosito(
        typeof vissza === "number" ? "" : vissza.kimenet,
      );
      if (!buildId) {
        ir(
          "MEGÁLLOK: az eas build kimenetéből nem olvasható ki a build azonosítója.",
        );
        return { kod: 3, futott: true };
      }
      ir(`A build azonosítója: ${buildId}`);
    }
  }
  return { kod: 0, futott: true };
}

/** A fresh request id: r-<UTC time to the second>, so two requests never share it. */
export function ujAzonosito(most = new Date()) {
  return `r-${most.toISOString().replace(/[-:T]/g, "").slice(0, 14)}`;
}

function beolvas(fajl) {
  let szoveg;
  try {
    szoveg = readFileSync(fajl, "utf8");
  } catch {
    return {
      ok: false,
      hibak: [`a kérelem fájl nem olvasható: ${fajl}`],
      kerelem: null,
    };
  }
  try {
    return ellenoriz(JSON.parse(szoveg));
  } catch {
    return {
      ok: false,
      hibak: ["a kérelem fájl nem érvényes JSON"],
      kerelem: null,
    };
  }
}

function kapcsolo(argv, nev) {
  const i = argv.indexOf(nev);
  return i >= 0 ? argv[i + 1] : undefined;
}

// CLI: `ellenoriz <fajl>`, `kiad <fajl>`, `mezo <tipus|szaraz> <fajl>`, `ir --tipus T [--uzenet U] [--szaraz] [--azonosito A] <fajl>`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [parancs, ...tobb] = process.argv.slice(2);
  const fajl = tobb[tobb.length - 1];
  if (parancs === "ellenoriz" || parancs === "kiad") {
    const r = beolvas(fajl);
    if (!r.ok) {
      for (const h of r.hibak) console.error(`HIBA: ${h}`);
      process.exit(1);
    }
    if (parancs === "ellenoriz") {
      for (const sor of osszefoglalo(r.kerelem)) console.log(sor);
      process.exit(0);
    }
    process.exit(futtat(r.kerelem).kod);
  } else if (parancs === "mezo") {
    // `mezo <tipus|szaraz> <fajt>`: ONE validated field, for the workflow's job outputs (it decides whether an approval is asked for)
    const r = beolvas(fajl);
    const nev = tobb[0];
    if (!r.ok || (nev !== "tipus" && nev !== "szaraz")) {
      for (const h of r.hibak) console.error(`HIBA: ${h}`);
      process.exit(r.ok ? 2 : 1);
    }
    console.log(String(r.kerelem[nev]));
    process.exit(0);
  } else if (parancs === "ir") {
    const uj = {
      verzio: 1,
      tipus: kapcsolo(tobb, "--tipus"),
      uzenet: kapcsolo(tobb, "--uzenet") ?? "",
      azonosito: kapcsolo(tobb, "--azonosito") ?? ujAzonosito(),
      szaraz: tobb.includes("--szaraz"),
    };
    const r = ellenoriz(uj);
    if (!r.ok) {
      for (const h of r.hibak) console.error(`HIBA: ${h}`);
      process.exit(1);
    }
    writeFileSync(fajl, `${JSON.stringify(r.kerelem, null, 2)}\n`);
    for (const sor of osszefoglalo(r.kerelem)) console.log(sor);
    console.log(
      `Megírva: ${fajl}. Ez MÉG NEM kiadás: a fájlnak PR-ral a main-re kell kerülnie, utána a mobile-production Environment jóváhagyása adja ki.`,
    );
    process.exit(0);
  } else {
    console.error(
      "használat: kerelem.mjs ellenoriz <fajl> | kiad <fajl> | mezo <tipus|szaraz> <fajl> | ir --tipus <tipus> [--uzenet <szoveg>] [--szaraz] [--azonosito <id>] <fajl>",
    );
    process.exit(2);
  }
}
