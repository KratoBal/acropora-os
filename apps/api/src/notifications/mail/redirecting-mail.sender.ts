import { escapeHtml } from "@acropora/rich-text";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";

import { TICKET_MAIL_ENV } from "./gmail-mail.sender.js";
import { InlineImageMailSender } from "./inline-image.mail-sender.js";
import type { MailSender, MailSent, OutgoingMail } from "./mail.port.js";
import {
  TEST_MAIL_COLLECTOR,
  type TestMailCollector,
} from "./test-mail-capture.repository.js";
import { mailDestination } from "./ticket-mail.rules.js";

/**
 * MINDEN KIMENO LEVELET EGY PROBACIMRE TERIT, HA A KAPCSOLO ALL.
 *
 * === MIERT A KULDO BURKA, ES MIERT NEM A HAROM SZOLGALTATASBAN ===
 *
 * Ez acrobot sajat kalibracios kerdesere valasz (2026-09-22): "milyen HIBAS
 * megvalositas menne at az allitasodon? Ha az atiranyitas csak az EGYIK uton
 * hat, a masik kettonel a level kimegy -- es egy allitas, ami egy utat mer,
 * erre zold marad."
 *
 * Harom kuldesi ut van (munkalap-alairas, ugyfel-bejelentes, atadasi level), es
 * MINDHAROM ugyanazon a DI-jelzon at kapja a kuldot (`MAIL_SENDER`), amit a
 * modul EGY helyen kot. Ha a teritest ide tesszuk, egyik ut sem tudja
 * megkerulni -- nem azert, mert mindharman betartjak, hanem mert nem a hivoban
 * dol el.
 *
 * Ugyanaz az alak, mint a kozos konstansnal: nem ket helyen allo azonos
 * szabaly, hanem EGY hely, amin mindenki atmegy.
 *
 * === A VALODI CIMZETT NEM VESZIK EL, HANEM LATHATOVA VALIK ===
 *
 * acrobot elso kikotese: "a valodi cimzettet NE dobd el, hanem vidd at lathato
 * modon a levelbe -- kulonben a probalevelbol nem derul ki, hogy jo helyre ment
 * VOLNA". Ezert kerul a torzs ELEJERE, nem a vegere: egy hosszu levelnel a
 * vegen allo blokkot senki nem gorgeti le.
 *
 * === AMIT SZANDEKOSAN NEM CSINAL: NEM ELLENORZI A CIMET ===
 *
 * A fejlec-injekciot a `buildMimeMessage` fogja meg, es az ezen az uton is
 * lefut, mert a burok a VALODI kuldot hivja. Egy masodik ellenorzes itt ugyanazt
 * a szabalyt tenne ket helyre -- es a lapunk szerint akkor a valodi uton csak az
 * egyik sul el.
 */
@Injectable()
export class RedirectingMailSender implements MailSender {
  private readonly logger = new Logger(RedirectingMailSender.name);

  constructor(
    /*
      A JELZO AZ OSZTALY, A TIPUS AZ INTERFESZ -- ES A KETTO SZETVALASZTASA
      SZANDEKOS. A Nest-nek osztaly kell, hogy fel tudja oldani; a TESZTNEK
      viszont nem szabad a Gmailt felepitenie ahhoz, hogy a teritest merje.
      Ha a tipus is az osztaly lenne, minden allitas a valodi kuldot igenyelne.

      2026-09-28 OTA A BELSO KULDO A KEP-FELOLDO BUROK, NEM KOZVETLENUL A
      GMAIL: a lanc `MAIL_SENDER` -> ez -> `InlineImageMailSender` -> Gmail.
      Lasd az `inline-image.mail-sender.ts` fejlecet.
    */
    @Inject(InlineImageMailSender)
    private readonly inner: MailSender,
    @Optional()
    @Inject(TICKET_MAIL_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    /*
      THE TEST MAIL COLLECTOR (task teszt-levelgyujto-os). Optional for the DI only: without it a collecting environment THROWS, it
      never falls back to sending (see below).
    */
    @Optional()
    @Inject(TEST_MAIL_COLLECTOR)
    private readonly collector: TestMailCollector | null = null,
  ) {}

  async send(mail: OutgoingMail): Promise<MailSent | void> {
    const redirect = mailDestination(this.environment);

    /*
      A MASODIK RETEG, ES SOHA NEM SZABAD ELSULNIE.

      A `block` allapotot (hianyzo `TICKET_MAIL_REDIRECT_TO`) a KAPU fogja meg,
      mind a harom uton, MIELOTT ide erne a vezerles -- ott `no-redirect` okkal
      all meg, es a naplo is azt irja. Ha megis idaig jutna, az azt jelenti,
      hogy valaki a kapu MEGKERULESEVEL hivott kuldest.

      Ilyenkor DOBUNK, nem kuldunk: a `block` azt jelenti, hogy nem tudjuk,
      hova menne a level, es a "nem tudjuk" alapertelmezese nem lehet a valodi
      cimzett. A dobas HANGOS es nyomot hagy; egy csendes tovabbkuldes epp azt
      a kart okozna, amiert ez a kapcsolo letezik.
    */
    if (redirect.kind === "block")
      throw new Error(
        "TICKET_MAIL_REDIRECT_TO nincs beallitva: a kuldes a kapu megkerulesevel jutott a kuldoig.",
      );

    if (redirect.kind === "off") return this.inner.send(mail);

    /*
      A TEST MAIL GOES TO NOBODY (acrobot 76657). With the sink `collect` (the default) the mail is kept in the collector, the inner
      sender is never called, and the caller gets an id like after a send, so its outbox and audit go on unchanged (the audit line
      says it was collected, `redirectAuditSuffix`). Without a collector it throws: "keep it" must never turn into "send it".
    */
    if (redirect.sink === "collect") {
      if (!this.collector)
        throw new Error(
          "TICKET_MAIL_SINK=collect, de nincs teszt-gyujto: a level nem megy ki.",
        );
      const { id } = await this.collector.capture(mail);
      this.logger.warn(
        `A level a TESZT-GYUJTOBE kerult (${id}), senkinek nem ment ki.`,
      );
      return { id };
    }

    /*
      A MASOLAT ES A REJTETT MASOLAT IS A VALODI CIMZETTEK KOZE TARTOZIK. A
      `...mail` szetteritese oket IS tovabbvinne, es akkor a probalevel mellett
      a valodi `cc` es `bcc` cimre is kimenne egy peldany. Ezert mindketto
      KIFEJEZETTEN urul, es a cimuk jelolve kerul a targyba es a torzsbe.
    */
    this.logger.warn(
      `A level ATIRANYITVA megy ki: ${originalRecipients(mail).length} valodi cimzett helyett egy probacimre.`,
    );
    return this.inner.send(redirectedMail(mail, redirect.to));
  }
}

/** The real recipients of a mail, cc and bcc named as such: what a redirected mail says it was meant for. */
export function originalRecipients(mail: OutgoingMail): string[] {
  return [
    ...mail.to,
    ...(mail.cc ?? []).map((cim) => `cc: ${cim}`),
    ...(mail.bcc ?? []).map((cim) => `bcc: ${cim}`),
  ];
}

/**
 * THE MAIL AS IT GOES TO THE REDIRECT ADDRESS: the one address instead of every real recipient, the real ones named in the subject and
 * at the top of both bodies. A function, so the collector's forward (`TestMailService.forward`) sends exactly what the redirect would.
 */
export function redirectedMail(mail: OutgoingMail, to: string): OutgoingMail {
  const eredeti = originalRecipients(mail);
  return {
    ...mail,
    to: [to],
    cc: [],
    bcc: [],
    /*
        A VALODI CIMZETT A TARGY ELEJEN, NEM CSAK A TORZSBEN.

        Balazs kerese (2026-09-25 21:03 UTC, emlek 1842): a teszt szerveren "a
        targy elejen az eredeti cimzettel". A torzsbeli `redirectHeader` marad
        (masodik, torzsbeli jelzes -- egy hosszu levelnel a targy egy sor,
        konnyen atsiklik rajta), de aki csak a levellistat pergeti at, a
        targybol lassa, kinek ment volna.
      */
    subject: `[eredeti: ${eredeti.join(", ")}] ${mail.subject}`,
    text: `${redirectHeader(eredeti)}\n\n${mail.text}`,
    /*
        A HTML TORZS ELE IS KERUL, NEM CSAK A SZOVEGES ELE. A levelezo a HTML
        alternativat mutatja; ha a blokk csak a `text`-ben allna, a probalevel
        olvasoja pont azt nem latna, kinek ment volna.
      */
    ...(mail.html === undefined
      ? {}
      : {
          html: `<p>${escapeHtml(redirectHeader(eredeti)).replace(/\n/g, "<br>")}</p><hr>${mail.html}`,
        }),
  };
}

/**
 * A BLOKK, AMI MEGMONDJA, KINEK MENT VOLNA. Kulon fuggveny, mert igy ALLITHATO
 * rola valami anelkul, hogy a kuldot fel kellene epiteni.
 */
export function redirectHeader(to: readonly string[]): string {
  const sorok = to.map((cim) => `  - ${cim}`).join("\n");
  return [
    "=== ÁTIRÁNYÍTOTT PRÓBALEVÉL ===",
    "",
    `Ez a levél NEM a valódi címzettnek ment. Címzettek (${to.length}), akiknek ment volna:`,
    sorok,
    "",
    "=== AZ EREDETI LEVÉL SZÖVEGE KÖVETKEZIK ===",
  ].join("\n");
}
