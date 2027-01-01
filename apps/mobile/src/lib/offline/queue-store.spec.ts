import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * AZ SQLITE REteg NEM UNIT-TESZTELHETO: az `expo-sqlite` natív runtime-ot
 * igenyel. Amit MEG LEHET merni, az a FORRASA -- es epp az a nehany
 * tulajdonsag, amin a felvitel megmaradasa all.
 */

const FORRAS_UT = join(
  __dirname,
  "..",
  "..",
  "..",
  "src",
  "lib",
  "offline",
  "queue-store.ts",
);

function olvas(): string {
  try {
    return readFileSync(FORRAS_UT, "utf8");
  } catch {
    throw new Error(
      `Nem tudtam elolvasni: ${FORRAS_UT}. Ez a KERESES hibaja, nem a lefedettsege -- a lenti allitasok addig semmit nem mondanak.`,
    );
  }
}

const forras = olvas();

describe("a sor tárolójának szerkezete", () => {
  it("a forrás betöltődött", () => {
    // ISMERT POZITIV KONTROLL: egy ures fajl minden lenti allitast teljesitene.
    assert.equal(forras.length > 1500, true);
    assert.match(forras, /sync_queue/);
  });

  it("az enqueue VISSZAADJA a hibát, nem nyeli el", () => {
    /*
      EZ A LEGFONTOSABB ALLITAS EBBEN A FAJLBAN.

      Az `asset-cache.ts` szandekosan ELNYELI az iras hibajat: ott a masolat
      kenyelem. ITT a sor a felvitel EGYETLEN letezo peldanya -- ha a beszuras
      elbukik es elnyeljuk, a kollega "elmentve" uzenetet lat, es a rogzites
      SEHOL nem letezik.

      MI PIROSIT: egy ures `catch {}` blokk, vagy barmi, ami nem adja tovabb a
      hibat.
    */
    /**
     * MINDEN `enqueue*` FUGGVENYBEN, NEM CSAK VALAHOL A FAJLBAN.
     *
     * Az elso alakom a TELJES forrasra illesztett, es a minta 2026-09-17-en
     * TIZENEGY helyen allt: minden hibakezelo ag igy nez ki. Vagyis ha EGY
     * enqueue elnyelne a hibat, a masik tiz zolden tartana ezt az allitast --
     * epp azt, aminek a neve az `enqueue`-t mondja.
     *
     * A javitas nem darabszam: az nem stabil (barmely uj hibaag mozditja).
     * A fajlt FUGGVENYEKRE bontjuk, es MINDEGYIKBEN megkoveteljuk.
     */
    /*
      A VAGAS A KOVETKEZO `export`-IG MEGY, NEM AZ ELSO SOR-ELEJI `}`-IG.

      Az elso alakom `[\s\S]*?\n\}` volt, es RAVIDEN vagott: az
      `enqueueServiceJobCreate` igy OT sor lett, mert a parameter-objektum
      zarojele elobb jott. Negy fuggveny latszott ugy, mintha elnyelne a hibat.

      A rontas/meres maga is meres: a piros elso kerdese nem az volt, hogy melyik
      fuggveny hibas, hanem hogy a VAGASOM tenyleg a fuggvenyt adja-e.
    */
    const enqueueBlokkok = [
      ...forras.matchAll(
        /export async function (enqueue\w+)[\s\S]*?(?=\nexport |$)/g,
      ),
    ];
    assert.ok(
      enqueueBlokkok.length >= 6,
      `csak ${enqueueBlokkok.length} enqueue fuggvenyt talaltam; a kereses hibas lehet`,
    );
    for (const [torzs, nev] of enqueueBlokkok)
      assert.match(
        torzs,
        /return\s*\{\s*\n?\s*ok:\s*false/,
        `${nev}: nem adja vissza a hibat, hanem elnyeli`,
      );
    // ES NINCS BENNE URES CATCH. Az `asset-cache.ts` mintaja itt HIBA lenne.
    assert.doesNotMatch(forras, /catch\s*\{\s*\/\/[^\n]*\n\s*\}/);
  });

  it("a törlés CSAK azonosító szerint megy", () => {
    /*
      MI PIROSIT: egy `DELETE FROM sync_queue` feltetel nelkul, vagy allapot
      szerinti torles. Egy ilyen sor a NEM nyugtazott felviteleket is elvinne --
      es azok utan semmi nem maradna.
    */
    const torlesek = [...forras.matchAll(/DELETE FROM sync_queue[^`]*/g)].map(
      (m) => m[0].trim(),
    );
    assert.deepEqual(torlesek, ["DELETE FROM sync_queue WHERE id = ?"]);
  });

  it("a küldhető sorok listája ÁLLAPOT szerint szűr", () => {
    // Egy szures nelkuli lekerdezes a `conflict` sorokat is ujrakuldene --
    // azokat, amik emberre varnak.
    /**
     * A HIVAS ALAKJARA, NEM A PUSZTA NEVRE.
     *
     * Merve 2026-09-17: a `WHERE state IN` KET helyen all (itt es az ismetlodo
     * hibak lekerdezeseben), a `KULDHETO` HAROM helyen (a definicio, ez a
     * lekerdezes es a parametere). Mindket puszta minta zolden maradna, ha EZT
     * a szurest kivennek -- a masik elofordulas tartana eletben.
     */
    assert.match(forras, /WHERE state IN \(\$\{KULDHETO\.map\(/);
  });
});

describe("a fénykép sora", () => {
  it("a művelet nevét OLVASSUK, nem állítjuk", () => {
    /*
      A beolvasas eddig `operation: "create"`-et irt minden sorra -- amig
      egyfele sor volt, ez igaz is volt. Egy `upload-photo` sor viszont igy
      rogzitesnek latszana, es a szinkron egy KEP payloadjaval hivna a felviteli
      vegpontot: a hiba a SZERVEREN jelenne meg, ertelmetlen elutasitaskent.

      MI PIROSIT: a literal visszairasa a lekepezesbe.
    */
    /**
     * MIND A KET LEKERDEZESBEN, EZERT DARABSZAM.
     *
     * A lekepezes KET helyen all: a kuldheto sorok es a teljes lista
     * lekerdezesenel. Egy jelenlet-illesztes zolden atengedne, ha az EGYIKBEN
     * visszakerulne a literal -- a masik tartana eletben. Merve 2026-09-17-en a
     * minta-egyediseg merohellyel: `2x`.
     */
    const operationLekepezesek =
      forras.split('operation: r.operation as SyncQueueRow["operation"]')
        .length - 1;
    assert.equal(
      operationLekepezesek,
      2,
      `a operation olvasasa ${operationLekepezesek} helyen all; mind a ket lekerdezesben kell`,
    );
  });

  it("csak ISMERT sort küldünk el, és az ismeretlent nem dobjuk el", () => {
    // Egy ismeretlen muveletet vagy entitast egy UJABB valtozat irhatott a
    // sorba. Nem talalgatjuk (az a szerverig menne), es nem is toroljuk (az a
    // felvitel egyetlen peldanya lehet): a sorban marad, csak nem indul el.
    /**
     * A SZURES HASZNALATA, ES MIND A KET LEKERDEZESBEN.
     *
     * A puszta nev HAROM helyen all, koztuk a DEFINICIOBAN -- az zolden tartana
     * egy allitast akkor is, ha egyetlen lekerdezes sem hasznalna. A ket hivas
     * viszont KET kulon uton megy (a kuldheto sorok es a teljes lista), es
     * mindkettonek szurnie kell: egy ismeretlen sor a szerverig menne.
     */
    const szuresek = forras.split("rows.filter(ismertSor)").length - 1;
    assert.equal(
      szuresek,
      2,
      `az ismertSor szures ${szuresek} helyen all; a kuldheto sorok ES a teljes lista lekerdezesenel is kell`,
    );
    assert.doesNotMatch(forras, /DELETE FROM sync_queue WHERE operation/);
  });

  it("az ismert FAJTÁK listája a közös forrásból jön, nem itt van felsorolva", () => {
    /*
      Ez a szures korabban sajat felsorolast vezetett (`=== "asset" ||
      === "worksheet"`), a tipus pedig mashol allt. Egy UJ fajta igy bekerult
      volna a tipusba, a fordito hallgatott volna, es a sorai innen CSENDBEN
      kiestek volna -- sem a kuldesbe, sem a listaba nem jutnak be, tehat a
      felvitel ugy tunt volna el, mintha soha nem lett volna.

      MI PIROSIT: a felsorolas visszairasa ebbe a fajlba.
    */
    assert.match(forras, /isSyncEntityType\(row\.entity_type\)/);
    assert.doesNotMatch(forras, /row\.entity_type === "asset"/);
  });

  it("az ENTITÁST is OLVASSUK, nem állítjuk", () => {
    /*
      A beolvasas eddig minden sorra `"asset"`-et irt. Amig egyfele entitas
      volt, ez igaz is volt. Egy MUNKALAP sor viszont igy eszkoznek latszana,
      es a szinkron a munkalap payloadjaval hivna az ESZKOZ vegpontjat.

      MI PIROSIT: a literal visszairasa a lekepezesbe.
    */
    /**
     * MIND A KET LEKERDEZESBEN, EZERT DARABSZAM.
     *
     * A lekepezes KET helyen all: a kuldheto sorok es a teljes lista
     * lekerdezesenel. Egy jelenlet-illesztes zolden atengedne, ha az EGYIKBEN
     * visszakerulne a literal -- a masik tartana eletben. Merve 2026-09-17-en a
     * minta-egyediseg merohellyel: `2x`.
     */
    const entityTypeLekepezesek =
      forras.split('entityType: r.entity_type as SyncQueueRow["entityType"]')
        .length - 1;
    assert.equal(
      entityTypeLekepezesek,
      2,
      `a entityType olvasasa ${entityTypeLekepezesek} helyen all; mind a ket lekerdezesben kell`,
    );
  });

  it("MIND A NYOLC FELVITEL idempotens beszúrással megy be", () => {
    /*
      MI PIROSIT: egyetlen sima `INSERT` barmelyik FELVITELI agban. Akkor a
      ketszer megnyomott gomb ket sort tenne a sorba, es ugyanaz a felvitel
      KETSZER menne fel.

      AZ OTOS SZAM MAGA IS ALLITAS: eszkoz, munkalap, munkalap-tetel, fenykep,
      hibajegy. Ez a szam 2026-09-04-en haromrol negyre valtozott, 2026-09-16-an
      pedig negyrol OTRE (a telefonos jegy-nyitassal) -- es MIND A KETSZER
      pirossa tette ezt a sort, pontosan ugy, ahogy az elozo valtozat kommentje
      megigerte. Ez a masodik alkalom, hogy ez az allitas a sajat igeretet
      beteljesitette.

      ES UGYANEZ MEGISMETLODOTT AZNAP, MASODSZOR IS, MASKEPP. Az eszkoz
      MODOSITASA ide mar NEM fer bele, es ez nem kivetel a szabaly alol, hanem
      egy MASIK szabaly (lasd a kovetkezo allitast). Az allitas ezert nem
      "minden beszuras", hanem "minden FELVITEL" -- a szam addig ert valamit,
      amig a sorban egyfajta muvelet volt.

      2026-09-24: OTROL HATRA valtozott az akvarium felvitelevel (Balazs
      kerese, offline sorba-allitas a helyszini felvitelhez). Az akvariumnal
      az UJ UGYFEL is EBBEN az egy sorban utazik (`newCustomer` a payloadban),
      tehat ez tovabbra is EGY beszurast jelent, nem kettot.

      2026-09-24, MASODSZOR: HATROL HETRE valtozott a vizmeres felvitelevel
      (murena API-ja, #1055). A gazda akvarium MAR LETEZIK a meres
      felvitelekor, tehat az `entity_id` itt nem NULL, mint az akvarium sajat
      felvitelenel -- ugyanaz az alak, mint a munkalap-tetelnel.
    */
    const beszurasok = [
      ...forras.matchAll(/INSERT OR IGNORE INTO sync_queue/g),
    ].map((m) => m[0]);
    /*
      2026-11-13: HETRŐL NYOLCRA valtozott az uzemeltetesi naplo bejegyzesevel (task os-uzemeltetesi-naplo, S2c). A bejegyzes UJ
      entitas (az `entity_id` NULL, mint az eszkoznel): a szerver-azonosito a felmenetelkor lep at a varraton, a sorban allo kepek
      ezt kapjak meg.
    */
    assert.equal(beszurasok.length, 8);
  });

  it("a MÓDOSÍTÁS nem ejti el a másodikat, hanem ÖSSZEFÉSÜLI", () => {
    /*
      EZ AZ EGYETLEN AG, AHOL AZ `OR IGNORE` KAR LENNE.

      A felvitelnel az azonos kulcsu masodik sor ugyanaz a felvitel: az elejtes
      a KIVANT viselkedes. A modositasnal ugyanarrol a verziorol ket
      szerkesztes ket KULON mezot allithat at -- az `IGNORE` a masodikat
      nyelne el, egy `REPLACE` az elsot, es MINDKETTO nema adatvesztes lenne.

      MI PIROSIT: ha a modositas aga `OR IGNORE`-ra vagy `OR REPLACE`-re
      valtozik, vagy ha az osszefesules kimarad.
    */
    /**
     * A HIVAS ALAKJARA: a puszta nevet az IMPORT sor ES egy komment is eletben
     * tartja (harom elofordulas, egyetlen valodi hivas).
     */
    assert.match(forras, /mergeQueuedAssetUpdate\(elozo, input\.payload\)/);
    assert.match(forras, /INSERT INTO sync_queue\n\s*\(id, operation/);
    assert.doesNotMatch(forras, /INSERT OR REPLACE INTO sync_queue/);
  });

  it("a módosítás ÍRÁSA az ÁLLAPOTRA is szűr", () => {
    /*
      A kepernyo es az iras kozott a sor elindulhat egy masik kiuritessel
      (`syncing`). Egy epp UTON LEVO torzs atirasa azt jelentene, hogy a
      szerver a REGIT kapja meg, a keszuleken pedig az uj all -- es a ketto
      kozul az egyik nemán elveszik.

      MI PIROSIT: a `WHERE id = ?` allapot-feltetel nelkul.
    */
    assert.match(
      forras,
      /UPDATE sync_queue[\s\S]*?WHERE id = \? AND state IN \('pending', 'failed'\)/,
    );
  });

  it("a FÉNYKÉP sora a KAPOTT gazdával megy be, nem beégetve", () => {
    /*
      A kep 2026-09-03 ota KET gazdahoz tartozhat: eszkozhoz es munkalaphoz. A
      kuldes a sor `entity_type` mezojebol dont, tehat ha a beszuras beegetne az
      `asset` erteket, egy munkalap-kep az ESZKOZ vegpontjara menne -- es a
      szerver egy nem letezo eszkozre hivatkozo kerest kapna.

      MI PIROSIT: a parameter visszairasa literalra.
    */
    assert.match(forras, /VALUES \(\?, 'upload-photo', \?, \?/);
    assert.match(forras, /input\.entityType,/);
  });

  it("a FÉNYKÉP gazdája is paraméter, nem beégetett NULL", () => {
    /*
      EZ AZ ALLITAS 2026-09-17-EN VALTOZOTT, ES A REGI PIROSA BIZONYITEK VOLT.

      Korabban itt `VALUES (?, 'upload-photo', ?, NULL` allt, es a `NULL` egy
      VALODI szabalyt rogzitett: egy UJ felvitel kepenek a sorba tetelkor meg
      NINCS szerver-oldali gazdaja, azt a rogzites felmenetele adja meg.

      AZ A SZABALY MA IS ALL -- csak nem az EGYETLEN eset. Egy MAR LETEZO
      munkalaphoz (vagy jegyhez, eszkozhoz) tartozo kepnek a gazdaja MOST
      megvan, es ha `NULL`-t irnank be, a kiuritesnel a kep gazdatlan lenne:
      SOHA nem menne fel, nemán, mert a sor tovabbra is "varakozonak" latszana.

      MI PIROSIT: ha barmelyik ag visszaterne a beegetett `NULL`-hoz, vagy ha a
      fuggoseg NEM lenne felteteles (egy kitalalt rogzites-azonosito azt
      jelentene, hogy a sor orokre var valamire, ami soha nem jon).
    */
    assert.match(forras, /input\.ownerId \?\? null,/);
    assert.match(forras, /input\.payload\.recordingOperationId \?\? null,/);
  });

  it("a MUNKALAP sora munkalap entitással megy be", () => {
    // MI PIROSIT: ha a munkalap `'asset'` entitassal kerulne a sorba. A
    // kuldes az entitasbol dont, tehat a lap az ESZKOZ vegpontjara menne.
    assert.match(forras, /VALUES \(\?, 'create', 'worksheet', NULL/);
  });

  it("a TÉTEL sora a GAZDA lap azonosítójával megy be, nem NULL-lal", () => {
    /*
      EZ A KULONBSEG A MASIK KET FELVITELHEZ KEPEST. Ott az `entity_id` NULL,
      mert a szerver-azonosito csak a felmenetelkor keletkezik. A tetelnel a lap
      MAR letezik, es a kuldes EBBOL tudja, melyik lap sor-vegpontjara menjen.

      MI PIROSIT: ha ez az ag is `NULL`-t irna. Akkor a kiuritesnel a tetel
      gazdatlan lenne, es SOHA nem menne fel -- nemán, mert a sor tovabbra is
      "varakozonak" latszana.
    */
    assert.match(forras, /VALUES \(\?, 'create', 'worksheet-line', \?/);
    assert.match(forras, /input\.worksheetId,/);
  });

  it("a lapra váró tételek száma a GAZDÁRA szűr, és az ELVETETTET kihagyja", () => {
    /*
      HAROM FELTETEL, ES MINDHAROM KELL:

      - `entity_type`: enelkul a lap ala szamolodna minden sor, ami hozza
        tartozik (peldaul egy munkalap-fenykep), es a mondat tobbet allitana.
      - `entity_id`: enelkul MINDEN lap tetelei szamolodnanak, minden lapon.
      - `state <> 'discarded'`: az elvetett tetel NEM fog felmenni. Egy kozos
        szamban ugy latszana, mintha meg varna -- es a szerelo varna ra.

      MI PIROSIT: barmelyik feltetel elhagyasa.
    */
    assert.match(
      forras,
      /WHERE operation = 'create' AND entity_type = 'worksheet-line'\s*\n?\s*AND entity_id = \? AND state <> 'discarded'/,
    );
  });

  it("a párosítás CSAK a CÍMZETLEN, VÁRAKOZÓ sorokat érinti", () => {
    /*
      A KET VESZELY VALTOZATLAN, A HATOKOR TAGULT -- es ezert all itt uj alak.

      Eddig a lekerdezes a MUVELET TIPUSARA szurt (`operation = 'upload-photo'`),
      mert csak kep varhatott masra. Mostantol barmelyik sor varhat, tehat a
      szures a FUGGOSEGRE megy. A ket veszely viszont ugyanaz maradt, es az
      allitas MIND A KETTOT kulon koti le:

      - `entity_id IS NULL`: enelkul egy MAR CIMZETT sorra ujabb azonosito
        kerulne. (Ez a feltetel az elso altalanositasombol KIESETT, es ez az
        allitas hozta vissza -- pontosan azt tette, amiert megirtak.)
      - a fuggoseg-egyezes: enelkul olyan sor is atirodna, ami MAS muveletre
        var. A regi alakban ezt a muvelet-szures adta.

      MI PIROSIT: barmelyik ket feltetel elhagyasa.
    */
    assert.match(forras, /depends_on_operation_id = \? AND entity_id IS NULL/);
    // ES A REGI SOROK AGA: azokon az oszlop meg `NULL`, a fuggoseg a
    // payloadban all. Amig ilyen sor letezhet, ez a feltetel is kell.
    assert.match(
      forras,
      /depends_on_operation_id IS NULL AND operation = 'upload-photo' AND entity_id IS NULL/,
    );
    assert.match(forras, /UPDATE sync_queue SET entity_id = \? WHERE id = \?/);
  });
});

describe("a hátralék számai", () => {
  it("a számlálás MŰVELET szerint is bont", () => {
    /*
      Egy csak allapot szerinti csoportositas EGY szamot adna, es abbol nem
      derulne ki, hogy a sorban mar CSAK kepek allnak -- pontosan az az
      allapot, ami "sikeres szinkronnak" latszik.

      MI PIROSIT: a `operation` kivetele a csoportositasbol.
    */
    assert.match(forras, /GROUP BY state, operation/);
    assert.match(forras, /recordings: szam\(varakozo, "create"\)/);
    assert.match(forras, /photos: szam\(varakozo, "upload-photo"\)/);
  });
});

describe("az ismételten elbukó sorok", () => {
  it("a KÜSZÖB fölötti VÁRAKOZÓ sorokat kérdezi le", () => {
    /*
      A `conflict` sorok KIMARADNAK: azoknak mar van sajat mondatuk (a szerver
      elutasitotta, ember kell hozza). Ket mondat ugyanarrol a sorrol azt
      sugallna, hogy ket kulon baj van.

      MI PIROSIT: a `state` szures elhagyasa, vagy a kuszob-osszehasonlitas
      kivetele -- utobbitol MINDEN varakozo sor "ismetelten elbukonak"
      latszana, mar az elso probalkozas elott.
    */
    assert.match(
      forras,
      /WHERE state IN \('pending', 'failed', 'syncing'\) AND attempt_count >= \?/,
    );
  });

  it("a LEGTÖBBSZÖR próbált sor hibáját adja vissza", () => {
    // A sorrend maga az allitas: a szam es a hibaszoveg UGYANARROL a sorrol
    // valo legyen. Kulonben a mondat egy sor kiserletszamat egy masik sor
    // hibajaval parositana.
    assert.match(forras, /ORDER BY attempt_count DESC/);
  });

  it("a küszöb HÁROM, és a szám mellé oda van írva, miért", () => {
    /*
      A hatar nem ido, hanem esemeny: egy kiserlet nagyjabol egy app-indulas
      vagy egy offline-online atmenet. Harom kiserlet tehat harom KULON
      alkalom, amikor volt halozat es megsem ment fel.

      MI PIROSIT: a szam nemá atirasa. A specnek nem az a dolga, hogy a
      hatart vedje, hanem hogy egy VALTOZAS dontes legyen, ne mellekhatas.
    */
    assert.match(forras, /ISMETLODO_HIBA_HATAR = 3/);
    assert.match(forras, /A HATAR NEM IDO, HANEM ESEMENY/);
  });
});

describe("a kézi újrapróbálás", () => {
  it("NULLÁZZA a kísérletszámot, és törli a várakoztatást", () => {
    /*
      E nelkul a nyolcas hatar a KOVETKEZO bukasnal azonnal ujra elsulne, es a
      gomb semmit nem erne; a felórás varakoztatas pedig meg akkor is
      visszatartana a sort, amikor a szerelo epp most kerte.

      MI PIROSIT: barmelyik ket mezo elhagyasa a frissitesbol.
    */
    assert.match(
      forras,
      /SET state = 'pending', attempt_count = 0, last_attempt_at = NULL/,
    );
  });

  it("a HIBASZÖVEGET MEGTARTJA", () => {
    // A lista tovabbra is mutassa, mi volt a baj, amig az ujrakuldes eredmenye
    // meg nem erkezik. Egy torolt hibaszoveg mellett a sor ugy nezne ki, mintha
    // sosem bukott volna el.
    assert.doesNotMatch(forras, /SET state = 'pending'[^`]*last_error = NULL/);
  });

  it("a LISTA minden sort lát, a küldés viszont szűr", () => {
    /*
      A `pendingQueueRows` SZANDEKOSAN szur (csak amit el LEHET kuldeni); a
      lista epp az ellenkezojet akarja: a szerelo azokat keresi, amik NEM
      mennek.

      MI PIROSIT: ha a lista is a kuldheto sorokra szurne -- akkor a megallt es
      az elakadt tetel SEHOL nem latszana, es a kepernyo ures lenne, amikor a
      legnagyobb szukseg van ra.
    */
    assert.match(
      forras,
      /SELECT \*, \$\{OWN_ROW_SQL\} AS own FROM sync_queue ORDER BY created_at ASC/,
    );
  });
});
