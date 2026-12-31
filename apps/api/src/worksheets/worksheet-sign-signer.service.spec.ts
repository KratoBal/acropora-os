import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { hashPassword } from "../users/password.util.js";

import type { WorksheetsRepository } from "./worksheets.repository.js";
import { WorksheetsService } from "./worksheets.service.js";

/**
 * KI IRJA ALA A LAPOT, ES HONNAN JON A NEVE.
 *
 * A forrast a SZERVER szamolja, nem a kliens kuldi: egy klienstol jovo "forras"
 * mezo ellentmondhatna a valasztott szemelynek, es akkor a lapon egy HAMIS
 * jelzes allna. Ezek az allitasok azt kotik le, hogy ez igy is marad.
 */

const CREATED_AT = new Date("2026-09-04T08:00:00.000Z");
const INTERNAL_ACTOR: AuthenticatedUser = {
  id: "szerelo-1",
  email: "szerelo@acropora.hu",
  displayName: "Szerelő Sándor",
  role: "SERVICE",
  customerId: null,
  supplierId: null,
};

/**
 * A LAP SORA, AMIT A SZOLGALTATAS A SIKERES ALAIRAS UTAN VISSZAAD.
 *
 * A VARRAT MIATT KELL, ES NEM DISZ: a `sign` a vegen a TELJES lapot adja
 * vissza, es ahhoz a `versions[0]` sor is kell. Egy szukebb dupla a nem-hibas
 * agon `Cannot read properties of undefined` hibaval szallna el -- es a teszt
 * akkor nem a szabalyrol szolna, hanem a duplarol. (Merve: pontosan ez
 * tortent az elso valtozattal.)
 */
function worksheetRow() {
  return {
    id: "worksheet-1",
    number: null,
    numberYear: null,
    sequence: null,
    customerId: "customer-1",
    departmentId: "department-1",
    createdById: "szerelo-1",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    customer: {
      id: "customer-1",
      customerNumber: "VEVO-1",
      displayName: "Fővárosi Állat- És Növénykert",
      worksheetPartnerCode: "FANK",
    },
    department: {
      id: "department-1",
      code: "BIO",
      name: "Biodóm",
      isActive: true,
    },
    createdBy: { displayName: "Szerelő Sándor" },
    /*
      A HIBAJEGY 2026-09-21 OTA KELL: Balazs szabalya szerint jegy nelkul a lap
      nem irhato ala, es a szolgaltatas ezt a mezot nezi. E nelkul MINDEN alairas
      elakadna itt -- nem azert, mert a mert viselkedes romlott el, hanem mert a
      dupla egy olyan vilagot irt le, ami azota tiltott.
    */
    serviceJob: { id: "job-1", jobNumber: "HJ-2026-001" },
    assignees: [],
    /*
      A VARRAT LAZA (`as unknown as`), tehat a HIANYZO mezorol a fordito nem
      szol -- a lekepezes viszont HASZNALJA. Ez a sor azert all itt, mert amit
      a hivo hasznal, de a dupla nem ad meg, az a dupla biztos hibaja.
    */
    assets: [],
    versions: [
      {
        id: "version-1",
        worksheetId: "worksheet-1",
        version: 1,
        status: "AWAITING_SIGNATURE",
        subject: "Kompresszor",
        unitName: null,
        description: null,
        issueDate: null,
        fulfillmentDate: null,
        dueDate: null,
        currency: "HUF",
        netAmount: new Prisma.Decimal("30000"),
        vatAmount: new Prisma.Decimal("8100"),
        grossAmount: new Prisma.Decimal("38100"),
        changeReason: null,
        createdById: "szerelo-1",
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        closedAt: null,
        closedById: null,
        createdBy: { displayName: "Szerelő Sándor" },
        closedBy: null,
        signature: null,
        lines: [],
      },
    ],
  };
}

const KOD = "0000";
let KOD_HASH = "";

const CONTACTS = [
  { id: "kontakt-1", name: "Vevő Vilmos" },
  { id: "kontakt-2", name: "Vevő Vera" },
];

function repository(overrides: Record<string, unknown> = {}) {
  return {
    detail: async () => worksheetRow(),
    customerContacts: async () => CONTACTS,
    // a jelölt hozzárendelt egységei: Vilmosnak a lap helyszíne (department-1) hozzá van rendelve, Verának egy másik egység
    assignedUnitIds: async (userId: string) =>
      userId === "kontakt-1" ? ["department-1"] : ["department-9"],
    /**
     * A VARRAT: a szolgaltatas MINDEN listarol valasztott alairasnal ezt hivja.
     * Ha a duplabol hianyozna, minden ilyen ag `undefined`-ot hivna
     * fuggvenykent, es a hiba nem a szabalyrol szolna, hanem a duplarol.
     *
     * Az ertek a `0000` scrypt-hashe, ugyanabbol a fuggvenybol, amit a valodi
     * kod hasznal -- egy kezzel kitalalt "hash" itt sosem egyezne, es a
     * tesztek a rossz okbol lennenek zoldek.
     */
    signingCodeHash: async () => KOD_HASH,
    isSelectablePartner: async () => true,
    /**
     * A SAJAT KOLLEGA TELJES NEVE. A dupla ITT is a `userLegalName` nevet
     * hasznalja, nem a `userDisplayName`-et: a valodi kod a becenevet
     * SZANDEKOSAN kerüli az alairasnal, es egy elteresen nevezett dupla ezt a
     * kulonbseget csendben eltuntetne.
     */
    userLegalName: async () => "Szerelő Sándor",
    sign: async () => ({ ok: true }) as const,
    // a partner's answer is read back through their own view of the ticket
    ticketsSeenBy: async (items: unknown[]) => items,
    ...overrides,
  } as unknown as WorksheetsRepository;
}

function service(overrides: Record<string, unknown> = {}) {
  return new WorksheetsService(repository(overrides));
}

before(async () => {
  KOD_HASH = await hashPassword(KOD);
});

describe("az aláíró feloldása", () => {
  it("a LISTÁRÓL választott aláírónál a NEVET a választott sor adja", async () => {
    /*
      EZ A LEGFONTOSABB ALLITAS EBBEN A FAJLBAN. Ha a nevet a kliens kuldhetne,
      a lapra MAS nev kerulne, mint akit valasztottak -- es a jelzes szerint a
      partner nyilvantartott munkatarsa irta ala.

      MI PIROSIT: ha a szolgaltatas a `signerName` mezot hasznalna, amikor van
      `signerUserId`.
    */
    const kapott: Record<string, unknown>[] = [];
    await service({
      sign: async (input: Record<string, unknown>) => {
        kapott.push(input);
        return { ok: true } as const;
      },
    }).sign(
      "worksheet-1",
      {
        decision: "ACCEPTED",
        signerUserId: "kontakt-2",
        signerName: "Hamis Hugó",
        signatureCode: KOD,
        note: null,
      } as never,
      INTERNAL_ACTOR,
    );
    assert.equal(kapott[0]?.signerName, "Vevő Vera");
    assert.equal(kapott[0]?.signerUserId, "kontakt-2");
    assert.equal(kapott[0]?.signerSource, "SELECTED");
  });

  it("IDEGEN aláírót nem fogad el", async () => {
    /*
      Enelkul a hivo BARMELYIK felhasznalo azonositojat kuldhetne, es a lapra
      egy idegen ember neve kerulne -- ugy, hogy a jelzes szerint a partner
      munkatarsa irta ala. A halmaz a lap partnerehez kotott fiokoke.

      MI PIROSIT: az ellenorzes elhagyasa.
    */
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          {
            decision: "ACCEPTED",
            signerUserId: "idegen-9",
            signatureCode: KOD,
            note: null,
          } as never,
          INTERNAL_ACTOR,
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /nem a munkalap partnerének munkatársa/.test(error.message),
    );
  });

  it("az EGYIK SEM ágon a beírt név megy, és a forrás TYPED", async () => {
    /*
      Ez az az ag, amit a lap KIMOND: nem a partner nyilvantartott munkatarsa
      irta ala. A forras TAROLT allapot, nem kepernyo-szoveg.

      MI PIROSIT: ha a forras itt is `SELECTED` lenne -- olyankor a ket ag a
      lapon megkulonboztethetetlen lenne, es a jelzes ertelme veszne el.
    */
    const kapott: Record<string, unknown>[] = [];
    await service({
      sign: async (input: Record<string, unknown>) => {
        kapott.push(input);
        return { ok: true } as const;
      },
    }).sign(
      "worksheet-1",
      {
        decision: "ACCEPTED",
        signerName: "  Kovács Kázmér  ",
        note: null,
      } as never,
      INTERNAL_ACTOR,
    );
    assert.equal(kapott[0]?.signerName, "Kovács Kázmér");
    assert.equal(kapott[0]?.signerUserId, null);
    assert.equal(kapott[0]?.signerSource, "TYPED");
  });

  it("NÉV NÉLKÜL és VÁLASZTÁS NÉLKÜL nem lehet aláírni", async () => {
    /*
      A kotelezoseg a SZOLGALTATASBAN all, nem a DTO dekoratorain, mert KET
      mezot kot ossze. A DTO-ban a nev elhagyhato lett -- ha itt sem allna
      kapu, a lap NEV NELKUL lenne alairhato.

      MI PIROSIT: a hossz-ellenorzes elhagyasa.
    */
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          { decision: "ACCEPTED", signerName: " ", note: null } as never,
          INTERNAL_ACTOR,
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /Válassz aláírót a listáról/.test(error.message),
    );
  });
});

/**
 * KULSOS KERO CSAK SAJAT MAGAT IRHATJA ALA (9188d799).
 *
 * Balazs merese, 2026-09-21 14:25:28 UTC: "minden kulsos partner csak a sajat
 * neveben irhat ala".
 *
 * MIND A KET IRANY MERVE, es a masodik nem formasag: egy tul szigoru javitas a
 * SZERELO mai munkajat allitana le, aki a helyszinen a vevo neveben irat ala.
 *
 * A HATOKORT a `partnerScopeOf` adja, tehat a teszt aktora OBJEKTUM (kotessel),
 * nem string -- a string alak belsos hatokort jelent, es epp azt a kulonbseget
 * merjuk.
 */
const PARTNER = { id: "kontakt-1", customerId: "customer-1" };

describe("a külsős partner aláírása", () => {
  it("MÁSIK munkatársat nem írhat alá", async () => {
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          {
            decision: "ACCEPTED",
            signerUserId: "kontakt-2",
            signatureCode: KOD,
            note: null,
          } as never,
          PARTNER as never,
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /csak a saját nevedben/.test(error.message),
    );
  });

  /**
   * A TYPED AG IS ZARVA -- ES EZ A TAGABB LYUK VOLT.
   *
   * Ott nem kell egyetlen letezo azonosito sem: szabad szoveg megy a lapra, es
   * alairokodot SEM ker a rendszer. A kartya csak a valaszto agat nevezte meg.
   */
  it("SZABAD SZÖVEGES nevet sem írhat a lapra", async () => {
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          {
            decision: "ACCEPTED",
            signerName: "Akárki Aladár",
            note: null,
          } as never,
          PARTNER as never,
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /csak a saját nevedben/.test(error.message),
    );
  });

  /**
   * A `signSelf` AG IS ZARVA, ES EZ A LEGALATTOMOSABB.
   *
   * A szabaly BETUJET teljesitene (sajat nevben ir ala), de a lapra `INTERNAL`
   * forras kerulne -- vagyis a dokumentum azt allitana, hogy a MI kollegank
   * irta ala --, es alairokodot sem kerne. Egy alairt munkalap BIZONYITEK: egy
   * hamis minoseg-jelzes rajta rosszabb, mint egy elmaradt alairas.
   */
  it("`signSelf`-fel sem, mert az a lapra BELSŐS aláírást írna", async () => {
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          { decision: "ACCEPTED", signSelf: true, note: null } as never,
          PARTNER as never,
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /csak a saját nevedben/.test(error.message),
    );
  });

  /**
   * ES A MASIK IRANY: SAJAT MAGAT ALAIRHATJA, a szokasos uton.
   *
   * Enelkul a fenti harom allitas egy MINDENT TILTO kapuval is zold lenne -- es
   * akkor a partner egyaltalan nem tudna alairni. A kod is ugyanugy kell, es a
   * forras `SELECTED` marad: a szukites nem vesz el garanciat.
   */
  it("SAJÁT MAGÁT aláírhatja, kóddal, SELECTED forrással", async () => {
    const kapott: Record<string, unknown>[] = [];
    await service({
      sign: async (input: Record<string, unknown>) => {
        kapott.push(input);
        return { ok: true } as const;
      },
    }).sign(
      "worksheet-1",
      {
        decision: "ACCEPTED",
        signerUserId: "kontakt-1",
        signatureCode: KOD,
        note: null,
      } as never,
      PARTNER as never,
    );
    assert.equal(kapott[0]?.signerName, "Vevő Vilmos");
    assert.equal(kapott[0]?.signerUserId, "kontakt-1");
    assert.equal(kapott[0]?.signerSource, "SELECTED");
  });

  /**
   * A LAPRA NEM `INTERNAL` FORRAS KERUL (acrobot 1. kiegeszitese).
   *
   * A harmadik lyuk lenyege NEM az volt, hogy atengedte a kerest, hanem hogy
   * `INTERNAL` forrast irt a lapra -- vagyis a dokumentum azt allitotta, hogy a
   * MI kollegank irta ala. Ha az ENGEDELYEZETT ut is `INTERNAL`-t rogzitene, a
   * kaput bezartuk volna, es a lap TOVABBRA IS hamisat allitana; csak mar nem
   * lehetne szandekosan eloidezni.
   *
   * Ez nem hozzaferesi kerdes, hanem ADATHIBA: aki a jogosultsagokat nezi at,
   * ezt nem talalja meg. Ezert all sajat allitaskent, nem a nev es az azonosito
   * melle bujtatva -- a `signerSource` kulon is elromolhat.
   */
  it("a lapra NEM belsős aláírás kerül", async () => {
    const kapott: Record<string, unknown>[] = [];
    await service({
      sign: async (input: Record<string, unknown>) => {
        kapott.push(input);
        return { ok: true } as const;
      },
    }).sign(
      "worksheet-1",
      {
        decision: "ACCEPTED",
        signerUserId: "kontakt-1",
        signatureCode: KOD,
        note: null,
      } as never,
      PARTNER as never,
    );
    assert.notEqual(kapott[0]?.signerSource, "INTERNAL");
  });

  /**
   * ES AZ ALAIROKOD TOVABBRA IS KELL (acrobot 2. kiegeszitese).
   *
   * A masodik es a harmadik lyuk kozos vonasa, hogy KOD NELKUL mentek at. Az
   * engedelyezett ut ma kodot ker -- de ha a szukites kozben ez elveszne, a
   * kapu zarva lenne, es a bizonyito ereje MEGIS eltunne. Egy zold kapu mellett
   * ez a vesztes NEMA: a keres atmenne, a lapra rakerulne az alairas, es semmi
   * nem szolna.
   *
   * KULON ALLITAS A PARTNER-UTRA, holott a belsos uton mar all egy ugyanilyen:
   * a ket ut MOSTANTOL kulon feltetelen megy at, tehat kulon is el tud romlani.
   */
  it("a saját aláíráshoz is KELL az aláírókód", async () => {
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          {
            decision: "ACCEPTED",
            signerUserId: "kontakt-1",
            note: null,
          } as never,
          PARTNER as never,
        ),
      (error: unknown) => error instanceof BadRequestException,
    );
  });

  /**
   * ES A BELSOS KOLLEGA VALASZTASI LEHETOSEGE NEM VALTOZIK (acrobot 3.
   * kikotese). A szerelo a helyszinen ma is a vevo neveben irat ala.
   *
   * KULON `it()`: ez az az allitas, ami egy TUL SZIGORU javitasra pirosodik --
   * a masik harom egy mindent tilto kapuval is zold maradna.
   */
  it("a BELSŐS kolléga továbbra is MÁST írathat alá", async () => {
    const kapott: Record<string, unknown>[] = [];
    await service({
      sign: async (input: Record<string, unknown>) => {
        kapott.push(input);
        return { ok: true } as const;
      },
    }).sign(
      "worksheet-1",
      {
        decision: "ACCEPTED",
        signerUserId: "kontakt-2",
        signatureCode: KOD,
        note: null,
      } as never,
      INTERNAL_ACTOR,
    );
    assert.equal(kapott[0]?.signerUserId, "kontakt-2");
  });
});

describe("az aláírók listája", () => {
  it("a signerCandidates hatókör nélkül nem fordul", () => {
    if (false) {
      // @ts-expect-error The scope is an explicit security boundary.
      void service().signerCandidates("worksheet-1");
    }
    assert.ok(true);
  });

  it("ÜRES listánál MEGMONDJA, melyik ok áll fenn", async () => {
    /*
      Ket kulonbozo ok van, es a teendojuk MAS: nincs hozzakotott munkatars,
      vagy a lap partnere nem valaszthato szervizpartner. Egy nema ures lista
      mind a kettore raillik.

      MI PIROSIT: ha az `emptyReason` mindket agon ugyanaz lenne, vagy `null`.
    */
    const nincsMunkatars = await service({
      customerContacts: async () => [],
    }).signerCandidates("worksheet-1", { kind: "internal" });
    const nincsTorzsadat = await service({
      customerContacts: async () => [],
      isSelectablePartner: async () => false,
    }).signerCandidates("worksheet-1", { kind: "internal" });
    assert.notEqual(nincsMunkatars.emptyReason, null);
    assert.notEqual(nincsMunkatars.emptyReason, nincsTorzsadat.emptyReason);
  });

  /*
    LÁTJA-E A JELÖLT A LAP HELYSZÍNÉT (kártya 6e2d07b0; a KOM-2026-020-at olyannak küldték ki, akinek a portálon a helyszín nem volt a
    hozzárendelt egységei között, ezért nem látta). MI PIROSIT: ha a jelzés nem a jelölt SAJÁT hozzárendeléséből jön (a kérő vagy egy
    másik jelölt egységeiből); ha a hozzárendelés nélküli jelölt `true`-t kap (a lap kiküldése rákérdezés nélkül menne); ha egy üres
    hozzárendelés-halmaz „látja"-nak számít (az üres halmaz „semmit" jelent); ha a belsős lista jelzés nélkül marad.
  */
  it("belsős kérőnek jelöltenként jelzi, látja-e a jelölt a lap helyszínét, a jelölt saját hozzárendeléséből", async () => {
    const out = await service().signerCandidates("worksheet-1", {
      kind: "internal",
    });
    assert.deepEqual(
      out.items.map((jelolt) => [jelolt.id, jelolt.seesLocation]),
      [
        ["kontakt-1", true],
        ["kontakt-2", false],
      ],
    );
    const nincsEgysege = await service({
      assignedUnitIds: async () => [],
    }).signerCandidates("worksheet-1", { kind: "internal" });
    assert.deepEqual(
      nincsEgysege.items.map((jelolt) => jelolt.seesLocation),
      [false, false],
    );
  });

  it("NEM üres listánál nincs mondat", async () => {
    const out = await service().signerCandidates("worksheet-1", {
      kind: "internal",
    });
    assert.equal(out.items.length, 2);
    assert.equal(out.emptyReason, null);
  });
});

/**
 * AZ ALAIROKOD A SZERVEREN.
 *
 * A legordulo azt rogziti, KINEK mondta magat az alairo; a kod az, ami ezt
 * bizonyitja. Ezek az allitasok azt kotik le, hogy a kapu NEM engedheto meg
 * -- kulonben a lapon egy ellenorzottnek latszo alairas allna.
 */
/**
 * A VALASZTO IS SZUKUL (acrobot 2. kikotese).
 *
 * Ha a partner csak magat irhatja ala, a lista NE adja oda a kollegai nevsorat:
 * az egy olyan halmaz, amit nem hasznalhat, es kozben megmutatja, ki dolgozik
 * a cegnel.
 */
describe("az aláírók listája külsős kérőnek", () => {
  it("CSAK a kérőt adja, a kollégáit nem", async () => {
    const out = await service().signerCandidates(
      "worksheet-1",
      { kind: "customer", customerId: "customer-1" },
      "kontakt-1",
    );
    assert.deepEqual(out.items, [{ id: "kontakt-1", name: "Vevő Vilmos" }]);
  });

  /**
   * ES A BELSOS LISTA VALTOZATLAN -- kulon allitas, mert ez az, ami egy tul
   * szeles szuresre pirosodik.
   *
   * === AZ AKTOR AZONOSITOJA ITT NEM ELHAGYHATO, ES EZT A KALIBRACIO TANITOTTA ===
   *
   * Elso alakjaban ez a sor `signerCandidates("worksheet-1")` volt, harmadik
   * argumentum nelkul. Az a hivas-alak a VEZERLOBEN NEM LETEZIK: a kontroller
   * MINDIG atadja a `user.id`-t. Es a kulonbseg nem elmeleti -- a "szurjunk a
   * belsosnel is" rontasra ez az allitas ZOLD MARADT, mert az elhagyott
   * azonosito melle a szures ki sem sult.
   *
   * Vagyis a teszt egy olyan vilagot mert, ami a futo rendszerben nincs. A
   * hivas mostantol ugyanazt az alakot hasznalja, amit a kontroller.
   */
  it("a BELSŐS kérő továbbra is MINDENKIT lát", async () => {
    const out = await service().signerCandidates(
      "worksheet-1",
      { kind: "internal" },
      "szerelo-1",
    );
    assert.equal(out.items.length, 2);
  });

  /**
   * ES HA A KERO NINCS A LISTAN, A MONDAT MAS OKOT NEVEZ MEG.
   *
   * A regi ures-mondat az IRODAHOZ kuld ("vegyetek fel munkatarsat"), ami itt
   * felrevezetne: a lista nem azert ures, mert a partnernek nincs munkatarsa,
   * hanem mert a KERO nincs kozottuk.
   */
  it("ha a kérő nincs a partner munkatársai között, MÁS okot mond", async () => {
    const out = await service().signerCandidates(
      "worksheet-1",
      { kind: "customer", customerId: "customer-1" },
      "idegen-9",
    );
    assert.deepEqual(out.items, []);
    assert.match(String(out.emptyReason), /A saját fiókod nem szerepel/);
  });
});

describe("az aláírókód ellenőrzése", () => {
  it("KÓD NÉLKÜL a listáról választott aláírás NEM megy át", async () => {
    /*
      MI PIROSIT: a kapu elhagyasa. Olyankor a legordulos ag ugyanugy mukodne,
      mint a kod elott -- es a lap ugyanazt allitana, mint egy ellenorzott
      alairasrol. A hianyzo bizonyitek megkulonboztethetetlen lenne a
      meglevotol.
    */
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          {
            decision: "ACCEPTED",
            signerUserId: "kontakt-1",
            note: null,
          } as never,
          INTERNAL_ACTOR,
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /négy számjegy/.test(error.message),
    );
  });

  it("ROSSZ ALAKÚ kód sem", async () => {
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          {
            decision: "ACCEPTED",
            signerUserId: "kontakt-1",
            signatureCode: "12",
            note: null,
          } as never,
          INTERNAL_ACTOR,
        ),
      BadRequestException,
    );
  });

  it("NEM EGYEZŐ kód sem, és a mondat MÁS, mint a hiányzó kódé", async () => {
    /*
      A ket eset TEENDOJE mas: a hianyzo TAROLT kod a fiokrol szol (szolj az
      irodanak), az elteres arrol, hogy az ott allo ember nem tudja a kodot.

      MI PIROSIT: kozos mondat a ket agra.
    */
    await assert.rejects(
      () =>
        service().sign(
          "worksheet-1",
          {
            decision: "ACCEPTED",
            signerUserId: "kontakt-1",
            signatureCode: "9999",
            note: null,
          } as never,
          INTERNAL_ACTOR,
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /nem egyezik/.test(error.message),
    );
  });

  it("HIÁNYZÓ TÁROLT kód esetén SOHA nem enged át", async () => {
    /*
      EZ A LEGFONTOSABB ALLITAS EBBEN A CSOPORTBAN. Egy "nincs kod, tehat
      atengedjuk" ag pontosan azt a bizonyito erot venne el, amiert az egesz
      keszul.

      ES EZ AZ ALLITAS NEM HALOTT, PEDIG A MIGRACIO MINDEN SORT FELTOLT.
      Acrobot pont erre kerdezett ra: ha minden soron van hash, a "nincs hash"
      ag SOHA nem futna le, es a teszt zold maradna akkor is, ha rossz. Azert
      nem halott, mert a dupla ITT SZANDEKOSAN `null`-t ad -- vagyis az agat
      nem az adatbazis allapota hozza elo, hanem a fixture. Merve: a kapu
      kivetele pontosan EZT az allitast pirositja.

      MI PIROSIT: ha a hianyzo hash atengedne. A mondat az IRODARA mutat, mert
      ez nem a beiro hibaja.
    */
    await assert.rejects(
      () =>
        service({ signingCodeHash: async () => null }).sign(
          "worksheet-1",
          {
            decision: "ACCEPTED",
            signerUserId: "kontakt-1",
            signatureCode: "0000",
            note: null,
          } as never,
          INTERNAL_ACTOR,
        ),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /Szólj az irodának/.test(error.message),
    );
  });

  it("az EGYIK SEM ágon NINCS kód, és ez nem kiskapu", async () => {
    /*
      TESTVER-KONTROLL, ES KI KELL MONDANI, MIERT NEM KISKAPU: ezen az agon a
      lap MAGA MONDJA KI, hogy nem a partner nyilvantartott munkatarsa irta ala
      (`signerSource: TYPED`). A kod hianya tehat nem rejtve marad, hanem a
      dokumentum resze lesz.

      MI PIROSIT: ha a kod-kapu ezen az agon is elsulne -- olyankor a szabad
      szoveges ut jarhatatlanna valna, es a szerelo ott allna a helyszinen.
    */
    const kapott: Record<string, unknown>[] = [];
    await service({
      sign: async (input: Record<string, unknown>) => {
        kapott.push(input);
        return { ok: true } as const;
      },
    }).sign(
      "worksheet-1",
      {
        decision: "ACCEPTED",
        signerName: "Kovács Kázmér",
        note: null,
      } as never,
      INTERNAL_ACTOR,
    );
    assert.equal(kapott[0]?.signerSource, "TYPED");
  });
});

describe("a SAJÁT kollégánk aláírása (`signSelf`)", () => {
  /*
    Balazs kerese, 2026-09-18 07:01 UTC: "Es az elozo kepernyon utolso gomb
    Alairom." A sajat szervizesunk sajat maga ir ala, AZONOSITVA.

    A KLIENS NEM KULD AZONOSITOT: a szerver a hitelesitett aktort veszi.
  */
  it("az aláíró a HITELESÍTETT AKTOR, nem a kérés törzse", async () => {
    /*
      EZ A LEGFONTOSABB ALLITAS EBBEN A BLOKKBAN. Ha a kliens valaszthatna
      alairot, a mezo NEVESITVE adna at egy hatalmat, amit ma senki nem kapott
      meg -- es a lapon egy MASIK ember neve allna alairokent.

      MI PIROSIT: ha a szolgaltatas barmit atvesz a torzsbol a szemelyhez.
    */
    const kapott: Record<string, unknown>[] = [];
    await service({
      sign: async (input: Record<string, unknown>) => {
        kapott.push(input);
        return { ok: true } as const;
      },
    }).sign(
      "worksheet-1",
      { decision: "ACCEPTED", signSelf: true, note: null } as never,
      INTERNAL_ACTOR,
    );

    assert.equal(kapott[0]?.signerUserId, "szerelo-1");
    assert.equal(kapott[0]?.signerName, "Szerelő Sándor");
    assert.equal(kapott[0]?.signerSource, "INTERNAL");
  });

  it("ALÁÍRÓKÓD NÉLKÜL is megy -- ez a döntés, nem mulasztás", async () => {
    /*
      acrobot dontese, 2026-09-18 13:22: ugyanaz az ember ugyanezzel a
      bejelentkezessel lezarja a lapot es atirja a teteleit. Egy masodik titok
      KIZAROLAG itt azt allitana, hogy ez a lepes erosebben vedett.

      A DUPLA SZANDEKOSAN OLYAN, AMI KOD-ELLENORZESNEL ELHASALNA
      (`signingCodeHash` dob): igy az allitas nem csak azt meri, hogy nem jott
      hiba, hanem azt is, hogy a kod-ut MEG SEM INDULT.
    */
    await service({
      signingCodeHash: async () => {
        throw new Error("a belső ág NEM kérhet aláírókódot");
      },
    }).sign(
      "worksheet-1",
      { decision: "ACCEPTED", signSelf: true, note: null } as never,
      INTERNAL_ACTOR,
    );
  });

  it("MÁSIK aláíró mellé nem adható: az ütközés HIBA, nem választás", async () => {
    /*
      MI PIROSIT: ha a ket ag sorrendre bizza a dontest. Akkor egy keres, ami
      MIND A KETTOT kuldi, csendben az egyik agra futna -- es a kliens a
      `signerUserId` mezovel felul tudna irni azt, hogy "en irom ala".
    */
    for (const tobblet of [
      { signerUserId: "kontakt-2" },
      { signerName: "Hamis Hugó" },
    ])
      await assert.rejects(
        () =>
          service().sign(
            "worksheet-1",
            {
              decision: "ACCEPTED",
              signSelf: true,
              note: null,
              ...tobblet,
            } as never,
            INTERNAL_ACTOR,
          ),
        BadRequestException,
        `a többlet mező átment: ${JSON.stringify(tobblet)}`,
      );
  });

  it("ISMERETLEN aktornál NEM ír alá üres névvel", async () => {
    /*
      A `userLegalName` `null`-t ad, ha a sor nem letezik (torolt felhasznalo,
      ervenytelen munkamenet). Ures nevvel alairni rosszabb, mint elhasalni: a
      lapon egy nevtelen "szolgaltato munkatarsa" allna.
    */
    await assert.rejects(
      () =>
        service({ userLegalName: async () => null }).sign(
          "worksheet-1",
          { decision: "ACCEPTED", signSelf: true, note: null } as never,
          INTERNAL_ACTOR,
        ),
      BadRequestException,
    );
  });
});
