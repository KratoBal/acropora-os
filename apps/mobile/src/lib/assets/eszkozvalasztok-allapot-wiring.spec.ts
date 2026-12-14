import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";

/**
 * MELYIK ALLAPOTU ESZKOZT KERI A MOBIL MINDEN `listAssets` HIVASA.
 *
 * Balazs, 2026-12-14: a KMD helyszin 16 eszkoze mind javitas alatt vagy
 * uzemen kivul allt, es a hibajegynel egyik sem jelent meg. A #3488 a ket
 * hibajegy-valasztot `IN_PLACE`-re allitotta; ez a spec a munkalap
 * eszkozvalasztojat, a helyszini elotoltest es a teljes offline lehuzast
 * meri, es egy ORZOT tesz minden hivora: a `listAssets` alapertelmezese
 * `ACTIVE`, tehat egy allapot nelkuli uj hivas csendben elhagyja a hibas
 * gepet -- ures lista vagy hiba nelkul.
 *
 * MIERT FORRAS SZINTEN: az `apps/mobile` alatt nincs komponens-teszt eszkoz.
 */
const MOBIL_SRC = join(__dirname, "..", "..", "..", "src");

const olvas = (...ut: string[]) => readFileSync(join(MOBIL_SRC, ...ut), "utf8");
const kod = (forras: string) =>
  forras.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");

function forrasFajlok(konyvtar: string): string[] {
  return readdirSync(konyvtar).flatMap((nev) => {
    const ut = join(konyvtar, nev);
    if (statSync(ut).isDirectory()) return forrasFajlok(ut);
    return /\.tsx?$/.test(nev) && !/\.spec\.ts$/.test(nev) ? [ut] : [];
  });
}

/** A hivas argumentumai a legfelso szinten, zarojel- es idezojel-tudatosan. */
function argumentumok(forras: string, nyito: number): string[] {
  const args: string[] = [];
  let melyseg = 0;
  let idezojel: string | null = null;
  let aktualis = "";
  for (let i = nyito + 1; i < forras.length; i += 1) {
    const c = forras[i];
    if (idezojel) {
      if (c === idezojel && forras[i - 1] !== "\\") idezojel = null;
      aktualis += c;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") idezojel = c;
    if (c === "(" || c === "[" || c === "{") melyseg += 1;
    if (c === ")" || c === "]" || c === "}") {
      if (melyseg === 0) {
        if (aktualis.trim()) args.push(aktualis.trim());
        return args;
      }
      melyseg -= 1;
    }
    if (c === "," && melyseg === 0) {
      args.push(aktualis.trim());
      aktualis = "";
      continue;
    }
    aktualis += c;
  }
  throw new Error("lezaratlan listAssets hivas");
}

const hivasok = forrasFajlok(MOBIL_SRC).flatMap((fajl) => {
  const s = kod(readFileSync(fajl, "utf8"));
  const talalatok: { fajl: string; args: string[] }[] = [];
  for (const m of s.matchAll(/\blistAssets\(/g)) {
    // a definicio maga (`export function listAssets(`) nem hivas
    if (/function\s+$/.test(s.slice(0, m.index))) continue;
    talalatok.push({
      fajl: relative(MOBIL_SRC, fajl),
      args: argumentumok(s, (m.index ?? 0) + m[0].length - 1),
    });
  }
  return talalatok;
});

describe("a munkalap eszközválasztója és az offline letöltés IN_PLACE-t kér", () => {
  /**
   * MI PIROSIT: a regi `"ACTIVE"`. A munkalap hibas gepre is keszul; a
   * kivezetett eszkoz marad ki, a javitas alatti es az uzemen kivuli nem.
   */
  it("a munkalap eszközválasztója", () => {
    const s = kod(
      olvas("components", "worksheets", "WorksheetAssetPicker.tsx"),
    );
    assert.match(s, /listAssets\(1, 100, "", departmentId, "IN_PLACE"\)/);
  });

  /**
   * MI PIROSIT: az allapot nelkuli hivas (alapertelmezes `ACTIVE`). A pinceben
   * pont a javitas alatt allo gep adatlapja hianyozna a keszulekrol.
   */
  it("a helyszíni előtöltés", () => {
    const s = kod(olvas("components", "offline", "HelyszinLetolto.tsx"));
    assert.match(s, /listAssets\(oldal, 50, "", departmentId, "IN_PLACE"\)/);
  });

  /**
   * MI PIROSIT: az allapot nelkuli hivas. A teljes lehuzas a lista kepernyo
   * offline helyettese, es annak alap fule `IN_PLACE` ("Beépített").
   */
  it("a teljes offline lehúzás a lista képernyőn", () => {
    const s = kod(olvas("app", "assets", "index.tsx"));
    assert.match(
      s,
      /fetchPage: \(page\) => listAssets\(page, PAGE_SIZE, "", "", "IN_PLACE"\)/,
    );
    assert.match(s, /useState<AssetListStatusFilter>\("IN_PLACE"\)/);
  });
});

describe("minden mobil listAssets-hívás kimondja az állapotot", () => {
  /**
   * POZITIV KONTROLL A BEJARORA: ha a konyvtar-ut vagy a minta elcsuszik, a
   * lenti orzo nulla hivason zold maradna. Ma (2026-12-14) het hivas van.
   */
  it("POZITÍV KONTROLL: a bejáró megtalálja a hívásokat", () => {
    assert.ok(hivasok.length >= 7, `csak ${hivasok.length} hívás`);
    assert.ok(hivasok.some((h) => h.fajl.endsWith("WorksheetAssetPicker.tsx")));
  });

  /**
   * MI PIROSIT: egy uj hivas otodik argumentum nelkul. Az alapertelmezes
   * `ACTIVE`, es azzal a hibas gep ugy hianyzik, mint egy nem letezo.
   */
  it("nincs állapot nélküli hívás", () => {
    const hianyos = hivasok.filter((h) => h.args.length < 5).map((h) => h.fajl);
    assert.deepEqual(hianyos, []);
  });

  /**
   * MI PIROSIT: `"ACTIVE"` barhol mashol. Ma egyedul a szuloeszkoz-valaszto
   * ker `ACTIVE`-ot; azt ez a feladat nem erintette. Ha egy uj hely
   * tudatosan ezt kerne, ide kell felvenni.
   */
  it("ACTIVE csak a szülőeszköz-választóban", () => {
    const active = hivasok
      .filter((h) => h.args[4] === '"ACTIVE"')
      .map((h) => h.fajl);
    assert.deepEqual(active, [
      join("components", "assets", "parent-asset-picker.tsx"),
    ]);
  });
});
