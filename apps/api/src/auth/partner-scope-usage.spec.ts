import { readFileSync } from "node:fs";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

/**
 * AMELYIK METODUS HATOKORT VESZ AT, AZ HASZNALJA IS.
 *
 * MIERT KELL, HOLOTT MAR VAN HATOKOR-ORZO. A `partner-scope-and-branch.spec.ts`
 * azt allitja, hogy AMIKOR egy hatokor-segedet hivunk, az `AND` agban alljon.
 * Azt NEM allitja, hogy hivni KELL. A kulonbseg merve (2026-09-02, a #372
 * kozben): kitoroltem a hatokor-szurot a `detailByLabelCode` lekerdezesbol, es
 * a teljes api csomag ZOLD maradt -- 1752 lefutott teszt, nulla piros.
 *
 * Egy orzo, ami a hasznalat MODJAT nezi, nem latja a hasznalat HIANYAT. Ez a
 * fajl a hianyt nezi.
 *
 * A TEVEDES ITT NEMA: egy elfelejtett szuro mellett a lekerdezes tovabbra is
 * megtalalja a sort -- csak TOBBET ad vissza, mint amit a hivo lathat.
 *
 * === A HATOKOR-KEZELESNEK HAROM LEGITIM ALAKJA VAN ===
 *
 * Ez nem elmelet: a leltar (2026-09-02) mind a harmat MEGTALALTA a meglevo
 * kodban, es az elso meresem a masodikat HAMIS TALALATKENT jelolte volna.
 *
 *   1. HELPER a where-agban (`scopeWhereForAndBranch` es tarsai) -- 11 metodus
 *   2. KORAI VISSZATERES a `scope.kind` alapjan (`assignableUsers`: egy partner
 *      ures listat kap; ez SZIGORUBB, mint egy szuro, csak maskepp irva) -- 1
 *   3. DOKUMENTALT KIVETEL, NEV SZERINT -- ma NULLA (2026-09-22 ota)
 *
 * A HARMADIK AZERT NEVES, es nem "valahogy megjelolt": egy nevtelen kivetel
 * CSENDBEN no. Egy nevesitettet ki kell irni ide, es aki kiirja, az abban a
 * pillanatban indokolja is. Ha holnap all rajta egy nev, az LATSZIK a diffen.
 *
 * === A LISTA 2026-09-22-EN KIURULT, ES EZ NEM TAKARITAS ===
 *
 * Egyetlen nev allt rajta, a `detailByQrToken`, azzal az indokkal, hogy a
 * `qrToken` birtoklasa maga a felhatalmazas. Balazs ezt FELULIRTA ugyanaznap
 * (08:55:25 UTC, "ne lassa"), tehat a metodus mostantol szur -- a kivetel nem
 * "megszunt szuksegesnek lenni", hanem a dontes fordult meg.
 *
 * A URES LISTA ERVENYES ALLAPOT, ES ALLITAS IS: ha valaki uj kivetelt ir ide,
 * azzal egy olyan sort nyit meg, ami ma nem letezik.
 */
const FILES = [
  "src/service-assets/service-assets.repository.ts",
  "src/worksheets/worksheets.repository.ts",
  "src/suppliers/suppliers.repository.ts",
];

/**
 * AMIT A WHERE-AGBAN HIVNI LEHET -- ES AMIT EZ A LISTA NEM TUD.
 *
 * A teszt azt nezi, hogy egy hatokort atvevo metodus hivja-e valamelyiket. Ebbol
 * kovetkezik a hatara: **A NEV HASONLOSAGA NEM FEDETTSEG.** Ha egy metodus egy
 * ITT SZEREPLO nevet hiv valami MASERT, a teszt zold lesz akkor is, ha a
 * hatokort kozben teljesen elvesztette.
 *
 * EGY ZOLD TESZT HAROM OKBOL ALLHAT, es a harmadik a legrosszabb:
 *
 *     a tulajdonsag fennall            ez a jo eset
 *     a teszt nem meri                 ezt eszre lehet venni
 *     VELETLENUL meri, nev-egyezesen   pontosan ugy nez ki, mint az elso
 *
 * MERT ESET, ES NEM ELMELET (2026-09-15): az eszkoz-lista `list` metodusa
 * atment ezen a teszten, mert hivja az `assetOwnerScopeWhere`-t -- csakhogy az
 * a TULAJDONOS-TIPUS szurore szol, nem a `PartnerScope`-ra. Csak a nev
 * hasonlit. Az a `list` elveszithette volna a hatokort UGY, hogy ez a teszt
 * vegig zold marad.
 *
 * EZERT, MIELOTT UJ NEVET VESZEL FEL IDE: nezd meg, hogy az a fuggveny a
 * `PartnerScope`-ot teszi-e a feltetelbe, vagy csak hasonlo a neve. Ha a hivoja
 * mast szurne vele, a nev ide NEM valo -- kulonben minden metodus, ami azt a
 * fuggvenyt barmiert hivja, orizetlenul is zoldet kap.
 */
const HELPERS = [
  "scopeWhereForAndBranch",
  // the sheet's own owner rule: it has no supplier column
  "worksheetOwnerWhere",
  "scopeOwnWhereForAndBranch",
  "rowBelongsToScope",
  "rowIsScopeOwner",
  "scopeMaySeeDocumentType",
  "assetOwnerScopeWhere",
  /**
   * AZ ESZKOZ-LATHATOSAG WHERE-EPITOJE (2026-09-21).
   *
   * 2026-09-18 ota letezik, es eddig CSAK a lista hivta -- azon at viszont az
   * `assetListWheres` (mar a listan), tehat kozvetlenul egyetlen metodus sem
   * hasznalta. Amikor a `detail` atallt ra, ez az orzo ugy latta, hogy a
   * metodus ELFELEJTETTE a hatokort, holott epp akkor lett helyes.
   *
   * ES EGY LELET A KET KEZZEL IRT LISTAROL: ugyanez a nev a
   * `partner-scope-and-branch.spec.ts` sajat listajara MAR 2026-09-18-ban
   * felkerult, ide viszont nem. Ket orzo, ket kezzel karbantartott lista,
   * ugyanarrol a helperrol -- es a hiany addig NEM latszott, amig egy metodus
   * kozvetlenul nem hivta. Aki uj hatokor-segedet vesz fel, MIND A KETTOBE
   * irja be.
   */
  "assetVisibilityForAndBranch",
  /**
   * A KET LISTA-`where`-EPITO. Mind a ketto a hatokort MAGA teszi bele a
   * feltetelbe, es EGYSZERRE adja a lista es az allapot-szamlalo feltetelet --
   * epp azert, hogy a hatokor ne tudjon csak az egyikbol kimaradni. Egy
   * metodus, ami ezeket hivja, hasznalja a hatokort.
   *
   * MIERT KELLETT FELVENNI: az allapot-csempek szamlalojanak bevezetesekor a
   * `list` mar nem hivja kozvetlenul a `scopeWhereForAndBranch`-et, hanem
   * ezeknek adja at a hatokort. Enelkul a teszt ugy latna, hogy a `list`
   * elfelejtette -- holott epp szigorubb lett.
   *
   * (A `assetOwnerScopeWhere` nev-hasonlosagarol szolo lelet a lista FOLOTT
   * all, mert nem errol a ket nevrol szol, hanem arrol, hogyan kell uj nevet
   * felvenni ide.)
   */
  /**
   * A RESZLETLAP `where`-EPITOJE (2026-09-21). Ugyanaz a fajta, mint a lentebbi
   * ketto: a hatokort MAGA teszi a feltetelbe, tehat egy metodus, ami ezt
   * hivja, HASZNALJA a hatokort.
   *
   * ES UGYANAZ A CSAPDA, MINT A LISTANAL, CSAK EGY SZINTTEL LEJJEBB: amikor a
   * `detail` feltetelet kiemeltem ebbe a fuggvenybe, a metodus torzsebol
   * eltunt a hatokor-seged NEVE -- es ez az orzo ugy latta, hogy a `detail`
   * elfelejtette. Az elso alakom meg `assetVisibilityForAndBranch`-et hivott
   * kozvetlenul; a kiemeles utan MASIK nevet kellett ide irni.
   */
  "assetDetailWhere",
  "assetListWheres",
  /**
   * AZ ESZKOZ-TAROLO SAJAT LISTA-FELTETELE (2026-09-30, az adatlap
   * Elozo/Kovetkezo gombjaval). A `list` es a `neighbors` KOZOS feltetel-
   * epitoje: a hatokort tovabbadja az `assetListWheres`-nek, ami MAGA teszi
   * az `AND` agba. A fenti figyelmeztetes szerint merve: a fuggveny a
   * `PartnerScope`-ot a feltetelbe teszi, nem csak a neve hasonlit, es a
   * `listWheres(` alak mas nevre nem illeszkedik (a ket `...ListWheres` nagy
   * L-lel all). Kiemeleskor a `list` torzsebol eltunt az `assetListWheres`
   * neve -- ugyanaz a csapda, mint a `detail`-nel, egy szinttel lejjebb.
   */
  "listWheres",
  "worksheetListWheres",
  /**
   * A FAJTA-SZURES LISTA ALAKJA (2026-09-17).
   *
   * A `scopeMaySeeDocumentType` egy MAR BETOLTOTT sorrol dont; ez a valtozata a
   * hatokorbol ALLIT ELO felsorolast, es azt teszi a `where`-be. Ugyanaz a
   * szabaly, masik alakban -- tehat aki ezt hivja, hasznalja a hatokort.
   *
   * A fenti figyelmeztetes szerint merve: a fuggveny a `PartnerScope`-bol
   * szarmaztatja az erteket es a feltetelbe kerul, nem csak a neve hasonlit.
   */
  "scopeVisibleDocumentTypes",
  // the aquarium list's own rule: it turns the scope into the `where`
  // (a supplier account gets an empty set), so whoever calls it has filtered
  "aquariumVisibilityWhere",
];

/**
 * A DOKUMENTALT KIVETELEK, NEV SZERINT -- MA URES.
 *
 * Amig egy nev allt rajta (`detailByQrToken`, 2026-09-22-ig), az indoka a TOKEN
 * EROSSEGEN allt, nem a metodus helyen. Az az indok mar nem ervenyes: a gazda
 * felulirta, es a metodus szur.
 *
 * HA IDE UJ NEV KERUL: az indok a metodus folott alljon, es nevezze meg, KI
 * dontott igy es MIKOR. Egy kivetel, aminek nincs gazdaja, ugy viselkedik,
 * mintha mar el lenne dontve.
 */
const DOKUMENTALT_KIVETELEK = new Set<string>([]);

/**
 * Metodus-kezdet: ket szokoz behuzas, opcionalis lathatosag-jelolo, opcionalis
 * `async`, nev, nyito zarojel.
 *
 * A LATHATOSAG-JELOLO NELKUL EZ A LELTAR VAK VOLT A PRIVATE METODUSOKRA
 * (merve 2026-09-03): a minta 13 scope-parameteres metodust talalt, a jelolovel
 * 14-et. A tizennegyedik a `private toDetail`, ami hatokort vesz at ES
 * ervenyesit is vele (o szuri az esemenyeket es a dokumentumokat) -- tehat a
 * hianya nem adott hamis zoldet, DE egy jovobeli private metodus, ami elfelejti
 * a hatokort, eszrevetlen maradt volna.
 *
 * A szam nem a kod novekedesetol valtozott, hanem attol, hogy a MERO lett
 * teljesebb.
 */
const METHOD =
  /^ {2}(?:(?:private|protected|public|static) )*(?:async )?([A-Za-z0-9_]+)\(/gm;

interface Metodus {
  fajl: string;
  nev: string;
  torzs: string;
}

/** Minden metodus, ami `scope` parametert vesz at. */
function hatokorosMetodusok(): Metodus[] {
  const talalt: Metodus[] = [];
  for (const fajl of FILES) {
    const src = readFileSync(fajl, "utf8");
    const jelek = [...src.matchAll(METHOD)].map((m) => ({
      pos: m.index!,
      nev: m[1]!,
    }));
    for (let i = 0; i < jelek.length; i += 1) {
      const vege = i + 1 < jelek.length ? jelek[i + 1]!.pos : src.length;
      const torzs = src.slice(jelek[i]!.pos, vege);
      const szignatura = torzs.slice(0, torzs.indexOf("{"));
      if (!/\bscope\b\s*:/.test(szignatura)) continue;
      talalt.push({ fajl, nev: jelek[i]!.nev, torzs });
    }
  }
  return talalt;
}

function hasznaljaAHatokort(m: Metodus): boolean {
  if (HELPERS.some((h) => m.torzs.includes(`${h}(`))) return true;
  // KORAI VISSZATERES: a metodus a `scope.kind` alapjan dont, nem where-agban.
  if (/scope\.kind\s*[!=]==/.test(m.torzs)) return true;
  return false;
}

describe("minden hatókört átvevő metódus használja is", () => {
  const metodusok = hatokorosMetodusok();

  it("a keresés talált metódusokat, nem üres halmazon futott", () => {
    // ISMERT POZITIV KONTROLL. Egy elrontott minta ures listat adna, es akkor a
    // lenti allitas -- ami egy URES halmazon fut vegig -- ZOLDEN allna, holott
    // semmit nem mert. A szam nem beegetett felso korlat: also.
    //
    // HA EZ A SZAM CSOKKEN, ELOSZOR NE A SZAMOT VIDD LEJJEBB. Ket kulonbozo
    // dolog adja ugyanezt a pirosat:
    //   a) egy metodus JOGOSAN tunt el (osszevonas, refaktor) -> a szam mehet
    //      lejjebb, de a diffben latszodjon, MELYIK metodus veszett el
    //   b) a MINTA romlott el (uj irasmod, mas behuzas, uj lathatosag-jelolo)
    //      -> ilyenkor a szam csokkentese ELFEDNE a hibat, es az orzo attol
    //      kezdve kevesebbet nez
    // A ketto szetvalasztasa egy lepes: nezd meg, MELYIK nev esett ki a
    // leltarbol. Ha nem tudod megnevezni, akkor a (b) all fenn.
    //
    // ES AMIERT EZ MOST KELL, NEM AKKOR, AMIKOR A SZAM MEGIRODOTT: a korlat a
    // #408-ig `>= 10` volt, ami harom jogos eltavolitast eltűrt volna. A `>= 14`
    // egyet sem tur el, tehat a szorosabb korlattal EGYUTT jar a kotelezettseg,
    // hogy az uzenet megmondja, mi a teendo. Szoros korlat nema utmutatassal a
    // legrosszabb parositas: hangosan bukik, es rossz iranyba kuld.
    /**
     * A KORLAT 2026-09-17-EN 14-ROL 16-RA NOTT, es a ket uj nev:
     * `setDocumentCaption` es `deleteDocument` az eszkoz-tarolobol.
     *
     * ES EZ A LENYEGES RESZ: nem azert nem voltak itt, mert elfelejtettek a
     * hatokort -- hanem mert SOHA NEM VETTEK AT. Ez az orzo azt meri, hogy
     * amelyik metodus hatokort VESZ AT, az hasznalja is; ami sosem vett at, az
     * a latoteren KIVUL allt. Ket iro ut ment igy hatokor nelkul, es az orzo
     * vegig zold volt.
     *
     * A tanulsag a szamnal tagabb: egy hianyzo PARAMETER ezt az orzot nem
     * pirositja. Amikor uj iro utat irsz egy partner-adatot erinto taroloba,
     * a kerdes nem az, hogy "hasznalja-e a hatokort", hanem hogy "ATVESZI-E".
     */
    assert.ok(
      metodusok.length >= 16,
      `csak ${metodusok.length} hatóköröt átvevő metódust találtam`,
    );
  });

  /**
   * A MASODIK IRANY, ES AZ ALANYA 2026-09-22-EN MEGVALTOZOTT.
   *
   * A fenti allitasok szoveg-darabokon allnak; ha a kivagas az egesz fajlt adna
   * vissza, MINDEN metodus "hasznalja a hatokort" lenne, mert valahol a fajlban
   * all helper-hivas. Ezt az egy sor zarja ki.
   *
   * AMI VALTOZOTT: a kontroll eddig a DOKUMENTALT KIVETELEN allt
   * (`detailByQrToken`, aminek akkor nem volt helper-hivasa). Az a lista ma
   * URES, tehat a kontrollnak uj alany kellett.
   *
   * AZ UJ ALANY A MASODIK ALAK: `assignableUsers` a `scope.kind` alapjan TER
   * VISSZA korán, es epp ezert NINCS benne helper-hivas. Ez nem kivetel, hanem
   * egy masik -- szigorubb -- megoldas ugyanarra, tehat a kontroll ugyanugy all,
   * es kozben nem egy elavult dontesre hivatkozik.
   */
  it("a metódus-kivágás egy metódust ad, nem az egész fájlt", () => {
    const koraiVisszateres = metodusok.find((m) => m.nev === "assignableUsers");
    assert.ok(
      koraiVisszateres,
      "assignableUsers nincs a talált metódusok között",
    );
    assert.equal(
      HELPERS.some((h) => koraiVisszateres.torzs.includes(`${h}(`)),
      false,
      "a kivágás túl sokat adott vissza: a korai visszatéréses metódusban helper-hívás látszik",
    );
  });

  it("egyik sem felejti el a hatókört", () => {
    const hianyzik = metodusok
      .filter((m) => !DOKUMENTALT_KIVETELEK.has(m.nev))
      .filter((m) => !hasznaljaAHatokort(m))
      .map((m) => `${m.fajl}: ${m.nev}`);
    assert.deepEqual(
      hianyzik,
      [],
      "ezek a metódusok átvesznek egy hatókört, de nem használják -- " +
        "vagy szűrjenek vele, vagy kerüljenek NÉV SZERINT a kivételek közé, " +
        "indoklással: " +
        hianyzik.join(", "),
    );
  });

  it("a kivétellista nem tartalmaz olyan nevet, ami már szűr", () => {
    // A KIVETELLISTA IS ELAVUL. Ha egy kivetel kesobb megis szurni kezd, a nev
    // ittmaradna, es a kovetkezo olvaso azt hinne, hogy az az ut vedtelen.
    const feleslegesek = [...DOKUMENTALT_KIVETELEK].filter((nev) => {
      const m = metodusok.find((x) => x.nev === nev);
      return m ? hasznaljaAHatokort(m) : false;
    });
    assert.deepEqual(feleslegesek, []);
  });
});
