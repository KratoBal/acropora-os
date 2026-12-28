import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * MINDEN KORNYEZETI VALTOZO, AMIT A KOD OLVAS, ALLJON MINDKET SABLONBAN.
 *
 * MIERT KELL EZ. 2026-09-04-ig a Medusa integracio KILENC valtozoja kozul
 * EGYIK SEM allt egyik sablonban sem, holott a kod mindet olvassa. Aki egy
 * telepitest allitott be, a ket fajlbol nem tudhatta meg, mi kell -- es a
 * production sablon fejlece MAGA jelezte ket masik helyen ugyanezt (a
 * `UNAS_ORDER_SYNC_*` es a `NAV_INVOICE_SYNC_*` csaladnal). Harom eset ugyanaz
 * az alak: nem egyszeri figyelmetlenseg, hanem ismetlodo hiba.
 *
 * A LISTA GEPI, NEM KEZZEL KARBANTARTOTT: a fabol jon. Egy kezzel irt lista
 * pontosan az uj esetet hagyna ki -- azt, amiert a halo letezik. (Merve
 * ugyanezen a napon: harom kezzel irt fajlnev-tabla a repoban a regi nevre
 * mutatott egy kiemeles utan, es ZOLD MARADT volna, ha nincs bennuk ismert
 * pozitiv kontroll.)
 *
 * A NEGY HOZZAFERESI ALAK, ES CSAK AZ ELSOT LATJA A SZOKASOS MINTA:
 *
 *   kozvetlen     process.env.NEV
 *   indexelt      env["NEV"]
 *   konstanson at const K = "NEV"; env[K]
 *   osszefuzve    env[`NEV_V${verzio}`]   -- a verzioszam a NEV resze
 *
 * A harmadik NEM elmeleti: kilenc valtozo all igy, koztuk a
 * MEDUSA_STOREFRONT_SALES_CHANNEL_ID. Egy halo, ami csak az elso alakot nezi,
 * TELJESNEK LATSZANA es kilencet nem latna.
 */

/** A repo gyokere: a forditott spec a `test-dist/common/` alatt fut. */
const REPO = new URL("../../../../", import.meta.url).pathname;

const FA = ["apps/api/src", "apps/web/src", "packages"];

/**
 * EZ A FAJL KIMARAD A BEJARASBOL, ES EZT MERES HOZTA ELO, NEM ELOVIGYAZATOSSAG.
 *
 * Az elso futas negy nem letezo valtozot jelentett (`PELDA_KOZVETLEN` es
 * tarsai): a kontroll-teszt MINTAJAT olvasta be sajat magabol. Egy mero, ami a
 * sajat peldait meri, mindig talal valamit.
 *
 * A `PELDA_` elotag kizarasa rossz megoldas lett volna: az egy kezzel
 * karbantartott kivetel, es a kovetkezo pelda mas nevet kapna. A FAJL
 * kizarasa szerkezeti -- es nem veszit el semmit, mert egy halo nem olvas
 * kornyezeti valtozot.
 */
const SAJAT_FAJL = "env-template-coverage.spec.ts";

/**
 * A KOMMENTEKET KI KELL SZURNI, ES EZT NEM ELOVIGYAZATOSSAGBOL IRJUK IDE.
 *
 * Az elso meresem `MEDUSA_` nevu valtozot talalt, ami nem letezik: egy spec
 * KOMMENTJE idezte az `env.MEDUSA_...` alakot egy felsorolasban. Egy halo, ami
 * kommentre riaszt, ugyanolyan haszontalan, mint az, amelyik nem riaszt.
 */
function kodSorok(tartalom: string): string {
  return tartalom
    .split("\n")
    .filter((sor) => !/^\s*(\*|\/\/|\/\*)/.test(sor))
    .join("\n");
}

function tsFajlok(): string[] {
  const talalt: string[] = [];
  const bejar = (ut: string): void => {
    let bejegyzesek;
    try {
      bejegyzesek = readdirSync(ut, { withFileTypes: true });
    } catch {
      return;
    }
    for (const bejegyzes of bejegyzesek) {
      const teljes = `${ut}/${bejegyzes.name}`;
      if (bejegyzes.isDirectory()) {
        if (
          ["node_modules", "dist", "test-dist", ".turbo"].includes(
            bejegyzes.name,
          )
        )
          continue;
        bejar(teljes);
      } else if (
        bejegyzes.name.endsWith(".ts") &&
        bejegyzes.name !== SAJAT_FAJL
      )
        talalt.push(teljes);
    }
  };
  for (const gyoker of FA) bejar(`${REPO}${gyoker}`);
  return talalt.sort();
}

const KOZVETLEN = /(?:process\.)?env(?:ironment)?\.([A-Z][A-Z0-9_]{2,})/g;
const INDEXELT =
  /(?:process\.)?env(?:ironment)?\[\s*["']([A-Z][A-Z0-9_]{2,})["']\s*\]/g;
const KONSTANS_HIVAS =
  /(?:process\.)?env(?:ironment)?\[\s*([A-Z][A-Za-z0-9_]*)\s*\]/g;
const OSSZEFUZOTT =
  /(?:process\.)?env(?:ironment)?\[\s*`([A-Z][A-Z0-9_]*)\$\{/g;

interface Leletek {
  nevek: Set<string>;
  prefixek: Set<string>;
}

function olvasottValtozok(): Leletek {
  const nevek = new Set<string>();
  const prefixek = new Set<string>();
  const konstansNevek = new Set<string>();
  const szovegek: string[] = [];

  for (const fajl of tsFajlok()) {
    const kod = kodSorok(readFileSync(fajl, "utf8"));
    szovegek.push(kod);
    for (const [, nev] of kod.matchAll(KOZVETLEN)) nevek.add(nev!);
    for (const [, nev] of kod.matchAll(INDEXELT)) nevek.add(nev!);
    for (const [, nev] of kod.matchAll(KONSTANS_HIVAS)) konstansNevek.add(nev!);
    for (const [, nev] of kod.matchAll(OSSZEFUZOTT)) prefixek.add(nev!);
  }

  // A konstansok ERTEKET is fel kell oldani: a `env[K]` alakbol csak a K nev
  // latszik, a valtozo neve a K DEFINICIOJABAN all.
  for (const kod of szovegek)
    for (const konstans of konstansNevek) {
      const minta = new RegExp(
        `\\b${konstans}\\s*(?::[^=]*)?=\\s*["']([A-Z][A-Z0-9_]{2,})["']`,
      );
      const talalat = minta.exec(kod);
      if (talalat) nevek.add(talalat[1]!);
    }

  // Az osszefuzott csalad PREFIXE nem valtozonev: a sablonban a konkret
  // peldany all (`..._V1`), tehat a prefixre nem szabad riasztani.
  for (const prefix of prefixek) nevek.delete(prefix);
  return { nevek, prefixek };
}

/**
 * SZANDEKOSAN NINCS SABLONBAN, ES EZ NEM ADOSSAG.
 *
 * KULON LISTA az `ISMERT_HIANY`-tol, mert a KETTO MAST JELENT: ez azt mondja,
 * hogy nem is kell oda; az azt, hogy kellene, es tartozunk vele. Egy kozos
 * listaban a ketto elrejtene egymast, es az adossag csendben allandova valna.
 */
const SZANDEKOS_KIVETEL = new Set<string>([
  // Csak a tesztek olvassak, futasidoben egyetlen kod-ut sem. A production
  // sablon kommentben KI IS MONDJA, hogy soha ne alljanak be elesben.
  "RUN_DB_INTEGRATION",
  "RUN_BRAND_INTEGRATION",
  /**
   * NEM A FUTO ALKALMAZAS OLVASSA, hanem a
   * `packages/database/prisma/record-release-evidence.ts` szkript. A
   * production sablon a KOMMENTEZETT alakot tartja (ugyanugy, mint a ket
   * RUN_* kapcsolonal), a fejlesztoibe viszont nem valo: az a fajl arrol
   * szol, amit egy fejlesztoi FUTTATAS igenyel.
   *
   * A megkulonboztetes nem szorszalhasogatas: ha ez a nev az ISMERT_HIANY
   * listan allna, adossagnak latszana -- holott nincs mit potolni.
   */
  "RELEASE_EVIDENCE_RESULT_DETAIL_JSON",
  /**
   * NEM A FUTO ALKALMAZAS OLVASSA, hanem a `packages/database/src/stage-anonymization/cli/anonymize.ts` parancs (a `prisma/stage-anonymize.ts` vekony csomagolo), amit a stage
   * uzemeltetoje a HOSTON futtat, egy ideiglenes adatbazison (docs/stage-anonymization.md). A ket kulcs es a
   * jelszo-lenyomat egyetlen futasra keszul, es SEMMILYEN sablonba nem valo: egy .env.example vagy
   * .env.production.example fajlban egy kulcs helye tartosnak latszana, es ez a parancs azert vesz mindent
   * kornyezetbol (nem kapcsolobol), hogy semmi ne maradjon a shell elozmenyeiben vagy a tarban. A nev sem
   * adossag: nincs mit potolni.
   */
  "STAGE_ANON_PSEUDONYM_KEY",
  "STAGE_ANON_SCAN_KEY",
  "STAGE_ANON_PASSWORD_HASH",
  "STAGE_ANON_TRIAL_COMMAND",
  // A jelszo-lenyomat segedparancs olvassa (prisma/stage-hash-password.ts), ugyanazert, mint a tobbit: host-parancs, a
  // jelszo sablonba nem valo.
  "STAGE_ANON_PASSWORD",
  // A mukodesi proba parancsa olvassa (prisma/stage-trial.ts es a stage-anonymize.ts atadasa): a sima jelszo es az API belepesi
  // pontja. Host-parancs, a jelszo sablonba nem valo. A PATH es a HOME operacios rendszer valtozo, nem beallitas: a proba-parancs
  // csak ezt a kis keszletet kapja, ezert az atadas neven nevezi oket.
  "STAGE_TRIAL_PASSWORD",
  "STAGE_TRIAL_API_MAIN",
  // A stage-anonimizalo parancs ket valtozoja a stage API KONTENERBEN futtatva (src/stage-anonymization/cli/anonymize.ts, task
  // b7b-teszt-anonimizalas): az adatbazis nevenek cserejet (a kontener sajat DATABASE_URL-je a stage adatbazisat nevezi, a futas az
  // ideiglenesen fut) es a munkaproba Redis-pingjenek logikai adatbazisat adja at. Host-parancs, egyetlen futasra: sablonba nem valo.
  "STAGE_ANON_DATABASE_NAME",
  "STAGE_TRIAL_REDIS_DB",
  // A stage-visszaallito parancs harom kapcsoloja (packages/database/src/stage-anonymization/cli/restore.ts, docs/stage-anonymization.md
  // 7. lepes): a futas elotti masolat neve es az, hogy irjon-e, illetve visszategye-e az UNAS-kulcsot. Host-parancs, egyetlen futasra.
  "STAGE_RESTORE_FROM_DATABASE",
  "STAGE_RESTORE_APPLY",
  "STAGE_RESTORE_UNAS",
  "PATH",
  "HOME",
]);

/**
 * A MAI ADOSSAG, NEVVEL. EZ A LISTA CSAK ROVIDULHET.
 *
 * A halo elso futasa 33 hianyzot talalt; a ket UNAS utemezo-csalad azota
 * bekerult a production sablonba, tehat a lista 32-rol 15-re rovidult.
 * A masodik korben (ugyanaznap) a maradek tizennegy is bekerult mindket
 * sablonba, es a tizenotodik a SZANDEKOS_KIVETEL listara. EZ A LISTA MA URES --
 * es epp ezert erdemes itt hagyni: az elso nev, ami ide kerul, a PR-ben
 * indoklast igenyel, nem egy csendes sort. Ha mind riasztana, valaki
 * kikapcsolna az egeszet -- ezert all itt a mai allapot rogzitve, es a halo
 * attol kezdve MINDEN UJAT megfog. A mai adossag felszamolasa kulon munka.
 *
 * ES A LISTA NEM NOHET: egy uj nev ide irasa ugyanaz, mint kikapcsolni a halot
 * arra az egy valtozora. Ha valaki ide ir, azt a PR-ben meg kell indokolnia.
 */
const ISMERT_HIANY = new Set<string>([]);

function sablon(nev: string): string {
  return readFileSync(`${REPO}${nev}`, "utf8");
}

/** A kikommentezett alak is szamit: az is MEGNEVEZI a valtozot. */
function allASablonban(valtozo: string, tartalom: string): boolean {
  return new RegExp(
    `^#?\\s*${valtozo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=`,
    "m",
  ).test(tartalom);
}

describe("a kornyezeti sablonok lefedettsege", () => {
  /**
   * A KONTROLL A KERESESRE. Enelkul egy elrontott minta nulla nevet adna, es a
   * halo zolden azt allitana, hogy minden valtozo dokumentalva van -- holott
   * azt jelentene, hogy a kereses romlott el.
   */
  it("megtalalja mind a negy hozzaferesi alakot egy mintan", () => {
    const minta = kodSorok(
      [
        "const a = process.env.PELDA_KOZVETLEN;",
        'const b = env["PELDA_INDEXELT"];',
        'const K = "PELDA_KONSTANSON_AT";',
        "const c = env[K];",
        "const d = environment[`PELDA_PREFIX_V${verzio}`];",
        " * a kommentben allo process.env.PELDA_KOMMENT nem szamit",
      ].join("\n"),
    );
    assert.equal(/PELDA_KOZVETLEN/.test(minta), true);
    assert.equal(/PELDA_KOMMENT/.test(minta), false);

    for (const [, nev] of minta.matchAll(KOZVETLEN))
      assert.equal(nev, "PELDA_KOZVETLEN");
    assert.deepEqual(
      [...minta.matchAll(INDEXELT)].map(([, nev]) => nev),
      ["PELDA_INDEXELT"],
    );
    assert.deepEqual(
      [...minta.matchAll(KONSTANS_HIVAS)].map(([, nev]) => nev),
      ["K"],
    );
    assert.deepEqual(
      [...minta.matchAll(OSSZEFUZOTT)].map(([, nev]) => nev),
      ["PELDA_PREFIX_V"],
    );
  });

  it("tenyleg beolvassa a fat es a ket sablont", () => {
    const fajlok = tsFajlok();
    assert.ok(
      fajlok.length >= 500,
      `Csak ${fajlok.length} TypeScript fajlt talaltam. Ez a bejaras hibaja, nem a lefedettsege.`,
    );

    const { nevek, prefixek } = olvasottValtozok();
    assert.ok(
      nevek.size >= 50,
      `Csak ${nevek.size} kornyezeti valtozot talaltam a kodban. Ez a mintak hibaja.`,
    );
    // Ket ISMERT POZITIV, ket kulonbozo alakbol: az elso kozvetlen olvasas, a
    // masodik CSAK a konstanson at latszik.
    assert.equal(nevek.has("MEDUSA_ADMIN_URL"), true);
    assert.equal(nevek.has("MEDUSA_STOREFRONT_SALES_CHANNEL_ID"), true);
    assert.ok(prefixek.size >= 1);

    for (const fajl of [".env.example", ".env.production.example"])
      assert.ok(sablon(fajl).length > 1000, `${fajl}: ures vagy olvashatatlan`);
  });

  it("minden olvasott valtozo all mindket sablonban", () => {
    const { nevek } = olvasottValtozok();
    const dev = sablon(".env.example");
    const eles = sablon(".env.production.example");

    const hianyzo = [...nevek]
      .filter((nev) => !SZANDEKOS_KIVETEL.has(nev) && !ISMERT_HIANY.has(nev))
      .filter((nev) => !allASablonban(nev, dev) || !allASablonban(nev, eles))
      .sort();

    assert.deepEqual(
      hianyzo,
      [],
      `Ezek a valtozok hianyoznak valamelyik sablonbol: ${hianyzo.join(", ")}. ` +
        `Vedd fel oket a .env.example ES a .env.production.example fajlba is.`,
    );
  });

  /**
   * A KET LISTA NEM METSZHETI EGYMAST, ES EZ NEM ELMELETI.
   *
   * A masodik adossag-korben egy nev EGYSZERRE kerult mindket listara: a
   * SZANDEKOS_KIVETEL-be szandekosan, az ISMERT_HIANY-ban pedig BENT MARADT.
   * A halo ZOLD maradt tole, mert MINDKET lista kizarja a nevet -- vagyis a
   * hiba pontosan azon a helyen volt nema, ahol a halo maga all.
   *
   * Es a kar nem a duplikacio: a KET LISTA MAST JELENT. Egy nev, ami
   * szandekosan nincs a sablonban, adossagnak latszana a masik listan -- es
   * valaki egyszer "potolni" fogja.
   */
  it("egy nev nem allhat mindket kivetel-listan", () => {
    const metszet = [...ISMERT_HIANY]
      .filter((nev) => SZANDEKOS_KIVETEL.has(nev))
      .sort();

    assert.deepEqual(
      metszet,
      [],
      `Ezek mindket kivetel-listan allnak, pedig a ketto mast jelent: ${metszet.join(", ")}`,
    );
  });

  /**
   * A KET KIVETEL-LISTA CSAK ROVIDULHET, ES EZT ALLITAS ORZI.
   *
   * Egy nev, ami a listan all, de mar bekerult a sablonokba, CSENDBEN maradna
   * ott -- es a kovetkezo olvaso azt hinne, hogy meg mindig adossag. Ez az
   * allitas kikenyszeriti a takaritast.
   */
  it("a kivetel-listakon nem all olyan nev, ami mar bent van mindket sablonban", () => {
    const dev = sablon(".env.example");
    const eles = sablon(".env.production.example");

    const folosleges = [...ISMERT_HIANY]
      .filter((nev) => allASablonban(nev, dev) && allASablonban(nev, eles))
      .sort();

    assert.deepEqual(
      folosleges,
      [],
      `Ezek mar mindket sablonban allnak, tehat vedd ki oket az ISMERT_HIANY listabol: ${folosleges.join(", ")}`,
    );
  });
});
