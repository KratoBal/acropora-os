import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { glob } from "node:fs/promises";
import { describe, it } from "node:test";

import {
  projectRendelesiKorlatok,
  projectValtozatMezok,
  projectUnasChannelRow,
  csatornaBemenet,
  describeCimValtozas,
  describeKepMasolas,
  describeForgottenLink,
  describeSkuLookupFailure,
  describePublication,
  MEDUSA_PROJECTION_FALLBACK_NOTICE,
  medusaClientForProjection,
  runProjectionCli,
  type ProjectionDatabase,
} from "./medusa-projection.cli.js";
import { MedusaAdminHttpError } from "./medusa-admin.client.js";
import { NO_IMAGE_ROW_BLOCK } from "./medusa-image-block.js";
import { MedusaCredentialCryptoService } from "./medusa-credential-crypto.service.js";
import { MedusaCredentialProvider } from "./medusa-credential.provider.js";
import type { MedusaConnectionRepository } from "./medusa-connection.repository.js";
import type { MedusaConnectionSettingRecord } from "./medusa-connection.types.js";

/**
 * A VETÍTÉS A TÁROLT KULCSOT HASZNÁLJA, mérve.
 *
 * A kör állítása egyetlen mondat: a vetítés a kulcs környezeti vagy parancssori
 * átadása NÉLKÜL is lefut, tehát a titok többé nem kerül a héj előzményeibe és a
 * folyamatlistába. A cím marad a környezetben, mert az nem titok.
 *
 * A VALÓDI hitelesítő-szolgáltató és a VALÓDI kliens-gyár fut ezekben a
 * tesztekben, csak a tároló sora és a `fetch` hamis. Egy saját hamis kliens
 * pontosan azt az utat nem mérné, ami itt a tét: a kulcsot ezért a KIMENŐ
 * FEJLÉCBŐL olvassuk vissza, mert az az egyetlen hely, ahol az látszik, amit a
 * kliens tényleg használt.
 */

const STORED = "sk_tarolt_kulcs_a_tarolobol";
const ENVIRONMENT_KEY = "sk_kornyezeti_tartalek";
const MASTER_KEY = Buffer.alloc(32, 5).toString("base64");

/**
 * ASZINKRON, és ez nem részletkérdés: szinkron `finally` mellett a változók
 * eltűnnének, mielőtt a mért hívás lefut. (A hitelesítő-szolgáltató specjében
 * ez egyszer már pirosra váltott, méghozzá MÁS hibakóddal, mint amit mér.)
 */
async function withEnvironment<T>(
  environment: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const before = { ...process.env };
  for (const [key, value] of Object.entries(environment))
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;

  try {
    return await run();
  } finally {
    for (const key of Object.keys(environment))
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
  }
}

/** A cím kell, a mesterkulcs kell, a titok NEM: pont ez a kör állítása. */
const withoutEnvironmentKey = {
  MEDUSA_ADMIN_URL: "https://pelda.invalid",
  MEDUSA_ADMIN_API_KEY: undefined,
  MEDUSA_CREDENTIAL_ACTIVE_KEY_VERSION: "1",
  MEDUSA_CREDENTIAL_MASTER_KEY_V1: MASTER_KEY,
};

const withEnvironmentKey = {
  ...withoutEnvironmentKey,
  MEDUSA_ADMIN_API_KEY: ENVIRONMENT_KEY,
};

function collector() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    out: {
      stdout: (value: string) => void stdout.push(value),
      stderr: (value: string) => void stderr.push(value),
    },
  };
}

/** A kimenő fejlécből visszaolvasott kulcs, nem a paraméterből. */
function recordingFetch(seenKeys: string[]): typeof fetch {
  return (async (_url: string, init?: RequestInit) => {
    const header = (init?.headers as Record<string, string> | undefined)
      ?.authorization;
    const decoded = Buffer.from(
      (header ?? "").replace(/^Basic /, ""),
      "base64",
    ).toString("utf8");
    seenKeys.push(decoded.replace(/:$/, ""));
    return {
      ok: true,
      json: async () => ({ products: [] }),
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

function provider(setting: MedusaConnectionSettingRecord) {
  const repository = {
    getSetting: async () => setting,
  } as unknown as MedusaConnectionRepository;
  return new MedusaCredentialProvider(
    repository,
    new MedusaCredentialCryptoService(),
  );
}

/** VALÓDI titkosított boríték, nem kézzel összerakott mező-halom. */
function storedSetting(): MedusaConnectionSettingRecord {
  const envelope = new MedusaCredentialCryptoService().encrypt(STORED, 1);
  return {
    id: "medusa",
    credentialMode: "DATABASE",
    credentialRevision: 1,
    encryptedApiKey: envelope.encryptedApiKey,
    encryptionIv: envelope.encryptionIv,
    authenticationTag: envelope.authenticationTag,
    keyVersion: envelope.keyVersion,
  } as unknown as MedusaConnectionSettingRecord;
}

const environmentSetting = {
  id: "medusa",
  credentialMode: "ENV_FALLBACK",
  credentialRevision: 1,
} as MedusaConnectionSettingRecord;

describe("a vetítés hitelesítő adata", () => {
  /**
   * A KÖR KULCSÁLLÍTÁSA. Környezeti kulcs SEHOL nincs, és a vetítés kliense
   * mégis elindul, a tárolt kulccsal. Ha valaki ide visszacsempészi a környezeti
   * olvasást, ez pirosra vált: a kulcs nem a paraméterből, hanem a kimenő
   * fejlécből jön vissza.
   */
  it("runs from the stored key with no environment key at all", async () => {
    const seenKeys: string[] = [];
    const { out, stdout, stderr } = collector();

    await withEnvironment(withoutEnvironmentKey, async () => {
      const client = await medusaClientForProjection(
        provider(storedSetting()),
        out,
        process.env,
        recordingFetch(seenKeys),
      );
      await client.probe();
    });

    assert.deepEqual(seenKeys, [STORED]);
    // A tartalék sora NEM szólalhat meg a tárolt úton: ha mindig megszólalna,
    // ugyanolyan használhatatlan lenne, mintha soha.
    assert.equal(stderr.join(""), "");
    assert.match(stdout.join(""), /tárolt hitelesítő adatot használom/);
    // A revízió a kulcs AZONOSSÁGA, nem a kulcs. A kulcs nem mehet kimenetre.
    assert.equal(stdout.join("").includes(STORED), false);
  });

  /**
   * A TARTALÉK MŰKÖDIK, DE NEM NÉMA. A tartalék természete, hogy működik, és
   * amíg működik, senki nem veszi észre, hogy még mindig azt használjuk.
   */
  it("says out loud when the key came from the environment", async () => {
    const seenKeys: string[] = [];
    const { out, stderr } = collector();

    await withEnvironment(withEnvironmentKey, async () => {
      const client = await medusaClientForProjection(
        provider(environmentSetting),
        out,
        process.env,
        recordingFetch(seenKeys),
      );
      await client.probe();
    });

    assert.deepEqual(seenKeys, [ENVIRONMENT_KEY]);
    assert.match(stderr.join(""), /TARTALÉK ÚT/);
    assert.equal(
      stderr.join("").includes(MEDUSA_PROJECTION_FALLBACK_NOTICE),
      true,
    );
    // A sor a VÁLTOZÓT nevezi meg, nem az értékét.
    assert.equal(stderr.join("").includes(ENVIRONMENT_KEY), false);
  });

  /**
   * A tárolt kulcs ÉRTÉKE akkor is a tárolóból jön, ha a környezetben véletlenül
   * ott áll egy másik. A vetítés útján ez a legkönnyebben elrontható pont.
   */
  it("ignores an environment key that happens to be present", async () => {
    const seenKeys: string[] = [];
    const { out, stderr } = collector();

    await withEnvironment(withEnvironmentKey, async () => {
      const client = await medusaClientForProjection(
        provider(storedSetting()),
        out,
        process.env,
        recordingFetch(seenKeys),
      );
      await client.probe();
    });

    assert.deepEqual(seenKeys, [STORED]);
    assert.equal(seenKeys.includes(ENVIRONMENT_KEY), false);
    assert.equal(stderr.join(""), "");
  });

  /**
   * SEM TÁROLT, SEM KÖRNYEZETI KULCS. A parancs egy sorral áll meg, és a sor a
   * TEENDŐT mondja meg, nem a hibakódot. Adatbázishoz itt nem nyúlunk: a
   * hitelesítő adat a termékek kikeresése ELŐTT dől el.
   */
  it("stops with one line when there is no key anywhere", async () => {
    const { out, stdout, stderr } = collector();

    /**
     * A CSATORNA-AZONOSITO AZERT ALL BE, MERT EZ A TESZT A KULCSROL SZOL.
     *
     * 2026-09-04 ota a csatorna-azonosito hianya KORABBAN allitja meg a
     * parancsot, mint a hitelesito adate -- a legolcsobb ellenorzes elol. Ha
     * itt egyik sincs beallitva, a csatorna uzenete nyerne, es ez a teszt a
     * MASIK uzenetet merne. Az allitasa nem valtozott, csak a hatoköre lett
     * pontosabb: "nincs kulcs SEHOL, de a tobbi beallitas megvan".
     */
    const code = await withEnvironment(withoutEnvironmentKey, async () =>
      runProjectionCli(["prod_teszt"], out, provider(environmentSetting), {
        MEDUSA_STOREFRONT_SALES_CHANNEL_ID: "sc_1",
      }),
    );

    assert.equal(code, 1);
    assert.equal(stderr.length, 1);
    assert.match(stderr.join(""), /nincs beállítva/);
    assert.match(stderr.join(""), /Beállítások/);
    assert.equal(stdout.join(""), "");
  });
});

/**
 * SZERKEZETI ÁLLÍTÁS: a titok többé nem olvasható közvetlenül a környezetből a
 * vetítés útján.
 *
 * Ez nem a viselkedést méri, hanem a LEFEDETTSÉGET, mint az integrációs kapu
 * specje: egy holnap született új fájl, ami visszacsempészi az env-olvasást,
 * ugyanaz a hiba lenne, csak más helyen. A lista ezért nem kézzel karbantartott.
 *
 * A KERESÉS ALAKJA a lényeg, és két alakban kell futtatni:
 *
 * 1. KÖZVETLEN olvasás (`process.env.MEDUSA_ADMIN_API_KEY`, `env.MEDUSA_...`);
 * 2. KÖZVETETT olvasás a kombinált beállítás-olvasón át
 *    (`medusaAdminConfigFromEnv(...)`), ami a címet ÉS a kulcsot is a
 *    környezetből veszi.
 *
 * A NÉVRE keresni kevés lenne: a parancs kimenete maga NEVEZI MEG a változót a
 * tartalék-sorban, tehát a puszta név ott is előfordul, ahol semmit nem
 * olvasunk. Ezért az OLVASÁS alakját keressük, nem a nevet.
 *
 * EGY KIVÉTEL SZÁNDÉKOS, és nem lelet: a hitelesítő-szolgáltató tartalék-ága,
 * mert az MAGA a tartalék.
 *
 * A KOMBINÁLT ALAKNAK VISZONT MÁR SEHOL NEM SZABAD TALÁLATOT ADNIA: a függvény
 * megszűnt, tehát az engedélyezett halmaza ÜRES. Egy üres halmaz és egy elromlott
 * keresés viszont ugyanúgy néz ki, ezért a nulla találat CSAK a két kontrollal
 * együtt jelent valamit: a fájl-oldali (a lista nem üres, és benne van a parancs
 * fájlja) és az alak-oldali (a minta, ami mindkét alakot tartalmazza, találatot
 * ad). Bármelyik hiányában a zöld nem azt mondaná, hogy nincs olvasás, hanem
 * azt, hogy nem néztük meg.
 */
const SECRET_ENV_READ =
  /(?:process\s*\.\s*)?env(?:ironment)?\s*(?:\.\s*MEDUSA_ADMIN_API_KEY|\[\s*["'`]MEDUSA_ADMIN_API_KEY)/;
const COMBINED_READER_CALL = /medusaAdminConfigFromEnv\s*\(/;

const ALLOWED_DIRECT = new Set([
  "src/integrations/medusa/medusa-credential.provider.ts",
]);
/** ÜRES, és ez az állítás: a kombinált olvasó sehol nem hívható, mert nincs. */
const ALLOWED_COMBINED = new Set<string>();
const PROJECTION_CLI = "src/integrations/medusa/medusa-projection.runner.ts";

async function medusaSources(): Promise<string[]> {
  const found: string[] = [];
  for await (const entry of glob("src/integrations/medusa/**/*.ts"))
    if (!entry.endsWith(".spec.ts")) found.push(entry.replaceAll("\\", "/"));
  return found.sort();
}

describe("a titok környezeti olvasása a vetítés útján", () => {
  /**
   * A KONTROLL A KERESÉSRE. Enélkül egy elrontott minta nulla találatot adna,
   * és a teszt zölden azt állítaná, hogy sehol nincs env-olvasás - miközben azt
   * jelentené, hogy a keresés romlott el.
   */
  it("finds both shapes in a sample that has them", () => {
    const sample = [
      "const apiKey = process.env.MEDUSA_ADMIN_API_KEY?.trim();",
      'const other = env["MEDUSA_ADMIN_API_KEY"];',
      "const config = medusaAdminConfigFromEnv(process.env);",
    ].join("\n");

    assert.equal(SECRET_ENV_READ.test(sample), true);
    assert.equal(COMBINED_READER_CALL.test(sample), true);
    // És a NÉV önmagában NEM olvasás: a tartalék-sor szövege nem találat.
    assert.equal(
      SECRET_ENV_READ.test(
        "a kulcs a MEDUSA_ADMIN_API_KEY környezeti változóból jött",
      ),
      false,
    );
  });

  it("reads the files it claims to read", async () => {
    const sources = await medusaSources();

    // Nulla találat itt zöld lenne, és pontosan azt állítaná, hogy minden
    // rendben. A parancs fájljának NÉV SZERINT benne kell lennie.
    assert.ok(
      sources.length >= 10,
      `Csak ${sources.length} forrásfájlt találtam. Ez a keresés hibája, nem a lefedettségé.`,
    );
    assert.equal(sources.includes(PROJECTION_CLI), true);
  });

  it("leaves the secret env read only where it belongs", async () => {
    const sources = await medusaSources();

    const direct = sources.filter((file) =>
      SECRET_ENV_READ.test(readFileSync(file, "utf8")),
    );
    const combined = sources.filter((file) =>
      COMBINED_READER_CALL.test(readFileSync(file, "utf8")),
    );

    assert.deepEqual(
      direct.filter((file) => !ALLOWED_DIRECT.has(file)),
      [],
      "Ezek a fájlok közvetlenül olvassák a titkot a környezetből: " +
        direct.join(", "),
    );
    assert.deepEqual(
      combined.filter((file) => !ALLOWED_COMBINED.has(file)),
      [],
      "Ezek a fájlok a kombinált beállítás-olvasón át veszik a titkot a " +
        "környezetből: " +
        combined.join(", "),
    );

    // És kimondva a lényeg: a vetítés parancsa egyik alakot sem használja.
    assert.equal(direct.includes(PROJECTION_CLI), false);
    assert.equal(combined.includes(PROJECTION_CLI), false);
  });

  /**
   * AZ ENGEDÉLY IS ELAVUL, és az elavult engedély csendben marad zöld: a szűrő
   * csak azt nézi, mi VAN a listán kívül, azt nem, hogy amit engedélyeztünk, még
   * mindig olvas-e. Egy ilyen sor fél év múlva azt állítaná egy olvasónak, hogy
   * ott env-olvasás van, holott már nincs. A kombinált olvasó törlésekor pontosan
   * ez történt volna, ezért ez az állítás nem óvatosság, hanem mért eset.
   *
   * EZ EGY NAP JOGGAL PIROSRA VÁLT, és akkor sem törölni kell. Amikor valaki a
   * tartalék utat (`ENV_FALLBACK`) ténylegesen kivezeti, a hitelesítő-szolgáltató
   * sem olvas többé env-titkot, és ez a sor pirosat ad. Az a piros NEM hiba,
   * hanem üzenet: a LISTÁT kell szűkíteni, nem a tesztet kivenni. A törlés a
   * legkézenfekvőbb reakció, és pont azt a féket venné el, ami szólt.
   */
  it("keeps no permission for a file that no longer reads the secret", async () => {
    const stale = [...ALLOWED_DIRECT].filter(
      (file) => !SECRET_ENV_READ.test(readFileSync(file, "utf8")),
    );
    const staleCombined = [...ALLOWED_COMBINED].filter(
      (file) => !COMBINED_READER_CALL.test(readFileSync(file, "utf8")),
    );

    assert.deepEqual(
      stale,
      [],
      "Ezek a fájlok engedélyt kaptak a közvetlen olvasásra, de már nem " +
        "olvasnak: " +
        stale.join(", "),
    );
    assert.deepEqual(
      staleCombined,
      [],
      "Ezek a fájlok engedélyt kaptak a kombinált olvasóra, de már nem hívják: " +
        staleCombined.join(", "),
    );
  });
});

describe("describePublication", () => {
  /**
   * A brief falszifikálási kikötése négy állítást kér, és mind a négy külön
   * tesztet kapott: a published döntésnél látszik a megfelelő indok, a
   * draftnál is, a csatorna NEVE látszik, és az AZONOSÍTÓ önmagában nem
   * helyettesíti a nevet.
   */
  it("published döntésnél az állapot, a művelet és az INDOK is látszik", () => {
    const lines = describePublication({
      status: "published",
      salesChannel: "attach",
      reason: "értékesíthető a webshopban",
      salesChannelName: "Acropora Webshop",
    });

    assert.match(lines, /publication: published/);
    assert.match(lines, /sales channel: attached -> Acropora Webshop/);
    assert.match(lines, /reason: értékesíthető a webshopban/);
  });

  it("draft döntésnél ugyanaz a három sor, a saját indokával", () => {
    const lines = describePublication({
      status: "draft",
      salesChannel: "detach",
      reason: "nincs webshopos értékesítésre jelölve",
      salesChannelName: "Acropora Webshop",
    });

    assert.match(lines, /publication: draft/);
    assert.match(lines, /sales channel: detached -> Acropora Webshop/);
    assert.match(lines, /reason: nincs webshopos értékesítésre jelölve/);
  });

  it("a csatorna NEVE lekötésnél is látszik", () => {
    /**
     * Az első változatom itt elhagyta a nevet, azzal, hogy odatartozást
     * sugallna. Gyengébb érv annál, amit elveszít: a lekötés ugyanolyan
     * művelet egy csatornán, mint a hozzákötés, és aki egy MÁSIK bolt
     * csatornájáról köt le egy terméket, annak ugyanúgy látnia kell, melyikről.
     */
    assert.match(
      describePublication({
        status: "draft",
        salesChannel: "detach",
        reason: "a termék inaktív",
        salesChannelName: "Valaki más boltja",
      }),
      /detached -> Valaki más boltja/,
    );
  });

  it("az AZONOSÍTÓ önmagában nem helyettesíti a nevet", () => {
    /**
     * A brief kikötése, és ez az egyetlen hely, ahol egy LÉTEZŐ, de nem a
     * miénk csatorna kiderülhet: a hívás sikerül, a tesztek zöldek, és csak
     * az olvasható név mondja meg, hogy nem oda írtunk, ahova hittük.
     */
    const lines = describePublication({
      status: "published",
      salesChannel: "attach",
      reason: "értékesíthető a webshopban",
      salesChannelName: "Valaki más boltja",
    });

    assert.match(lines, /Valaki más boltja/);
    assert.doesNotMatch(
      lines,
      /^sales channel: attached -> sc_/m,
      "azonosító nem állhat a név helyén",
    );
  });
});

/**
 * KÉT ÁLLAPOT, KÉT TEENDŐ, KÉT MONDAT.
 *
 * A régi üzenet („nincs ilyen cikkszámú aktív változat") IGAZ volt, de két
 * különböző állapotot fedett, és a teendő nem ugyanaz. A lekérdezés mindkettőt
 * megmérte - csak eldobtuk a különbséget, mielőtt kiírtuk volna.
 */
describe("A cikkszám-keresés két sikertelen esete", () => {
  it("a nem létező cikkszám egyszerű mondatot kap", () => {
    const text = describeSkuLookupFailure("teszt0001", "no-such-sku");
    assert.match(text, /nincs ilyen cikkszámú változat/);
    assert.ok(
      !text.includes("INAKTÍV"),
      "a nem létező cikkszámnál nincs mit aktiválni",
    );
  });

  it("az inaktív változat a MÁSIK teendőt nevezi meg", () => {
    const text = describeSkuLookupFailure("teszt0001", "variant-inactive");
    assert.match(text, /INAKTÍV/);
    assert.match(text, /A cikkszám tehát jó/);
    assert.match(text, /aktiválása/);
  });

  it("a két mondat különbözik, különben a szétválasztás semmit nem ér", () => {
    assert.notEqual(
      describeSkuLookupFailure("x", "no-such-sku"),
      describeSkuLookupFailure("x", "variant-inactive"),
    );
  });
});

/**
 * A HIANY-SOROK CSATORNAJA, SZERKEZETI ALLITASSAL.
 *
 * MIERT NEM VISELKEDESI: ezek a sorok MINDKET parancs torzseben allnak, es a
 * keszlet-parancs torzse tovabbra is a `prisma`-t veszi MODUL-SZINTU importbol.
 * A vetites-parancs a `db` parameter ota merheto (2026-09-04), a keszlete nem --
 * egy viselkedesi allitas tehat csak az egyik felet fedne.
 *
 * MIT VED: egy utemezett futast burkolo szkript gyakran a STDERR JELENLETET
 * olvassa hibanak, akkor is, ha a kilepesi kod nulla. A hianyzo lekepezes es a
 * hianyzo keszlet-sor viszont NEM bukas -- egyik sem noveli a `failed`
 * szamlalot --, tehat a stderr-en egy egeszseges futas riasztasnak latszana.
 * Amig a kategoria-betoltes nincs kesz, ez MINDEN erintett termeknel megtortenne.
 *
 * A MINTA A PRETTIER ALAKJARA ILLESZKEDIK, es ezert kell hozza a darabszam-
 * kontroll: ha a formazas valaha mast ad, a nulla talalat ugy nezne ki, mint egy
 * tiszta eredmeny. A nevezot tehat allitjuk, nem csak a szamlalot.
 */
const MISSING_REPORTER_CALL =
  /out\.(stdout|stderr)\(\s*`\$\{(describeMissing\w+)\(/g;

/**
 * A VETITES TORZSE 2026-09-04 ota a FUTTATOBAN all. Ez a lista KEZZEL irt: a
 * kiemeles utan a regi nevre mutatva egy belepesi pontot merne, amiben nulla
 * hiany-sor all -- es a nevezo-kontroll (`calls.length === 3`) pontosan ezert
 * van itt.
 */
const PROJECTION_COMMANDS = [
  "src/integrations/medusa/medusa-projection.runner.ts",
  "src/integrations/medusa/medusa-inventory.cli.ts",
];

function missingReporterCalls(): { channel: string; reporter: string }[] {
  const found: { channel: string; reporter: string }[] = [];
  for (const file of PROJECTION_COMMANDS)
    for (const match of readFileSync(file, "utf8").matchAll(
      MISSING_REPORTER_CALL,
    ))
      found.push({ channel: match[1]!, reporter: match[2]! });
  return found;
}

describe("which channel a missing-data line goes to", () => {
  /**
   * A KONTROLL A MINTARA, MINDKET IRANYBAN. Enelkul egy elromlott minta nulla
   * talalatot adna, es a teszt zolden azt allitana, hogy sehol nincs stderr.
   */
  it("recognises both channels in a sample that has them", () => {
    const sample = [
      "      out.stderr(`${describeMissingCategoryMapping(id, missing)}\\n`);",
      "      out.stdout(`${describeMissingStockRow(sku, name)}\\n`);",
    ].join("\n");

    const seen = [...sample.matchAll(MISSING_REPORTER_CALL)].map(
      (match) => match[1],
    );
    assert.deepEqual(seen, ["stderr", "stdout"]);
  });

  it("reads the calls it claims to read", () => {
    const calls = missingReporterCalls();

    // A NEVEZO: ket parancs, HAT hiany-jelzessel (a vetitesben kategoria, marka,
    // hasonlo ES kiegeszito kapcsolat es a csomag-osszetevo, a keszlet-parancsban a hianyzo sor). Ha
    // ez nulla lenne, a csatorna-allitas nem a kodrol szolna, hanem a sajat
    // mintajarol.
    //
    // A SZAM BEEGETVE ALL, ES EZ SZANDEKOS: ha valaki uj hiany-jelzest vesz
    // fel, EZ a sor pirosodik ki, es akkor kell eldontenie, melyik csatornara
    // valo. Egy `toBeGreaterThan(0)` alaku also korlat ezt atengedne.
    assert.equal(calls.length, 6);
    assert.deepEqual(calls.map((call) => call.reporter).sort(), [
      "describeMissingAccessoryMapping",
      "describeMissingBrandMapping",
      "describeMissingCategoryMapping",
      "describeMissingPackageComponents",
      "describeMissingSimilarMapping",
      "describeMissingStockRow",
    ]);
  });

  it("keeps every missing-data line on stdout", () => {
    const stderrLines = missingReporterCalls().filter(
      (call) => call.channel === "stderr",
    );

    assert.deepEqual(
      stderrLines.map((call) => call.reporter),
      [],
      "A hiányzó adat nem bukás: a stderr ebben a két parancsban a valódi bukásoké, amik a failed számlálót is növelik.",
    );
  });
});

/**
 * A TORLES MONDATA KET ESETET KULONBOZTET MEG, NEM CSAK KET SZAMOT MOND.
 *
 * A nulla eset ket okbol allhat elo, es a masodik NEMA: vagy a termek eleve nem
 * volt lekepezve (rendben), vagy a keresesi kulcs csuszott el, es a lekepezes
 * OTT MARADT. A regi szoveg mindkettore azt allitotta, hogy "lekepezes torolve
 * (0 sor)" -- kijelentette a torlest.
 */
describe("what the forget branch says it did", () => {
  it("reports the rows when there was something to delete", () => {
    const sor = describeForgottenLink("prod_1", 2);

    assert.match(sor, /leképezés törölve \(2 sor\)/);
    assert.match(sor, /A termék érintetlen/);
  });

  /** EZ AZ ALLITAS: nulla sornal a mondat NEM allithatja, hogy torolt. */
  it("does not claim a deletion when nothing was deleted", () => {
    const sor = describeForgottenLink("prod_1", 0);

    assert.match(sor, /NEM volt leképezése/);
    assert.equal(/törölve/.test(sor), false);
    // A "0 sor" alak sem jelenhet meg: az ugy hangzik, mintha megtortent volna.
    assert.equal(sor.includes("0 sor"), false);
  });
});

/**
 * A TERMEK-KULCS IS EGY HELYEN ALL, ugyanugy, mint a kategoriae.
 *
 * Murena merte fel a szetcsuszast: a link-tarolo sajat konstansokat tartott, a
 * parancs torlo aga INLINE literalokat. Ma mindketto "Product"-ot mondott, de
 * egy elgepeles ott NEM hibazna -- a `deleteMany` nulla sort erintene.
 */
describe("the product link's lookup key", () => {
  const PRODUCT_LITERAL = /["']Product["']/;
  const LINK_REPOSITORY =
    "src/integrations/medusa/medusa-product-link.repository.ts";

  it("finds the literal in a sample that has it", () => {
    assert.equal(PRODUCT_LITERAL.test('entityType: "Product",'), true);
    assert.equal(
      PRODUCT_LITERAL.test('const ENTITY_TYPE = "Product" as const;'),
      true,
    );
    assert.equal(PRODUCT_LITERAL.test("a `Product` tabla"), false);
  });

  it("keeps it in one file, and everyone else calls the constant", async () => {
    const sources = await medusaSources();
    assert.ok(sources.length >= 10);
    assert.equal(sources.includes(LINK_REPOSITORY), true);

    const sajatLiteral = sources.filter((file) =>
      PRODUCT_LITERAL.test(
        readFileSync(file, "utf8")
          .split("\n")
          .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
          .join("\n"),
      ),
    );

    assert.deepEqual(
      sajatLiteral,
      [LINK_REPOSITORY],
      `Ezek a fájlok saját literált tartanak a közös kulcs helyett: ${sajatLiteral.join(", ")}`,
    );
  });
});

/**
 * A KEP-BEKOTES SZERKEZETI ALLITASSAL, UGYANABBOL AZ OKBOL, MINT A HIANY-SOROK.
 *
 * AZ INDOK ATIRVA, MERT A SAJAT VALTOZASOM TETTE HAMISSA. Ez a bekezdes
 * korabban azt mondta, hogy a torzsnek nem lehet teszt-duplat adni, tehat
 * viselkedesi allitas nem irhato ra. A `db` parameter (2026-09-04) ezt
 * megszuntette.
 *
 * A KOVETKEZTETES VISZONT VALTOZATLAN, ES UJRAMERVE ALL: ugyanaz a rontas
 * (`images: publishedImageUrls && null`) ma is EGYETLEN viselkedesi allitast sem
 * dont pirosra -- csak ezt a szerkezetit (2133 lefutott teszt, 1 piros, es az a
 * piros ez a fajl). Az ok mas: a torzs-teszt egyik esete sem VISZ KI kepet a
 * boltba, mert a masolo es a publikalo ket kulon memoriabeli tarolot kap.
 * (A korabbi meres 1982 lefutott teszt mellett keszult, masik bazison.)
 *
 * AMIT EZ VED: hogy a vetites a KIVITT bolti URL-eket kapja, ne `null`-t. A
 * `null` ma is helyes ertek (akkor a mezo kimarad), es epp ezert nema: egy
 * elvagott bekotes utan a parancs HIBATLANUL fut le, csak sosem vinne kepet.
 */
const KEP_MEZO = /images:\s*([A-Za-z0-9_?.]+)\s*,/g;

function imageFieldArguments(): string[] {
  return [
    ...readFileSync(PROJECTION_COMMANDS[0]!, "utf8").matchAll(KEP_MEZO),
  ].map((match) => match[1]!);
}

describe("a vetítés kép-mezője a kivitt URL-eket kapja", () => {
  /** A KONTROLL A MINTARA: egy mintan, ami biztosan tartalmazza. */
  it("felismeri a mezőt egy mintában", () => {
    const sample = "        images: valami,\n        images: null,\n";
    assert.deepEqual(
      [...sample.matchAll(KEP_MEZO)].map((m) => m[1]),
      ["valami", "null"],
    );
  });

  it("a parancsban PONTOSAN egy kép-mező áll, és nem `null`", () => {
    const args = imageFieldArguments();

    // A NEVEZO: ha ez nulla lenne, az allitas a sajat mintajarol szolna.
    assert.equal(args.length, 1, "nem egy kép-mező áll a parancsban");
    assert.notEqual(
      args[0],
      "null",
      "a kép-bekötés el van vágva: a vetítés sosem kapna képet",
    );
  });
});

describe("projectUnasChannelRow", () => {
  /**
   * A HAT MEZO NEV SZERINT, ES AZ EGYETLEN ATNEVEZES KULON ALLITASSAL.
   *
   * Ot mezo neve valtozatlan, a hatodike NEM: a csatorna-soron `productUrl`, a
   * vetites bemeneten `unasProductUrl`. Egy `deepEqual` a hat mezore ezt is
   * fedne, de nem MONDANA MEG, melyik romlott el -- ezert all az atnevezes
   * kulon allitasban.
   */
  it("mind a hat mezot atviszi, nev szerint", () => {
    const eredmeny = projectUnasChannelRow({
      slug: "cim",
      seoRobots: "noindex",
      seoTitle: "Cim",
      seoDescription: "Leiras",
      seoKeywords: "egy, ketto",
      productUrl: "https://bolt.test/lap",
    });

    assert.equal(eredmeny.slug, "cim");
    assert.equal(eredmeny.seoRobots, "noindex");
    assert.equal(eredmeny.seoTitle, "Cim");
    assert.equal(eredmeny.seoDescription, "Leiras");
    assert.equal(eredmeny.seoKeywords, "egy, ketto");
  });

  it("a productUrl mezobol unasProductUrl lesz, es a ket nev nem keveredik", () => {
    const eredmeny = projectUnasChannelRow({
      slug: null,
      seoRobots: null,
      seoTitle: null,
      seoDescription: null,
      seoKeywords: null,
      productUrl: "https://bolt.test/lap",
    });

    assert.equal(eredmeny.unasProductUrl, "https://bolt.test/lap");
    // A slug MAS fogalom: az lesz a cel oldali handle, ez a regi lap cime.
    assert.equal(eredmeny.slug, null);
  });

  /**
   * A HIANYZO SOR NEM HIBAALLAPOT: egy termeknek nem kotelezo UNAS-csatorna
   * sora lennie. Enelkul az allitas nelkul egy kivetelt dobo valtozat is
   * atmenne, mert a tobbi teszt mindig ad sort.
   */
  it("hianyzo sornal mind a hat ertek null, kivetel nelkul", () => {
    const eredmeny = projectUnasChannelRow(undefined);

    assert.deepEqual(eredmeny, {
      slug: null,
      seoRobots: null,
      seoTitle: null,
      seoDescription: null,
      seoKeywords: null,
      unasProductUrl: null,
    });
  });
});

describe("csatornaBemenet (SEO P0 PR 7d)", () => {
  /**
   * MI PIROSIT: kapcsoló nélkül is a WEBSHOP-slug lesz a handle; kapcsolóval a
   * SEO-mezők is a WEBSHOP-sorból jönnek; a slug nélküli termék handle-je
   * eltűnik; a sorok sorrendje számít.
   */
  const sor = (
    channel: string,
    slug: string | null,
    seoTitle: string | null,
  ) => ({
    channel,
    slug,
    seoRobots: null,
    seoTitle,
    seoDescription: null,
    seoKeywords: null,
    productUrl: channel === "UNAS" ? "https://shop.test/Regi" : null,
  });
  const sorok = [sor("WEBSHOP", "uj-slug", null), sor("UNAS", "Regi", "Cim")];

  it("kapcsoló nélkül a mai: a UNAS-sor slugja és SEO-ja", () => {
    const b = csatornaBemenet(sorok, {});
    assert.equal(b.slug, "Regi");
    assert.equal(b.seoTitle, "Cim");
    assert.equal(b.unasProductUrl, "https://shop.test/Regi");
  });

  it("kapcsolóval a slug a WEBSHOP-sorból, a többi a UNAS-ból, sorrendtől függetlenül", () => {
    for (const s of [sorok, [...sorok].reverse()]) {
      const b = csatornaBemenet(s, { MEDUSA_HANDLE_FROM_WEBSHOP_SLUG: "true" });
      assert.equal(b.slug, "uj-slug");
      assert.equal(b.seoTitle, "Cim");
      assert.equal(b.unasProductUrl, "https://shop.test/Regi");
    }
  });

  it("kapcsolóval, WEBSHOP-slug nélkül a mai handle marad", () => {
    const b = csatornaBemenet([sor("UNAS", "Regi", null)], {
      MEDUSA_HANDLE_FROM_WEBSHOP_SLUG: "true",
    });
    assert.equal(b.slug, "Regi");
  });
});

describe("projectValtozatMezok", () => {
  it("atviszi a mertekegyseget es a masodlagos egyseget", () => {
    const eredmeny = projectValtozatMezok({
      unit: "ml",
      secondaryUnit: "karton",
      secondaryUnitFactor: { toString: () => "12" },
    });

    assert.equal(eredmeny.unit, "ml");
    assert.equal(eredmeny.secondaryUnit, "karton");
  });

  /**
   * A SZORZO SZOVEGGE ALAKITASA AZ EGYETLEN NEM TRIVIALIS LEPES, es ezert all
   * kulon allitasban: a Prisma `Decimal` alakja HAT tizedest tart, es egy
   * szam-konverzio csendben kerekitene. A `toString` a TAROLT erteket adja.
   */
  it("a szorzot a tarolt alakjaban viszi at, nem szamma alakitva", () => {
    const eredmeny = projectValtozatMezok({
      unit: null,
      secondaryUnit: null,
      secondaryUnitFactor: { toString: () => "12.500000" },
    });

    assert.equal(eredmeny.secondaryUnitFactor, "12.500000");
  });

  it("hianyzo valtozatnal mind a harom ertek null", () => {
    assert.deepEqual(projectValtozatMezok(undefined), {
      unit: null,
      secondaryUnit: null,
      secondaryUnitFactor: null,
    });
  });
});

describe("projectRendelesiKorlatok", () => {
  it("atviszi a harom korlatot a tukorbol", () => {
    const eredmeny = projectRendelesiKorlatok({
      minimumOrderQuantity: { toString: () => "2" },
      maximumOrderQuantity: { toString: () => "50" },
      orderQuantityStep: { toString: () => "5" },
    });

    assert.equal(eredmeny.minimumOrderQuantity, "2");
    assert.equal(eredmeny.maximumOrderQuantity, "50");
    assert.equal(eredmeny.orderQuantityStep, "5");
  });

  /**
   * A TAROLT PONTOSSAG, UGYANABBOL AZ OKBOL, MINT A MASODLAGOS EGYSEG
   * SZORZOJANAL: az oszlop `Decimal(19, 6)`, tehat HAT tizedest tart, es egy
   * szam-konverzio csendben kerekitene. A lepeskoz epp az a mezo, ahol ez
   * szamit: a mert adatban kimert, meroedenybol adagolt tetelek allnak rajta.
   */
  it("a lepeskozt a tarolt alakjaban viszi at, nem szamma alakitva", () => {
    const eredmeny = projectRendelesiKorlatok({
      minimumOrderQuantity: null,
      maximumOrderQuantity: null,
      orderQuantityStep: { toString: () => "0.250000" },
    });

    assert.equal(eredmeny.orderQuantityStep, "0.250000");
  });

  /**
   * A TUKOR-SOR HIANYA NEM HIBA: a `unasSnapshot` relacio ELHAGYHATO, tehat egy
   * termeknek egyszeruen nem lehet tukre. Ilyenkor mind a harom `null`, es a
   * vetites oldalan ebbol az kovetkezik, hogy a kulcsok ki sem mennek.
   */
  /**
   * AZ OS SAJAT KORLATA ELOBB, MEZONKENT (acrobot 77810): a kimondott minimum es lepeskoz felulirja a tukret, az ures sajat ertek a tukret hagyja,
   * a maximumnak nincs sajat mezoje.
   */
  it("az OS sajat korlatja mezonkent elobb all a tukornel; az ures sajat ertek a tukret hagyja", () => {
    const tukor = {
      minimumOrderQuantity: { toString: () => "100" },
      maximumOrderQuantity: { toString: () => "400" },
      orderQuantityStep: { toString: () => "100" },
    };
    assert.deepEqual(
      projectRendelesiKorlatok(tukor, {
        ownMinimumOrderQuantity: { toString: () => "1.000000" },
        ownOrderQuantityStep: { toString: () => "1.000000" },
      }),
      {
        minimumOrderQuantity: "1.000000",
        maximumOrderQuantity: "400",
        orderQuantityStep: "1.000000",
      },
    );
    assert.deepEqual(
      projectRendelesiKorlatok(tukor, {
        ownMinimumOrderQuantity: { toString: () => "1" },
        ownOrderQuantityStep: null,
      }),
      {
        minimumOrderQuantity: "1",
        maximumOrderQuantity: "400",
        orderQuantityStep: "100",
      },
    );
    assert.deepEqual(
      projectRendelesiKorlatok(null, {
        ownMinimumOrderQuantity: null,
        ownOrderQuantityStep: { toString: () => "5" },
      }),
      {
        minimumOrderQuantity: null,
        maximumOrderQuantity: null,
        orderQuantityStep: "5",
      },
    );
  });

  it("tukor nelkul mind a harom ertek null", () => {
    assert.deepEqual(projectRendelesiKorlatok(null), {
      minimumOrderQuantity: null,
      maximumOrderQuantity: null,
      orderQuantityStep: null,
    });
    assert.deepEqual(projectRendelesiKorlatok(undefined), {
      minimumOrderQuantity: null,
      maximumOrderQuantity: null,
      orderQuantityStep: null,
    });
  });
});

/**
 * A REGI-UJ CIM PAR A KIMENETEN.
 *
 * A kisbetusites EGYIRANYU: az uj alakbol a regit nem lehet visszafejteni. Ha
 * ez a sor nem keszul el a futassal EGYUTT, az atiranyitasoknak kesobb nem lesz
 * forrasa -- a lista nem "kesobb is eloall", hanem elveszik.
 */
describe("a bolti cim valtozasa a kimeneten", () => {
  it("kiirja a regi es az uj cimet", () => {
    assert.equal(
      describeCimValtozas({
        regi: "Aqua-Illumination-Prime-HD-LED-panel",
        uj: "aqua-illumination-prime-hd-led-panel",
      }),
      "      CIM: Aqua-Illumination-Prime-HD-LED-panel -> aqua-illumination-prime-hd-led-panel\n",
    );
  });

  it("URES sort ad, ha nincs mit atiranyitani", () => {
    /*
      Ket eset: nincs uj cim (a bolt a nevbol kepez), vagy a ket cim AZONOS --
      olyankor a regi tovabbra is mukodik. A mai adaton az utobbi 14 termek.

      MI PIROSIT: ha a fuggveny minden termekre adna sort. Akkor a naploban
      olyan cimek is "valtozaskent" allnanak, amikkel nincs teendo, es a
      szurest vegzo ember 1798 helyett 1812 sorral szamolna.
    */
    assert.equal(describeCimValtozas(null), "");
  });
});

/**
 * A MESTER-MASOLAS LATHATOSAGA.
 *
 * A masolas nem forditható vissza konnyen: 3426 kep utan egy rossz futast
 * fajlonkent kellene rendezni. Az elso futasnak tehat KOZBEN kell latszania.
 */
describe("a mester athozasa a kimeneten", () => {
  it("kiirja, hany kep kerult at", () => {
    assert.equal(
      describeKepMasolas({ copied: 3, alreadyStored: 0, failed: [] }),
      "      MESTER: 3 kép áthozva\n",
    );
  });

  it("a BUKAST kulon szamban mondja, nem a sikerbe olvasztva", () => {
    /*
      MI PIROSIT: ha a bukas a sikerrel egy szamban allna. Akkor egy csendben
      fogyo keszlet ugy nezne ki, mint egy kesz munka -- pedig a sor valtozatlan
      maradt, es a kovetkezo futas ujra probalja.
    */
    const sor = describeKepMasolas({
      copied: 2,
      alreadyStored: 1,
      failed: [{ imageId: "kep-1", url: "x", reason: "404" }],
    });
    assert.ok(sor.includes("2 kép áthozva"), sor);
    assert.ok(sor.includes("1 már megvolt"), sor);
    assert.ok(sor.includes("1 NEM sikerült"), sor);
  });

  it("minden bukott kepnel ott all a cime es az oka", () => {
    const sor = describeKepMasolas({
      copied: 0,
      alreadyStored: 0,
      failed: [
        { imageId: "kep-1", url: "https://regi.test/a.jpg", reason: "404" },
        { imageId: "kep-2", url: "https://regi.test/b.jpg", reason: "nem kép" },
      ],
    });
    assert.equal(
      sor,
      "      MESTER: 0 kép áthozva, 2 NEM sikerült (a sor változatlan)\n" +
        "        https://regi.test/a.jpg: 404\n" +
        "        https://regi.test/b.jpg: nem kép\n",
    );
  });

  it("URES sor, ha nem tortent semmi", () => {
    /*
      Ugyanaz a szabaly, mint a tobbi zaro sornal: egy allando "0 kep athozva"
      minden termeknel ott allna, es epp attol nem venne eszre senki, amikor NEM
      nulla. A `null` az az eset, amikor a masolo el sem indult.
    */
    assert.equal(describeKepMasolas(null), "");
    assert.equal(
      describeKepMasolas({ copied: 0, alreadyStored: 5, failed: [] }),
      "",
    );
  });
});

/**
 * A TOVABBDOBOTT HTTP-HIBA IS A STATUSZT MONDJA, NEM A TORZSET.
 *
 * Ez volt a masodik ut, amit nautilus megtalalt (2026-09-04): a kapcsolodas
 * catch-aga ket hibatipust ismert, es MINDEN mast tovabbdobott. A parancs
 * belepesi pontja korul viszont nincs `try/catch`, tehat egy
 * `MedusaAdminHttpError` KEZELETLEN kivetelkent allt meg -- es a Node a teljes
 * stack trace-t kiirja, benne az `error.message` ertekevel, ami a valasz elso
 * 500 karakteret is viszi.
 *
 * A `describeMedusaFailure` vedelme tehat allt; csak EZEN az uton nem ment at
 * semmi.
 */
describe("a kapcsolodas HTTP-hibaja", () => {
  const TITOK =
    '{"message":"Unauthorized","echoed":"sk_test_titok123","detail":"belso reszlet"}';

  function dobojProvider() {
    const repository = {
      getSetting: async () => {
        throw new MedusaAdminHttpError(401, TITOK);
      },
    } as unknown as MedusaConnectionRepository;
    return new MedusaCredentialProvider(
      repository,
      new MedusaCredentialCryptoService(),
    );
  }

  it("HIBAKODDAL all meg, nem osszeomlassal, es a torzs nem megy ki", async () => {
    /*
      MI PIROSIT: az uj ag kivetele. Akkor a hivas TOVABBDOBNA, a
      `runProjectionCli` kivetellel szallna el, es a teszt nem egy kodot kapna,
      hanem egy dobott hibat -- a valodi futasban pedig a Node kiirna a teljes
      stack trace-t a torzzsel egyutt.
    */
    const { out, stdout, stderr } = collector();

    /** Ugyanaz az ok, mint fent: ez a teszt a HTTP-hibarol szol, nem a csatornarol. */
    const code = await runProjectionCli(["prod_teszt"], out, dobojProvider(), {
      MEDUSA_STOREFRONT_SALES_CHANNEL_ID: "sc_1",
    });

    assert.equal(code, 1);
    assert.match(stderr.join(""), /HTTP 401/);
    assert.equal(stderr.join("").includes("sk_test_titok123"), false);
    assert.equal(stderr.join("").includes("belso reszlet"), false);
    assert.equal(stderr.join("").includes("MEDUSA_ADMIN_HTTP"), false);
    assert.equal(stdout.join(""), "");
  });
});

/**
 * A CLI TORZSE, ADATBAZIS NELKUL MERVE.
 *
 * MIERT MOST: a torzsben 304 sor erdemi kod all, es eddig EGYETLEN teszt hivta --
 * az is csak a hitelesites-hianyos agat, ami az adatbazisig el sem jut. A
 * kovetkezo lepes ennek a torzsnek a kiemelese egy szolgaltatasba, es egy
 * mozgatas helyesseget nem a diff bizonyitja, hanem az, hogy UGYANAZ a bemenet
 * UGYANAZT a kimenetet adja utana is.
 *
 * MIERT A KET IRO HIVAS KAP KULON ALLITAST: a torzs nyolc adatbazis-hivasabol
 * ketto IR (`externalReference.deleteMany` es `productImage.update`). Egy iro
 * kod mozgatasa mas kockazat, mint egy olvasoe: ha egy torles rossz helyre
 * kerul, az nem hibauzenetkent jelentkezik, hanem hianyzo lekepezeskent, es
 * utolag nem visszafejtheto.
 *
 * A DUPLA PARAMETEREN MEGY, NEM MODUL-MOCKOLASSAL. Merve (2026-09-04): a
 * `mock.module` ezen a futtaton nem elerheto -- kiserleti kapcsolot varna, es a
 * teszt-parancs nem adja meg --, es a repo sehol nem hasznalja. A parameter
 * viszont a repo sajat mintaja: a `credentials` melletti megjegyzes szo szerint
 * ezt mondja, hogy "adatbazis nelkul is merheto legyen".
 */
describe("runProjectionCli -- a torzs, adatbazis nelkul", () => {
  /**
   * EGY TERMEK, ES A MEZOI PONTOSAN AZOK, AMIKET A TORZS `select`-je KER.
   *
   * A `variants` alapertelmezesben egy AKTIV valtozatot hoz sku-val: a vetites
   * `primarySku` nelkul meg sem indul (`stopped`), tehat egy ures lista nem a
   * fo utat merne.
   */
  function termek(overrides: Record<string, unknown> = {}) {
    return {
      id: "prod-1",
      name: "Teszt termék",
      description: null,
      descriptionLong: null,
      catalogAuthority: "ACROPORA",
      isActive: true,
      webshopSellable: true,
      brandId: null,
      variants: [
        {
          isActive: true,
          sku: "SKU-1",
          manufacturerPartNumber: null,
          unit: null,
          secondaryUnit: null,
          secondaryUnitFactor: null,
        },
      ],
      unasSnapshot: null,
      categories: [],
      storeCategories: [],
      channelListings: [],
      images: [],
      // a kep-blokkolas mostani allapota a soron: alapbol nincs blokk
      medusaImageBlockReason: null,
      medusaImageBlockDetails: null,
      ...overrides,
    };
  }

  /**
   * AZ ADATBAZIS-DUPLA MINDEN HIVAST FELIR, es a felirt lista MAGA az allitas
   * targya: nem azt merjuk, hogy a torzs "lefutott", hanem hogy MELYIK sort
   * irta, MILYEN feltetellel.
   *
   * A `productImage.update` es az `externalReference.deleteMany` a KET IRO
   * hivas -- a tobbi olvas.
   */
  function adatbazis(
    sor: Record<string, unknown> = termek(),
    overrides: Record<string, unknown> = {},
  ) {
    const hivasok: { metodus: string; args: unknown }[] = [];
    const vonalkodSorok: unknown[] = [];
    const db = {
      product: {
        findMany: async (args: unknown) => {
          hivasok.push({ metodus: "product.findMany", args });
          return [];
        },
        findUnique: async (args: unknown) => {
          hivasok.push({ metodus: "product.findUnique", args });
          /*
            A BEAGYAZOTT `where` ALKALMAZASA A BESOROLASOKRA -- ES CSAK ARRA.

            MIERT KELL: a vetites azt keri, hogy MINDEN besorolas jojjon
            (`categories: { select: { categoryId: true } }`, where NELKUL). Ha
            valaki elsodlegesre szukiti, a WYSIWYG halmaz csendben zsugorodik.
            Eddig ezt CSAK forras-szoveg orizte, es lemertem, hogy a szukites
            egyetlen viselkedes-allitast sem dont meg: a dupla a fixturat
            VALTOZATLANUL adta vissza, tehat a `where` nem is latszott.

            MIERT NEM TOBB: ez nem a Prisma utanzasa. Egyetlen szurot alkalmaz,
            azt, amirol az allitas szol -- es csak ha a hivo KERTE. `where`
            nelkul a viselkedes beture a regi, tehat a meglevo esetek nem
            mozdulnak.
          */
          const valasztas = (
            args as {
              select?: { categories?: { where?: Record<string, unknown> } };
            }
          ).select?.categories;
          const szuro = valasztas?.where;
          if (!szuro) return sor;
          const besorolasok = (
            sor as { categories?: Record<string, unknown>[] }
          ).categories;
          if (!besorolasok) return sor;
          return {
            ...sor,
            categories: besorolasok.filter((egy) =>
              Object.entries(szuro).every(
                ([kulcs, ertek]) => egy[kulcs] === ertek,
              ),
            ),
          };
        },
        /**
         * A KEP-BLOKKOLAS OKA A TERMEK SORARA.
         *
         * MERVE, ES EZERT ALL ITT: amig ez a metodus hianyzott, a torzs
         * `db.product.update is not a function` hibaval hasalt el, a hivo
         * `try/catch`-e elnyelte, es MIND A 2310 teszt zold maradt. Egy
         * hianyzo dupla-metodus egy elnyelt hiba mogott lathatatlan.
         */
        update: async (args: unknown) => {
          hivasok.push({ metodus: "product.update", args });
          return sor;
        },
      },
      /*
        A SZÁLLÍTÁS FORRÁSAI A LÉTREHOZÁSKOR (kártya 2a7f2313): üresen, tehát
        a termék korlátozás nélkül megy ki. Ha hiányoznának, az osztály
        kiírása elhasalna, és a hiba csak a kimenet egy sorában látszana.
      */
      productCategory: { findMany: async () => [] },
      productShippingProfile: { findMany: async () => [] },
      unasProductSnapshot: { findMany: async () => [] },
      externalReference: {
        findMany: async (args: unknown) => {
          hivasok.push({ metodus: "externalReference.findMany", args });
          return [];
        },
        /** A lekepezes-kereso: `null` azt jelenti, hogy a termek MEG NINCS kint. */
        findUnique: async (args: unknown) => {
          hivasok.push({ metodus: "externalReference.findUnique", args });
          return null;
        },
        create: async (args: unknown) => {
          hivasok.push({ metodus: "externalReference.create", args });
          return {
            entityId: "prod-1",
            externalId: "prod_medusa_1",
            lastSyncedAt: new Date("2026-01-01T00:00:00.000Z"),
          };
        },
        deleteMany: async (args: unknown) => {
          hivasok.push({ metodus: "externalReference.deleteMany", args });
          return { count: 1 };
        },
      },
      productVariant: {
        count: async (args: unknown) => {
          hivasok.push({ metodus: "productVariant.count", args });
          return 0;
        },
      },
      /** A változatok vonalkódja (SEO P0 PR 4): alapból nincs sor. */
      productBarcode: {
        findMany: async (args: unknown) => {
          hivasok.push({ metodus: "productBarcode.findMany", args });
          return vonalkodSorok;
        },
        count: async (args: unknown) => {
          hivasok.push({ metodus: "productBarcode.count", args });
          return 1;
        },
      },
      productImage: {
        findMany: async (args: unknown) => {
          hivasok.push({ metodus: "productImage.findMany", args });
          return [];
        },
        update: async (args: unknown) => {
          hivasok.push({ metodus: "productImage.update", args });
          return {};
        },
      },
      /**
       * A KATEGORIA-FA, A WYSIWYG RESZFAHOZ.
       *
       * URES FA az alapertelmezes, tehat egyetlen termek sem egyedi darab --
       * ez a mai allapot a legtobb terméknel. Aki a jelzot akarja merni, ezt
       * `overrides`-szal csereli.
       *
       * A hivas a LISTABA is bekerul, mert a szama szamit: futasonkent EGY
       * lekerdezes, nem termekenkent egy.
       */
      category: {
        findMany: async (args: unknown) => {
          hivasok.push({ metodus: "category.findMany", args });
          return [];
        },
      },
      /**
       * A GONDOZOTT KAPCSOLATOK. URES az alapertelmezes, tehat a kapcsolat-ag
       * nem szol bele a tobbi allitasba.
       *
       * A HIVAS A LISTABA IS BEKERUL, mert a SZAMA szamit: termekenkent egy
       * lekerdezes a kapcsolatokra, es egy a celpontok TOMEGES feloldasara --
       * nem celpontonkent egy.
       */
      productRelation: {
        findMany: async (args: unknown) => {
          hivasok.push({ metodus: "productRelation.findMany", args });
          return [];
        },
      },
      /**
       * A TERMEKISMERET (#1431). URES az alapertelmezes: a legtobb termeknek
       * nincs, es ilyenkor a leiras a mai marad, ismeret-iras nem indul. A
       * hivas NEM kerul a listaba, hogy a meglevo hivas-sorrend allitasok
       * valtozatlanok maradjanak; az ismeret agat kulon teszt meri.
       */
      productKnowledgeFact: { findMany: async () => [] },
      productCopy: { findMany: async () => [] },
      // SEO P0 PR 2: a teny-olvaso a definiciokat is koti; a seed szerint public
      // a publikus kérdésre a kiadható kulcs; a natív célú kérdésre (SEO P0 PR 8:
      // termékismeret-szűrő és tömeg-forrás) üres, mert itt nincs natív célú tény
      attributeDefinition: {
        findMany: async (args: { where?: { medusaNativeField?: unknown } }) =>
          args?.where?.medusaNativeField ? [] : [{ key: "packSize" }],
      },
      // az elo allat bevetelezese (e4352fe7): itt nincs; a hivas nem kerul a listaba, hogy a sorrend-allitasok maradjanak
      stockMovementLine: { findMany: async () => [] },
      purchaseInvoice: { findMany: async () => [] },
      ...overrides,
    } as unknown as ProjectionDatabase;
    return { db, hivasok };
  }

  /**
   * AZ ELSO IRO HIVAS: a lekepezes torlese. Ez a legrovidebb ut, amin a torzs
   * ADATBAZISBA IR -- es a `--forget-link` ag szandekosan nem epit Medusa
   * klienst, tehat halozat nelkul merheto.
   */
  it("a --forget-link a lekepezes sorat torli, es csak azt", async () => {
    const { out, stdout, stderr } = collector();
    const { db, hivasok } = adatbazis();

    const code = await runProjectionCli(
      ["--forget-link", "prod-1"],
      out,
      provider(environmentSetting),
      { MEDUSA_BACKEND_URL: "https://bolt.test" },
      db,
    );

    assert.equal(code, 0);
    const torlesek = hivasok.filter(
      (h) => h.metodus === "externalReference.deleteMany",
    );
    assert.equal(torlesek.length, 1);
    assert.deepEqual((torlesek[0]!.args as { where: unknown }).where, {
      system: "MEDUSA",
      entityType: "Product",
      entityId: "prod-1",
    });
    assert.equal(
      hivasok.some((h) => h.metodus === "productImage.update"),
      false,
    );
    assert.match(stdout.join(""), /prod-1/);
    assert.equal(stderr.join(""), "");
  });

  /**
   * A CSATORNA-AZONOSITO HIANYA A LEGOLCSOBB ELLENORZES, ES ELOL ALL.
   *
   * MERVE 2026-09-04: a hiany eddig a szolgaltatasban derult ki, TERMEKENKENT
   * -- egy futasban huszonket azonos `sales-channel-not-configured` sor, egy
   * okra. A megallas maga helyes; a HELYE volt rossz.
   *
   * AZ ALLITAS EROSEBB, MINT A KILEPESI KOD: az adatbazishoz EGYETLEN hivas
   * sem megy. Egy `assert.equal(code, 1)` onmagaban akkor is zold lenne, ha a
   * parancs vegigolvasna a katalogust, es csak a legvegen allna meg.
   */
  it("a csatorna-azonosito hianyaban meg sem indul: nulla adatbazis-hivas", async () => {
    const { out, stdout, stderr } = collector();
    const { db, hivasok } = adatbazis();

    const code = await runProjectionCli(
      ["--limit", "5"],
      out,
      provider(environmentSetting),
      { MEDUSA_BACKEND_URL: "https://bolt.test" },
      db,
    );

    assert.equal(code, 1);
    assert.equal(
      hivasok.length,
      0,
      `Adatbázis-hívások: ${hivasok.map((h) => h.metodus).join(", ")}`,
    );
    assert.match(stderr.join(""), /MEDUSA_STOREFRONT_SALES_CHANNEL_ID/);
    assert.equal(stdout.join(""), "");
  });

  /** A bolt valasza, a ket alakkal, amit a torzs olvas: JSON es nyers bajtok. */
  function valasz(data: unknown, bajtok?: Uint8Array): Response {
    return {
      ok: true,
      status: 200,
      json: async () => data,
      arrayBuffer: async () => (bajtok ?? new Uint8Array()).buffer,
      text: async () => JSON.stringify(data),
    } as unknown as Response;
  }

  /**
   * A BOLT DUPLAJA, UTVONAL SZERINT -- es minden kerest felir.
   *
   * A `fetchImpl` a HATODIK parameter: enelkul a kliens a globalis `fetch`-re
   * esne, es a fo ut csak valodi halozattal futna le.
   */
  /**
   * UGYANAZ, MINT A `boltiFetch`, DE A TORZSET IS FELIRJA.
   *
   * MIERT KELL: a metaadat-kulcsokrol (`unas_similar_ids`,
   * `unas_accessory_ids`) csak a KIKULDOTT TORZSBOL lehet allitast tenni. A
   * `boltiFetch` a cimet es a metodust orzi, tehat rajta egy hianyzo kulcs
   * eszrevetlen marad.
   */
  /** A bolt szállítási jelzői egy új terméken: semmi nincs bekapcsolva. */
  const SZALLITAS_ALAP = {
    id: null,
    product_id: "prod_medusa_1",
    pickup_only: false,
    foxpost_forbidden: false,
    is_heavy: false,
    is_frozen: false,
  };

  function boltiFetchTorzzsel(
    keresek: { url: string; method: string; body: unknown }[],
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const cim = String(url);
      const method = init?.method ?? "GET";
      let body: unknown = null;
      if (typeof init?.body === "string") body = JSON.parse(init.body);
      keresek.push({ url: cim, method, body });
      if (cim.includes("/admin/sales-channels/"))
        return valasz({ sales_channel: { id: "sc_1", name: "Bolt" } });
      if (cim.includes("/admin/products?")) return valasz({ products: [] });
      if (cim.endsWith("/admin/products") && method === "POST")
        return valasz({ product: { id: "prod_medusa_1" } });
      // kártya 2a7f2313: a létrehozás profilt kér, utána az osztályt nézi
      if (cim.includes("/admin/shipping-profiles"))
        return valasz({
          shipping_profiles: [{ id: "sp_default", type: "default" }],
        });
      if (cim.includes("/admin/shipping-attributes/"))
        return valasz({ shipping_attribute: SZALLITAS_ALAP });
      return valasz({}, new Uint8Array([1, 2, 3]));
    }) as unknown as typeof fetch;
  }

  function boltiFetch(
    keresek: { url: string; method: string }[],
    kepBajtok?: Uint8Array,
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const cim = String(url);
      const method = init?.method ?? "GET";
      keresek.push({ url: cim, method });
      if (cim.includes("/admin/sales-channels/"))
        return valasz({ sales_channel: { id: "sc_1", name: "Bolt" } });
      if (cim.includes("/admin/products?")) return valasz({ products: [] });
      if (cim.endsWith("/admin/products") && method === "POST")
        return valasz({ product: { id: "prod_medusa_1" } });
      // kártya 2a7f2313: a létrehozás profilt kér, utána az osztályt nézi
      if (cim.includes("/admin/shipping-profiles"))
        return valasz({
          shipping_profiles: [{ id: "sp_default", type: "default" }],
        });
      if (cim.includes("/admin/shipping-attributes/"))
        return valasz({ shipping_attribute: SZALLITAS_ALAP });
      /** A KEP lehivasa: nyers bajtok, nem JSON. */
      if (cim.startsWith("https://shop.acropora.hu/"))
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]));
      return valasz({}, kepBajtok ?? new Uint8Array([1, 2, 3]));
    }) as unknown as typeof fetch;
  }

  /**
   * A TAROLT BOLTI CIM, ahogy a lekepezes-soron all, PUBLIKUS alakban. Ez a
   * cim 2026-11-10-ig a ket regi sor belso cime volt (2d3f64d2), es a teszt azt
   * mutatta meg, hogy egy ilyen cim MINDEN futasban ujra kimegy. A kiado azota
   * belso tarolt cimet nem hasznal ujra (`product-image-publisher.ts`, a sajat
   * tesztje meri), tehat itt egy publikus cim all: a teszt tovabbra is azt meri,
   * hogy a tarolt lekepezes valtozatlan forrasnal is kimegy.
   */
  const TAROLT_BOLTI_CIM =
    "https://commerce-stage.acropora.hu/static/1788516704783-156161.jpg";

  const boltiKornyezet = {
    ...withEnvironmentKey,
    MEDUSA_STOREFRONT_SALES_CHANNEL_ID: "sc_1",
  };

  /**
   * A KULCS A `process.env`-BOL JON, ES EZ NEM AZ EN VALASZTASOM.
   *
   * A hitelesito-szolgaltato `environmentCredential()` aga kozvetlenul a
   * `process.env`-et olvassa, tehat az atadott `env` OBJEKTUM nem eri el. A
   * cim es az ertekesitesi csatorna viszont igen -- ezert megy mindketto
   * parameterkent is. (Ez a repo sajat mintaja: a szomszed korok ugyanigy
   * hasznaljak a `withEnvironment` helpert.)
   */
  function boltiKorben<T>(run: () => Promise<T>): Promise<T> {
    return withEnvironment(boltiKornyezet, run);
  }

  /**
   * A FO UT: BEMENET -> VETITES -> KIMENET.
   *
   * Egy termek, duplazott adatbazis, duplazott bolt. NEM fedi le a torzs 304
   * sorat, es nem is akarja: azt meri, hogy a lanc VEGIGMEGY, es hogy a
   * vetites eredmenye a KIMENETRE kerul.
   *
   * A kimeno keresek sorrendje maga is allitas: eloszor a csatorna (letezik-e
   * egyaltalan a cel), aztan a kulso azonosito keresese (kint van-e mar), es
   * CSAK EZUTAN a letrehozas. Egy forditott sorrend duplikatumot szulne.
   */
  /**
   * A KAPCSOLATOK VALODI BEMENETEN -- ES EZ A TESZT AZERT LETEZIK, MERT A
   * MERES NELKULE NEM TUDOTT ELBUKNI.
   *
   * MERVE 2026-09-08: a `productRelation.findMany` duplaja MINDIG ures listat
   * adott. Ures listan a dontes MINDIG `none`, tehat a kimenet FUGGETLEN attol,
   * hogy a runner atadja-e a kapcsolatokat. Elrontottam a runner atadasat --
   * eloszor a kiegeszitokre, aztan a hasonlokra a fo agon --, es MIND A KETTO
   * NULLA PIROSAT adott, 2501, majd 2508 lefutott teszt mellett.
   *
   * Vagyis a #604 es a #612 zoldje ezen a varraton semmit nem jelentett. Nem a
   * hely volt merhetetlen (a `db` be van fecskendezve), hanem a FIXTURA
   * elfajult.
   *
   * KET DUPLAT KELL EGYSZERRE NEM URESRE ALLITANI, es ez maga is lelet: a
   * kapcsolat-sorok onmagukban nem elegek, mert a celpontokat az
   * `externalReference` oldja fel. Ha csak az egyiket allitod at, a dontes
   * `incomplete` lesz URES listaval, es a kulcs ugyanugy nem megy ki.
   */
  /**
   * A VETITESI SZURO BEKOTESE -- EDDIG SEMMI NEM MERTE (2ceec55c).
   *
   * === A MERT RES ===
   *
   * A szuro FUGGVENYEI fedettek (sajat spec, valodi hivasokkal), es a policy
   * tiltott aga is az (#949). A KOZEPSO kapocs nem volt az: hogy a futtato
   * atadja-e a szuro iteletet a policynek.
   *
   * Lemertem, nem kovetkeztettem: a futtatoban hatastalanitottam az iteletet
   * (`tiltottKodBarmelyikValtozaton(...) && false`), es a 3480 tesztbol NULLA
   * pirosodott. Ami ezt "vedte", az egy MASIK spec szoveg-allitasa volt
   * (`forras.includes("tiltottKodBarmelyikValtozaton(")`) -- az a hivas
   * JELENLETET mondja, nem azt, hogy az iteletevel barmi tortenik.
   *
   * === A PAR, ES MIERT EPP EZ ===
   *
   * A ket eset KULONBSEGE CSAK a cikkszam: ugyanaz a vonalkod megy be mind a
   * kettobe. Igy az allitas a PARRA szol, amire a szuro kulcsol -- nem a
   * vonalkod alakjara.
   *
   * Az erteket a tiltolistabol vettem (`medusa-vetitesi-szuro.data.ts`), es
   * MEGMERTEM, hogy ervenyes EAN: `hasValidCheckDigit("7290100772959") === true`,
   * es tiltas nelkul `ean` dontest ad. Ez nem formasag. A lista tobb erteke NEM
   * vonalkod-alaku (`acant_lord`, `rhodact_indoL`), es egy olyannal a teszt
   * ZOLD LENNE -- csak nem a tiltastol, hanem az alak-vizsgalattol, ami a
   * lancban ELOBB all. Rossz okbol zold allitas.
   */
  function tiltottParosTermek(sku: string) {
    return termek({
      variants: [
        {
          // a `ProductBarcode` sorok ehhez kotnek (SEO P0 PR 4)
          id: "valtozat-1",
          isActive: true,
          sku,
          // A futtato a vonalkodot a ELSO valtozat `manufacturerPartNumber`
          // mezojebol veszi, ha a ProductBarcode forras ki van kapcsolva.
          manufacturerPartNumber: "7290100772959",
          unit: null,
          secondaryUnit: null,
          secondaryUnitFactor: null,
        },
      ],
    });
  }

  async function kikuldottTermek(
    sku: string,
    /*
      A TILTÓ-LISTA A GYÁRTÓI CIKKSZÁM ÚTJÁT méri, ezért alapból kikapcsolt
      `ProductBarcode` forrással fut (SEO P0 PR 4): bekapcsolva a vonalkód nem a
      gyártói cikkszámból jönne, és a „nem megy ki” üresen igaz lenne.
    */
    kornyezet: Record<string, string | undefined> = {
      ...boltiKornyezet,
      MEDUSA_PROJECT_BARCODES: "false",
    },
    felulirasok: Record<string, unknown> = {},
  ) {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(tiltottParosTermek(sku), felulirasok);
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        kornyezet,
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );
    assert.equal(code, 0, stderr.join("") + stdout.join(""));

    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.ok(letrehozas, "a termek letrehozasa nem futott le");
    /*
      A VONALKOD A VALTOZATON UL, NEM A TERMEKEN, es MEZONEVKENT, nem
      objektumkent: a vetites `...(product.barcode ? { [field]: value } : {})`
      alakban szorja be. Tehat a tiltas jele a KULCS HIANYA, nem egy `null`.
      (Merve: elso nekifutasra a termek `barcode` mezojere allitottam, es
      `undefined` jott -- a mezo ott nem is letezik.)
    */
    const valtozat = (
      letrehozas.body as { variants?: Record<string, unknown>[] }
    ).variants?.[0];
    assert.ok(valtozat, "a kikuldott torzsben nincs valtozat");
    return valtozat;
  }

  it("KONTROLL: ugyanaz a vonalkod egy NEM tiltott cikkszamon KIMEGY", async () => {
    /*
      EZ TARTJA A LENTI ALLITAST. Nelkule a "nem megy ki" egy olyan uton is
      igaz lenne, ahol a vonalkod SOHA nem megy ki -- es akkor nem a tiltasrol
      szolna semmit.
    */
    const valtozat = await kikuldottTermek("SKU-KONTROLL");

    assert.equal(valtozat.ean, "7290100772959");
  });

  /*
    A FORRÁS A `ProductBarcode` (SEO P0 PR 4, D1), a kapcsoló alapállásában. MI
    PIROSIT: a gyártói cikkszám megy ki a primary sor helyett; a primary sor
    nem megy ki; az INTERNAL típusú sor kimegy.
  */
  it("a kapcsoló alapállásában a primary ProductBarcode kódja megy ki, nem a gyártói cikkszám", async () => {
    const valtozat = await kikuldottTermek("SKU-KONTROLL", boltiKornyezet, {
      productBarcode: {
        findMany: async () => [
          { variantId: "valtozat-1", code: "4006381333931", type: "EAN13" },
        ],
        count: async () => 1,
      },
    });
    assert.equal(valtozat.ean, "4006381333931");
  });

  it("egy INTERNAL típusú primary sor nem megy ki, és a gyártói cikkszám sem", async () => {
    const valtozat = await kikuldottTermek("SKU-KONTROLL", boltiKornyezet, {
      productBarcode: {
        findMany: async () => [
          { variantId: "valtozat-1", code: "2000000000008", type: "INTERNAL" },
        ],
        count: async () => 1,
      },
    });
    assert.equal("ean" in valtozat, false);
    assert.equal("upc" in valtozat, false);
  });

  it("tiltott kod-termek paron a vonalkod NEM megy ki a boltba", async () => {
    const valtozat = await kikuldottTermek("4260246927295");

    assert.equal(
      "ean" in valtozat,
      false,
      "a tiltott par vonalkodja kiment a boltba: a szuro itelete elveszett a futtatoban",
    );
    assert.equal("upc" in valtozat, false, "a tiltott par UPC-kent ment ki");
  });

  it("a gondozott kapcsolatok KIMENNEK a metaadatban, mindket kulcson", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(termek(), {
      productRelation: {
        findMany: async (args: unknown) => {
          const hol = (args as { where?: { relationType?: string } }).where;
          if (hol?.relationType === "SIMILAR")
            return [
              { targetProductId: "os-hasonlo-1", sortOrder: 2 },
              { targetProductId: "os-hasonlo-2", sortOrder: 1 },
            ];
          return [{ targetProductId: "os-kieg-1", sortOrder: null }];
        },
      },
      externalReference: {
        findMany: async (args: unknown) => {
          const hol = (args as { where?: { entityId?: { in?: string[] } } })
            .where;
          const kert = hol?.entityId?.in ?? [];
          const terkep: Record<string, string> = {
            "os-hasonlo-1": "m-hasonlo-1",
            "os-hasonlo-2": "m-hasonlo-2",
            "os-kieg-1": "m-kieg-1",
          };
          return kert
            .filter((id) => terkep[id])
            .map((id) => ({ entityId: id, externalId: terkep[id]! }));
        },
        findUnique: async () => null,
        create: async () => ({
          entityId: "prod-1",
          externalId: "prod_medusa_1",
          lastSyncedAt: new Date("2026-01-01T00:00:00.000Z"),
        }),
        deleteMany: async () => ({ count: 0 }),
      },
    });
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));

    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.ok(letrehozas, "a termek letrehozasa nem futott le");
    const metadata = (letrehozas.body as { metadata?: Record<string, string> })
      .metadata;

    /**
     * A SORREND IS SZAMIT: a `sortOrder` szerint rendezunk, tehat a 2-es
     * sorszamu celpont a MASODIK. Egy halmaz-alaku allitas egy megforditott
     * listat is atengedne.
     */
    assert.equal(metadata?.unas_similar_ids, "m-hasonlo-2,m-hasonlo-1");
    assert.equal(metadata?.unas_accessory_ids, "m-kieg-1");
  });

  /**
   * A TERMEKISMERET A FUTTATOBAN (#1431): a jovahagyott szoveg a leirasba
   * megy, az ismeret pedig a termek UTAN, kulon `PUT` keresben.
   *
   * MI PIROSITJA: ha a futtato nem olvasna az ismeret-tablakat (a leiras a
   * UNAS-e maradna, `PUT` nem menne), vagy ha a UNAS torzsadatu termeken is
   * felulirna a leirast.
   */
  function tudasAdatbazis(catalogAuthority: string) {
    return adatbazis(termek({ catalogAuthority }), {
      productKnowledgeFact: {
        findMany: async () => [
          {
            field: "packSize",
            // the reader selects it (SEO P0 PR 3); a row without it reads as
            // a variant's fact and stays out of the projection
            variantId: null,
            value: "100 ml",
            unit: null,
            status: "VERIFIED",
            revision: 1,
            fieldResult: { sourceType: "MANUFACTURER_PAGE" },
          },
        ],
      },
      productCopy: {
        findMany: async () =>
          (["lead", "body"] as const).map((block) => ({
            block,
            body: block === "lead" ? "Bevezető." : "Törzs.",
            status: "APPROVED",
            revision: 1,
            basedOn: { packSize: 1 },
            usedFields: [],
          })),
      },
    });
  }

  it("termekismeret: a jovahagyott szoveg a leirasba megy, es az ismeret PUT-tal kimegy", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = tudasAdatbazis("ACROPORA");
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        { ...boltiKornyezet, MEDUSA_PROJECT_KNOWLEDGE: "true" },
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.equal(
      (letrehozas?.body as { description?: string }).description,
      "<p>Bevezető.</p>\n<p>Törzs.</p>",
    );
    const tudas = keresek.filter((k) =>
      k.url.includes("/admin/product-knowledge/"),
    );
    assert.deepEqual(
      tudas.map((k) => [k.method, k.url.split("/admin/")[1]]),
      [
        ["GET", "product-knowledge/prod_medusa_1"],
        ["PUT", "product-knowledge/prod_medusa_1"],
      ],
    );
    assert.deepEqual(tudas[1]!.body, {
      facts: [
        {
          field: "packSize",
          value: "100 ml",
          unit: null,
          status: "VERIFIED",
          source_type: "MANUFACTURER_PAGE",
          revision: 1,
          // SEO P0 PR 2 (5. dontes): a commerce masodik kapuja ezt szuri
          public: true,
        },
      ],
      copy: [
        { block: "lead", body: "Bevezető.", revision: 1 },
        { block: "body", body: "Törzs.", revision: 1 },
      ],
    });
    assert.match(stdout.join(""), /termékismeret: most állítottuk be/);
  });

  it("termekismeret: UNAS torzsadatu termeken a leiras a mai marad, az ismeret attol meg kimegy", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = tudasAdatbazis("UNAS");
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        { ...boltiKornyezet, MEDUSA_PROJECT_KNOWLEDGE: "true" },
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.equal(
      (letrehozas?.body as { description?: string | null }).description,
      null,
    );
    assert.ok(
      keresek.some(
        (k) =>
          k.method === "PUT" && k.url.includes("/admin/product-knowledge/"),
      ),
    );
  });

  /**
   * A TERMEKISMERET KAPCSOLOJA (`MEDUSA_PROJECT_KNOWLEDGE`, alapbol KI; kartya 8639ac2a,
   * acrobot 41560). MI PIROSITJA: ha kapcsolo nelkul az ismeret-vegpontra barmi menne
   * (sem GET, sem PUT); ha a jovahagyott szoveg kapcsolo nelkul a leirasba kerulne; ha a
   * "true"-tol eltero ertek ("True", "1", "on", ures) bekapcsolna; ha a kikapcsolt allapot
   * a termek vetiteset magat elvinne (a termek kimegy, az ismeret nem).
   */
  for (const ertek of [undefined, "", "false", "True", "1", "on"]) {
    it(`termekismeret: a kapcsolo ${JSON.stringify(ertek)} mellett semmi nem megy az ismeret-vegpontra, a leiras a mai marad`, async () => {
      const { out, stdout, stderr } = collector();
      const { db } = tudasAdatbazis("ACROPORA");
      const keresek: { url: string; method: string; body: unknown }[] = [];
      const kornyezet =
        ertek === undefined
          ? boltiKornyezet
          : { ...boltiKornyezet, MEDUSA_PROJECT_KNOWLEDGE: ertek };

      const code = await boltiKorben(() =>
        runProjectionCli(
          ["prod-1"],
          out,
          provider(environmentSetting),
          kornyezet,
          db,
          boltiFetchTorzzsel(keresek),
        ),
      );

      assert.equal(code, 0, stderr.join("") + stdout.join(""));
      const letrehozas = keresek.find(
        (k) => k.url.endsWith("/admin/products") && k.method === "POST",
      );
      assert.ok(letrehozas, "a termek kimegy");
      assert.equal(
        (letrehozas.body as { description?: string | null }).description,
        null,
        "a jovahagyott szoveg nem kerul a leirasba",
      );
      assert.deepEqual(
        keresek.filter((k) => k.url.includes("/admin/product-knowledge/")),
        [],
        "az ismeret-vegpontra semmi nem megy",
      );
      assert.doesNotMatch(stdout.join(""), /termékismeret/);
    });
  }

  /**
   * A MARKA KET HELYRE MEGY, ATMENETILEG (SEO P0 PR 11, C7).
   *
   * A gyujtemeny (`collection_id`) a letrehozas torzseben marad, mert a
   * markaoldal termeklistaja meg abbol olvas; mellette kimegy a marka-modul
   * rekordja es a termek kapcsolata. MI PIROSITJA: ha a vetites nem irna a
   * kapcsolatot, ha a `collection_id` elmaradna, vagy ha a marka-rekord nem az
   * OS markaazonositojan menne ki.
   */
  it("marka: a collection_id marad, es mellette a marka-modul es a kapcsolat is kimegy", async () => {
    const { out, stdout, stderr } = collector();
    const marka = {
      id: "brand-1",
      name: "Aquaforest",
      slug: "aquaforest",
      description: "Lengyel gyártó.",
      intro: " ",
      seoTitle: "Aquaforest termékek",
      metaDescription: null,
      logoUrl: null,
      websiteUrl: "https://aquaforest.eu",
      accentColor: null,
      heroImageUrl: null,
      heroImageMobileUrl: null,
      tagline: null,
      facts: null,
      gallery: null,
      categoryImages: null,
      showTileSection: true,
      isActive: true,
      archivedAt: null,
    };
    const alap = adatbazis(termek({ brandId: "brand-1", brand: marka }));
    const { db } = adatbazis(termek({ brandId: "brand-1", brand: marka }), {
      externalReference: {
        ...(alap.db as unknown as { externalReference: object })
          .externalReference,
        findMany: async (args: { where?: { entityType?: string } }) =>
          args.where?.entityType === "ProductCollection"
            ? [{ entityId: "brand-1", externalId: "pcol_1" }]
            : [],
        upsert: async () => undefined,
      },
      // the record goes out as the brand stands when it is written, not as it was read with the product
      brand: {
        findMany: async () => [{ ...marka, updatedAt: new Date(0) }],
      },
    });
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.equal(
      (letrehozas?.body as { collection_id?: string }).collection_id,
      "pcol_1",
    );
    const markaKeresek = keresek.filter(
      (k) =>
        k.url.includes("/admin/brands/") ||
        k.url.includes("/admin/product-brands/"),
    );
    assert.deepEqual(
      markaKeresek.map((k) => [k.method, k.url.split("/admin/")[1]]),
      [
        ["GET", "brands/brand-1"],
        // it differs: compared once more when its turn to write comes (`carryBrandPage`)
        ["GET", "brands/brand-1"],
        ["PUT", "brands/brand-1"],
        ["GET", "product-brands/prod_medusa_1"],
        ["PUT", "product-brands/prod_medusa_1"],
      ],
    );
    assert.deepEqual(markaKeresek[2]!.body, {
      name: "Aquaforest",
      handle: "aquaforest",
      description: "Lengyel gyártó.",
      intro: null,
      seo_title: "Aquaforest termékek",
      meta_description: null,
      logo_url: null,
      website_url: "https://aquaforest.eu",
      // the template's fields go out too (card 15b5ad54, O3): an empty template is null, empty lists and maps, the switch on
      accent_color: null,
      hero_image_url: null,
      hero_image_mobile_url: null,
      tagline: null,
      facts: [],
      gallery: [],
      category_images: {},
      show_tile_section: true,
    });
    assert.deepEqual(markaKeresek[4]!.body, { os_brand_id: "brand-1" });
    assert.match(stdout.join(""), /márka-kapcsolat: most állítottuk be/);
  });

  /**
   * A WEBSHOPBOL KIHAGYOTT TERMEK NEM MEGY KI (Balazs, 2026-09-28 20:53 UTC).
   *
   * A beszallitoi szamlasorbol felvett uj termek csak akkor kerul a boltba
   * (ott is csak piszkozatkent), ha a felvevo kerte. Ha nem kerte, a vetites
   * egyetlen Medusa-kerest sem kuld rola, lekepezest sem ir, es ez SZANDEKOS
   * kihagyas: a futas nem bukik el tole.
   */
  it("a webshopbol kihagyott termekrol egyetlen Medusa-keres sem megy, es a futas nem bukik el", async () => {
    const { out, stdout, stderr } = collector();
    const { db, hivasok } = adatbazis(termek({ webshopExcluded: true }));
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    assert.deepEqual(
      keresek.filter((k) => k.url.includes("/admin/products")),
      [],
    );
    assert.equal(
      hivasok.some((h) => h.metodus === "externalReference.create"),
      false,
    );
    assert.match(
      stdout.join(""),
      /prod-1: a felvevő nem kérte a webshopba, kihagyva/,
    );
    assert.match(
      stdout.join(""),
      /1 termék maradt ki, mert a felvevője nem kérte a webshopba/,
    );
  });

  /**
   * A WYSIWYG RESZFA VALODI BEMENETEN -- ugyanaz a vak folt, masik agon.
   *
   * A `category.findMany` duplaja MINDIG ures listat adott, tehat a reszfa MINDIG
   * ures volt, tehat EGYETLEN termek sem lehetett egyedi darab. A jelzo agat
   * ezert semmi nem tudta megkulonboztetni attol, mintha ki sem lenne kotve.
   *
   * A KATEGORIA-SOROK A MI FANK ALAKJABAN allnak (id, parentId, name), es a
   * termek sajat kategoriai a `termek()` fixtura `categories` mezojebol jonnek.
   */
  it("a WYSIWYG reszfa alatt allo termek EGYEDI DARABKENT megy ki", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(
      /*
        AZ `isPrimary` KIIRVA, ES EZ NEM DISZ: a dupla mostantol alkalmazza a
        beagyazott `where`-t. Nelkule egy elsodlegesre szukito rontas EZT a
        tesztet is pirosra vinne -- de nem azert, amit mer (a reszfa logikaja),
        hanem mert a fixturabol hianyzik a jelzo. Igy minden piros
        megnevezheto okbol jon.
      */
      termek({ categories: [{ categoryId: "cat_wysiwyg", isPrimary: true }] }),
      {
        category: {
          findMany: async () => [
            { id: "cat_korall", parentId: null, name: "Korallok" },
            { id: "cat_wysiwyg", parentId: "cat_korall", name: "WYSIWYG" },
          ],
        },
      },
    );
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.ok(letrehozas, "a termek letrehozasa nem futott le");
    const metadata = (letrehozas.body as { metadata?: Record<string, string> })
      .metadata;

    assert.equal(metadata?.unique_piece, "true");
  });

  /**
   * ES A SZUKITETLEN BESOROLAS-VALASZTAS, AMIT EDDIG CSAK SZOVEG ORZOTT.
   *
   * === A MERT RES (2026-09-22) ===
   *
   * A vetites `where` NELKUL keri a besorolasokat, tehat a WYSIWYG jelzo a
   * termek MINDEN besorolasa alapjan dol el. Elrontottam ugy, hogy a valasztas
   * `where: { isPrimary: true }`-t kapjon, es lefuttattam mindent: EGYETLEN
   * viselkedes-allitas sem dolt meg, csak a forras-szoveget olvaso sor
   * (`medusa-wysiwyg.besorolas.spec.ts`).
   *
   * Az ok szerkezeti volt, nem figyelmetlenseg: az adatbazis-dupla a fixturat
   * VALTOZATLANUL adta vissza, tehat a szukites nem is latszott rajta. Ezert
   * kapott a dupla egy szuk kiegeszitest: a beagyazott `where`-t alkalmazza a
   * besorolasokra, es csak arra.
   *
   * === MIERT EPP EZ A FIXTURA ===
   *
   * A termek elsodleges besorolasa NEM a WYSIWYG ag, a masodlagos IGEN. A
   * meglevo esettel (egyetlen besorolas) a szukites nem valtoztatna semmit --
   * az az allitas a szukitesre VAK LENNE, es rossz okbol maradna zold.
   */
  it("a MASODLAGOS besorolas is szamit: a szukites elveszitene a jelzot", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(
      termek({
        categories: [
          { categoryId: "cat_egyeb", isPrimary: true },
          { categoryId: "cat_wysiwyg", isPrimary: false },
        ],
      }),
      {
        category: {
          findMany: async () => [
            { id: "cat_korall", parentId: null, name: "Korallok" },
            { id: "cat_wysiwyg", parentId: "cat_korall", name: "WYSIWYG" },
            { id: "cat_egyeb", parentId: null, name: "Egyeb" },
          ],
        },
      },
    );
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.ok(letrehozas, "a termek letrehozasa nem futott le");
    const metadata = (letrehozas.body as { metadata?: Record<string, string> })
      .metadata;

    assert.equal(
      metadata?.unique_piece,
      "true",
      "a masodlagos WYSIWYG besorolas nem szamitott: a valasztas elsodlegesre szukult",
    );
  });

  /**
   * A PILOT PRODUCT (SEO P0 PR 10b): rows in the Acropora tree, so its
   * categories and primary come through the MEDUSA/StoreCategory links. Its
   * UNAS row is a WYSIWYG one on purpose: the flag reads the UNAS tree, and a
   * runner that fed it the store ids would lose it here.
   */
  it("a product in the Acropora tree goes out from it, and keeps its WYSIWYG flag", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(
      termek({
        categories: [{ categoryId: "cat_wysiwyg", isPrimary: true }],
        storeCategories: [
          { storeCategoryId: "sc_szivattyu", isPrimary: false, sortOrder: 1 },
          { storeCategoryId: "sc_technika", isPrimary: true, sortOrder: 2 },
        ],
      }),
      {
        category: {
          findMany: async () => [
            { id: "cat_korall", parentId: null, name: "Korallok" },
            { id: "cat_wysiwyg", parentId: "cat_korall", name: "WYSIWYG" },
          ],
        },
        externalReference: {
          findMany: async (args: { where?: { entityType?: string } }) =>
            args.where?.entityType === "StoreCategory"
              ? [
                  { entityId: "sc_technika", externalId: "pcat_technika" },
                  { entityId: "sc_szivattyu", externalId: "pcat_szivattyu" },
                ]
              : [{ entityId: "cat_wysiwyg", externalId: "pcat_unas" }],
          findUnique: async () => null,
          create: async () => ({
            entityId: "prod-1",
            externalId: "prod_medusa_1",
            lastSyncedAt: new Date("2026-01-01T00:00:00.000Z"),
          }),
          deleteMany: async () => ({ count: 1 }),
        },
      },
    );
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.ok(letrehozas, "a termek letrehozasa nem futott le");
    const torzs = letrehozas.body as {
      categories?: { id: string }[];
      metadata?: Record<string, string>;
    };

    assert.deepEqual(torzs.categories, [
      { id: "pcat_technika" },
      { id: "pcat_szivattyu" },
    ]);
    assert.equal(torzs.metadata?.primary_category_id, "pcat_technika");
    assert.equal(torzs.metadata?.unique_piece, "true");
  });

  /**
   * ONE MISSING ACROPORA LINK: the list is held back (the shop keeps its old
   * categories), and the primary is REMOVED, not kept. Said aloud here because
   * the two halves look inconsistent; the reason is in `decideProductCategories`.
   */
  it("an incomplete Acropora list sends no categories and removes the primary", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(
      termek({
        storeCategories: [
          { storeCategoryId: "sc_szivattyu", isPrimary: false, sortOrder: 1 },
          { storeCategoryId: "sc_technika", isPrimary: true, sortOrder: 2 },
        ],
      }),
      {
        externalReference: {
          findMany: async (args: { where?: { entityType?: string } }) =>
            args.where?.entityType === "StoreCategory"
              ? [{ entityId: "sc_technika", externalId: "pcat_technika" }]
              : [],
          findUnique: async () => ({
            entityId: "prod-1",
            externalId: "prod_medusa_1",
            lastSyncedAt: new Date("2026-01-01T00:00:00.000Z"),
          }),
          create: async () => ({
            entityId: "prod-1",
            externalId: "prod_medusa_1",
            lastSyncedAt: new Date("2026-01-01T00:00:00.000Z"),
          }),
          update: async () => ({
            entityId: "prod-1",
            externalId: "prod_medusa_1",
            lastSyncedAt: new Date("2026-01-01T00:00:00.000Z"),
          }),
          deleteMany: async () => ({ count: 1 }),
        },
      },
    );
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        // the shop holds the old primary, so its removal is visible
        (async (url: unknown, init?: RequestInit) =>
          String(url).includes(
            "/admin/products/prod_medusa_1?fields=id,metadata",
          )
            ? new Response(
                JSON.stringify({
                  product: {
                    id: "prod_medusa_1",
                    metadata: { primary_category_id: "pcat_regi" },
                  },
                }),
                {
                  status: 200,
                  headers: { "content-type": "application/json" },
                },
              )
            : boltiFetchTorzzsel(keresek)(url as string, init)) as typeof fetch,
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    assert.match(stdout.join(""), /MEDUSA\/StoreCategory/);
    const torzsek = keresek
      .filter((k) => k.method === "POST" && /\/admin\/products\//.test(k.url))
      .map(
        (k) =>
          k.body as {
            categories?: unknown;
            metadata?: Record<string, string>;
          },
      )
      .filter((b) => b && b.metadata);
    assert.ok(torzsek.length > 0, "nem futott termek-frissites");
    for (const torzs of torzsek) {
      assert.equal(torzs.categories, undefined);
      assert.equal(torzs.metadata?.primary_category_id, "");
    }
  });

  /**
   * A KEPSOR NELKULI OS-TERMEK KEPEI TOROLNI SZANDEKOZNAK (T4.1-D3, a kepek
   * torlese): az utolso kep torlese utan a boltban nem maradhat kint a regi. MI
   * PIROSIT: ha az OS-gazdaju, nulla kepsoros termek torzse nem urit; ha a
   * UNAS-gazdaju (ahol a nulla atmeneti lehet) torzse urit.
   */
  it("a kepsor nelkuli OS-termek ures kep-listat kuld, a UNAS-termek nem", async () => {
    for (const [catalogAuthority, urit] of [
      ["ACROPORA", true],
      ["UNAS", false],
    ] as const) {
      const { out, stdout, stderr } = collector();
      const { db } = adatbazis(termek({ catalogAuthority }));
      const keresek: { url: string; method: string; body: unknown }[] = [];

      const code = await boltiKorben(() =>
        runProjectionCli(
          ["prod-1"],
          out,
          provider(environmentSetting),
          boltiKornyezet,
          db,
          boltiFetchTorzzsel(keresek),
        ),
      );

      assert.equal(code, 0, stderr.join("") + stdout.join(""));
      const letrehozas = keresek.find(
        (k) => k.method === "POST" && k.url.endsWith("/admin/products"),
      )?.body as Record<string, unknown> | undefined;
      assert.ok(letrehozas, `${catalogAuthority}: nem jott letre termek`);
      if (urit) {
        assert.deepEqual(letrehozas.images, [], catalogAuthority);
        assert.equal(letrehozas.thumbnail, null, catalogAuthority);
      } else {
        assert.equal("images" in letrehozas, false, catalogAuthority);
        assert.equal("thumbnail" in letrehozas, false, catalogAuthority);
      }
    }
  });

  it("a fo ut: egy termek kimegy, es a lekepezes sora megszuletik", async () => {
    const { out, stdout, stderr } = collector();
    const { db, hivasok } = adatbazis();
    const keresek: { url: string; method: string }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch(keresek),
      ),
    );

    /** A bukas OKA a hibauzenetbe kerul: enelkul csak annyi latszana, hogy 1 !== 0. */
    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    assert.match(stdout.join(""), /prod-1: created -> prod_medusa_1/);
    /**
     * A FELIRAS TENYLEG MEGTORTENT. Ez az allitas NEM ovatoskodas: a hivo
     * `try/catch`-e elnyeli az iras hibajat (szandekosan, mert egy
     * diagnosztikai mezo nem allithatja meg a termek tobbi mezojet), tehat egy
     * elhasalt feliras kulonben LATHATATLAN lenne. Merve: amig a dupla nem
     * ismerte az `update` metodust, mind a 2310 teszt zold volt.
     */
    assert.equal(
      stdout.join("").includes("nem került a termékre"),
      false,
      stdout.join(""),
    );
    /**
     * ES AZ OK AZ OTODIK, NEM AZ ELSO. Ennek a termeknek a FORRASBAN nincs
     * kep-sora (`images: []`), tehat nem "nincs athozva a mesterbe", hanem
     * "nincs mit kikuldeni". Ez a ket allapot ma egyforman nezett ki: egyikrol
     * sem irtunk ki semmit.
     */
    const felirasok = hivasok.filter((h) => h.metodus === "product.update");
    assert.equal(felirasok.length, 1);
    const irt = (
      felirasok[0]!.args as {
        data: {
          medusaImageBlockReason: string | null;
          medusaImageBlockDetails: string | null;
          medusaImageBlockedAt: Date | null;
        };
      }
    ).data;
    assert.equal(irt.medusaImageBlockReason, "NO_IMAGE_ROW");
    assert.match(irt.medusaImageBlockDetails ?? "", /nincs mit kiküldeni/);
    assert.ok(irt.medusaImageBlockedAt instanceof Date);

    const utak = keresek.map((k) => `${k.method} ${new URL(k.url).pathname}`);
    assert.deepEqual(utak, [
      "GET /admin/sales-channels/sc_1",
      "GET /admin/products",
      // kártya 2a7f2313: a létrehozás a bolt alapértelmezett profilját kapja
      "GET /admin/shipping-profiles",
      "POST /admin/products",
      // SEO P0 PR 11: a márka nélküli termék kapcsolatát is megnézi (írni nem ír)
      "GET /admin/product-brands/prod_medusa_1",
    ]);
    assert.match(
      stdout.join(""),
      /szállítás: profil: az alapértelmezett; osztály: nincs korlátozás/,
    );

    /** A LEKEPEZES SORA: a vetites utan a par be van irva, es csak egyszer. */
    const irasok = hivasok.filter(
      (h) => h.metodus === "externalReference.create",
    );
    assert.equal(irasok.length, 1);
    const adat = (irasok[0]!.args as { data: Record<string, unknown> }).data;
    assert.equal(adat.entityId, "prod-1");
    assert.equal(adat.externalId, "prod_medusa_1");
  });

  /**
   * A KÖTÉS IDEJE A BEOLVASÁSÉ, NEM AZ ÍRÁSÉ (kártya 25155727, barracuda 77287). MI PIROSÍT: a kötés `lastSyncedAt`-je a termék
   * beolvasása UTÁNI idő; akkor egy, a beolvasás és az írás között levett akció vetítettnek látszana, és az ütemező nem venné elő
   * újra. A teszt a beolvasás után 20 ms-ot vár, hogy a két idő biztosan szétváljon.
   */
  it("a kötés lastSyncedAt-je nem későbbi a termék beolvasásánál", async () => {
    const { out, stdout, stderr } = collector();
    const { db, hivasok } = adatbazis();
    const termekek = (
      db as unknown as {
        product: { findUnique: (a: unknown) => Promise<unknown> };
      }
    ).product;
    const eredeti = termekek.findUnique;
    let olvasva: number | null = null;
    termekek.findUnique = async (args: unknown) => {
      olvasva ??= Date.now();
      const sor = await eredeti(args);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return sor;
    };

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch([]),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const iras = hivasok.find((h) => h.metodus === "externalReference.create");
    const ido = (iras?.args as { data: { lastSyncedAt: Date } } | undefined)
      ?.data.lastSyncedAt;
    assert.ok(ido instanceof Date, "a kötés sora megszületik");
    assert.ok(olvasva !== null);
    assert.ok(
      ido.getTime() <= olvasva,
      `a kötés ideje (${ido.toISOString()}) a beolvasás (${new Date(olvasva).toISOString()}) után áll`,
    );
  });

  /**
   * AZ INAKTIVALT TERMEK AKTIV VALTOZAT NELKUL (kartya ca422e92).
   *
   * MI PIROSIT: az inaktiv termek, amelynek a valtozata is inaktiv, `no-sku`
   * okkal megall (a bolt published vagy jelolo nelkuli draft marad, a kotes nem
   * lep, es az utemezo minden korben ujra elovenne); vagy a kikuldott torzsben
   * nem draft, csatorna nelkul, kifutott jelolovel megy. A KONTROLL az aktiv
   * termek ugyanazzal az inaktiv valtozattal: az tovabbra is megall, mert ott
   * az inaktiv valtozat nem mehet ki.
   */
  it("az inaktiv termek aktiv valtozat nelkul is kimegy, draftkent, kifutott jelolovel", async () => {
    for (const [aktiv, vartKod] of [
      [false, 0],
      [true, 1],
    ] as const) {
      const { out, stdout, stderr } = collector();
      const alap = termek();
      const { db } = adatbazis(
        termek({
          isActive: aktiv,
          variants: [{ ...alap.variants[0]!, isActive: false }],
          channelListings: [
            {
              channel: "UNAS",
              slug: "teszt-termek",
              seoRobots: null,
              seoTitle: null,
              seoDescription: null,
              seoKeywords: null,
              productUrl: "https://www.acropora.hu/Teszt-termek",
            },
          ],
        }),
      );
      const keresek: { url: string; method: string; body: unknown }[] = [];

      const code = await boltiKorben(() =>
        runProjectionCli(
          ["prod-1"],
          out,
          provider(environmentSetting),
          boltiKornyezet,
          db,
          boltiFetchTorzzsel(keresek),
        ),
      );

      const naplo = stderr.join("") + stdout.join("");
      assert.equal(code, vartKod, `aktiv=${aktiv}: ${naplo}`);
      const letrehozas = keresek.find(
        (k) => k.url.endsWith("/admin/products") && k.method === "POST",
      );
      if (aktiv) {
        assert.match(naplo, /MEGÁLLT \(no-sku\)/);
        assert.equal(letrehozas, undefined);
        continue;
      }
      assert.ok(letrehozas, naplo);
      const torzs = letrehozas.body as {
        status: string;
        sales_channels: unknown[];
        metadata?: Record<string, unknown>;
        variants: { sku: string }[];
      };
      assert.equal(torzs.status, "draft");
      assert.deepEqual(torzs.sales_channels, []);
      assert.equal(torzs.metadata?.discontinued, "true");
      assert.deepEqual(
        torzs.variants.map((v) => v.sku),
        ["SKU-1"],
      );
      assert.match(naplo, /a termék inaktív/);
    }
  });

  /**
   * A WEBSHOP-SLUG AZ ELSŐ VETÍTÉSKOR (SEO D2, seo-d2-slug-bekotes).
   *
   * MI PIROSÍT: a WEBSHOP-slug nélküli termék nem kér slugot (a kézzel felvitt termék
   * handle-je a Medusa ékezetes névből képzett alakja marad); a kapott slug nem lesz
   * handle a kapcsoló mellett; a meglévő slugot újra kéri; vagy egy elbukó képzés a
   * vetítést is megállítja.
   */
  const unasSor = {
    channel: "UNAS",
    slug: "teszt-termek",
    seoRobots: null,
    seoTitle: null,
    seoDescription: null,
    seoKeywords: null,
    productUrl: null,
  };
  const futas = async (
    channelListings: unknown[],
    env: Record<string, string>,
    ensure: (productId: string) => Promise<string>,
  ) => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(termek({ channelListings }));
    const keresek: { url: string; method: string; body: unknown }[] = [];
    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        { ...boltiKornyezet, ...env },
        db,
        boltiFetchTorzzsel(keresek),
        ensure,
      ),
    );
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    return {
      code,
      naplo: stderr.join("") + stdout.join(""),
      stderr: stderr.join(""),
      handle: (letrehozas?.body as { handle?: string } | undefined)?.handle,
    };
  };

  it("a WEBSHOP-slug nélküli termék az első vetítéskor slugot kap, és a kapcsolóval az lesz a handle", async () => {
    const kert: string[] = [];
    const ensure = async (id: string) => (kert.push(id), "teszt-termek-sku-1");
    const be = await futas(
      [unasSor],
      { MEDUSA_HANDLE_FROM_WEBSHOP_SLUG: "true" },
      ensure,
    );
    assert.equal(be.code, 0, be.naplo);
    assert.deepEqual(kert, ["prod-1"]);
    assert.equal(be.handle, "teszt-termek-sku-1");
    assert.match(be.naplo, /webshop-slug képezve: teszt-termek-sku-1/);
    // a kapcsoló nélkül a slug képződik, a handle a mai (UNAS) marad
    const ki = await futas([unasSor], {}, ensure);
    assert.equal(ki.code, 0, ki.naplo);
    assert.equal(ki.handle, "teszt-termek");
    // a kézzel felvitt termék: se UNAS-, se WEBSHOP-sor; a kapcsolóval a handle a slug
    const kezi = await futas(
      [],
      { MEDUSA_HANDLE_FROM_WEBSHOP_SLUG: "true" },
      ensure,
    );
    assert.equal(kezi.handle, "teszt-termek-sku-1");
  });

  it("a meglévő WEBSHOP-slugot nem kéri újra", async () => {
    const kert: string[] = [];
    const meglevo = await futas(
      [unasSor, { ...unasSor, channel: "WEBSHOP", slug: "mar-van" }],
      { MEDUSA_HANDLE_FROM_WEBSHOP_SLUG: "true" },
      async (id) => (kert.push(id), "uj"),
    );
    assert.equal(meglevo.code, 0, meglevo.naplo);
    assert.deepEqual(kert, []);
    assert.equal(meglevo.handle, "mar-van");
  });

  it("az elbukó slug-képzés nem állítja meg a vetítést: a mai úton megy, egy naplósorral", async () => {
    const r = await futas(
      [unasSor],
      { MEDUSA_HANDLE_FROM_WEBSHOP_SLUG: "true" },
      async () => {
        throw new TypeError("a@b.hu");
      },
    );
    assert.equal(r.code, 0, r.naplo);
    assert.equal(r.handle, "teszt-termek");
    assert.match(r.stderr, /a webshop-slug nem képződött \(TypeError\)/);
    assert.doesNotMatch(r.stderr, /a@b\.hu/);
  });

  /**
   * A SIKER NULLAZ, ES EZ NEM MELLEKES: EGY OTTFELEJTETT OK HAZUDIK.
   *
   * A kep itt UGY megy ki, hogy a taroloig el sem jutunk: a lekepezes MAR
   * letezik, tehat a kiado a tarolt bolti cimet adja tovabb, es nem tolt fel
   * semmit. Ez az egyetlen ut, amin a harness-ben sikeres kep-kivitel merheto
   * -- a masolo es a publikalo kulon memoriabeli tarolot kap, tehat egy VALODI
   * feltoltes itt nem tud vegigmenni (ezt a szomszed teszt kommentje meri).
   */
  it("sikeres kep-kivitel utan MIND A HAROM oszlop nullazodik", async () => {
    const { out, stdout, stderr } = collector();
    const kepSor = {
      id: "img-1",
      url: "https://kep.test/1.jpg",
      storageKey: "product/prod-1/img-1",
      fileName: "1.jpg",
    };
    // a soron korabbi blokk all: a siker ezt nullazza (valtozas, tehat iras)
    const { db, hivasok } = adatbazis(
      termek({
        images: [kepSor],
        medusaImageBlockReason: "MASTER_MISSING",
        medusaImageBlockDetails: "a kep nincs athozva a mesterbe",
      }),
      {
        productImage: {
          findMany: async () => [kepSor],
          update: async () => ({}),
        },
        externalReference: {
          findMany: async () => [],
          /**
           * A TERMEK lekepezese nincs, a KEPE viszont van. A ketto ugyanazon a
           * metoduson jon be, ezert az `entityType` donti el, melyiket kerdezik.
           */
          findUnique: async (args: unknown) => {
            const { where } = args as {
              where: {
                system_entityType_entityId?: { entityType: string };
                system_entityType_externalId?: { entityType: string };
              };
            };
            const tipus =
              where.system_entityType_entityId?.entityType ??
              where.system_entityType_externalId?.entityType;
            return tipus === "ProductImage"
              ? {
                  entityId: `prod-1:${kepSor.url}`,
                  externalId: "fajl_1",
                  externalKey: "https://bolt.test/static/1.jpg",
                  lastSyncedAt: new Date("2026-09-01T00:00:00.000Z"),
                }
              : null;
          },
          create: async () => ({
            entityId: "prod-1",
            externalId: "prod_medusa_1",
            lastSyncedAt: new Date(),
          }),
          deleteMany: async () => ({ count: 0 }),
        },
      },
    );

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch([]),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    assert.equal(
      stdout.join("").includes("nem került a termékre"),
      false,
      stdout.join(""),
    );

    const felirasok = hivasok.filter((h) => h.metodus === "product.update");
    assert.equal(felirasok.length, 1);
    assert.deepEqual((felirasok[0]!.args as { data: unknown }).data, {
      medusaImageBlockReason: null,
      medusaImageBlockDetails: null,
      medusaImageBlockedAt: null,
    });
  });

  /**
   * A FELIRAS NEM VALTOZTAT A VETITES VISELKEDESEN, ES EZ acrobot KIKOTESE.
   *
   * A kep-hiba SZANDEKOSAN csak a kep-mezot erinti: egy termek, aminek a nevet
   * javitottuk, attol meg frissuljon, hogy a kepei uton vannak. Ha egy
   * DIAGNOSZTIKAI mezo felirasa megallitana a termeket, az pont ezt forditana
   * meg.
   */
  /**
   * VALTOZATLAN BLOKKOLAS: NINCS TERMEK-IRAS. Ez a mert hiba ellenszere: minden
   * `product.update` frissiti az `updatedAt`-et, amit az utemezo forras-
   * valtozasnak lat, es ugyanaz a koteg forgott korrol korre (2026-10-07).
   */
  it("valtozatlan kep-blokkolasnal a termek sorat nem irja", async () => {
    const { out, stdout, stderr } = collector();
    const { db, hivasok } = adatbazis(
      termek({
        medusaImageBlockReason: NO_IMAGE_ROW_BLOCK.reason,
        medusaImageBlockDetails: NO_IMAGE_ROW_BLOCK.details,
      }),
    );
    const keresek: Array<{ method: string; url: string }> = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    assert.match(stdout.join(""), /prod-1: created -> prod_medusa_1/);
    assert.equal(
      hivasok.filter((h) => h.metodus === "product.update").length,
      0,
    );
  });

  it("ha a feliras elhasal, a termek attol meg kimegy", async () => {
    const { out, stdout, stderr } = collector();
    const { db, hivasok } = adatbazis(termek(), {
      product: {
        findMany: async () => [],
        findUnique: async () => termek(),
        update: async () => {
          throw new Error("az adatbazis nem valaszol");
        },
      },
    });

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch([]),
      ),
    );

    // A TERMEK EREDMENYE VALTOZATLAN: kiment, es a kilepesi kod nulla.
    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    assert.match(stdout.join(""), /prod-1: created -> prod_medusa_1/);
    // ES A BUKAS NEM NEMA: egy sor megnevezi.
    assert.match(stdout.join(""), /a kép-blokkolás oka nem került a termékre/);
    assert.equal(
      hivasok.some((h) => h.metodus === "externalReference.create"),
      true,
    );
  });

  /**
   * A MASODIK IRO HIVAS: a `storageKey` visszairasa a kep sorara.
   *
   * A ket iro hivast KULON allitas meri, mert a kockazat is kulon all: az
   * elso egy lekepezest TOROL, ez pedig egy meglevo sort IR AT.
   *
   * AMIT EZ AZ ALLITAS MEG NEM MER, ES KIMONDVA: a kep ezutan NEM megy ki a
   * boltba. A masolo es a publikalo KET KULON `createDocumentStore(env)`
   * hivast kap, tehat `DOCUMENT_STORE_ROOT` nelkul ket kulon memoriabeli
   * tarolo all -- amibe az egyik ir, abbol a masik nem olvas. Elesben (beallitott
   * gyokerrel) ugyanaz a fajlrendszeres tarolo all mindket helyen. Ez MERES,
   * nem javitas: a sor itt all, hogy a kovetkezo olvaso lassa.
   */
  /**
   * AMI NEM KERULT RA: A SIKER MELLE, ES CSAK AKKOR, HA VAN MIT MONDANIA.
   *
   * A KET ALLITAS EGYUTT MER, es kulon-kulon egyik sem eleg: ha a sor MINDEN
   * termeknel megjelenne, akkor nem a hianyt mondja, hanem mindig beszel -- es
   * egy sor, ami mindig ott all, ket nap alatt lathatatlan lesz.
   */
  it("kiirja a siker melle, hogy a kategoria nem kerult ra", async () => {
    const { out, stdout, stderr } = collector();
    // Az `isPrimary` ugyanabbol az okbol all itt, mint a reszfa-tesztnel.
    const { db } = adatbazis(
      termek({ categories: [{ categoryId: "kat-1", isPrimary: true }] }),
    );

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch([]),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    assert.match(stdout.join(""), /nem került rá: kategória/);
  });

  /**
   * ES A MASIK IRANY: akinek NINCS kategoriaja, az nem "veszitett" semmit. Ez a
   * kontroll arra, hogy a sor a HIANYT mondja, nem a puszta uressegt.
   */
  it("NEM irja ki annal a termeknel, aminek nincs is kategoriaja", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(termek());

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch([]),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    assert.equal(stdout.join("").includes("nem került rá"), false);
  });

  /**
   * A HATOKOR-SOR EGYSZER ALL OTT, NEM TERMEKENKENT.
   *
   * A darabszam maga az allitas: ket termekre futtatva is EGY sor. Egy
   * termekenkent ismetlodo mondat ugyanazt a lathatatlansagot okozna, mint egy
   * mindig kiirt "nem került rá".
   */
  it("a hatokor-sor pontosan egyszer all ott, ket termeknel is", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(termek());

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1", "prod-2"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch([]),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const szoveg = stdout.join("");
    assert.match(szoveg, /nem állít árat és készletet/);
    assert.equal(szoveg.split("nem állít árat és készletet").length - 1, 1);
  });

  /**
   * A KEP-LISTA MINDEN UPDATE-BEN KIMEGY, AKKOR IS, HA SEMMI NEM VALTOZOTT.
   *
   * === EZ MERT VISELKEDES, NEM OHAJ ===
   *
   * Merve 2026-09-04, a kimeno keres TORZSEN: egy olyan futasban, ahol a
   * lekepezes MAR letezett es a forras NEM valtozott, a kep-lista teljes
   * egeszeben kiment, a `thumbnail` mezovel egyutt. Nincs osszehasonlitas a
   * bolt mai allapotaval: a lista feltetel nelkul bekerul a torzsbe, ha a
   * termeknek van kepe.
   *
   * === MIERT KELL RA ALLITAS ===
   *
   * A cel oldalon a `images` mezo az update-agon CSERE-szemantikaju. Vagyis ha
   * valaki a bolt admin feluleten KEZZEL javit egy kep-cimet, a kovetkezo
   * vetites-futas visszairja a mienket -- csendben, sikeres valasszal. Ma ezt a
   * viselkedest SEMMI nem orzi, tehat egy jovobeli valtoztatas eszrevetlenul
   * megfordithatna.
   *
   * ES HA EZT SZANDEKOSAN MEGVALTOZTATJUK, EZ A TESZT PIROS LESZ -- ez nem hiba,
   * hanem a lenyeg: akkor a dontes LATSZIK, ahelyett hogy egy futas kozben
   * derulne ki.
   */
  function valtozatlanAllapotDb(kepSor: {
    id: string;
    url: string;
    storageKey: string;
    fileName: string;
    altText?: string | null;
    title?: string | null;
  }) {
    return adatbazis(termek({ images: [kepSor] }), {
      productImage: {
        findMany: async () => [kepSor],
        update: async () => ({}),
      },
      externalReference: {
        findMany: async () => [],
        /**
         * MIND A KET LEKEPEZES MAR ALL: a termeke (ettol megy az UPDATE agra,
         * nem a create-re) es a kepe (ettol a kiado a TAROLT cimet adja tovabb,
         * es nem tolt fel semmit). Ez egyutt allitja elo azt az allapotot, ahol
         * SEMMI nem valtozott -- epp ezt akarjuk merni.
         */
        findUnique: async (args: unknown) => {
          const { where } = args as {
            where: Record<string, { entityType: string } | undefined>;
          };
          const tipus = (
            where.system_entityType_entityId ??
            where.system_entityType_externalId
          )?.entityType;
          return tipus === "ProductImage"
            ? {
                entityId: `prod-1:${kepSor.url}`,
                externalId: "fajl_1",
                externalKey: TAROLT_BOLTI_CIM,
                lastSyncedAt: new Date("2026-09-01T00:00:00.000Z"),
              }
            : {
                entityId: "prod-1",
                externalId: "prod_medusa_1",
                externalKey: null,
                lastSyncedAt: new Date("2026-09-01T00:00:00.000Z"),
              };
        },
        create: async () => ({
          entityId: "prod-1",
          externalId: "prod_medusa_1",
          lastSyncedAt: new Date(),
        }),
        update: async () => ({
          entityId: "prod-1",
          externalId: "prod_medusa_1",
          lastSyncedAt: new Date(),
        }),
        deleteMany: async () => ({ count: 0 }),
      },
    });
  }

  /** A bolt duplaja, ami a keres TORZSET is felirja -- ez az allitas targya. */
  function torzsetIroFetch(
    torzsek: { ut: string; modszer: string; torzs: string }[],
  ): typeof fetch {
    return (async (url: unknown, init?: RequestInit) => {
      const cim = String(url);
      torzsek.push({
        ut: new URL(cim).pathname,
        /**
         * A MODSZER IS ROGZUL, MERT UGYANARRA AZ UTRA MOSTANTOL KETFELE HIVAS
         * MEGY: a metaadat LEKERDEZESE (GET, ures torzs) es a FRISSITES (POST).
         * Modszer nelkul a kereses a GET-et talalta meg elobb, es a teszt egy
         * ures szovegen hasalt el `Unexpected end of JSON input` hibaval --
         * ami ugy nezett ki, mintha a frissites maradt volna el.
         */
        modszer: String(init?.method ?? "GET"),
        torzs: String(init?.body ?? ""),
      });
      if (cim.includes("/admin/sales-channels/"))
        return valasz({ sales_channel: { id: "sc_1", name: "Bolt" } });
      if (cim.includes("/admin/products?")) return valasz({ products: [] });
      if (cim.includes("fields=id,metadata"))
        return valasz({ product: { id: "prod_medusa_1", metadata: null } });
      return valasz({ product: { id: "prod_medusa_1" } });
    }) as unknown as typeof fetch;
  }

  async function valtozatlanFutas(altText: string | null = null) {
    const { out, stdout, stderr } = collector();
    const kepSor = {
      id: "img-1",
      url: "https://kep.test/1.jpg",
      storageKey: "product/prod-1/img-1",
      fileName: "1.jpg",
      altText,
      title: null,
    };
    const torzsek: { ut: string; modszer: string; torzs: string }[] = [];
    const { db } = valtozatlanAllapotDb(kepSor);

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        torzsetIroFetch(torzsek),
      ),
    );
    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const frissites = torzsek.find(
      (t) => t.ut === "/admin/products/prod_medusa_1" && t.modszer === "POST",
    );
    assert.ok(
      frissites,
      "nem ment ki termek-frissites: " + JSON.stringify(torzsek),
    );
    return JSON.parse(frissites.torzs) as Record<string, unknown>;
  }

  it("a kep-lista akkor is kimegy, ha semmi nem valtozott", async () => {
    const torzs = await valtozatlanFutas();

    assert.deepEqual(torzs.images, [{ url: TAROLT_BOLTI_CIM }]);
  });

  /**
   * A `thumbnail` KULON allitas, mert kulon mezo es kulon is elveszhet. Az
   * update-agon nincs visszaeses az `images[0]` ertekere: ha a mezo kimarad, a
   * REGI fo kep marad odaat -- csendben.
   */
  it("a fo kep (thumbnail) is minden update-ben kimegy", async () => {
    const torzs = await valtozatlanFutas();

    assert.equal(torzs.thumbnail, TAROLT_BOLTI_CIM);
  });

  /**
   * AZ ALT A KIADOTT (bolti) CIMMEL MEGY, NEM A FORRAS CIMEVEL (SEO P0 PR 9).
   * A kirakat a kep-listaban a bolti cimet latja, tehat csak azzal tud
   * parositani; a forras cime ott sehol nem all.
   */
  it("a kep altja a metaadatban a bolti cimmel megy ki", async () => {
    const torzs = await valtozatlanFutas("Pumpa elolrol");
    const metadata = torzs.metadata as Record<string, unknown> | undefined;

    assert.equal(
      metadata?.acropora_images,
      JSON.stringify([
        { url: TAROLT_BOLTI_CIM, alt: "Pumpa elolrol", title: null },
      ]),
    );
  });

  /**
   * AZ ALT, AMI CSAK A TERMEK NEVE, KI SEM MEGY (acrobot eles merese, 28126):
   * a futo a termek nevet is atadja, kulonben ez a szuro nem tud elsulni.
   */
  it("a csak a termek nevet ismetlo alt nem megy ki", async () => {
    const torzs = await valtozatlanFutas("Teszt termék");
    const metadata = torzs.metadata as Record<string, unknown> | undefined;

    assert.equal(metadata?.acropora_images, undefined);
  });

  it("a kep mestere atkerul, es a storageKey a sorba iródik", async () => {
    const { out, stdout, stderr } = collector();
    const { db, hivasok } = adatbazis(
      termek({
        images: [
          {
            id: "img-1",
            url: "https://shop.acropora.hu/img/1.jpg",
            storageKey: null,
            fileName: "1.jpg",
          },
        ],
      }),
    );
    const keresek: { url: string; method: string }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetch(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));

    const irasok = hivasok.filter((h) => h.metodus === "productImage.update");
    assert.equal(irasok.length, 1);
    const args = irasok[0]!.args as {
      where: { id: string };
      data: { storageKey: string };
    };
    assert.equal(args.where.id, "img-1");
    assert.match(args.data.storageKey, /product/);

    /**
     * AZ UJRAOLVASAS RENDEZVE (SEO P0 PR 9): a kiadott cimek es az altok
     * index szerint parosodnak, es az elso elem a fo kep.
     */
    const ujraolvasas = hivasok.find(
      (h) => h.metodus === "productImage.findMany",
    );
    assert.ok(ujraolvasas, "a masolas utan nem olvasta ujra a kepeket");
    assert.deepEqual((ujraolvasas.args as { orderBy?: unknown }).orderBy, [
      { sortOrder: "asc" },
      { id: "asc" },
    ]);

    /** A kep bajtjai a LEHIVASBOL jonnek, nem a semmibol. */
    assert.equal(
      keresek.some((k) => k.url === "https://shop.acropora.hu/img/1.jpg"),
      true,
    );
    /** A zaro sor megnevezi, hogy a mester atkerult. */
    assert.match(stdout.join(""), /1 kép mestere került át/);
  });

  /**
   * A RÉGI BOLTRA MUTATÓ LEÍRÁS-LINKEK ÁTÍRÁSA A VETÍTÉSKOR (card aaf002d3). MI PIROSIT: a futtató nem a szabályok szerinti
   * Commerce-címet küldi a boltba; a jóváhagyott szöveget is átírja; a szabályok nélkül (dupla adatbázis, nincs betöltő) a
   * leírás NEM ugyanaz, mint a mai; a betöltés bukása leállítja a vetítést; az átírás nem látszik a kimeneten.
   */
  const REGI_LINKES = (host: string) =>
    `<p>Lásd: <a href="https://${host}/Valenciennea-bella">Valenciennea</a> és <a href="https://${host}/spg/821031,2630685/Doktorhalak">cikk</a>.</p>`;

  it("a leírás régi-bolt linkje a szabály szerinti Commerce-címre megy ki, a leképezetlen érintetlen, a kimenet megmondja", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(
      termek({ description: REGI_LINKES("shop.acropora.hu") }),
    );
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
        undefined,
        async () =>
          new Map([["/valenciennea-bella", "/hu/termek/valenciennea-bella"]]),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    const leiras = (letrehozas?.body as { description?: string }).description;
    assert.match(leiras ?? "", /href="\/hu\/termek\/valenciennea-bella"/);
    // a leképezetlen cikk-link érintetlen
    assert.match(
      leiras ?? "",
      /href="https:\/\/shop\.acropora\.hu\/spg\/821031,2630685\/Doktorhalak"/,
    );
    assert.match(
      stdout.join(""),
      /régi-bolt link a leírásban: 1 átírva, 1 nem leképezett \(\/spg\/821031,2630685\/Doktorhalak\)/,
    );
    assert.match(
      stdout.join(""),
      /Régi-bolt linkek a leírásokban: 1 átírva a Commerce-címre, 1 különböző út nem leképezett/,
    );
  });

  it("szabályok nélkül (dupla adatbázis, nincs betöltő) a leírás a mai marad: a régi link nem íródik át", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(
      termek({ description: REGI_LINKES("shop.acropora.hu") }),
    );
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.equal(
      (letrehozas?.body as { description?: string }).description,
      REGI_LINKES("shop.acropora.hu"),
    );
    assert.doesNotMatch(stdout.join(""), /régi-bolt link/i);
    // a dupla adatbázis mellé a futtató NEM nyúl a globális adatbázishoz: a betöltés meg sem próbálkozik (nincs bukás-sor)
    assert.doesNotMatch(stderr.join(""), /nem töltődtek be/);
  });

  it("a szabályok betöltésének bukása nem állítja le a vetítést: a linkek érintetlenek, és a hiba kimondva", async () => {
    const { out, stdout, stderr } = collector();
    const { db } = adatbazis(
      termek({ description: REGI_LINKES("shop.acropora.hu") }),
    );
    const keresek: { url: string; method: string; body: unknown }[] = [];

    const code = await boltiKorben(() =>
      runProjectionCli(
        ["prod-1"],
        out,
        provider(environmentSetting),
        boltiKornyezet,
        db,
        boltiFetchTorzzsel(keresek),
        undefined,
        async () => {
          throw new Error("db down");
        },
      ),
    );

    assert.equal(code, 0, stderr.join("") + stdout.join(""));
    const letrehozas = keresek.find(
      (k) => k.url.endsWith("/admin/products") && k.method === "POST",
    );
    assert.equal(
      (letrehozas?.body as { description?: string }).description,
      REGI_LINKES("shop.acropora.hu"),
    );
    assert.match(
      stderr.join(""),
      /A régi bolt linkjeinek szabályai nem töltődtek be/,
    );
  });
});
