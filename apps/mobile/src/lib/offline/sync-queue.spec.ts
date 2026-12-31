import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  aquariumOperationId,
  canOwnPhotos,
  canRetryState,
  classifyFailure,
  isSyncEntityType,
  operationId,
  SYNC_ENTITY_TYPES,
  operationsEntryOperationId,
  worksheetOperationId,
} from "./sync-queue";

/**
 * A KETTOS FELVITEL ES A VEGTELEN UJRAPROBALAS -- ez a ket hiba, amit a
 * protokoll megelozne, es mindketto CSENDES.
 *
 * A kettos felvitel ugy nez ki, mint ket eszkoz; a vegtelen ujraprobalas ugy,
 * mintha a szinkron "meg dolgozna". Egyik sem hibauzenet.
 */

describe("a művelet-azonosító", () => {
  it("ugyanabból a beolvasásból ugyanaz", () => {
    // MI PIROSIT: ha veletlen azonositot adnank. Akkor egy ketszer megnyomott
    // gomb KET sort tenne a sorba, es a szerver ket eszkozt hozna letre.
    const a = operationId({
      qrToken: "QR-A",
      scannedAt: "2026-09-03T08:00:00Z",
    });
    const b = operationId({
      qrToken: "QR-A",
      scannedAt: "2026-09-03T08:00:00Z",
    });
    assert.equal(a, b);
  });

  it("KÉT külön beolvasás két külön művelet, akkor is, ha a kód ugyanaz", () => {
    /*
      A SZANDEKOS ISMETLES NEM DUPLIKATUM. Ha a kulcs csak a kodbol szuletne, a
      masodik beolvasast elnyelnenk -- es a kollega azt latna, hogy a felvitel
      "megtortent", holott a sorban csak az elso all.
    */
    const a = operationId({
      qrToken: "QR-A",
      scannedAt: "2026-09-03T08:00:00Z",
    });
    const b = operationId({
      qrToken: "QR-A",
      scannedAt: "2026-09-03T08:05:00Z",
    });
    assert.notEqual(a, b);
  });

  it("két KÜLÖNBÖZŐ kód két külön művelet", () => {
    // ISMERT POZITIV KONTROLL a fenti ketto melle: ha a fuggveny mindig
    // ugyanazt adna, az elso allitas zold lenne, a masik ketto piros -- ha
    // pedig mindig KULONBOZOT, az elso piros. Ez a harom egyutt koti le.
    const a = operationId({
      qrToken: "QR-A",
      scannedAt: "2026-09-03T08:00:00Z",
    });
    const b = operationId({
      qrToken: "QR-B",
      scannedAt: "2026-09-03T08:00:00Z",
    });
    assert.notEqual(a, b);
  });
});

describe("a hiba besorolása", () => {
  it("a szerver ELUTASÍTÁSA konfliktus, nem hiba", () => {
    /*
      EZ A KULONBSEG A LENYEG. Egy 409 azt jelenti, hogy a felvitel SOHA nem fog
      atmenni valtoztatas nelkul. Ha hibanak vennenk, a sor vegtelenul
      ujraprobalna, es a kollega azt latna, hogy "meg dolgozik".
    */
    assert.equal(classifyFailure(409, "create"), "conflict");
    assert.equal(classifyFailure(422, "create"), "conflict");
  });

  /* card 48736471. WHAT TURNS RED: a refused recording sent eight times and then stuck with no way to drop it */
  it("a felvitelnél a 400 is elutasítás; a fényképnél és a módosításnál marad újrapróbálható", () => {
    assert.equal(classifyFailure(400, "create"), "conflict");
    assert.equal(classifyFailure(400, "upload-photo"), "failed");
    assert.equal(classifyFailure(400, "update"), "failed");
  });

  it("a hálózati és szerver-hiba újrapróbálható", () => {
    assert.equal(classifyFailure(500, "create"), "failed");
    assert.equal(classifyFailure(503, "create"), "failed");
    assert.equal(classifyFailure(0, "create"), "failed");
  });
});

describe("az újrapróbálás", () => {
  it("a konfliktust NEM próbálja újra", () => {
    // A `conflict` sor embert igenyel. Egy automatikus ujraprobalas itt nem
    // csak felesleges: elrejti, hogy dontesre var.
    assert.equal(canRetryState("conflict"), false);
  });

  it("a syncing sort sem, mert az már fut", () => {
    assert.equal(canRetryState("syncing"), false);
  });

  it("a pending és a failed újrapróbálható", () => {
    // ISMERT POZITIV KONTROLL: e nelkul egy "mindig hamis" valtozat is
    // atmenne a ket fenti allitason.
    assert.equal(canRetryState("pending"), true);
    assert.equal(canRetryState("failed"), true);
  });
});

describe("a munkalap művelet-azonosítója", () => {
  it("UGYANAZ a partner és időpont UGYANAZT a kulcsot adja", () => {
    /*
      A kulcs a tartalombol szuletik, es UGYANEZ megy fel a szervernek is
      `clientOperationId` neven. Ha veletlen kulcsot adnank, egy megszakadt
      kuldes ujrakuldese MASODIK munkalapot hozna letre a szerveren.
    */
    const a = worksheetOperationId({
      customerId: "customer-42",
      startedAt: "2026-09-03T10:00:00.000Z",
    });
    const b = worksheetOperationId({
      customerId: "customer-42",
      startedAt: "2026-09-03T10:00:00.000Z",
    });
    assert.equal(a, b);
  });

  it("KÉT lap ugyanannál a partnernél KÉT kulcsot kap", () => {
    /*
      MI PIROSIT: ha a kulcs csak a partnerbol keszulne. Akkor a nap masodik
      munkalapja a beszurasnal csendben elesne (`INSERT OR IGNORE`), es a
      szerelo azt hinne, hogy felvitte -- holott csak az elso lap all a sorban.
    */
    assert.notEqual(
      worksheetOperationId({
        customerId: "customer-42",
        startedAt: "2026-09-03T10:00:00.000Z",
      }),
      worksheetOperationId({
        customerId: "customer-42",
        startedAt: "2026-09-03T11:30:00.000Z",
      }),
    );
  });

  it("a MUNKALAP kulcsa nem ütközhet az ESZKÖZÉVEL", () => {
    // A ket kulcs UGYANABBAN a tablaban, ugyanabban az oszlopban all -- a
    // sorban es a szerveren is. Az elotag az, ami elvalasztja oket.
    const lap = worksheetOperationId({
      customerId: "x",
      startedAt: "2026-09-03T10:00:00.000Z",
    });
    const eszkoz = operationId({
      qrToken: "x",
      scannedAt: "2026-09-03T10:00:00.000Z",
    });
    assert.notEqual(lap, eszkoz);
  });
});

describe("az akvárium művelet-azonosítója", () => {
  it("UGYANAZ a tulajdon és időpont UGYANAZT a kulcsot adja", () => {
    const a = aquariumOperationId({
      ownershipType: "CUSTOMER",
      startedAt: "2026-09-24T14:30:00.000Z",
    });
    const b = aquariumOperationId({
      ownershipType: "CUSTOMER",
      startedAt: "2026-09-24T14:30:00.000Z",
    });
    assert.equal(a, b);
  });

  it("KÉT felvitel KÉT kulcsot kap, akkor is, ha a tulajdon egyezik", () => {
    assert.notEqual(
      aquariumOperationId({
        ownershipType: "OWN",
        startedAt: "2026-09-24T14:30:00.000Z",
      }),
      aquariumOperationId({
        ownershipType: "OWN",
        startedAt: "2026-09-24T14:35:00.000Z",
      }),
    );
  });

  it("csak biztonságos ábécéjű darabokból épül", () => {
    /*
      A SZERVER `@Matches(/^[A-Za-z0-9_.:-]{8,128}$/)` MINTÁJA elutasítaná a
      szóközt vagy az ékezetet -- ezért a kulcs SOSEM tartalmazhatja a
      (szabad, magyar) nevet, csak az enumot és az ISO időpontot.
    */
    const kulcs = aquariumOperationId({
      ownershipType: "CUSTOMER",
      startedAt: "2026-09-24T14:30:00.000Z",
    });
    assert.match(kulcs, /^[A-Za-z0-9_.:-]{8,128}$/);
  });
});

describe("a sor entitás-fajtái", () => {
  it("a lista a HÉT ismert fajtát tartalmazza, ebben a sorrendben", () => {
    /*
      A SZAM MAGA IS ALLITAS, ugyanabbol az okbol, mint a tarolo beszurasainal:
      egy UJ fajta felvetele PIROSSA teszi ezt a sort, es akkor kell eldonteni,
      hogy a tobbi lekepezes (fajta neve, javithatosag, fenykep-gazda) megkapta-e
      a maga mondatat. A `Record` alakok errol amugy is szolnanak, de azok
      FORDITASI hibat adnak -- ez a sor a FUTASBAN mondja meg.

      2026-09-16: haromrol NEGYRE nott a `service-job`-bal, es a sor ELSULT --
      pontosan ugy, ahogy kell. A harom lekepezes mind megkapta a maga
      mondatat, es a KULDESI elagazas is: az `if`-lanc alapertelmezese helyett
      most `switch` all ott, `never`-re futo aggal, mert enelkul az uj fajta
      CSENDBEN az eszkoz-vegpontra ment volna.

      2026-09-24: negyrol OTRE nott az `aquarium`-mal, es a sor ELSULT --
      ugyanugy, ahogy kell. A fenykep-gazda lekepezes `false`-t kapott (nincs
      akvarium-fenykep ebben a korben), a KULDESI switch pedig uj agat.

      2026-09-24, MASODSZOR: otrol HATRA nott az `aquarium-measurement`-tel
      (vizertekek, murena API-ja #1055-re epitve). Ugyanugy ELSULT: a
      fajta-nev, a javitas-elutasitas es a fenykep-gazda lekepezes is uj sort
      kapott, a KULDESI switch (mind a ket helyen -- a felvitelnel ES a
      fenykep-gazdanal) uj agat.

      2026-11-13: hatrol HETRE nott az `operations-entry`-vel (uzemeltetesi naplo bejegyzes, task os-uzemeltetesi-naplo, S2c).
      Ugyanugy elsult, es ugyanazt a harom lekepezest es a ket kuldesi switch-et kerte. A fenykep-gazda lekepezese itt `true`:
      a bejegyzes fenykep mezoje a rogzites lenyege.
    */
    assert.deepEqual(
      [...SYNC_ENTITY_TYPES],
      [
        "asset",
        "worksheet",
        "worksheet-line",
        "service-job",
        "aquarium",
        "aquarium-measurement",
        "operations-entry",
      ],
    );
  });

  it("az ISMERETLEN fajtát nem fogadja el", () => {
    /*
      MI PIROSIT: egy `true`-t visszaado valtozat. Ezen a fuggvenyen all a
      tarolo szurese, tehat egy mindenre igent mondo alak egy ismeretlen sort
      elkuldene a szervernek -- talalgatva, melyik vegpontra.

      ES A POZITIV KONTROLL, mert enelkul egy MINDENRE hamisat mondo valtozat is
      atmenne ezen az allitason: az a valtozat viszont MINDEN felvitelt eldobna
      a listarol es a kuldesbol.
    */
    assert.equal(isSyncEntityType("worksheet-line"), true);
    /*
      A PELDA NEM LEHET EGY HIHETO JOVOBELI NEV -- ES EZT EGY MERT ESET IRTA IDE.

      Eddig itt a `"service-job"` allt, mint "nyilvan nem letezo fajta". Az
      2026-09-16-an VALODI fajta lett (a telefonos jegy-nyitassal), es ez az
      allitas elbukott -- nem azert, mert a kod romlott el, hanem mert a
      NEGATIV KONTROLL peldaja igazza valt.

      Egy negativ kontroll peldaja ezert legyen olyan, ami nem valhat valodiva:
      nem egy masik modul fogalma, hanem egy alak, ami a listara soha nem kerul.
    */
    assert.equal(isSyncEntityType("nincs-ilyen-fajta"), false);
    assert.equal(isSyncEntityType(""), false);
  });

  it("FÉNYKÉP csak eszközhöz és munkalaphoz tartozhat, tételhez NEM", () => {
    /*
      A `queue-runner.ts` ebbol donti el, hogy egy felment `create` sor
      azonosito NELKUL baj-e. A tetel sor-vegpontja NEM ad vissza uj entitast,
      tehat enelkul MINDEN felment tetel az "azonosito nelkul felment rogzites"
      szamba esne, es a jelentes olyan fenykepekrol beszelne, amik nem
      letezhetnek.

      MI PIROSIT: ha a tetel is `true`-t kapna, vagy ha a masik ketto `false`-t
      -- utobbitol a VALODI cimzetlen kepek nema esete tunne el.
    */
    assert.equal(canOwnPhotos("asset"), true);
    assert.equal(canOwnPhotos("worksheet"), true);
    assert.equal(canOwnPhotos("worksheet-line"), false);
    // Az akvárium sem, ugyanazért, mint a tétel: ma semmi nem tesz
    // fényképet a sorba ehhez a fajtához -- lásd az entitás-lista fejlécét.
    assert.equal(canOwnPhotos("aquarium"), false);
  });
});

describe("az üzemeltetési napló bejegyzés kulcsa", () => {
  /*
    MI PIROSIT: ha a kulcs nem a kezdésből készülne (két külön rögzítés egybeesne, vagy ugyanaz kétfelé válna); ha a kulcs a szerver
    `clientOperationId` mintáján kívülre esne (egy valódi, cuid hosszúságú azonosítókkal és ISO időponttal is 400-at adna, és a
    bejegyzés a sorban elakadna).
  */
  const input = {
    assetId: "cmw41rwoh00ubqg07og0m9jea",
    templateId: "cmv2ff3a1hzyp108wlmg8pzq0",
    startedAt: "2026-11-13T09:30:00.123Z",
  };

  it("a szerver mintájának megfelel valódi hosszúságú azonosítókkal", () => {
    assert.match(operationsEntryOperationId(input), /^[A-Za-z0-9_.:-]{8,128}$/);
  });

  it("ugyanaz a kezdés ugyanazt, más kezdés, eszköz vagy sablon mást ad", () => {
    const key = operationsEntryOperationId(input);
    assert.equal(operationsEntryOperationId({ ...input }), key);
    for (const change of [
      { startedAt: "2026-11-13T09:30:00.124Z" },
      { assetId: "cmw41rwoh00ubqg07og0m9jeb" },
      { templateId: "cmv2ff3a1hzyp108wlmg8pzq1" },
    ])
      assert.notEqual(operationsEntryOperationId({ ...input, ...change }), key);
  });
});
