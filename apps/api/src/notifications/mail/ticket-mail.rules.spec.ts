import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  mailAuditNote,
  mailGate,
  mailDestination,
  mailRedirect,
  mailModeOf,
  redirectAuditSuffix,
  testMailSink,
  ticketMailDecision,
  type TicketOpener,
} from "./ticket-mail.rules.js";

const AKTIV: TicketOpener = {
  email: "nyito@partner.hu",
  displayName: "Nyitó Nóra",
  isActive: true,
};

describe("a kapu alapertelmezesben ZARVA", () => {
  it("beallitatlan kornyezetben nem kuldunk", () => {
    assert.equal(mailModeOf(undefined), "off");
    assert.equal(mailModeOf(null), "off");
    assert.equal(mailModeOf(""), "off");
  });

  it("a kimondott live ertek nyitja", () => {
    assert.equal(mailModeOf("live"), "live");
    assert.equal(mailModeOf("  LIVE  "), "live");
  });

  /**
   * A LEGKOZELEBBI TEVESZTES, ES EZ A LENYEGI ALLITAS EBBEN A BLOKKBAN.
   *
   * Egy elgepelt "liv", egy orokolt "true" vagy egy jol hangzo "on" NE nyisson
   * kaput. A megengedo irany itt visszavonhatatlan (a level a vevonel jelenik
   * meg), a szigoru irany pedig hangos: valaki szol, hogy nem ment ki a level.
   */
  it("ismeretlen ertek ZARVA marad, nem nyit", () => {
    for (const ertek of ["true", "on", "yes", "1", "liv", "LIVE!", "enabled"])
      assert.equal(mailModeOf(ertek), "off", `nem maradt zarva: ${ertek}`);
  });
});

describe("a ket reteg SORRENDJE", () => {
  /**
   * A KET KAPU KOZUL A FO ALL ELOL, ES EZ AZ ALLITAS PONTOSAN EZT MERI.
   *
   * MIERT KELL KULON: ha a ket kulcs kozul csak az EGYIK zarna egy-egy
   * allitasban, a sorrend megforditasa SEMMIT nem valtoztatna -- mindket alak
   * ugyanazt az okot adna. A kulonbseg CSAK akkor latszik, amikor MINDKETTO
   * zarva van: a helyes sorrend `mail-off`-ot ad, a forditott `path-off`-ot.
   *
   * ES A TEENDO MIATT SZAMIT, nem eleganciabol: egy teljesen kikapcsolt
   * kornyezetben a `path-off` EGY kulcshoz kuldene az uzemeltetot, holott az
   * egesz levelezes all. Rossz iranyba indulna, es a kulcs kinyitasa utan sem
   * menne ki semmi.
   */
  it("MINDKÉT kapcsoló zárva: az ok a FŐ kapué, mert oda kell menni", () => {
    assert.deepEqual(
      mailGate({ mode: "off", pathMode: "off", redirect: { kind: "off" } }),
      {
        kind: "closed",
        reason: "mail-off",
      },
    );
  });

  it("csak az ÚT zárva: az ok path-off, és EGY kulcshoz vezet", () => {
    assert.deepEqual(
      mailGate({ mode: "live", pathMode: "off", redirect: { kind: "off" } }),
      {
        kind: "closed",
        reason: "path-off",
      },
    );
  });

  it("mindkettő nyitva: a kapu NEM zár", () => {
    assert.deepEqual(
      mailGate({ mode: "live", pathMode: "live", redirect: { kind: "off" } }),
      {
        kind: "open",
      },
    );
  });

  /**
   * A HARMADIK KAPU: HIANYZO ATIRANYITAS MELLETT NEM KULDUNK.
   *
   * acrobot dontese (2026-09-22, msg 22022), Balazs keresebol: "nyissuk mind a
   * harmat de nem menjen ki veletlenul se level senkinek". Az elso alakomban a
   * vedelem KET ember-lepes helyes SORRENDJEN allt -- ha a negy kapcsolot
   * beallitja es az otodiket elfelejti, epp az tortenik, amit kizart.
   *
   * A SORREND ITT SZAMIT, es kulon allitas all ra lentebb: a `no-redirect` a ket
   * kapcsolo-ok UTAN jon.
   */
  it("nyitott kapcsolók mellett a HIÁNYZÓ átirányítás megállítja a küldést", () => {
    assert.deepEqual(
      mailGate({ mode: "live", pathMode: "live", redirect: { kind: "block" } }),
      { kind: "closed", reason: "no-redirect" },
    );
  });

  /**
   * ES A KIMONDOTT `off` NYIT -- EZ A VEGALLAPOT.
   *
   * Enelkul a fenti allitas egy olyan kaputol is zold lenne, ami SOHA nem nyit.
   * A ketto egyutt mondja meg, hogy a kulonbseget a HIANY es a KIMONDOTT ERTEK
   * kozott tesszuk, nem a kuldest zarjuk el.
   */
  it("KONTROLL: a kimondott `off` átirányítás mellett a kapu NYITVA van", () => {
    assert.deepEqual(
      mailGate({ mode: "live", pathMode: "live", redirect: { kind: "off" } }),
      { kind: "open" },
    );
  });

  /**
   * A SORREND: TELJESEN KIKAPCSOLT KORNYEZETBEN A FO KAPCSOLOT NEVEZZUK MEG.
   *
   * Egy rontas, ami a `no-redirect` agat a ket kapcsolo-ok ELE teszi, ezt az
   * allitast dontene pirosra -- es a naplo azt mondana, hogy egy cim beirasa
   * eleg, holott meg ket kapcsolo is kell.
   */
  it("teljesen zárt környezetben a FŐ kapcsolót nevezi meg, nem a hiányzó címet", () => {
    assert.deepEqual(
      mailGate({ mode: "off", pathMode: "off", redirect: { kind: "block" } }),
      { kind: "closed", reason: "mail-off" },
    );
  });

  /**
   * A HAROM ALLAPOTU FELISMERO, ES A HATARA A HIANY MEG A KIMONDOTT ERTEK KOZOTT.
   *
   * A masik negy kapcsolo felismeroje (`mailModeOf`) a hianyzo erteket `off`-nak
   * veszi. EZ NEM: ott egy elfelejtett ertek csendben NEM KULD, itt csendben
   * KIKULDENE. A ket irany ara nem egyforma.
   */
  it("a hiányzó és az ÜRES érték BLOKKOL, nem irányít át és nem is nyit", () => {
    for (const ertek of [undefined, null, "", "   "]) {
      assert.deepEqual(
        mailRedirect(ertek, "redirect"),
        { kind: "block" },
        `érték: ${JSON.stringify(ertek)}`,
      );
    }
  });

  it("a kimondott `off` és `none` NYIT, bármilyen betűzéssel", () => {
    for (const ertek of ["off", "OFF", " none ", "None"]) {
      assert.deepEqual(
        mailRedirect(ertek, "redirect"),
        { kind: "off" },
        `érték: ${ertek}`,
      );
    }
  });

  it("minden más értéket CÍMNEK vesz, a körülötte álló szóköz nélkül", () => {
    assert.deepEqual(mailRedirect(" proba@acropora.hu ", undefined), {
      kind: "on",
      to: "proba@acropora.hu",
      sink: "collect",
    });
  });
});

describe("kinek megy level, es mikor nem", () => {
  /**
   * acrobot ELSO KIKOTESE SAJAT ALLITASSAL: zart kapunal akkor sem indul
   * kuldes, ha MINDEN MAS rendben van. Enelkul a kapu csak akkor latszana,
   * amikor amugy sem kuldenenk.
   */
  it("ZART KAPUNAL nem kuldunk, akkor sem, ha van ervenyes cimzett", () => {
    assert.deepEqual(
      ticketMailDecision({
        mode: "off",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: "user-1",
        opener: AKTIV,
      }),
      { kind: "skip", reason: "mail-off" },
    );
  });

  it("nyito nelkuli jegynel sajat okkal hagyjuk ki", () => {
    assert.deepEqual(
      ticketMailDecision({
        mode: "live",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: null,
        opener: null,
      }),
      { kind: "skip", reason: "no-opener" },
    );
  });

  /**
   * A LOGO AZONOSITO: az `openedById`-n SZANDEKOSAN NINCS idegenkulcs (a sema
   * fejlece kimondja, miert), tehat MUTATHAT nem letezo sorra. Ezt semmilyen
   * adatbazis-megkotes nem zarja ki, es ez NEM ugyanaz, mint a hianyzo nyito.
   */
  it("torolt nyitonal MAS okkal hagyjuk ki, mint hianyzo nyitonal", () => {
    assert.deepEqual(
      ticketMailDecision({
        mode: "live",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: "user-9",
        opener: null,
      }),
      { kind: "skip", reason: "opener-missing" },
    );
  });

  it("inaktiv nyitonak nem kuldunk, sajat okkal", () => {
    assert.deepEqual(
      ticketMailDecision({
        mode: "live",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: "user-1",
        opener: { ...AKTIV, isActive: false },
      }),
      { kind: "skip", reason: "opener-inactive" },
    );
  });

  it("ervenyes nyitonak megy, cimmel es nevvel", () => {
    assert.deepEqual(
      ticketMailDecision({
        mode: "live",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: "user-1",
        opener: AKTIV,
      }),
      { kind: "send", to: "nyito@partner.hu", name: "Nyitó Nóra" },
    );
  });

  /**
   * acrobot KIKOTESE KULON ALLITASKENT: a kihagyas NE legyen nema, es a harom
   * eset NE ugyanaz az ag legyen. Ha barmelyik ketto osszecsuszik, erre a sorra
   * nem lehet valaszolni: "miert nem kapott levelet?"
   */
  it("a NEGY kimenet NEGY kulonbozo valasz, nem harom", () => {
    const valaszok = [
      ticketMailDecision({
        mode: "off",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: "u",
        opener: AKTIV,
      }),
      ticketMailDecision({
        mode: "live",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: null,
        opener: null,
      }),
      ticketMailDecision({
        mode: "live",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: "u",
        opener: null,
      }),
      ticketMailDecision({
        mode: "live",
        pathMode: "live",
        redirect: { kind: "off" } as const,
        openedById: "u",
        opener: { ...AKTIV, isActive: false },
      }),
    ].map((d) => (d.kind === "skip" ? d.reason : "send"));

    assert.equal(new Set(valaszok).size, 4, `osszecsuszott: ${valaszok}`);
  });
});

describe("a naplo-sor nem szivarogtat cimet", () => {
  /**
   * A NAPLO-SOR CIMET NEM TARTALMAZ -- de NEM azert, mert a partner ma latna.
   * Ma nem latja (merve 2026-09-22: a partner sajat vetitest kap, amiben a
   * `note` mezo nincs benne).
   *
   * AZ INDOK, ES EZ NEM AVUL EL: ennek a mezonek a lathatosaga egy nap alatt
   * KETSZER valtozott. Egy cim, ami egyszer bekerul egy naplo szovegebe,
   * onnantol minden jovobeli felulettel egyutt utazik, es senki nem fogja
   * megkerdezni, szabad-e kiirni.
   */
  it("a sikeres kuldes sora sem cimet, sem nevet nem tartalmaz", () => {
    const sor = mailAuditNote(
      { kind: "send", to: "nyito@partner.hu", name: "Nyitó Nóra" },
      { kind: "off" },
    );

    assert.ok(!sor.includes("nyito@partner.hu"));
    assert.ok(!sor.includes("Nyitó Nóra"));
    assert.ok(!sor.includes("@"));
    // ES MEGIS MONDJON VALAMIT: a puszta hiany nem ellenorzes.
    assert.match(sor, /kiküldve/);
  });

  it("a sor a lap fajtája szerint szól: karbantartási lap, különben hibajegy", () => {
    const decision = { kind: "send", to: "a@b.hu", name: "N" } as const;
    assert.match(
      mailAuditNote(decision, { kind: "off" }, "MAINTENANCE"),
      /a karbantartási lap nyitójának/,
    );
    assert.match(
      mailAuditNote(decision, { kind: "off" }, "REPAIR"),
      /a hibajegy nyitójának/,
    );
    assert.match(
      mailAuditNote(decision, { kind: "off" }),
      /a hibajegy nyitójának/,
    );
  });

  it("a kihagyas sora megnevezi az OKOT", () => {
    assert.match(
      mailAuditNote(
        { kind: "skip", reason: "opener-inactive" },
        { kind: "off" },
      ),
      /opener-inactive/,
    );
  });

  /**
   * AZ ATIRANYITAS NYOMA, ES MIERT A NAPLOBAN.
   *
   * acrobot kikotese (2026-09-22): "Ha egy level atiranyitva megy ki, azt a
   * naplobol tudni kell, kulonben ket honap mulva valaki azt hiszi, a vevo
   * megkapta."
   *
   * A CIM NEM KERUL BELE, es ez a felette allo ket allitas dontese: egy cim,
   * ami egyszer bekerul egy naplo szovegebe, minden jovobeli feluletnel egyutt
   * utazik. Az atiranyitas cime ugyanolyan cim.
   */
  it("az ATIRANYITOTT kiküldés sora kimondja, hogy a címzett NEM kapta meg", () => {
    const sor = mailAuditNote(
      { kind: "send", to: "nyito@partner.hu", name: "Nyitó Nóra" },
      { kind: "on", to: "proba@acropora.hu", sink: "redirect" },
    );

    assert.match(sor, /ÁTIRÁNYÍTVA/);
    assert.match(sor, /NEM kapta meg/);
    // A PROBACIM SEM CIM: az atiranyitas cimet sem irjuk ki.
    assert.doesNotMatch(sor, /@/);
  });

  /**
   * ES A KIHAGYAS SORA NEM KAP ATIRANYITAS-NYOMOT, akkor sem, ha a kapcsolo all.
   *
   * MIERT KULON ALLITAS: ha a toldalek a `skip` agra is rakerulne, a naplo azt
   * allitana, hogy egy ki sem ment level atiranyitva ment ki. Egy rontas, ami a
   * toldalekot a fuggveny VEGERE teszi, pontosan ezt csinalna -- es a felette
   * allo ket allitas zold maradna tole.
   */
  it("a kihagyás sora akkor sem beszél átirányításról, ha a kapcsoló áll", () => {
    const sor = mailAuditNote(
      { kind: "skip", reason: "opener-inactive" },
      { kind: "on", to: "proba@acropora.hu", sink: "redirect" },
    );

    assert.doesNotMatch(sor, /ÁTIRÁNYÍTVA/);
    assert.match(sor, /opener-inactive/);
  });
});

/*
  THE TEST MAIL SINK (acrobot 76657, task teszt-levelgyujto-os). WHAT TURNS THIS RED: a missing or mistyped sink that sends (anything
  but exactly `redirect` must collect); the sink read when the redirect is `off` or missing (production must not depend on it); a
  collected mail's audit line claiming a redirect, or carrying an address.
*/
describe("TICKET_MAIL_SINK", () => {
  it("only an exact `redirect` sends to the redirect address; everything else collects", () => {
    for (const ertek of ["redirect", " REDIRECT ", "Redirect"])
      assert.equal(testMailSink(ertek), "redirect", ertek);
    for (const ertek of [
      undefined,
      null,
      "",
      "collect",
      "redirct",
      "off",
      "send",
      "proba@acropora.hu",
    ])
      assert.equal(testMailSink(ertek), "collect", JSON.stringify(ertek));
  });

  it("production (`off`) and a missing redirect ignore the sink entirely", () => {
    for (const sink of [undefined, "collect", "redirect"]) {
      assert.deepEqual(
        mailDestination({
          TICKET_MAIL_REDIRECT_TO: "off",
          TICKET_MAIL_SINK: sink,
        }),
        { kind: "off" },
      );
      assert.deepEqual(mailDestination({ TICKET_MAIL_SINK: sink }), {
        kind: "block",
      });
    }
  });

  it("with the redirect an address, the environment's sink is the destination's", () => {
    assert.deepEqual(
      mailDestination({ TICKET_MAIL_REDIRECT_TO: "proba@acropora.hu" }),
      {
        kind: "on",
        to: "proba@acropora.hu",
        sink: "collect",
      },
    );
    assert.deepEqual(
      mailDestination({
        TICKET_MAIL_REDIRECT_TO: "proba@acropora.hu",
        TICKET_MAIL_SINK: "redirect",
      }),
      {
        kind: "on",
        to: "proba@acropora.hu",
        sink: "redirect",
      },
    );
  });

  it("a collected mail's audit line says it reached nobody, without a redirect claim or an address", () => {
    const sor = mailAuditNote(
      { kind: "send", to: "nyito@partner.hu", name: "Nyitó Nóra" },
      { kind: "on", to: "proba@acropora.hu", sink: "collect" },
    );
    assert.match(sor, /TESZT-GYŰJTŐBE/);
    assert.match(sor, /NEM kapta meg/);
    assert.doesNotMatch(sor, /ÁTIRÁNYÍTVA/);
    assert.doesNotMatch(sor, /@/);
    assert.equal(redirectAuditSuffix({ kind: "off" }), "");
  });
});
