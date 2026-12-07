// Tests of the production release request (kerelem.mjs). Run: node --test release/kerelem.test.mjs (from apps/mobile).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BUILD_ID_JELOLO,
  EAS_CLI,
  ascKornyezet,
  buildAzonosito,
  easBin,
  ellenoriz,
  futtat,
  osszefoglalo,
  parancsok,
  ujAzonosito,
} from "./kerelem.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODUL = join(HERE, "kerelem.mjs");
const ota = (uzenet = "Jelenléti ív: javítás (#12)") => ({
  verzio: 1,
  tipus: "ota",
  uzenet,
  azonosito: "r-1",
  szaraz: false,
});

describe("ellenoriz: a kérelem alakja", () => {
  it("elfogad egy érvényes ota, build-ios, build-android és nincs kérelmet", () => {
    assert.equal(ellenoriz(ota()).ok, true);
    assert.equal(
      ellenoriz({ ...ota(), tipus: "build-ios", uzenet: "" }).ok,
      true,
    );
    assert.equal(
      ellenoriz({ ...ota(), tipus: "build-android", uzenet: "" }).ok,
      true,
    );
    assert.equal(
      ellenoriz({
        verzio: 1,
        tipus: "nincs",
        uzenet: "",
        azonosito: "alapallapot",
        szaraz: true,
      }).ok,
      true,
    );
  });

  it("a csatorna, a platform, a profil és az ág NEM mező (ismeretlen kulcs hiba)", () => {
    for (const kulcs of [
      "csatorna",
      "platform",
      "profil",
      "branch",
      "environment",
    ]) {
      const r = ellenoriz({ ...ota(), [kulcs]: "preview" });
      assert.equal(r.ok, false, kulcs);
      assert.match(r.hibak.join("\n"), /ismeretlen mező/);
    }
  });

  it("az üzenetben nincs idézőjel, backtick, dollárjel, backslash, kacsacsőr vagy sortörés", () => {
    for (const rossz of [
      'egy "idézet"',
      "egy 'idézet'",
      "backtick `x`",
      "$(whoami)",
      "${X}",
      "vissza\\per",
      "<script>",
      "két\nsor",
      "tab\tbetű",
      "pipe | x",
      "és & jel",
      "pontosvessző; rm",
    ]) {
      const r = ellenoriz(ota(rossz));
      // a pontosvessző a zárt készletben VAN (írásjel), a többi nincs
      if (rossz.startsWith("pontosvessző")) assert.equal(r.ok, true, rossz);
      else assert.equal(r.ok, false, JSON.stringify(rossz));
    }
  });

  it("az üzenet nem kezdődik kötőjellel, nem túl hosszú, ota-nál nem üres, a szélén nincs szóköz", () => {
    assert.equal(ellenoriz(ota("-x")).ok, false);
    assert.equal(ellenoriz(ota("--branch preview")).ok, false);
    assert.equal(ellenoriz(ota("a".repeat(201))).ok, false);
    assert.equal(ellenoriz(ota("a".repeat(200))).ok, true);
    assert.equal(ellenoriz(ota("")).ok, false);
    assert.equal(ellenoriz(ota(" szóköz elöl")).ok, false);
    assert.equal(ellenoriz(ota("szóköz hátul ")).ok, false);
  });

  it("a típus, az azonosító, a szaraz és a verzió ellenőrzött", () => {
    assert.equal(ellenoriz({ ...ota(), tipus: "submit" }).ok, false);
    assert.equal(ellenoriz({ ...ota(), azonosito: "../x" }).ok, false);
    assert.equal(ellenoriz({ ...ota(), azonosito: "" }).ok, false);
    assert.equal(ellenoriz({ ...ota(), szaraz: "false" }).ok, false);
    assert.equal(ellenoriz({ ...ota(), szaraz: undefined }).ok, false);
    assert.equal(ellenoriz({ ...ota(), verzio: 2 }).ok, false);
    assert.equal(ellenoriz(null).ok, false);
    assert.equal(ellenoriz([]).ok, false);
    assert.equal(ellenoriz("ota").ok, false);
  });
});

describe("parancsok: argumentum-listák, shell nélkül, mindig production", () => {
  it("az ota egyetlen `eas update` a production ágra és környezetre, az üzenet EGY argumentum", () => {
    const [p] = parancsok(ota("Jelenléti ív: javítás (#12)"));
    assert.deepEqual(p.argv, [
      "npx",
      "--yes",
      EAS_CLI,
      "update",
      "--branch",
      "production",
      "--environment",
      "production",
      "--platform",
      "all",
      "--message=Jelenléti ív: javítás (#12)",
      "--non-interactive",
    ]);
    assert.equal(p.cwd, "apps/mobile");
  });

  it("a build-ios a production profil, beküldéssel; a build-android a production-apk, beküldés nélkül", () => {
    const ios = parancsok({ ...ota(), tipus: "build-ios", uzenet: "" })[0].argv;
    assert.ok(ios.includes("--auto-submit"));
    assert.deepEqual(
      ios.slice(ios.indexOf("--profile"), ios.indexOf("--profile") + 2),
      ["--profile", "production"],
    );
    const and = parancsok({ ...ota(), tipus: "build-android", uzenet: "" })[0]
      .argv;
    assert.ok(!and.includes("--auto-submit"));
    assert.deepEqual(
      and.slice(and.indexOf("--profile"), and.indexOf("--profile") + 2),
      ["--profile", "production-apk"],
    );
  });

  it("a nincs nem fut semmit", () => {
    assert.deepEqual(parancsok({ ...ota(), tipus: "nincs", uzenet: "" }), []);
  });

  it("egyik típus sem tartalmaz preview, development vagy mást a csatorna helyén", () => {
    for (const tipus of ["ota", "build-ios", "build-android"]) {
      const sor = parancsok({
        ...ota(),
        tipus,
        uzenet: tipus === "ota" ? "x" : "",
      })[0].argv.join(" ");
      assert.ok(!/preview|development/.test(sor), sor);
    }
  });

  it("a verzió rögzített alakú (nem latest)", () => {
    assert.match(EAS_CLI, /^eas-cli@\d+\.\d+\.\d+$/);
  });
});

describe("futtat: száraz, token nélkül, hibával, sikerrel", () => {
  const hivasok = () => {
    const lista = [];
    return { lista, runner: (h) => (lista.push(h), 0) };
  };

  it("a száraz kérelem nem hív futtatót, és kiírja, mi futna", () => {
    const { lista, runner } = hivasok();
    const ki = [];
    const r = futtat(
      { ...ota(), szaraz: true },
      { runner, env: { EXPO_TOKEN: "x" }, ir: (s) => ki.push(s) },
    );
    assert.deepEqual([r.kod, r.futott, lista.length], [0, false, 0]);
    assert.match(ki.join("\n"), /SZÁRAZ FUTÁS/);
    assert.match(ki.join("\n"), /futna: npx --yes eas-cli@/);
  });

  // a fake eas-cli OUTSIDE the repository (the release job installs the real one under $RUNNER_TEMP)
  const kulso = () => {
    const mappa = mkdtempSync(join(tmpdir(), "eas-bin-"));
    const bin = join(mappa, "eas");
    writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    return { mappa, bin };
  };

  it("a tényleges futás token nélkül megáll (2), és nem hív futtatót", () => {
    const { lista, runner } = hivasok();
    const r = futtat(ota(), { runner, env: {}, ir: () => {} });
    assert.deepEqual([r.kod, r.futott, lista.length], [2, false, 0]);
  });

  it("a tényleges futás EAS_BIN nélkül is megáll (2): npx-re NEM esik vissza", () => {
    const { lista, runner } = hivasok();
    const ki = [];
    const r = futtat(ota(), {
      runner,
      env: { EXPO_TOKEN: "x" },
      ir: (s) => ki.push(s),
    });
    assert.deepEqual([r.kod, r.futott, lista.length], [2, false, 0]);
    assert.match(ki.join("\n"), /EAS_BIN/);
  });

  it("a tényleges futás a futtatót a cwd-vel és a környezettel hívja, az eas az EAS_BIN, a token a környezetből jön", () => {
    const { mappa, bin } = kulso();
    try {
      const { lista, runner } = hivasok();
      const r = futtat(ota(), {
        runner,
        env: { EXPO_TOKEN: "ertek", EAS_BIN: bin },
        ir: () => {},
      });
      assert.deepEqual([r.kod, r.futott, lista.length], [0, true, 1]);
      assert.equal(lista[0].cwd, "apps/mobile");
      assert.equal(lista[0].env.EXPO_TOKEN, "ertek");
      assert.equal(
        lista[0].argv[0],
        bin,
        "az eas-cli a megadott binárisból indul",
      );
      assert.ok(
        !lista[0].argv.includes("npx"),
        "nincs npx a tényleges futásban",
      );
      assert.equal(lista[0].argv[1], "update");
    } finally {
      rmSync(mappa, { recursive: true, force: true });
    }
  });

  it("a hibakódot továbbadja", () => {
    const { mappa, bin } = kulso();
    try {
      const r = futtat(ota(), {
        runner: () => 7,
        env: { EXPO_TOKEN: "x", EAS_BIN: bin },
        ir: () => {},
      });
      assert.deepEqual([r.kod, r.futott], [7, true]);
    } finally {
      rmSync(mappa, { recursive: true, force: true });
    }
  });

  it("az EAS_BIN: abszolút, létező, a repón KÍVÜL", () => {
    const { mappa, bin } = kulso();
    try {
      assert.deepEqual(easBin({ EAS_BIN: bin }, "/repo/nincs-itt"), { bin });
      assert.match(easBin({}).hiba, /abszolút/);
      assert.match(easBin({ EAS_BIN: "eas" }).hiba, /abszolút/);
      assert.match(
        easBin({ EAS_BIN: "node_modules/.bin/eas" }).hiba,
        /abszolút/,
      );
      // a repón belüli bináris (egy main-nel jött node_modules/.bin/eas) elutasítva
      assert.match(
        easBin({ EAS_BIN: join(mappa, "eas") }, mappa).hiba,
        /repón belül/,
      );
      assert.match(
        easBin({ EAS_BIN: resolve(mappa, "alatta", "eas") }, mappa).hiba,
        /repón belül/,
      );
      assert.match(
        easBin({ EAS_BIN: join(mappa, "nincs") }, "/repo/nincs-itt").hiba,
        /nem létezik/,
      );
      // a szülő mappa nem „belül”: a repo a bináris testvére
      assert.deepEqual(easBin({ EAS_BIN: bin }, join(mappa, "repo")), { bin });
    } finally {
      rmSync(mappa, { recursive: true, force: true });
    }
  });

  it("a nincs nem hív futtatót, token nélkül sem hiba", () => {
    const { lista, runner } = hivasok();
    const r = futtat(
      { ...ota(), tipus: "nincs", uzenet: "" },
      { runner, env: {}, ir: () => {} },
    );
    assert.deepEqual([r.kod, lista.length], [0, 0]);
  });
});

describe("a repóban álló kérelem fájl, és az írás", () => {
  it("a bevitt kerelem.json érvényes", () => {
    const r = ellenoriz(
      JSON.parse(readFileSync(join(HERE, "kerelem.json"), "utf8")),
    );
    assert.equal(r.ok, true, r.hibak.join("; "));
  });

  it("az `ir` érvényeset ír, érvénytelennél nem ír és nem nyúl a fájlhoz", () => {
    const mappa = mkdtempSync(join(tmpdir(), "kerelem-"));
    try {
      const fajl = join(mappa, "k.json");
      const jo = spawnSync(
        "node",
        [
          MODUL,
          "ir",
          "--tipus",
          "ota",
          "--uzenet",
          "Próba (#1)",
          "--szaraz",
          fajl,
        ],
        { encoding: "utf8" },
      );
      assert.equal(jo.status, 0, jo.stderr);
      const ir = JSON.parse(readFileSync(fajl, "utf8"));
      assert.deepEqual(
        [ir.tipus, ir.uzenet, ir.szaraz, ir.verzio],
        ["ota", "Próba (#1)", true, 1],
      );
      assert.match(ir.azonosito, /^r-\d{14}$/);
      const elotte = readFileSync(fajl, "utf8");
      const rossz = spawnSync(
        "node",
        [MODUL, "ir", "--tipus", "ota", "--uzenet", 'rossz "idézőjel"', fajl],
        { encoding: "utf8" },
      );
      assert.equal(rossz.status, 1);
      assert.equal(
        readFileSync(fajl, "utf8"),
        elotte,
        "az érvénytelen kérés nem írhatja felül a fájlt",
      );
      const nemLetezo = join(mappa, "nincs.json");
      spawnSync(
        "node",
        [MODUL, "ir", "--tipus", "ota", "--uzenet", "$(x)", nemLetezo],
        { encoding: "utf8" },
      );
      assert.equal(existsSync(nemLetezo), false);
    } finally {
      rmSync(mappa, { recursive: true, force: true });
    }
  });

  it("az `ellenoriz` és a `kiad` érvénytelen fájlra 1-gyel áll meg; a száraz kiad nem hív eas-t", () => {
    const mappa = mkdtempSync(join(tmpdir(), "kerelem-"));
    try {
      const fajl = join(mappa, "k.json");
      writeFileSync(fajl, JSON.stringify({ ...ota(), csatorna: "preview" }));
      assert.equal(
        spawnSync("node", [MODUL, "ellenoriz", fajl], { encoding: "utf8" })
          .status,
        1,
      );
      assert.equal(
        spawnSync("node", [MODUL, "kiad", fajl], { encoding: "utf8" }).status,
        1,
      );
      writeFileSync(fajl, JSON.stringify({ ...ota(), szaraz: true }));
      const szaraz = spawnSync("node", [MODUL, "kiad", fajl], {
        encoding: "utf8",
      });
      assert.equal(szaraz.status, 0, szaraz.stderr);
      assert.match(szaraz.stdout, /SZÁRAZ FUTÁS/);
    } finally {
      rmSync(mappa, { recursive: true, force: true });
    }
  });

  it("a `mezo` egyetlen ellenőrzött mezőt ír ki (a tipus és a szaraz), másikat nem, érvénytelen fájlra nem", () => {
    const mappa = mkdtempSync(join(tmpdir(), "kerelem-"));
    try {
      const fajl = join(mappa, "k.json");
      writeFileSync(fajl, JSON.stringify({ ...ota(), szaraz: true }));
      assert.equal(
        spawnSync("node", [MODUL, "mezo", "tipus", fajl], {
          encoding: "utf8",
        }).stdout.trim(),
        "ota",
      );
      assert.equal(
        spawnSync("node", [MODUL, "mezo", "szaraz", fajl], {
          encoding: "utf8",
        }).stdout.trim(),
        "true",
      );
      assert.equal(
        spawnSync("node", [MODUL, "mezo", "uzenet", fajl], { encoding: "utf8" })
          .status,
        2,
      );
      writeFileSync(fajl, JSON.stringify({ ...ota(), csatorna: "preview" }));
      assert.equal(
        spawnSync("node", [MODUL, "mezo", "tipus", fajl], { encoding: "utf8" })
          .status,
        1,
      );
    } finally {
      rmSync(mappa, { recursive: true, force: true });
    }
  });

  it("az azonosító időből jön, két különböző pillanat két különböző azonosító", () => {
    assert.notEqual(
      ujAzonosito(new Date("2026-12-06T20:00:00Z")),
      ujAzonosito(new Date("2026-12-06T20:00:01Z")),
    );
    assert.equal(
      ujAzonosito(new Date("2026-12-06T20:00:00Z")),
      "r-20261206200000",
    );
  });

  it("az összefoglaló kiírja, mi futna (ezt látja a jóváhagyó)", () => {
    const sorok = osszefoglalo(ota("Jelenléti ív: javítás (#12)")).join("\n");
    assert.match(sorok, /tipus: ota/);
    assert.match(sorok, /uzenet: Jelenléti ív: javítás \(#12\)/);
    assert.match(
      sorok,
      /futna: npx --yes eas-cli@\S+ update --branch production --environment production/,
    );
  });
});

describe("a forrás: nincs shell, nincs token-fájl, nincs eval", () => {
  const forras = readFileSync(MODUL, "utf8")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");

  it("nem használ shellt és nem értékel ki szöveget", () => {
    assert.ok(!/shell\s*:\s*true/.test(forras));
    assert.ok(
      !/\bexecSync\s*\(|\bexec\s*\(|\beval\s*\(|new Function\s*\(/.test(forras),
    );
  });

  it("a tokent csak a környezetből veszi, fájlból soha", () => {
    assert.ok(!/\.expo-token|store\//.test(forras));
    assert.ok(/env\.EXPO_TOKEN/.test(forras));
    // a readFileSync csak a kérelem fájlt olvassa
    const olvasasok = forras.match(/readFileSync\(([^)]*)\)/g) ?? [];
    assert.deepEqual(olvasasok, ['readFileSync(fajl, "utf8")']);
  });
});

describe("az iOS kiadás App Store Connect kulccsal: a saját build, külön beküldés", () => {
  const ios = () => ({ ...ota(), tipus: "build-ios", uzenet: "" });
  const BUILD = "0b6f3b8e-1c2d-4e5f-8a9b-0123456789ab";
  const KID = "ABCDE12345";
  const ISS = "69a6de70-1111-47e3-e053-5b8c7c11a4d1";

  // fake files OUTSIDE the repository: the eas-cli binary and the .p8 key the job writes to $RUNNER_TEMP
  const kulso = () => {
    const mappa = mkdtempSync(join(tmpdir(), "asc-"));
    const bin = join(mappa, "eas");
    writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const p8 = join(mappa, "AuthKey.p8");
    writeFileSync(p8, "nem-valodi-kulcs");
    return { mappa, bin, p8 };
  };
  const env = (k, extra = {}) => ({
    EXPO_TOKEN: "t",
    EAS_BIN: k.bin,
    EXPO_ASC_API_KEY_PATH: k.p8,
    EXPO_ASC_KEY_ID: KID,
    EXPO_ASC_ISSUER_ID: ISS,
    ...extra,
  });

  it("kulccsal két parancs: a build megvárva és --json, a beküldés a build azonosítójával, soha nem --latest", () => {
    const [build, submit] = parancsok(ios(), ["eas"], true);
    assert.ok(build.argv.includes("--json") && build.fogd === "build-id");
    assert.ok(
      !build.argv.includes("--no-wait") &&
        !build.argv.includes("--auto-submit"),
    );
    assert.deepEqual(submit.argv.slice(1, 3), ["submit", "--platform"]);
    assert.equal(submit.argv[submit.argv.indexOf("--id") + 1], BUILD_ID_JELOLO);
    assert.ok(!submit.argv.includes("--latest"));
    assert.ok(submit.argv.includes("--wait"));
  });

  it("kulcs nélkül a régi egy parancs marad: --auto-submit az EAS-ben tárolt hitelesítővel", () => {
    const lista = parancsok(ios(), ["eas"], false);
    assert.equal(lista.length, 1);
    assert.ok(lista[0].argv.includes("--auto-submit"));
  });

  it("az ascKornyezet: nincs, teljes, és minden félig adott vagy hibás alak hiba", () => {
    const k = kulso();
    try {
      assert.equal(ascKornyezet({}).allapot, "nincs");
      assert.equal(ascKornyezet(env(k)).allapot, "teljes");
      const rossz = [
        { EXPO_ASC_API_KEY_PATH: undefined },
        { EXPO_ASC_KEY_ID: undefined },
        { EXPO_ASC_ISSUER_ID: undefined },
        { EXPO_ASC_API_KEY_PATH: "relativ/AuthKey.p8" },
        { EXPO_ASC_API_KEY_PATH: join(k.mappa, "nincs.p8") },
        { EXPO_ASC_KEY_ID: "kisbetu" },
        { EXPO_ASC_ISSUER_ID: "nem-uuid" },
      ];
      for (const csere of rossz)
        assert.equal(
          ascKornyezet(env(k, csere)).allapot,
          "hiba",
          JSON.stringify(csere),
        );
      // a key file INSIDE the repository is refused (what arrives with main must not be the key's home)
      assert.equal(
        ascKornyezet(env(k), k.mappa).allapot,
        "hiba",
        "a repón belüli kulcsfájl hiba",
      );
    } finally {
      rmSync(k.mappa, { recursive: true, force: true });
    }
  });

  it("a buildAzonosito: tömbből és objektumból olvas, mást nem fogad el", () => {
    assert.equal(buildAzonosito(JSON.stringify([{ id: BUILD }])), BUILD);
    assert.equal(buildAzonosito(JSON.stringify({ id: BUILD })), BUILD);
    for (const rossz of [
      "",
      "nem json",
      "[]",
      '[{"id":"nem-uuid"}]',
      '[{"azon":"x"}]',
    ])
      assert.equal(buildAzonosito(rossz), null, rossz);
  });

  it("a tényleges futás kulccsal: a build kimenetének azonosítója kerül a beküldésbe, a jelölő eltűnik, a kulcs a környezetben megy", () => {
    const k = kulso();
    try {
      const lista = [];
      const runner = (h) => {
        lista.push(JSON.parse(JSON.stringify(h)));
        return h.fogd
          ? { kod: 0, kimenet: JSON.stringify([{ id: BUILD }]) }
          : 0;
      };
      const r = futtat(ios(), { runner, env: env(k), ir: () => {} });
      assert.deepEqual([r.kod, r.futott, lista.length], [0, true, 2]);
      assert.equal(lista[1].argv[lista[1].argv.indexOf("--id") + 1], BUILD);
      assert.ok(!lista[1].argv.includes(BUILD_ID_JELOLO));
      assert.equal(lista[1].env.EXPO_ASC_API_KEY_PATH, k.p8);
      assert.ok(
        !lista.some((h) => h.argv.some((a) => a.includes("nem-valodi-kulcs"))),
        "a kulcs tartalma soha nem argumentum",
      );
    } finally {
      rmSync(k.mappa, { recursive: true, force: true });
    }
  });

  it("ha a build kimenetéből nincs azonosító, a beküldés NEM indul (3)", () => {
    const k = kulso();
    try {
      const lista = [];
      const runner = (h) => (
        lista.push(h),
        h.fogd ? { kod: 0, kimenet: "nem json" } : 0
      );
      const r = futtat(ios(), { runner, env: env(k), ir: () => {} });
      assert.deepEqual([r.kod, lista.length], [3, 1]);
    } finally {
      rmSync(k.mappa, { recursive: true, force: true });
    }
  });

  it("a bukott build után sem indul beküldés, és a hibakód megy tovább", () => {
    const k = kulso();
    try {
      const lista = [];
      const runner = (h) => (lista.push(h), { kod: 9, kimenet: "" });
      const r = futtat(ios(), { runner, env: env(k), ir: () => {} });
      assert.deepEqual([r.kod, lista.length], [9, 1]);
    } finally {
      rmSync(k.mappa, { recursive: true, force: true });
    }
  });

  it("félig megadott kulcsnál a futás megáll (2), és semmit nem indít", () => {
    const k = kulso();
    try {
      const lista = [];
      const r = futtat(ios(), {
        runner: (h) => (lista.push(h), 0),
        env: env(k, { EXPO_ASC_ISSUER_ID: undefined }),
        ir: () => {},
      });
      assert.deepEqual([r.kod, r.futott, lista.length], [2, false, 0]);
    } finally {
      rmSync(k.mappa, { recursive: true, force: true });
    }
  });

  it("kulcs nélkül a futás a régi úton megy: egy parancs, --auto-submit, nincs fogás", () => {
    const k = kulso();
    try {
      const lista = [];
      const r = futtat(ios(), {
        runner: (h) => (lista.push(h), 0),
        env: { EXPO_TOKEN: "t", EAS_BIN: k.bin },
        ir: () => {},
      });
      assert.deepEqual([r.kod, lista.length], [0, 1]);
      assert.ok(lista[0].argv.includes("--auto-submit"));
      assert.ok(!lista[0].fogd);
    } finally {
      rmSync(k.mappa, { recursive: true, force: true });
    }
  });

  it("az összefoglaló mindkét utat kiírja a jóváhagyónak", () => {
    const sorok = osszefoglalo(ios()).join("\n");
    assert.match(sorok, /--auto-submit/);
    assert.match(
      sorok,
      /submit --platform ios --profile production --id \{\{build-id\}\}/,
    );
    assert.match(sorok, /az előző sor HELYETT/);
  });
});
