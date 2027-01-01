import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAIL_TEMPLATE_EVENTS,
  mailTemplateEventVariables,
} from "@acropora/types";

import type { MailSender, OutgoingMail } from "./mail.port.js";
import type {
  TicketMailContext,
  TicketMailRepository,
} from "./ticket-mail.repository.js";
import { TicketMailService } from "./ticket-mail.service.js";

const NYITO = {
  email: "nyito@partner.hu",
  displayName: "Nyitó Nóra",
  isActive: true,
};

const JEGY: TicketMailContext = {
  jobNumber: "HJ-2026-001",
  title: "Szivattyú zúg",
  description: "Reggel óta hangos.",
  openedById: "user-1",
  opener: NYITO,
  /*
    A ROVIDITES A KONTEXTUS RESZE 2026-09-22 ota. A fixtura KIMONDJA, hogy ennek
    a jegynek nincs -- egy hianyzo mezo es egy megnevezett `null` nem ugyanaz: a
    masodik allitas, az elso feledekenyseg.
  */
  partnerCode: null,
};

function szolgaltatas(be: {
  context?: TicketMailContext | null;
  /** A `bodyHtml` elhagyhato: hianyaban szoveges sablon, mint a valodi `null`. */
  template?: { subject: string; body: string; bodyHtml?: string | null } | null;
  mode?: string;
  /**
   * A KET UT KULCSA KULON, ES A SPEC ALAPERTELMEZESE `live` -- A TERMELESE NEM.
   *
   * Itt azert nyitottak alapbol, hogy a 2026-09-22 ELOTT irt allitasok PONTOSAN
   * azt merjek tovabb, amit eddig: a FO kapu viselkedeset. Ha zartak lennenek,
   * mindegyik `path-off`-ra futna, es a regi allitasok nem a regi kerdesre
   * felelnenek.
   *
   * A TERMELESBEN FORDITVA ALL: ott mindharom kulcs alapertelmezesben ZARVA, es
   * kinyitni kell. Aki ezt a fixturat olvassa, ne vonja le belole az ellenkezot.
   */
  worksheetSigned?: string;
  jobOpened?: string;
  redirect?: string;
  sender?: MailSender | null;
  webUrl?: string;
}) {
  const kuldott: OutgoingMail[] = [];
  const naplo: { note: string }[] = [];
  /**
   * A VARRAT A VALODI SZERZODES TIPUSAT KAPJA (a haz szabalya): ha barmelyik
   * tarolo-metodus szignaturaja elmozdul, a fordito szoljon, ne a felhasznalo.
   */
  const repository: Pick<
    TicketMailRepository,
    "context" | "template" | "recordNotification" | "saveTemplate"
  > = {
    context: async () => (be.context === undefined ? JEGY : be.context),
    template: async () =>
      be.template ? { bodyHtml: null, ...be.template } : null,
    recordNotification: async (input) => {
      naplo.push({ note: input.note });
    },
    saveTemplate: async () => undefined,
  };
  const sender: MailSender | null =
    be.sender === undefined
      ? {
          send: async (mail) => {
            kuldott.push(mail);
          },
        }
      : be.sender;

  return {
    service: new TicketMailService(repository as TicketMailRepository, sender, {
      TICKET_MAIL_MODE: be.mode,
      TICKET_MAIL_WORKSHEET_SIGNED: be.worksheetSigned ?? "live",
      TICKET_MAIL_JOB_OPENED: be.jobOpened ?? "live",
      /*
        AZ ATIRANYITAS KIMONDOTT `off`-ON ALL, NEM URESEN.
        A hianyzo ertek 2026-09-22 ota BLOKKOL (`no-redirect`), tehat egy ures
        mezo mellett EGYETLEN allitas sem jutna el a mert viselkedesig. A `off`
        itt azt mondja ki, amit a fixtura amugy is felteteleZ: a level a VALODI
        cimzettnek megy.
      */
      TICKET_MAIL_REDIRECT_TO: be.redirect ?? "off",
      /*
        A `WEB_URL` NINCS ALAPERTELMEZVE -- ez a fixtura tobbsegenek a valodi
        helyzete: a legtobb allitas nem a linkrol szol, tehat a hianya nem
        szabad, hogy zajt okozzon.
      */
      WEB_URL: be.webUrl,
    } as NodeJS.ProcessEnv),
    kuldott,
    naplo,
  };
}

describe("a nyito ertesitese levelben", () => {
  /**
   * acrobot ELSO KIKOTESE, VEGPONTTOL VEGPONTIG. A tobbi allitas a kapu
   * FUGGVENYET meri; ez azt, hogy a kapu a VALODI uton is elol all.
   */
  it("BEALLITATLAN kornyezetben NEM kuld, es a jegy naplojat sem tolti zajjal", async () => {
    const { service, kuldott, naplo } = szolgaltatas({ mode: undefined });

    const eredmeny = await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });

    assert.deepEqual(eredmeny, { kind: "skipped", reason: "mail-off" });
    assert.deepEqual(kuldott, [], "zart kapunal nem mehet ki level");
    assert.deepEqual(
      naplo,
      [],
      "a zart kapu a KORNYEZET allapota, nem a jegye",
    );
  });

  it("nyitott kapunal kimegy, es a naplo sora nem tartalmaz cimet", async () => {
    const { service, kuldott, naplo } = szolgaltatas({ mode: "live" });

    assert.deepEqual(
      await service.deliverWorksheetSigned({
        serviceJobId: "job-1",
        actorUserId: "user-2",
      }),
      { kind: "sent" },
    );
    assert.equal(kuldott.length, 1);
    /*
      A CIMZETT-MEZO 2026-09-21 ota TOMB (a lezart hibajegy tobb cimzettnek
      megy). EZ AZ UT valtozatlanul EGY cimzettet ismer, es az allitas epp ezt
      rogziti: a nyito, egyedul -- nem csak azt, hogy "benne van".
    */
    assert.deepEqual(kuldott[0]?.to, ["nyito@partner.hu"]);
    assert.equal(naplo.length, 1);
    assert.ok(!naplo[0]?.note.includes("@"));
    /*
      NEGATIV KONTROLL (2026-09-24): a vizmeres-level sajat FELADO-cimet kap
      (`AQUARIUM_MEASUREMENT_MAIL_FROM`), EZ az ut nem. Az `OutgoingMail.from`
      mezo opcionalis, es ez az ut soha nem tolti ki -- a NEVEZETT feladot ITT
      dol el, hogy `undefined` marad. Azt, hogy a `ticket@` VEGUL milyen From
      fejlecet kap (2026-09-24 ota nevvel, `gmail-mail.sender.ts`), mar nem ez
      a reteg donti el -- lasd `gmail-mail.sender.spec.ts` "a feladó címe".
    */
    assert.equal(kuldott[0]?.from, undefined);
  });

  /**
   * ACROBOT ELSO KIKOTESE A LINK-VALTOZORA (2026-09-22): a hianyzo WEB_URL NE
   * TARTSA FEL A LEVELET. A ket allitas EGYUTT bizonyitja: az elso azt, hogy a
   * kuldes vegigmegy es a linkje URES marad, nem `{{jegy_linkje}}` nyersen es
   * nem hiba; a masodik (lentebb) azt, hogy BEALLITOTT WEB_URL mellett a link
   * TENYLEG megjelenik -- kulonben az elso allitas azt is fednenek, hogy a
   * behelyettesites egyaltalan mukodik.
   */
  it("hianyzo WEB_URL mellett a level KIMEGY, a link helye URES", async () => {
    const { service, kuldott } = szolgaltatas({ mode: "live" });

    assert.deepEqual(
      await service.deliverWorksheetSigned({
        serviceJobId: "job-1",
        actorUserId: "user-2",
      }),
      { kind: "sent" },
    );
    assert.equal(kuldott.length, 1);
    assert.doesNotMatch(
      kuldott[0]?.text ?? "",
      /\{\{/,
      "nyers valtozonev nem maradhat a levelben",
    );
    assert.match(
      kuldott[0]?.text ?? "",
      /^Hibajegy: $/m,
      "a link helye ures sor vegen, a level tobbi resze all",
    );
  });

  it("beallitott WEB_URL mellett a link a levelben all", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      webUrl: "https://os.acropora.hu",
    });

    await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });

    assert.match(
      kuldott[0]?.text ?? "",
      /^Hibajegy: https:\/\/os\.acropora\.hu\/szerviz\/hibajegyek\/job-1$/m,
    );
  });

  /**
   * UGYANAZ A VALTOZO A MASIK UTON IS -- ES EZ NEM ISMETLES: a ket
   * `ertekek` blokk a szolgaltatasban KULON all (lasd `deliverServiceJobOpened`),
   * tehat a bekotes ott is elmaradhatott volna, ha csak az egyik utat mertem
   * volna.
   */
  it("az ugyfel-bejelentes levele is tartalmazza a linket", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      webUrl: "https://os.acropora.hu",
    });

    await service.deliverServiceJobOpened({
      serviceJobId: "job-1",
      actorUserId: "user-2",
      recipients: [{ email: "felelos@example.invalid" }],
    });

    assert.match(
      kuldott[0]?.text ?? "",
      /^Hibajegy: https:\/\/os\.acropora\.hu\/szerviz\/hibajegyek\/job-1$/m,
    );
  });

  /**
   * A KIHAGYAS NEM NEMA (acrobot kikotese): az inaktiv nyito naplo-sort KAP,
   * mert az a JEGYROL szolo teny -- szemben a zart kapuval, ami a kornyezetrol.
   */
  it("inaktiv nyitonal nem kuld, de a jegy naplojaba bekerul az OK", async () => {
    const { service, kuldott, naplo } = szolgaltatas({
      mode: "live",
      context: { ...JEGY, opener: { ...NYITO, isActive: false } },
    });

    assert.deepEqual(
      await service.deliverWorksheetSigned({
        serviceJobId: "job-1",
        actorUserId: null,
      }),
      { kind: "skipped", reason: "opener-inactive" },
    );
    assert.deepEqual(kuldott, []);
    assert.match(naplo[0]?.note ?? "", /opener-inactive/);
  });

  it("nem letezo jegynel sajat okkal all meg", async () => {
    const { service, kuldott } = szolgaltatas({ mode: "live", context: null });
    assert.deepEqual(
      await service.deliverWorksheetSigned({
        serviceJobId: "nincs",
        actorUserId: null,
      }),
      { kind: "skipped", reason: "no-ticket" },
    );
    assert.deepEqual(kuldott, []);
  });

  /**
   * ISMERETLEN VALTOZONAL NEM MEGY KI LEVEL. Se ures stringgel, se nyers
   * `{{ize}}`-vel -- es a kimenet MEGNEVEZI az elgepelt nevet.
   */
  it("elgepelt sablon-valtozonal NEM kuld, es megnevezi a nevet", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      template: { subject: "{{jegyszam}}", body: "Kedves {{cimzet}}!" },
    });

    const eredmeny = await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: null,
    });

    assert.deepEqual(eredmeny, { kind: "failed", unknown: ["cimzet"] });
    assert.deepEqual(kuldott, [], "elgepelt sablonbol nem mehet ki level");
  });

  /**
   * A FEJLEC-ORZO A VALODI UTON: a jegy CIME kulso adat, es a `{{jegy_targya}}`
   * valtozon at a TARGYBA kerul. Az elso valtozatomban az orzo egy HALOTT agon
   * allt (az osszeallito targyan, amit a szolgaltatas nem is hasznalt) -- ez az
   * allitas azt meri, hogy most a VALODI kimeneten all.
   */
  it("sortores a jegy cimeben nem tud fejlecet nyitni a kimeno levelben", async () => {
    const CR = String.fromCharCode(13);
    const LF = String.fromCharCode(10);
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      context: { ...JEGY, title: `Szivattyú zúg${CR}${LF}Bcc: x@y.hu` },
    });

    await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: null,
    });

    const targy = kuldott[0]?.subject ?? "";
    assert.ok(!targy.includes(CR));
    assert.ok(!targy.includes(LF));
    assert.match(targy, /HJ-2026-001/);
  });

  /**
   * A SZABAD SZOVEG ATMEGY A LEVELBE, SZO SZERINT -- ez szolgalja ki a kesobbi,
   * ember altal inditott kuldeseket, ujrairas nelkul.
   */
  it("a szabad szoveg szo szerint bekerul a torzsbe", async () => {
    const { service, kuldott } = szolgaltatas({ mode: "live" });
    await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: null,
      freeText: "Holnap reggel kimegyünk.",
    });
    assert.ok(kuldott[0]?.text.includes("Holnap reggel kimegyünk."));
  });

  /**
   * A SZETVALASZTAS BIZONYITEKA: EGY KORNYEZET, KET UT, KET KULONBOZO EREDMENY.
   *
   * Ez a ket allitas NEM azt meri, hogy a kapcsolok letezenek -- azt egy kozos
   * rontas is "igazolna", ami mind a harmat elnemitja. Azt meri, hogy AZ EGYIK
   * kulcs elzarasa a MASIK utat NEM erinti.
   *
   * acrobot kikotese, 2026-09-22, szo szerint: "Egy kozos rontas, ami
   * mindharmat elnemitja, SEMMIT nem bizonyit a szetvalasztasrol."
   *
   * A FO KAPU MINDKET ESETBEN NYITVA (`live`), kulonben `mail-off` jonne, es
   * akkor a ket kulcsrol semmit nem tudnank meg.
   */
  it("CSAK a munkalap-út kulcsa zárva: az a levél kimarad, az ügyfél-bejelentés KIMEGY", async () => {
    const { service, kuldott, naplo } = szolgaltatas({
      mode: "live",
      worksheetSigned: "off",
      jobOpened: "live",
    });

    const zart = await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });
    const nyitott = await service.deliverServiceJobOpened({
      serviceJobId: "job-1",
      actorUserId: "user-2",
      recipients: [{ email: "felelos@example.invalid" }],
    });

    assert.deepEqual(zart, { kind: "skipped", reason: "path-off" });
    assert.equal(nyitott.kind, "sent");
    assert.equal(
      kuldott.length,
      1,
      "pontosan a MASIK ut levele mehetett ki, nem tobb es nem kevesebb",
    );
    /*
      A NAPLO NEM URES, ES EZ A HELYES -- de PONTOSAN EGY sor all benne, es az a
      KIMENO utrol szol. A zart UT nem irt semmit: az a KORNYEZET allapota.

      Elso alakomban ures naplot vartam, es az allitas elbukott. A fixtura
      helyes volt, az ELVARASOM nem: ugyanabban a korben a masik ut SIKERESEN
      kikuldott egy levelet, es a sikeres kuldes naploz.
    */
    assert.equal(naplo.length, 1, "csak a KIMENO ut irhatott naplot");
    assert.match(
      naplo[0]?.note ?? "",
      /kiment/,
      "a naplo-sor a sikeres kuldesrol szol, nem a zart utrol",
    );
  });

  it("CSAK az ügyfél-bejelentés kulcsa zárva: az marad ki, a munkalap-levél KIMEGY", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      worksheetSigned: "live",
      jobOpened: "off",
    });

    const nyitott = await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });
    const zart = await service.deliverServiceJobOpened({
      serviceJobId: "job-1",
      actorUserId: "user-2",
      recipients: [{ email: "felelos@example.invalid" }],
    });

    assert.deepEqual(zart, { kind: "skipped", reason: "path-off" });
    assert.equal(nyitott.kind, "sent");
    assert.equal(kuldott.length, 1);
  });

  /**
   * A FO KAPU FOLOTTE ALL MIND A KETTONEK, ES AZ OK `mail-off`, NEM `path-off`.
   *
   * A sorrend nem izles: ha az UT kulcsat kerdeznenk eloszor, egy teljesen
   * kikapcsolt kornyezet `path-off`-ot adna, es az uzemeltetot EGY kulcshoz
   * kuldenenk, holott az egesz levelezes all.
   */
  it("a FŐ kapu zárva MINDKÉT utat elzárja, és az ok mail-off marad", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "off",
      worksheetSigned: "live",
      jobOpened: "live",
    });

    assert.deepEqual(
      await service.deliverWorksheetSigned({
        serviceJobId: "job-1",
        actorUserId: null,
      }),
      { kind: "skipped", reason: "mail-off" },
    );
    assert.deepEqual(
      await service.deliverServiceJobOpened({
        serviceJobId: "job-1",
        actorUserId: null,
        recipients: [{ email: "felelos@example.invalid" }],
      }),
      { kind: "skipped", reason: "mail-off" },
    );
    assert.deepEqual(kuldott, []);
  });

  /**
   * A HIANYZO KULDO SAJAT OKOT KAP, ES EZ EGY MAI, KONKRET ESETROL SZOL.
   *
   * 2026-09-22-ig ez `mail-off`-ot adott, vagyis UGYANAZT, mint a zart fo
   * kapcsolo. Ma este kapcsoljuk be eloszor a levelezest, es a Gmail-kuldo
   * beallitasa meg soha nem futott eles modban: ha hianyzik, a naplo a
   * KAPCSOLOHOZ kuldene az uzemeltetot, ami helyesen all.
   *
   *     mail-off    a kornyezeti valtozot nezd
   *     no-sender   a Gmail-hitelesitest nezd
   *
   * ES A KET KAPCSOLO ITT SZANDEKOSAN NYITVA VAN: enelkul a kapu allna meg
   * elobb, es az allitas a kapurol szolna, nem a kuldorol.
   */
  /**
   * A HIANYZO ATIRANYITAS MEGALLITJA A KULDEST -- MIND A HAROM UTON.
   *
   * acrobot dontese (2026-09-22, msg 22022), Balazs keresebol: "nyissuk mind a
   * harmat de nem menjen ki veletlenul se level senkinek". Az elso alakomban a
   * vedelem KET ember-lepes helyes SORRENDJEN allt: ha a negy kapcsolot
   * beallitja es az otodiket elfelejti, epp az tortenik, amit kizart.
   *
   * KET ALLITAS, UTANKENT, es ez nem ismetles: a ket ut KET KULON hivohelyen
   * kerdezi a kaput. Egy kozos allitas csak az egyiket merne -- es epp azt a
   * hibas megvalositast engedne at, amit acrobot elore megnevezett ("ha az
   * atiranyitas csak az EGYIK uton hat").
   */
  it("nyitott kapcsolók mellett a HIÁNYZÓ átirányítás megállítja a munkalap-levelet", async () => {
    const { service, kuldott, naplo } = szolgaltatas({
      mode: "live",
      worksheetSigned: "live",
      redirect: "",
    });

    assert.deepEqual(
      await service.deliverWorksheetSigned({
        serviceJobId: "job-1",
        actorUserId: "user-2",
      }),
      { kind: "skipped", reason: "no-redirect" },
    );
    assert.deepEqual(kuldott, [], "atiranyitas nelkul nem mehet ki level");
    assert.deepEqual(
      naplo,
      [],
      "a hianyzo atiranyitas a KORNYEZET allapota: nem a jegy naplojaba valo",
    );
  });

  it("nyitott kapcsolók mellett a HIÁNYZÓ átirányítás megállítja az ügyfél-bejelentést is", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      jobOpened: "live",
      redirect: "",
    });

    assert.deepEqual(
      await service.deliverServiceJobOpened({
        serviceJobId: "job-1",
        actorUserId: null,
        recipients: [{ email: "felelos@example.invalid" }],
      }),
      { kind: "skipped", reason: "no-redirect" },
    );
    assert.deepEqual(kuldott, []);
  });

  it("hiányzó küldőnél az ok no-sender, nem mail-off", async () => {
    const { service, kuldott, naplo } = szolgaltatas({
      mode: "live",
      worksheetSigned: "live",
      sender: null,
    });

    assert.deepEqual(
      await service.deliverWorksheetSigned({
        serviceJobId: "job-1",
        actorUserId: "user-2",
      }),
      { kind: "skipped", reason: "no-sender" },
    );
    assert.deepEqual(kuldott, [], "kuldo nelkul nem mehet ki level");
    assert.deepEqual(
      naplo,
      [],
      "a hianyzo kuldo a KORNYEZET allapota: nem a jegy naplojaba valo",
    );
  });

  /**
   * ES A MASIK UTON UGYANIGY -- mert a ket ut KET KULON `!this.sender` agat
   * visel, es egy kozos allitas csak az egyiket merne.
   */
  it("az ügyfél-bejelentés útján is no-sender az ok", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      jobOpened: "live",
      sender: null,
    });

    assert.deepEqual(
      await service.deliverServiceJobOpened({
        serviceJobId: "job-1",
        actorUserId: null,
        recipients: [{ email: "felelos@example.invalid" }],
      }),
      { kind: "skipped", reason: "no-sender" },
    );
    assert.deepEqual(kuldott, []);
  });
});

describe("a levél szava a jegy fajtája szerint", () => {
  const KARBANTARTAS: TicketMailContext = {
    ...JEGY,
    jobNumber: "KT-2026-001",
    kind: "MAINTENANCE",
  };

  it("karbantartási lapnál az aláírási levél karbantartási lapot mond, hibajegyet nem", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      context: KARBANTARTAS,
    });

    assert.deepEqual(
      await service.deliverWorksheetSigned({
        serviceJobId: "job-1",
        actorUserId: "user-2",
      }),
      { kind: "sent" },
    );
    const level = kuldott[0]!;
    assert.match(level.text ?? "", /KT-2026-001 számú karbantartási laphoz/);
    assert.match(level.text ?? "", /Karbantartási lap: /);
    assert.doesNotMatch(level.text ?? "", /hibajegy/i);
  });

  it("karbantartási lapnál az új jegy levele is karbantartási lapot mond", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      context: KARBANTARTAS,
    });

    await service.deliverServiceJobOpened({
      serviceJobId: "job-1",
      actorUserId: "user-2",
      recipients: [{ email: "felelos@example.invalid" }],
    });
    assert.equal(kuldott.length, 1);
    assert.doesNotMatch(kuldott[0]?.text ?? "", /hibajegy/i);
  });

  /*
    AZ ELŐZMÉNY-SOR IS A LAP FAJTÁJÁT MONDJA (hibajegy-maradek lista, F-jelű, acrobot 56144): a karbantartási lap munkalapjának aláírásakor a sor "...a karbantartási lap nyitójának" volt "hibajegy"
    helyett. MI PIROSÍT: ha a KT-lap sora újra "hibajegy"; ha a hibajegyé megváltozik.
  */
  it("az előzmény-sor a lap fajtáját nevezi meg: karbantartási lap, hibajegy", async () => {
    const kt = szolgaltatas({ mode: "live", context: KARBANTARTAS });
    await kt.service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });
    assert.match(
      kt.naplo.at(-1)?.note ?? "",
      /Értesítő levél kiküldve a karbantartási lap nyitójának\./,
    );
    const hj = szolgaltatas({
      mode: "live",
      context: { ...JEGY, kind: "REPAIR" },
    });
    await hj.service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });
    assert.match(
      hj.naplo.at(-1)?.note ?? "",
      /Értesítő levél kiküldve a hibajegy nyitójának\./,
    );
  });

  it("a hibajegy (REPAIR) levelének szava nem változik", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      context: { ...JEGY, kind: "REPAIR" },
    });

    await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });
    assert.match(kuldott[0]?.text ?? "", /számú hibajegyhez tartozó/);
    assert.match(kuldott[0]?.text ?? "", /Hibajegy: /);
  });
});

/**
 * A NEGYEDIK UT SAJAT SEGEDJE. A `szolgaltatas()` a masik harom utat MERI, es
 * a `TicketMailRepository`-t alakitja; ez az ut nem er hozza a repository
 * `context()`/`template()` parjahoz, csak a `recordNotification`-hoz (opcionalis,
 * a `serviceJobId`-tol fuggoen), tehat kulon, egyszerubb szereloallvanyt kap.
 */
function alairasSzolgaltatas(be: {
  /** 2026-09-26 ota: a HTML-ag allitasaihoz. Hianyaban `null`, mint eddig. */
  template?: { subject: string; body: string; bodyHtml?: string | null } | null;
  mode?: string;
  sendForSignature?: string;
  redirect?: string;
  sender?: MailSender | null;
  partnerUrl?: string;
}) {
  const kuldott: OutgoingMail[] = [];
  const naplo: { note: string }[] = [];
  const repository: Pick<
    TicketMailRepository,
    "context" | "template" | "recordNotification" | "saveTemplate"
  > = {
    context: async () => null,
    template: async () =>
      be.template ? { bodyHtml: null, ...be.template } : null,
    recordNotification: async (input) => {
      naplo.push({ note: input.note });
    },
    saveTemplate: async () => undefined,
  };
  const sender: MailSender | null =
    be.sender === undefined
      ? {
          send: async (mail) => {
            kuldott.push(mail);
          },
        }
      : be.sender;

  return {
    service: new TicketMailService(repository as TicketMailRepository, sender, {
      TICKET_MAIL_MODE: be.mode,
      TICKET_MAIL_WORKSHEET_SEND_FOR_SIGNATURE: be.sendForSignature ?? "live",
      TICKET_MAIL_REDIRECT_TO: be.redirect ?? "off",
      PARTNER_URL: be.partnerUrl,
    } as NodeJS.ProcessEnv),
    kuldott,
    naplo,
  };
}

const ALAIRAS_BEMENET = {
  worksheetId: "worksheet-1",
  serviceJobId: "job-1" as string | null,
  worksheetNumber: null as string | null,
  jobNumber: "HJ-2026-042" as string | null,
  partnerName: "Fővárosi Állat- És Növénykert",
  signerName: "Kiss Márta",
  signerEmail: "kiss.marta@partner.invalid",
  senderName: "Szerviz Szabolcs",
  actorUserId: "user-2" as string | null,
};

describe("a munkalap kikuldese alairasra", () => {
  it("BEALLITATLAN kornyezetben NEM kuld", async () => {
    const { service, kuldott } = alairasSzolgaltatas({ mode: undefined });

    assert.deepEqual(
      await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET),
      { kind: "skipped", reason: "mail-off" },
    );
    assert.deepEqual(kuldott, []);
  });

  it("zart UT-kapcsolonal path-off az ok, a fo kapu nyitva marad", async () => {
    const { service, kuldott } = alairasSzolgaltatas({
      mode: "live",
      sendForSignature: "off",
    });

    assert.deepEqual(
      await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET),
      { kind: "skipped", reason: "path-off" },
    );
    assert.deepEqual(kuldott, []);
  });

  /**
   * ACROBOT KIKOTESE (22170, 1. pont): a hianyzo PARTNER_URL NE tartsa fel a
   * levelet. Ugyanaz a par, mint a `jegy_linkje`-nel: az elso allitas azt
   * bizonyitja, hogy a kuldes vegigmegy URES linkkel, a masodik (lentebb),
   * hogy BEALLITOTT PARTNER_URL mellett a link tenyleg megjelenik.
   */
  it("hianyzo PARTNER_URL mellett a level KIMEGY, a link helye URES", async () => {
    const { service, kuldott } = alairasSzolgaltatas({ mode: "live" });

    assert.deepEqual(
      await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET),
      { kind: "sent" },
    );
    assert.equal(kuldott.length, 1);
    assert.deepEqual(kuldott[0]?.to, ["kiss.marta@partner.invalid"]);
    assert.doesNotMatch(kuldott[0]?.text ?? "", /\{\{/);
    assert.match(kuldott[0]?.text ?? "", /^Munkalap: $/m);
  });

  it("beallitott PARTNER_URL mellett a link a levelben all", async () => {
    const { service, kuldott } = alairasSzolgaltatas({
      mode: "live",
      partnerUrl: "https://ticket.acropora.hu",
    });

    await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET);

    assert.match(
      kuldott[0]?.text ?? "",
      /^Munkalap: https:\/\/ticket\.acropora\.hu\/munkalapok\/worksheet-1$/m,
    );
  });

  /**
   * A MUNKALAP SZAMA A KAPCSOLT HIBAJEGY SZAMAT ELONYBEN RESZESITI -- ES EZT
   * CSAK AKKOR LEHET MERNI, HA MINDKET ERTEK VALODI.
   *
   * ELSO ALAKOM `ALAIRAS_BEMENET`-et hasznalta, aminek `worksheetNumber` mezoje
   * `null` -- egy `A ?? B` prioritas-rontas (a ket forras felcserelese) ekkor
   * UGYANAZT az eredmenyt adja barmelyik sorrendben, tehat semmit nem
   * bizonyitott volna. Kalibracio kozben derult ki: a rontas nem pirositott
   * semmit. Ez a fixtura MINDKET erteket kitolti, tehat a ket sorrend MAS
   * eredmenyt ad.
   */
  it("a munkalap szama a KAPCSOLT HIBAJEGY szama, ha mindketto letezik", async () => {
    const { service, kuldott } = alairasSzolgaltatas({ mode: "live" });

    await service.deliverWorksheetSendForSignature({
      ...ALAIRAS_BEMENET,
      jobNumber: "HJ-2026-042",
      worksheetNumber: "MU-2026-007",
    });

    assert.match(kuldott[0]?.subject ?? "", /HJ-2026-042/);
    assert.doesNotMatch(kuldott[0]?.subject ?? "", /MU-2026-007/);
  });

  it("hibajegy nelkul a munkalap SAJAT szama all, es a level akkor is kimegy", async () => {
    const { service, kuldott } = alairasSzolgaltatas({ mode: "live" });

    await service.deliverWorksheetSendForSignature({
      ...ALAIRAS_BEMENET,
      serviceJobId: null,
      jobNumber: null,
      worksheetNumber: "MU-2026-007",
    });

    assert.equal(kuldott.length, 1);
    assert.match(kuldott[0]?.subject ?? "", /MU-2026-007/);
  });

  /**
   * A `serviceJobId: null` ESETEN NINCS NAPLOZAS -- NINCS HOVA IRNI A SORT --,
   * ES EZ NEM HIBA. A masik allitas (lentebb) a forditottjat meri: HA VAN
   * kapcsolt hibajegy, a naplo-sor MEGY.
   */
  it("hibajegy nelkuli munkalapnal nincs naplo-sor, de a level kimegy", async () => {
    const { service, kuldott, naplo } = alairasSzolgaltatas({ mode: "live" });

    const eredmeny = await service.deliverWorksheetSendForSignature({
      ...ALAIRAS_BEMENET,
      serviceJobId: null,
    });

    assert.deepEqual(eredmeny, { kind: "sent" });
    assert.equal(kuldott.length, 1);
    assert.deepEqual(naplo, []);
  });

  it("kapcsolt hibajegynel a naplo-sor megy, es nem szivarogtat cimet", async () => {
    const { service, naplo } = alairasSzolgaltatas({ mode: "live" });

    await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET);

    assert.equal(naplo.length, 1);
    assert.ok(!naplo[0]?.note.includes("@"));
  });

  it("hianyzo kuldonel az ok no-sender", async () => {
    const { service, kuldott } = alairasSzolgaltatas({
      mode: "live",
      sender: null,
    });

    assert.deepEqual(
      await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET),
      { kind: "skipped", reason: "no-sender" },
    );
    assert.deepEqual(kuldott, []);
  });
});

/**
 * AZ ANYAGIGENY KET LEVELEZESI UTJA.
 *
 * SAJAT, ONALLO FIXTURA a fenti `alairasSzolgaltatas()` helyett: az a fenti
 * ut `context`/`recordNotification` mockjait viszi, amiket ez a ket ut
 * EGYIKE sem hasznal (lasd `TicketMailService.deliverMaterialRequestMail`
 * fejlecet). Egy kozos helyettes csak zajt vinne be.
 */
function anyagigenySzolgaltatas(be: {
  template?: { subject: string; body: string; bodyHtml?: string | null } | null;
  mode?: string;
  created?: string;
  received?: string;
  /** `TICKET_MAIL_MATERIAL_REQUEST_ASSIGNED`: "live" unless given; `undefined` explicitly = unset (the default, closed). */
  assigned?: string | null;
  redirect?: string;
  sender?: MailSender | null;
}) {
  const kuldott: OutgoingMail[] = [];
  const repository: Pick<TicketMailRepository, "template"> = {
    template: async () =>
      be.template ? { bodyHtml: null, ...be.template } : null,
  };
  const sender: MailSender | null =
    be.sender === undefined
      ? {
          send: async (mail) => {
            kuldott.push(mail);
          },
        }
      : be.sender;
  return {
    service: new TicketMailService(repository as TicketMailRepository, sender, {
      TICKET_MAIL_MODE: be.mode ?? "live",
      TICKET_MAIL_MATERIAL_REQUEST_CREATED: be.created ?? "live",
      TICKET_MAIL_MATERIAL_REQUEST_RECEIVED: be.received ?? "live",
      TICKET_MAIL_MATERIAL_REQUEST_CLAIMED: "live",
      ...(be.assigned === null
        ? {}
        : { TICKET_MAIL_MATERIAL_REQUEST_ASSIGNED: be.assigned ?? "live" }),
      TICKET_MAIL_MATERIAL_REQUEST_ORDERED: "live",
      TICKET_MAIL_MATERIAL_REQUEST_CANCELLED: "live",
      TICKET_MAIL_REDIRECT_TO: be.redirect ?? "off",
    } as NodeJS.ProcessEnv),
    kuldott,
  };
}

const EGY_TETEL = "- 40mm könyök: 2 db";

describe("az anyagigény levele -- létrehozáskor", () => {
  it("zárt kapunál nem küld", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({ mode: "off" });
    const eredmeny = await service.deliverMaterialRequestCreated({
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "",
      requesterName: "Szerelő Sándor",
      itemsText: EGY_TETEL,
      recipients: [{ email: "beszerzo@example.invalid" }],
    });
    assert.deepEqual(eredmeny, { kind: "skipped", reason: "mail-off" });
    assert.deepEqual(kuldott, []);
  });

  it('üres címzettlistánál "no-recipient" -- ez a jegy tulajdonsága, nem a környezeté', async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({});
    const eredmeny = await service.deliverMaterialRequestCreated({
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "",
      requesterName: "Szerelő Sándor",
      itemsText: EGY_TETEL,
      recipients: [],
    });
    assert.deepEqual(eredmeny, { kind: "skipped", reason: "no-recipient" });
    assert.deepEqual(kuldott, []);
  });

  it("nyitott kapunál kimegy, az alapértelmezett sablonnal", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({});
    const eredmeny = await service.deliverMaterialRequestCreated({
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "https://os.acropora.hu/szerviz/munkalapok/w-1",
      requesterName: "Szerelő Sándor",
      itemsText: EGY_TETEL,
      recipients: [{ email: "beszerzo@example.invalid" }],
    });
    assert.deepEqual(eredmeny, { kind: "sent" });
    assert.equal(kuldott.length, 1);
    assert.deepEqual(kuldott[0]?.to, ["beszerzo@example.invalid"]);
    assert.equal(kuldott[0]?.subject, "Új anyagigény: BIO-2026-001");
    assert.match(kuldott[0]?.text ?? "", /Szerelő Sándor/);
    assert.match(kuldott[0]?.text ?? "", /40mm könyök: 2 db/);
    assert.match(
      kuldott[0]?.text ?? "",
      /https:\/\/os\.acropora\.hu\/szerviz\/munkalapok\/w-1/,
    );
  });

  it("piszkozat munkalapnál (nincs szám) a sablon nem hasal el", async () => {
    /*
      A `munkalap_szama` URESEN IS ERVENYES ERTEK a `renderMailTemplate`
      szamara (lasd a valtozo fejlecet a kozos csomagban) -- csak a HIANYZO
      kulcs szamit "ismeretlennek". Ez az allitas azt zarja ki, hogy valaki
      veletlenul kikapcsolja ezt az utat null szammal.
    */
    const { service, kuldott } = anyagigenySzolgaltatas({});
    const eredmeny = await service.deliverMaterialRequestCreated({
      materialRequestId: "mr-1",
      worksheetNumber: null,
      worksheetLink: "",
      requesterName: "Szerelő Sándor",
      itemsText: EGY_TETEL,
      recipients: [{ email: "beszerzo@example.invalid" }],
    });
    assert.deepEqual(eredmeny, { kind: "sent" });
    assert.equal(kuldott.length, 1);
  });

  it("a tárolt admin-sablon felülírja az alapértelmezettet", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({
      template: { subject: "Anyag kell: {{kero}}", body: "{{tetelek}}" },
    });
    await service.deliverMaterialRequestCreated({
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "",
      requesterName: "Szerelő Sándor",
      itemsText: EGY_TETEL,
      recipients: [{ email: "beszerzo@example.invalid" }],
    });
    assert.equal(kuldott[0]?.subject, "Anyag kell: Szerelő Sándor");
    assert.equal(kuldott[0]?.text, EGY_TETEL);
  });

  it("a másik útvonal saját kapcsolóján áll -- a kettő függetlenül zárható", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({ created: "off" });
    const eredmeny = await service.deliverMaterialRequestCreated({
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "",
      requesterName: "Szerelő Sándor",
      itemsText: EGY_TETEL,
      recipients: [{ email: "beszerzo@example.invalid" }],
    });
    assert.deepEqual(eredmeny, { kind: "skipped", reason: "path-off" });
    assert.deepEqual(kuldott, []);
  });
});

describe("az anyagigény levele -- beérkezéskor", () => {
  it("nyitott kapunál kimegy, a kérő és a felelősök egyszerre kapják", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({});
    const eredmeny = await service.deliverMaterialRequestReceived({
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "https://os.acropora.hu/szerviz/munkalapok/w-1",
      itemsText: EGY_TETEL,
      receiverName: "Beszerző Béla",
      recipients: [
        { email: "kero@example.invalid" },
        { email: "felelos@example.invalid" },
      ],
    });
    assert.deepEqual(eredmeny, { kind: "sent" });
    assert.equal(kuldott.length, 1);
    assert.deepEqual(kuldott[0]?.to, [
      "kero@example.invalid",
      "felelos@example.invalid",
    ]);
    assert.equal(kuldott[0]?.subject, "Megérkezett az anyag: BIO-2026-001");
  });

  /**
   * A KET UT FUGGETLENUL ZARHATO -- ugyanaz az allitas, mint a
   * letrehozasnal, csak a MASIK kapcsolora. Ha egy kozos kapcsolot
   * hasznalnank, ez az allitas nem tudna megkulonboztetni a ket esetet.
   */
  it("a saját kapcsolóján zárva, a másik (created) nyitva marad hatástalan", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({ received: "off" });
    const eredmeny = await service.deliverMaterialRequestReceived({
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "",
      itemsText: EGY_TETEL,
      receiverName: "Beszerző Béla",
      recipients: [{ email: "kero@example.invalid" }],
    });
    assert.deepEqual(eredmeny, { kind: "skipped", reason: "path-off" });
    assert.deepEqual(kuldott, []);
  });
});

/**
 * A FORMAZOTT (HTML) SABLON A NEGY HIBAJEGY-UTON (Balazs kerese, 2026-09-26).
 *
 * MIND A NEGY UTAT KULON MERI, nem egyet: a `renderMailBody` egy fuggveny, de
 * a HIVASA negy helyen all, es az a hely, amelyik kimarad, csendben szoveges
 * levelet kuldene -- semmi nem hibazna tole.
 */
describe("formazott sablon a hibajegy-leveleknel", () => {
  it("szoveges sablonnal a levelnek NINCS html kulcsa (nem undefined, hanem hianyzik)", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      template: { subject: "{{jegyszam}}", body: "Kedves {{cimzett}}!" },
    });
    await service.deliverServiceJobOpened({
      serviceJobId: "job-1",
      actorUserId: "user-2",
      recipients: [{ email: "felelos@example.invalid" }],
    });
    assert.equal(kuldott.length, 1);
    assert.equal("html" in (kuldott[0] ?? {}), false);
  });

  it("WORKSHEET_SIGNED: a HTML a kodbol jovo keretben all, a szoveg a regi alakban", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      webUrl: "https://os.acropora.hu",
      template: {
        subject: "{{jegyszam}}",
        body: "generalt",
        bodyHtml:
          '<p><strong>Aláírták</strong> a <span data-variable="jegyszam">{{jegyszam}}</span> lapját. <a href="{{jegy_linkje}}">Megnyitás</a></p>',
      },
    });
    await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });
    const level = kuldott[0];
    assert.ok(level?.html, "a levelnek HTML resze kell legyen");
    assert.equal(
      level.html,
      '<p>Kedves Nyitó Nóra!</p><p><strong>Aláírták</strong> a <span data-variable="jegyszam">HJ-2026-001</span> lapját. <a href="https://os.acropora.hu/szerviz/hibajegyek/job-1">Megnyitás</a></p><p>Hibajegy száma: HJ-2026-001<br>Tárgya: Szivattyú zúg</p><p>A bejelentés szövege:<br>Reggel óta hangos.</p><p>Üdvözlettel:<br>Acropora Kft.</p>',
    );
    assert.equal(
      level.text,
      [
        "Kedves Nyitó Nóra!",
        "",
        "Aláírták a HJ-2026-001 lapját. Megnyitás (https://os.acropora.hu/szerviz/hibajegyek/job-1)",
        "",
        "Hibajegy száma: HJ-2026-001",
        "Tárgya: Szivattyú zúg",
        "",
        "A bejelentés szövege:",
        "Reggel óta hangos.",
        "",
        "Üdvözlettel:",
        "Acropora Kft.",
      ].join("\n"),
    );
  });

  /**
   * A JEGY CIME KULSO ADAT, ES A HTML-BE ESCAPE-ELVE KERUL. Enelkul egy
   * `<img onerror>` a cimben a felelos levelezojeben jelolesnek futna.
   */
  it("SERVICE_JOB_OPENED: a jegy cime escape-elve all a HTML-ben", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      context: { ...JEGY, title: '<img src=x onerror="alert(1)"> & zúg' },
      template: {
        subject: "{{jegyszam}}",
        body: "generalt",
        bodyHtml: "<p>Tárgy: {{jegy_targya}}</p>",
      },
    });
    await service.deliverServiceJobOpened({
      serviceJobId: "job-1",
      actorUserId: "user-2",
      recipients: [{ email: "felelos@example.invalid" }],
    });
    assert.equal(
      kuldott[0]?.html,
      "<p>Tárgy: &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; zúg</p>",
    );
    assert.equal(
      kuldott[0]?.text,
      'Tárgy: <img src=x onerror="alert(1)"> & zúg',
    );
  });

  it("WORKSHEET_SEND_FOR_SIGNATURE: a link-valtozo href-kent kap erteket", async () => {
    const { service, kuldott } = alairasSzolgaltatas({
      mode: "live",
      partnerUrl: "https://ticket.acropora.hu",
      template: {
        subject: "{{munkalap_szama}}",
        body: "generalt",
        bodyHtml: '<p><a href="{{munkalap_linkje}}">Aláírás</a></p>',
      },
    });
    await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET);
    assert.match(
      kuldott[0]?.html ?? "",
      /^<p><a href="https:\/\/ticket\.acropora\.hu\/[^"]+">Aláírás<\/a><\/p>$/,
    );
  });

  /**
   * URES LINKNEL (nincs PARTNER_URL) a `href` KIESIK, a felirat marad. Egy
   * `href=""` a levelezoben a SAJAT oldalra mutatna, ami rosszabb a semminel.
   */
  it("ures link-ertekkel a href kiesik, a felirat sima szoveg", async () => {
    const { service, kuldott } = alairasSzolgaltatas({
      mode: "live",
      template: {
        subject: "{{munkalap_szama}}",
        body: "generalt",
        bodyHtml: '<p><a href="{{munkalap_linkje}}">Aláírás</a></p>',
      },
    });
    await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET);
    assert.equal(kuldott[0]?.html, "<p><a>Aláírás</a></p>");
    assert.equal(kuldott[0]?.text, "Aláírás");
  });

  it("MATERIAL_REQUEST_CREATED: a tobbsoros tetel-lista <br>-rel all", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({
      template: {
        subject: "{{munkalap_szama}}",
        body: "generalt",
        bodyHtml: "<p>Tételek:<br>{{tetelek}}</p>",
      },
    });
    await service.deliverMaterialRequestCreated({
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "",
      requesterName: "Szerelő Sándor",
      itemsText: "- könyök: 2 db\n- cső: 1 m",
      recipients: [{ email: "beszerzo@example.invalid" }],
    });
    assert.equal(
      kuldott[0]?.html,
      "<p>Tételek:<br>- könyök: 2 db<br>- cső: 1 m</p>",
    );
    assert.equal(kuldott[0]?.text, "Tételek:\n- könyök: 2 db\n- cső: 1 m");
  });

  it("ismeretlen valtozo a HTML-ben: nem kuld, es megnevezi", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      template: {
        subject: "{{jegyszam}}",
        body: "Kedves {{cimzett}}!",
        bodyHtml: "<p>{{cimzet}}</p>",
      },
    });
    const eredmeny = await service.deliverWorksheetSigned({
      serviceJobId: "job-1",
      actorUserId: "user-2",
    });
    assert.deepEqual(eredmeny, { kind: "failed", unknown: ["cimzet"] });
    assert.deepEqual(kuldott, []);
  });
});

/**
 * EVERY VARIABLE AN EVENT DECLARES, ITS SEND PATH FILLS IN.
 *
 * 2026-09-29, production: the signature and the "material received" templates
 * used `{{kuldo_neve}}`, the save accepted it (the name existed, for another
 * event), the send path did not provide it, and the mails silently did not
 * go out. The event's list (`MailTemplateEvent.variables`) is what the editor
 * offers and the save accepts; this makes the send path keep that promise: a
 * template with ALL of them must be SENT, and nothing may stay unreplaced.
 */
describe("minden esemeny minden meghirdetett valtozojat kitolti", () => {
  const minden = (id: string) => {
    const nevek = mailTemplateEventVariables(id).map((v) => v.name);
    assert.ok(nevek.length > 0, id);
    const szoveg = nevek.map((n) => `${n}=[{{${n}}}]`).join("\n");
    return { subject: `${id} {{${nevek[0]}}}`, body: szoveg };
  };
  const kiment = (eredmeny: unknown, kuldott: OutgoingMail[]): void => {
    assert.deepEqual(eredmeny, { kind: "sent" });
    assert.equal(kuldott.length, 1);
    assert.doesNotMatch(kuldott[0]!.text, /\{\{/);
  };

  it("WORKSHEET_SIGNED", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      template: minden("WORKSHEET_SIGNED"),
    });
    kiment(
      await service.deliverWorksheetSigned({
        serviceJobId: "job-1",
        actorUserId: "user-2",
      }),
      kuldott,
    );
  });

  it("SERVICE_JOB_OPENED_BY_CUSTOMER", async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      template: minden("SERVICE_JOB_OPENED_BY_CUSTOMER"),
    });
    kiment(
      await service.deliverServiceJobOpened({
        serviceJobId: "job-1",
        actorUserId: "user-2",
        recipients: [{ email: "felelos@example.invalid" }],
      }),
      kuldott,
    );
  });

  it("WORKSHEET_SEND_FOR_SIGNATURE, a kikuldo nevevel", async () => {
    const { service, kuldott } = alairasSzolgaltatas({
      mode: "live",
      template: minden("WORKSHEET_SEND_FOR_SIGNATURE"),
    });
    kiment(
      await service.deliverWorksheetSendForSignature(ALAIRAS_BEMENET),
      kuldott,
    );
    assert.match(kuldott[0]!.text, /^kuldo_neve=\[Szerviz Szabolcs\]$/m);
  });

  it("MATERIAL_REQUEST_CREATED", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({
      template: minden("MATERIAL_REQUEST_CREATED"),
    });
    kiment(
      await service.deliverMaterialRequestCreated({
        materialRequestId: "mr-1",
        worksheetNumber: "BIO-2026-001",
        worksheetLink: "",
        requesterName: "Szerelő Sándor",
        itemsText: EGY_TETEL,
        recipients: [{ email: "beszerzo@example.invalid" }],
      }),
      kuldott,
    );
  });

  it("MATERIAL_REQUEST_RECEIVED, a beerkeztetest rogzito nevevel", async () => {
    const { service, kuldott } = anyagigenySzolgaltatas({
      template: minden("MATERIAL_REQUEST_RECEIVED"),
    });
    kiment(
      await service.deliverMaterialRequestReceived({
        materialRequestId: "mr-1",
        worksheetNumber: "BIO-2026-001",
        worksheetLink: "",
        itemsText: EGY_TETEL,
        receiverName: "Beszerző Béla",
        recipients: [{ email: "kero@example.invalid" }],
      }),
      kuldott,
    );
    assert.match(kuldott[0]!.text, /^kuldo_neve=\[Beszerző Béla\]$/m);
  });

  // V2: claim, order, withdrawal (docs/material-requests/v2-discovery.md)
  for (const [step, id] of [
    ["claimed", "MATERIAL_REQUEST_CLAIMED"],
    ["assigned", "MATERIAL_REQUEST_ASSIGNED"],
    ["ordered", "MATERIAL_REQUEST_ORDERED"],
    ["cancelled", "MATERIAL_REQUEST_CANCELLED"],
  ] as const)
    it(`${id}, a lepest megtevo nevevel`, async () => {
      const { service, kuldott } = anyagigenySzolgaltatas({
        template: minden(id),
      });
      kiment(
        await service.deliverMaterialRequestStep({
          step,
          materialRequestId: "mr-1",
          worksheetNumber: "BIO-2026-001",
          worksheetLink: "",
          itemsText: EGY_TETEL,
          actorName: "Beszerző Béla",
          recipients: [{ email: "kero@example.invalid" }],
        }),
        kuldott,
      );
      assert.match(kuldott[0]!.text, /^kuldo_neve=\[Beszerző Béla\]$/m);
    });

  it("V2: a lepes-levelek alapertelmezett sablonja is kimegy, ismeretlen valtozo nelkul", async () => {
    for (const step of [
      "claimed",
      "assigned",
      "ordered",
      "cancelled",
    ] as const) {
      const { service, kuldott } = anyagigenySzolgaltatas({});
      kiment(
        await service.deliverMaterialRequestStep({
          step,
          materialRequestId: "mr-1",
          worksheetNumber: "BIO-2026-001",
          worksheetLink: "",
          itemsText: EGY_TETEL,
          actorName: "Beszerző Béla",
          recipients: [{ email: "kero@example.invalid" }],
        }),
        kuldott,
      );
    }
  });

  // card e2534a36: the picked handler's mail has its OWN switch, closed by default (acrobot: the name and default go in the PR)
  it("a kijelölés levele saját kapcsolón megy: TICKET_MAIL_MATERIAL_REQUEST_ASSIGNED nélkül nem küld, a többi lépés-levél attól függetlenül kimegy", async () => {
    const zart = anyagigenySzolgaltatas({ assigned: null });
    const bemenet = {
      materialRequestId: "mr-1",
      worksheetNumber: "BIO-2026-001",
      worksheetLink: "",
      itemsText: EGY_TETEL,
      actorName: "Beszerző Béla",
      recipients: [{ email: "kijelolt@example.invalid" }],
    };
    assert.deepEqual(
      await zart.service.deliverMaterialRequestStep({
        step: "assigned",
        ...bemenet,
      }),
      { kind: "skipped", reason: "path-off" },
    );
    assert.deepEqual(zart.kuldott, []);
    kiment(
      await zart.service.deliverMaterialRequestStep({
        step: "claimed",
        ...bemenet,
      }),
      zart.kuldott,
    );
    // the default text names who picked, the picked colleague's work sheet and the items
    const nyitott = anyagigenySzolgaltatas({});
    kiment(
      await nyitott.service.deliverMaterialRequestStep({
        step: "assigned",
        ...bemenet,
      }),
      nyitott.kuldott,
    );
    assert.match(
      nyitott.kuldott[0]!.subject,
      /^Kijelöltek a beszerzés felelősének: BIO-2026-001$/,
    );
    assert.match(nyitott.kuldott[0]!.text, /Beszerző Béla téged jelölt ki/);
  });

  it("a lista minden esemenyt lefed, ami ebben a szolgaltatasban kuld", () => {
    // the aquarium and the billing events are sent by their own services,
    // and tested there; the webshop's are rendered for the webshop
    // (webshop-mail.render.spec.ts)
    assert.deepEqual(
      MAIL_TEMPLATE_EVENTS.filter((e) => e.group === "SERVICE")
        .map((e) => e.id)
        .filter(
          (id) =>
            ![
              "AQUARIUM_MEASUREMENT_RESULT",
              "BILLING_DOCUMENT_MANUAL",
              // d5c6befd P4: the manual text's English twin; the proforma's send path picks it (webshop-order-proforma.spec.ts)
              "BILLING_DOCUMENT_MANUAL_EN",
              "BILLING_DOCUMENT_WEBSHOP_ORDER",
              "BILLING_DOCUMENT_WEBSHOP_ORDER_EN",
              // #1582 P3: quote-mail.service.ts sends it; its spec checks the variables
              "QUOTE_SEND",
            ].includes(id),
        ),
      [
        "WORKSHEET_SIGNED",
        "SERVICE_JOB_OPENED_BY_CUSTOMER",
        "WORKSHEET_SEND_FOR_SIGNATURE",
        "MATERIAL_REQUEST_CREATED",
        "MATERIAL_REQUEST_RECEIVED",
        "MATERIAL_REQUEST_CLAIMED",
        "MATERIAL_REQUEST_ASSIGNED",
        "MATERIAL_REQUEST_ORDERED",
        "MATERIAL_REQUEST_CANCELLED",
      ],
    );
  });
});

for (const [person, expected] of [
  [null, "Nyitó Nóra"],
  ["Szilveszter Roland", "Nyitó Nóra (Szilveszter Roland)"],
] as const)
  it(`formats the reporter variable with ${person ?? "no person"}`, async () => {
    const { service, kuldott } = szolgaltatas({
      mode: "live",
      context: { ...JEGY, reporterPersonName: person },
      template: { subject: "Jegy", body: "{{bejelento}}" },
    });
    await service.deliverServiceJobOpened({
      serviceJobId: "job-1",
      actorUserId: "user-2",
      recipients: [{ email: "test@example.invalid" }],
    });
    assert.equal(kuldott.length, 1);
    assert.ok(kuldott[0]!.text.includes(expected));
  });
