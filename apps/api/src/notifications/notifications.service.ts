import { Inject, Injectable, Logger, Optional } from "@nestjs/common";

import { serviceJobOpenedPushTitle } from "./service-job-opened-title.js";
import { APNS_SENDING, type ApnsSending } from "./apns.sender.js";
import {
  DeviceTokenRepository,
  type DevicePlatformName,
  type DeviceTokenRecipient,
} from "./device-token.repository.js";
import { FCM_SENDING, type FcmSending } from "./fcm.sender.js";
import {
  type AccessSubject,
  NotificationLogRepository,
  type NotificationAttempt,
} from "./notification-log.repository.js";
import { NOTIFICATIONS_ENV, pushRedirect } from "./push-redirect.js";

/** Hany ertesites ment ki, hany eszkoz-token evult el, es hany bukott el. */
/**
 * AMIT EGY KULDO UT VALASZOL, PLATFORMTOL FUGGETLENUL.
 *
 * Az `ApnsResult` es az `FcmResult` ALAKJA MA AZONOS, es ez nem veletlen: a
 * kozos torzsnek harom dologra van szuksege (sikerult-e, el kell-e dobni a
 * tokent, es mi az oka), es a ket protokoll kulonbsegei ez alatt maradnak.
 *
 * KULON NEVET KAPOTT, hogy a torzs NE az egyik protokoll tipusan alljon: ha az
 * Apple valasza egyszer bovul, az nem szabad, hogy a Google-ag forditasat
 * torje el -- es forditva.
 */
export type PushOutcome =
  { ok: true } | { ok: false; retired: boolean; reason: string };

export interface AssignmentSummary {
  sent: number;
  retired: number;
  failed: number;
}

export interface WorksheetAssignmentNotice {
  worksheetId: string;
  /** What the sheet is about, as the technician will read it on the lock screen. */
  subject: string;
  /** The colleagues now responsible for the sheet. */
  userIds: readonly string[];
}

/**
 * A HIBAJEGY DELEGALASANAK ERTESITESE.
 *
 * Balazs kerese (2026-09-14 18:10): a jegyre delegalt szervizesek ertesitest
 * kapjanak. Ugyanaz a ut, mint a munkalapnal -- nincs masodik kuldo, nincs
 * masodik sor -- csak masik CELPONT es masik cim.
 */
/**
 * UGYFEL NYITOTT HIBAJEGYET -- A FELELOS-SZEREP BIRTOKOSAINAK.
 *
 * KULON TIPUS A HOZZARENDELES MELLETT, es nem ugyanaz ket nevvel: a
 * hozzarendelesnel valaki A CIMZETTHEZ RENDELTE a jegyet, itt viszont senki --
 * a cimzett a SZEREPE miatt kap ertesitest. A ket mondat ezert kulonbozik, es
 * a regi ("Új hibajegy került hozzád") itt HAMISAT allitana.
 */
export interface ServiceJobOpenedNotice {
  serviceJobId: string;
  /** A jegy targya -- ez all a zarolt kepernyon, a cim alatt. */
  subject: string;
  /**
   * Az ugyfel rovidítése (`FANK`), ha van. NULLAZHATO, es ez nem elovigyazat:
   * a `Customer.worksheetPartnerCode` a semaban is az.
   */
  partnerCode: string | null;
  /** Akiknel a hibajegy-felelos szerep be van jelolve. */
  userIds: readonly string[];
}

export interface ServiceJobAssignmentNotice {
  serviceJobId: string;
  /** What the ticket is about, as the technician will read it on the lock screen. */
  subject: string;
  /** The colleagues now delegated to the ticket. */
  userIds: readonly string[];
  /**
   * A lap fajtája, CSAK karbantartási lapnál adott át (a hibajegy értesítésének alakja nem változik): a push címe ettől "Új karbantartási lap került hozzád" (hibajegy-maradek lista, acrobot 56144;
   * Balázs 2026-11-18: a karbantartásnak semmi köze a hibajegyekhez).
   */
  kind?: "REPAIR" | "MAINTENANCE";
}

/**
 * SZERVIZES ANYAGIGENYT KULDOTT A MUNKALAPROL -- A "SZERVIZ ANYAGBESZERZES"
 * ERTESULESI SZEREP BIRTOKOSAINAK.
 *
 * Balazs kerese, 2026-09-22 12:15:46 UTC. Ugyanaz a csalad, mint a
 * `ServiceJobOpenedNotice`: a cimzett a SZEREPE miatt kap ertesitest, nem
 * mert hozzarendeltek.
 */
export interface NewMessageNotice {
  messageId: string;
  conversationId: string;
  userIds: readonly string[];
  title: string;
  body: string;
  /** Each recipient's unread total, for the iOS app icon (`aps.badge`). */
  badges?: Readonly<Record<string, number>>;
}

export interface MaterialRequestCreatedNotice {
  materialRequestId: string;
  worksheetId: string;
  /**
   * A CIMZETT-KENT SZOLGALO SZOVEG, A ZAROLT KEPERNYON. Az ugyfel neve, NEM a
   * munka targya: a `WorksheetDetail` (amit a hivo mar amugy is lekerdez a
   * letezes-ellenorzeshez) a targyat NEM hordozza (az a verzio-reszleten all,
   * kulon lekerdezessel) -- az ugyfelnev viszont kozvetlenul ott van, es egy
   * beszerzonek TOBB anyagigeny kozott epp az ugyfel a legjobb tajekozodasi
   * pont.
   */
  worksheetLabel: string;
  /** Akiknel a `MATERIAL_REQUEST_CREATED` ertesulesi szerep be van jelolve. */
  userIds: readonly string[];
}

/**
 * A BESZERZO MEGJELOLTE, HOGY AZ ANYAG BEERKEZETT -- A KERO ES A MUNKALAP
 * MINDEN FELELOSE (`WorksheetAssignee`) KAPJA.
 *
 * Balazs kifejezetten TAGABB cimzettkort kert erre, mint a letrehozasi
 * ertesitesre: "aki kerte az anyagot, illetve mindenki akie a munkalap kap
 * rola push es email ertesites" (12:15:46 UTC).
 */
/** Megjött egy előre utalásos webshop rendelés pénze (bb3a6bd5). */
export interface WebshopTransferReceivedNotice {
  userIds: readonly string[];
  orderId: string;
  displayId: number;
  /** Megjelenítésre kész összeg, pl. „4 800 Ft”. */
  amount: string;
}

export interface MaterialRequestReceivedNotice {
  materialRequestId: string;
  worksheetId: string;
  worksheetLabel: string;
  /** A kero PLUSZ a munkalap osszes `WorksheetAssignee`-je. */
  userIds: readonly string[];
}

/** V2: claim, order and withdrawal of a material request (one notice shape). */
export interface MaterialRequestStepNotice {
  step: "claimed" | "assigned" | "ordered" | "cancelled";
  materialRequestId: string;
  worksheetId: string;
  worksheetLabel: string;
  userIds: readonly string[];
}

/** A sourcing request's reminder to its owner (beszerzes-s4): one push, one or more signals of the request. */
export interface SourcingReminderNotice {
  ownerId: string;
  requestId: string;
  title: string;
  body: string;
  reminders: readonly {
    itemId: string;
    kind: "OVERDUE" | "STALE";
    cycle: string;
  }[];
}

const MATERIAL_REQUEST_STEP_TITLE: Record<
  MaterialRequestStepNotice["step"],
  string
> = {
  claimed: "Beszerzés átvéve",
  assigned: "Kijelöltek a beszerzés felelősének",
  ordered: "Anyag megrendelve",
  cancelled: "Anyagigény visszavonva",
};

/**
 * UJ VIZMERES ERKEZETT -- a karbantartoknak, AZ ERTESITO KIVETELEVEL.
 *
 * Balazs kerese (2026-09-24 14:41), szo szerint: "ha mondjuk a boltban
 * megmerik a vizet amit hozott a karbantartasbol, akkor kapjon push
 * uzenetet". A CIMZETT-KOR SZUKITESET (az ertesito kimarad) a hivo szamitja
 * ki, MIELOTT ide adja -- ugyanaz a felelossegi hatar, mint a tobbi
 * ertesitesnel: ez az osztaly csak KULD, a "kinek" kerdest a hivo dontotte
 * el.
 */
export interface AquariumMeasurementRecordedNotice {
  aquariumId: string;
  aquariumName: string;
  /** A karbantartok, az ertesitot rogzito felhasznalo NELKUL. */
  userIds: readonly string[];
}

/**
 * Sends the notifications the worksheet assignment triggers.
 *
 * Two rules hold this together, and both come from the system as it is today.
 *
 * There is no queue in this API - no BullMQ, no scheduler, nothing that picks
 * work up later. So the send happens inline, AFTER the assignment is stored,
 * and a failure never reaches the caller: an office colleague pressing "save"
 * must not be left waiting on Apple, and must never see the assignment fail
 * because a phone could not be reached. What is lost in that trade is a retry,
 * and that is the honest cost of having no queue.
 *
 * Missing configuration is not a failure either. A development machine has no
 * signing key; the sender says so once and stays quiet.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly deviceTokens: DeviceTokenRepository,
    @Inject(APNS_SENDING) private readonly sender: ApnsSending,
    private readonly log: NotificationLogRepository,
    @Inject(FCM_SENDING) private readonly fcm: FcmSending,
    /*
      UGYANAZ A MINTA, MINT A `TICKET_MAIL_ENV`-NEL: a token opcionalis, es
      hianyaban `process.env` all -- a tesztnek viszont nem kell a valodi
      kornyezetet allitania ahhoz, hogy az atiranyitast merje.
    */
    @Optional()
    @Inject(NOTIFICATIONS_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  /**
   * Fire and forget, on purpose: the caller has already stored the assignment
   * and its answer must not depend on this.
   */
  notifyWorksheetAssignment(notice: WorksheetAssignmentNotice): void {
    void this.deliverWorksheetAssignment(notice).catch((cause: unknown) => {
      this.logger.warn(
        `A munkalap-értesítés küldése nem sikerült (${notice.worksheetId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    });
  }

  /** Ugyanaz, hibajegyre: a hívó válasza nem függhet a telefontól. */
  notifyServiceJobAssignment(notice: ServiceJobAssignmentNotice): void {
    void this.deliverServiceJobAssignment(notice).catch((cause: unknown) => {
      this.logger.warn(
        `A hibajegy-értesítés küldése nem sikerült (${notice.serviceJobId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    });
  }

  /**
   * The same work as `notifyWorksheetAssignment`, awaited, so the tests can
   * observe the outcome.
   *
   * A method of its own rather than a block inside `setAssignees`: the send is
   * a separate step after the write - it must not be able to fail the
   * assignment - and it is worth testing without a worksheet service around
   * it. It is not a general-purpose sender: the assignment is the only moment
   * that sends, and inventing a wider one would be building for an ask that
   * was explicitly not made.
   */
  async deliverWorksheetAssignment(
    notice: WorksheetAssignmentNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: notice.userIds,
      title: "Új munkalap került hozzád",
      body: notice.subject,
      /**
       * A CELPONT TIPUSSAL EGYUTT MEGY, ES EZ MA EGY ELAGAZAS KET AGGAL.
       *
       * Balazs kerese (2026-09-03 20:20): hibajegy-keperno akkor meg nem volt a
       * telefonon, tehat oda nem lehetett vinni senkit -- de az ALAK legyen
       * olyan, hogy a masodik tipus ne kivanjon atirast. Ez a masodik tipus,
       * es az alak tartotta: a kuldes kozos, csak a `data` ter el.
       *
       * A REGI `worksheetId` MEZO IS MEGY, es ez nem masolas: az ertesitesi
       * kozpontban MA is allhat bontatlan ertesites, ami csak azt hordozza.
       * Egy koppintas rajta a frissites UTAN tortenne, es tipus nelkul sehova
       * nem vinne. A telefon ezert visszaesik ra, ha tipus nincs, es
       * 2026-09-29 ota akkor is, ha a tipust nem ismeri (lasd `push-target.ts`).
       *
       * EBBOL KOVETKEZIK A MEZO JELENTESE, ES MINDEN KULDESRE ALL: a
       * `worksheetId` azt allitja, hogy ez az ertesites ARROL a munkalaprol
       * szol, es egy regebbi telefon arra nyitja meg. Csak oda kerulhet, ahol
       * ez igaz.
       *
       * MIKOR HAGYHATO EL: ha egyszer biztosak vagyunk benne, hogy egyetlen
       * keszuleken sem all bontatlan, tipus nelkuli ertesites. Addig a ket mezo
       * egyutt megy, es a masodik nem kerul semmibe.
       */
      data: {
        targetType: "worksheet",
        targetId: notice.worksheetId,
        worksheetId: notice.worksheetId,
      },
      record: (attempts) =>
        this.log.recordWorksheetAssignment({
          worksheetId: notice.worksheetId,
          attempts,
        }),
      failureLine: (summary) =>
        `Munkalap-értesítés: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.worksheetId}).`,
    });
  }

  /**
   * UGYANEZ, HIBAJEGYRE.
   *
   * === A `worksheetId` VISSZAESES ITT NEM MEGY, ES EZ A LENYEG ===
   *
   * 2026-09-29 ota MEG FONTOSABB: a telefon ismeretlen tipusnal is erre a
   * mezore esik vissza, tehat itt egy munkalap-azonosito egy regebbi kotegen
   * tenylegesen megnyitna egy lapot.
   *
   * A munkalap-ertesites a regi mezot is viszi, hogy egy tipus nelkuli, regi
   * ertesitesbol meg lehessen nyitni a lapot. Egy JEGY ertesitesebe ugyanaz a
   * mezo HAZUGSAG lenne: a telefon munkalap-azonositokent olvasna, es egy
   * letezo lap helyett egy jegy azonositojaval nyitna meg egy kepernyot -- vagy
   * ami rosszabb, egy VELETLENUL letezo masik lapot.
   *
   * === AMIT EZ MA NEM TUD, ES KIMONDOM ===
   *
   * A telefon `PUSH_TARGET_TYPES` listaja ma CSAK a `worksheet` erteket ismeri
   * (`apps/mobile/src/lib/notifications/push-target.ts`, merve 2026-09-14).
   * Egy `serviceJob` tipusu ertesites tehat MEGJELENIK a zarolt kepernyon, de a
   * koppintas SEHOVA nem visz -- a telefon szandekosan inkabb nem navigal, mint
   * rosszul.
   *
   * EZ NEM HIANYZO RESZ EBBOL A MUNKABOL, hanem a mobil oldal kulon tetele: a
   * tipus felvetele ott csak akkor helyes, amikor a hibajegy-keperno LETEZIK.
   * Addig felvenni annyit tenne, hogy a koppintas egy ures utvonalra visz, es
   * az rosszabb a mai allapotnal.
   */
  async deliverServiceJobAssignment(
    notice: ServiceJobAssignmentNotice,
  ): Promise<AssignmentSummary> {
    const maintenance = notice.kind === "MAINTENANCE";
    return this.deliver({
      userIds: notice.userIds,
      title: maintenance
        ? "Új karbantartási lap került hozzád"
        : "Új hibajegy került hozzád",
      body: notice.subject,
      data: {
        targetType: "serviceJob",
        targetId: notice.serviceJobId,
      },
      record: (attempts) =>
        this.log.recordServiceJobAssignment({
          serviceJobId: notice.serviceJobId,
          attempts,
        }),
      failureLine: (summary) =>
        `${maintenance ? "Karbantartási lap" : "Hibajegy"}-értesítés: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.serviceJobId}).`,
    });
  }

  /**
   * UGYFEL NYITOTT JEGYET -- a felelos-szerep birtokosainak.
   *
   * UGYANAZ A TORZS, MAS CIM. A `deliver` harom szabalya (sor nelkuli kuldes,
   * elavult token nyugdijazasa, naplozas bukas eseten is) itt valtozatlan.
   *
   * A CIM KULON FUGGVENYBOL JON (`serviceJobOpenedPushTitle`), mert KET AGA
   * van, es a tiltott harmadik alak ("Új hibajegyet nyitott a ") csak ott
   * zarhato ki egyetlen helyen.
   *
   * A NAPLO UGYANAZ A BEJEGYZES, mint a hozzarendelesnel: a `record` a
   * KULDESROL szol (kinek ment, kinek nem), nem arrol, MIERT kuldtunk.
   */
  async deliverServiceJobOpened(
    notice: ServiceJobOpenedNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: notice.userIds,
      title: serviceJobOpenedPushTitle(notice.partnerCode),
      body: notice.subject,
      data: {
        targetType: "serviceJob",
        targetId: notice.serviceJobId,
      },
      record: (attempts) =>
        this.log.recordServiceJobAssignment({
          serviceJobId: notice.serviceJobId,
          attempts,
        }),
      failureLine: (summary) =>
        `Ügyfél-bejelentés értesítése: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.serviceJobId}).`,
    });
  }

  /** A nem-varo alak, ugyanugy, mint a hozzarendelesnel. */
  notifyServiceJobOpened(notice: ServiceJobOpenedNotice): void {
    void this.deliverServiceJobOpened(notice).catch((cause: unknown) => {
      this.logger.warn(
        `Az ügyfél-bejelentés értesítése nem sikerült (${notice.serviceJobId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    });
  }

  /**
   * ANYAGIGENY ERKEZETT -- a "szerviz anyagbeszerzes" ertesulesi szerep
   * birtokosainak. UGYANAZ A TORZS, MAS CIM, ugyanugy, mint a masik harom.
   *
   * `targetType: "materialRequest"` 2026-09-23-TOL MEGY, A MOBIL SZELETTEL
   * EGYUTT -- addig itt `data: {}` allt, mert a koppintheto celpont (a
   * mobil kepernyo) meg nem letezett, lasd a `push-targets.spec.ts` fejleceit.
   *
   * A `targetId` A MUNKALAP AZONOSITOJA, NEM AZ IGENYE: az anyagigenynek
   * nincs sajat reszletlapja, sem a weben, sem a telefonon -- a koppintas
   * a munkalapra visz, ahol az "Anyagigénylés" szakasz all. Lasd
   * `apps/mobile/src/app/material-requests/[id].tsx` es a
   * `PUSH_TARGET_ROUTES` fejleceit, miert nem a `worksheet` tipust hasznalja.
   */
  async deliverMaterialRequestCreated(
    notice: MaterialRequestCreatedNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: notice.userIds,
      title: "Új anyagigény",
      body: notice.worksheetLabel,
      /**
       * A `worksheetId` IS MEGY (2026-09-29), ugyanazzal az ertekkel, mint a
       * `targetId`. Ez NEM a mai telefonoknak szol (azok a tipust ismerik),
       * hanem annak, amelyik NEM ismeri: Balazs 11:33 UTC-kor egy 09-18-i
       * kotegen koppintott az "anyag beerkezett" ertesitesre, es a
       * nyitooldalra jutott. A telefon ismeretlen tipusnal most erre a mezore
       * esik vissza. Itt igaz: az anyagigeny a munkalaprol szol.
       */
      data: {
        targetType: "materialRequest",
        targetId: notice.worksheetId,
        worksheetId: notice.worksheetId,
      },
      record: (attempts) =>
        this.log.recordMaterialRequestCreated({
          materialRequestId: notice.materialRequestId,
          attempts,
        }),
      failureLine: (summary) =>
        `Anyagigény értesítése: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.materialRequestId}).`,
    });
  }

  /** A nem-varo alak. */
  notifyMaterialRequestCreated(notice: MaterialRequestCreatedNotice): void {
    void this.deliverMaterialRequestCreated(notice).catch((cause: unknown) => {
      this.logger.warn(
        `Az anyagigény értesítése nem sikerült (${notice.materialRequestId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    });
  }

  /**
   * MEGJÖTT AZ ELŐRE UTALÁS (bb3a6bd5; Balázs, 2026-10-06 16:42 UTC: „szolnia
   * kell ha megjott a penz”) -- a „Webshop befizetés-felelős” szerep
   * birtokosainak. A `data` ÜRES: a telefonon nincs webshop-rendelés képernyő,
   * és egy ismeretlen céltípus a nyitóoldalra vinne (lásd az anyagigény
   * fejlécét); a cím és a törzs a rendelésszámot és az összeget mondja meg.
   */
  async deliverWebshopTransferReceived(
    notice: WebshopTransferReceivedNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: notice.userIds,
      title: "Megjött az utalás",
      body: `Webshop rendelés #${notice.displayId} · ${notice.amount}`,
      data: {},
      record: (attempts) =>
        this.log.recordWebshopTransferReceived({
          orderId: notice.orderId,
          attempts,
        }),
      failureLine: (summary) =>
        `Előre utalás értesítése: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.orderId}).`,
    });
  }

  /** A nem-varo alak. */
  notifyWebshopTransferReceived(notice: WebshopTransferReceivedNotice): void {
    void this.deliverWebshopTransferReceived(notice).catch((cause: unknown) => {
      this.logger.warn(
        `Az előre utalás értesítése nem sikerült (${notice.orderId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    });
  }

  /**
   * AZ ANYAG BEERKEZETT -- a kero es a munkalap minden felelose. A cimzettkor
   * TAGABB, mint a letrehozasnal, de a kuldesi torzs ugyanaz.
   */
  async deliverMaterialRequestReceived(
    notice: MaterialRequestReceivedNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: notice.userIds,
      title: "Anyag beérkezett",
      body: notice.worksheetLabel,
      // Ugyanaz a celpont, mint a letrehozasnal -- lasd annak fejleceit.
      data: {
        targetType: "materialRequest",
        targetId: notice.worksheetId,
        worksheetId: notice.worksheetId,
      },
      record: (attempts) =>
        this.log.recordMaterialRequestReceived({
          materialRequestId: notice.materialRequestId,
          attempts,
        }),
      failureLine: (summary) =>
        `Anyag beérkezett értesítés: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.materialRequestId}).`,
    });
  }

  /** A nem-varo alak. */
  notifyMaterialRequestReceived(notice: MaterialRequestReceivedNotice): void {
    void this.deliverMaterialRequestReceived(notice).catch((cause: unknown) => {
      this.logger.warn(
        `Az "anyag beérkezett" értesítés nem sikerült (${notice.materialRequestId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    });
  }

  /**
   * V2: claim and order (to the requester), withdrawal (to the handler). The
   * same body and the same push target as the two above.
   */
  async deliverMaterialRequestStep(
    notice: MaterialRequestStepNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: notice.userIds,
      title: MATERIAL_REQUEST_STEP_TITLE[notice.step],
      body: notice.worksheetLabel,
      data: {
        targetType: "materialRequest",
        targetId: notice.worksheetId,
        worksheetId: notice.worksheetId,
      },
      record: (attempts) =>
        this.log.recordMaterialRequestStep(notice.step, {
          materialRequestId: notice.materialRequestId,
          attempts,
        }),
      failureLine: (summary) =>
        `Anyagigény (${notice.step}) értesítése: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.materialRequestId}).`,
    });
  }

  notifyMaterialRequestStep(notice: MaterialRequestStepNotice): void {
    void this.deliverMaterialRequestStep(notice).catch((cause: unknown) => {
      this.logger.warn(
        `Az anyagigény (${notice.step}) értesítése nem sikerült (${notice.materialRequestId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    });
  }

  /**
   * UJ VIZMERES -- a karbantartoknak. UGYANAZ A TORZS, MINT A TOBBI
   * ERTESITESNEL.
   *
   * A CIM KET RESZRE VALIK, UGYANUGY, MINT AZ ANYAGIGENYNEL
   * (`deliverMaterialRequestCreated`): a `title` altalanos ("Uj vizmeres"),
   * a `body` az akvarium neve. A zarolt kepernyon a ketto EGYUTT jelenik
   * meg, tehat ez ugyanazt adja, mint Balazs szo szerinti kerese ("Uj
   * vizmeres: <akvarium neve>") -- csak a megszokott ket mezore bontva.
   *
   * `targetType: "aquarium"` 2026-09-24-TOL MEGY, A MOBIL SZELETTEL EGYUTT --
   * addig itt `data: {}` allt, mert a koppintheto celpont (a mobil
   * akvarium-adatlap) meg nem letezett, lasd a `push-targets.spec.ts`
   * fejleceit. A mert hiba 2026-09-18-rol (`serviceJob` negy napig celzott
   * egy nem letezo kepernyot) pontosan ez volt, csak eszrevetlen -- az orzo
   * most eszrevette, mielott elment volna. Ugyanaz az atmeneti alak, mint az
   * anyagigenylesnel.
   *
   * A `targetId` AZ AKVARIUM AZONOSITOJA: a koppintas
   * `apps/mobile/src/app/aquariums/[id].tsx`-re visz, lasd a
   * `PUSH_TARGET_ROUTES` bejegyzeset.
   *
   * MIERT NEM A KONKRET MERESI ALKALOM (`AquariumMeasurementOccasion.id`),
   * HOLOTT AZ IS RENDELKEZESRE ALLNA (2026-09-25, meregetve, Balazs a
   * meresre szamitott, nem az akvariumra): a mobil `[id].tsx` a mereseket
   * `measuredAt` szerint csokkeno sorrendben mutatja, tehat a LEGUTOBBI
   * (`latestOccasion`) MINDIG az, amit epp most rogzitettek -- az akvarium-
   * adatlap megnyitasa ezert MA IS a helyes meresen landol, kulon celpont
   * es mobil-oldali "ugorj/emeld ki ezt az alkalmat" logika NELKUL. Egy
   * konkret occasion-celpont epitese uj mobil route-parametert es
   * gorgetes/kiemeles-UI-t igenyelne -- ez MAR nem "olcson bele" a mai
   * push-hiba javitasaba, kulon feladat, ha valaha kell.
   */
  async deliverAquariumMeasurementRecorded(
    notice: AquariumMeasurementRecordedNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: notice.userIds,
      title: "Új vízmérés",
      body: notice.aquariumName,
      data: {
        targetType: "aquarium",
        targetId: notice.aquariumId,
      },
      record: (attempts) =>
        this.log.recordAquariumMeasurement({
          aquariumId: notice.aquariumId,
          attempts,
        }),
      failureLine: (summary) =>
        `Vízmérés-értesítés: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.aquariumId}).`,
    });
  }

  /** A nem-varo alak. */
  notifyAquariumMeasurementRecorded(
    notice: AquariumMeasurementRecordedNotice,
  ): void {
    void this.deliverAquariumMeasurementRecorded(notice).catch(
      (cause: unknown) => {
        this.logger.warn(
          `A vízmérés-értesítés küldése nem sikerült (${notice.aquariumId}): ${
            cause instanceof Error ? cause.message : "ismeretlen hiba"
          }`,
        );
      },
    );
  }

  /**
   * A KOZOS TORZS: kinek kuldunk, mi tortenik a lejart eszkozzel, mi kerul a
   * naploba.
   *
   * KIEMELVE, NEM MASOLVA. A ket kiosztas ugyanazt a harom szabalyt hordozza (a
   * sor nelkuli kuldes, az elavult token nyugdijazasa, es hogy a naplo akkor is
   * ir, ha nem sikerult), es ezek NEM a munkalaprol vagy a jegyrol szolnak,
   * hanem a kuldesrol. Ket masolatban a harom szabaly harom helyen csuszna szet
   * -- es a kulonbseg nem hibazna, csak maskepp viselkedne.
   *
   * AMI ELTER, AZ A PARAMETEREKBEN ALL, es pontosan negy dolog: a cim, a
   * torzs, a `data` celpont, es hogy melyik naplo-bejegyzes keszul.
   */
  deliverServiceDraftsArrived(notice: {
    mailId: string;
    userIds: readonly string[];
    count: number;
  }) {
    return this.deliver({
      userIds: notice.userIds,
      title: "Új Cápasuli piszkozatok",
      body: `${notice.count} kérés vár elbírálásra a Szerviz / Piszkozatok oldalon.`,
      // a koppintás a telefon Piszkozatok listájára visz (kártya 49210cdd);
      // addig üres volt, és a nyitólapra vitt. A `targetId` a levél azonosítója.
      data: { targetType: "serviceDrafts", targetId: notice.mailId },
      record: (attempts) =>
        this.log.recordServiceDraftsArrived({
          mailId: notice.mailId,
          attempts,
        }),
      failureLine: () => "Cápasuli piszkozat értesítése sikertelen.",
    });
  }

  /**
   * A TICKET@ POSTAFIOKBA ERKEZETT, BEKAPCSOLT FELADOTOL VALO LEVELEK (kartya ec7b947b, S4a): ugyanaz a push, mint a Capasuli piszkozatoke
   * (`deliverServiceDraftsArrived`): a celpont a Piszkozatok lista, az azonosito a levele, a naplo-bejegyzes ugyanaz a fajta; csak a cim es a
   * szoveg mas, es a hiba-sor. KIKAPCSOLT vagy ISMERETLEN felado leveleire nem megy push ("csak egy feluleten jelzi", Balazs 2026-09-18).
   */
  deliverTicketMailDraftsArrived(notice: {
    mailId: string;
    userIds: readonly string[];
    count: number;
  }) {
    return this.deliver({
      userIds: notice.userIds,
      title: "Új hibabejelentés a ticket@ címről",
      body: `${notice.count} bejelentés vár elbírálásra a Szerviz / Piszkozatok oldalon.`,
      data: { targetType: "serviceDrafts", targetId: notice.mailId },
      record: (attempts) =>
        this.log.recordServiceDraftsArrived({
          mailId: notice.mailId,
          attempts,
        }),
      failureLine: () => "Ticket levél piszkozat értesítése sikertelen.",
    });
  }

  /**
   * A NYEREMENYJATEK HETI JELZESE (kartya 31445d0f, task t-20261205-jatek-heti-jelzes): egy rovid push a `GAME_WEEK_NOTICE` szerepunek. A szoveg a
   * hivo dolga (melyik het, mi hianyzik, hol allithato). NINCS koppintheto celpont (`data: {}`, mint a tobbi push, amelynek nincs telefon-kepernyoje): a
   * hely a szovegben all (Tartalom / Nyeremenyjatek), a telefonon nincs ilyen oldal, es a push-celpontok orzoje (`push-targets.spec`) egy olyan
   * `targetType`-ot, amit a telefon nem ismer, joggal elutasit.
   */
  deliverGameWeekNotice(notice: {
    questionId: string;
    kind: "PRIZE_MISSING" | "DRAW_DUE" | "REVIEW_DUE";
    userIds: readonly string[];
    title: string;
    body: string;
  }) {
    return this.deliver({
      userIds: notice.userIds,
      title: notice.title,
      body: notice.body,
      data: {},
      record: (attempts) =>
        this.log.recordGameWeekNotice({
          questionId: notice.questionId,
          kind: notice.kind,
          attempts,
        }),
      failureLine: () => "Nyereményjáték heti jelzés értesítése sikertelen.",
    });
  }

  /**
   * ÚJ ÜZENET (Üzenetek modul, kártya 51d7aba0). A push már az 1. fázisban megy
   * (acrobot döntése, 26174). A célpont a beszélgetés: egy régebbi telefon-köteg
   * a `conversation` típust nem ismeri, és ilyenkor nem navigál sehova -- nincs
   * `worksheetId`, amire visszaeshetne, és ez helyes, mert nincs is munkalap.
   */
  async deliverNewMessage(
    notice: NewMessageNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: notice.userIds,
      title: notice.title,
      body: notice.body,
      data: { targetType: "conversation", targetId: notice.conversationId },
      badgeOf: (userId) => notice.badges?.[userId],
      record: (attempts) =>
        this.log.recordNewMessage({ messageId: notice.messageId, attempts }),
      failureLine: (summary) =>
        `Üzenet értesítése: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.messageId}).`,
    });
  }

  /** A nem-váró alak: a küldés válasza nem vár a pushra. */
  notifyNewMessage(notice: NewMessageNotice): void {
    void this.deliverNewMessage(notice).catch((cause: unknown) => {
      this.logger.warn(
        `Az üzenet értesítése nem sikerült (${notice.messageId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    });
  }

  /**
   * WHO HAS WHAT ACCESS (`account-changes/`), to the owners and the admins; one push may carry several changes. `reachedUserIds`: those
   * whose every device took it, for the caller's mail to the others.
   */
  async deliverAccessNotice(notice: {
    subjects: readonly AccessSubject[];
    userIds: readonly string[];
    title: string;
    body: string;
  }): Promise<{ sent: number; reachedUserIds: string[] }> {
    let tried: readonly NotificationAttempt[] = [];
    const { sent } = await this.deliver({
      userIds: notice.userIds,
      title: notice.title,
      body: notice.body,
      // no target: the phone has no screen for the accounts, and an unknown one would open its first page
      data: {},
      record: (attempts) => {
        tried = attempts;
        return this.log.recordAccessNotice({
          subjects: notice.subjects,
          channel: "push",
          attempts,
        });
      },
      failureLine: (summary) =>
        `Hozzáférés-értesítés: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült.`,
    });
    const missed = new Set(
      tried.filter((a) => !a.delivered).map((a) => a.userId),
    );
    return {
      sent,
      reachedUserIds: [...new Set(tried.map((a) => a.userId))].filter(
        (id) => !missed.has(id),
      ),
    };
  }

  /**
   * A BESZERZES EMLEKEZTETOJE (beszerzes-s4, kartya 7fdeb4bb): a megkereses felelosenek, egy push megkeresesenkent. A
   * koppintas a megkereses adatlapjat nyitja (`app/vevoi-megkeresesek/[id].tsx`). A naplo jelzesenkent ir, mert a
   * "megkapta-e mar" kerdes jelzesre szol, nem pushra (`NotificationLogRepository.sourcingRemindersTold`).
   */
  async deliverSourcingReminder(
    notice: SourcingReminderNotice,
  ): Promise<AssignmentSummary> {
    return this.deliver({
      userIds: [notice.ownerId],
      title: notice.title,
      body: notice.body,
      data: { targetType: "sourcingRequest", targetId: notice.requestId },
      record: (attempts) =>
        this.log.recordSourcingReminders({
          reminders: notice.reminders,
          attempts,
        }),
      failureLine: (summary) =>
        `Beszerzési emlékeztető: ${summary.sent} kiment, ${summary.failed} nem sikerült, ${summary.retired} eszköz-token elévült (${notice.requestId}).`,
    });
  }

  private async deliver(input: {
    userIds: readonly string[];
    title: string;
    body: string;
    data: Record<string, string>;
    /** The app icon's number for one recipient (iOS only); none: unchanged. */
    badgeOf?: (userId: string) => number | undefined;
    record: (attempts: NotificationAttempt[]) => Promise<void>;
    failureLine: (summary: AssignmentSummary) => string;
  }): Promise<AssignmentSummary> {
    const empty: AssignmentSummary = { sent: 0, retired: 0, failed: 0 };
    if (input.userIds.length === 0) return empty;

    /**
     * A PUSH-ATIRANYITAS -- LASD `push-redirect.ts`.
     *
     * A KAPU ELOL ALL, MINDEN UTVONAL-SZAMOLAS ELOTT: ha a valtozo be van
     * allitva, a TOKEN-FELOLDAS mar csak a proba-felhasznalo(ka)t nezi, tehat
     * a tobbi cimzett eszkoze SOHA nem kerul elo -- nem egy kesobbi szures
     * dobja el a kuldest, hanem a lekerdezes maga nem is kerdez ra.
     *
     * A HIANYZO VALTOZO ITT IS "off"-OT AD, es ez a MAI viselkedes: elesben ez
     * a valtozo SOHA nincs beallitva, tehat ott ez az ag sosem fut.
     */
    const redirect = pushRedirect(this.environment.PUSH_REDIRECT_TO_USER_IDS);
    const targetUserIds =
      redirect.kind === "on" ? redirect.userIds : input.userIds;
    if (redirect.kind === "on") {
      const kimaradt = input.userIds.filter(
        (id) => !redirect.userIds.includes(id),
      );
      if (kimaradt.length > 0)
        this.logger.warn(
          `PUSH ÁTIRÁNYÍTVA: ${kimaradt.length} eredeti címzett kimaradt, csak a próba-felhasználó(k) eszközei kapják.`,
        );
    }

    /**
     * A KET KULDO UT, MEGNEVEZVE -- ES A PLATFORM ITT ALL, NEM A TAROLOBAN.
     *
     * A `recipients` kerdese nem az, hogy „kit lehet elerni", hanem hogy „kit
     * lehet elerni EZEN AZ UTON". Egy androidos token az Apple valaszaban azt
     * jelentene, hogy egy Google-tokent kuldunk az Apple-nek: az elutasitana, a
     * lenti `retired` ag pedig TOROLNE a sort -- a telefon csendben lekerulne az
     * ertesitesekrol, anelkul hogy valaha kaphatott volna egyet. Ezert kap minden
     * ut sajat platformot ES sajat kuldot.
     *
     * A NEM BEALLITOTT UT KIMARAD, nem hibazik: egy fejlesztoi gepen egyik kulcs
     * sincs meg, es ket eles telepites kozul az egyik eloszor csak az egyiket
     * kapja meg. Ha EGYIK ut sincs beallitva, a korabbi viselkedes all: nem
     * tortenik semmi.
     */
    const routes: {
      platform: DevicePlatformName;
      send: (recipient: DeviceTokenRecipient) => Promise<PushOutcome>;
    }[] = [];
    if (this.sender.configured())
      routes.push({
        platform: "IOS",
        send: (recipient) =>
          this.sender.send({
            deviceToken: recipient.token,
            // AZ APNS-TOPIC AZ APPLE-UT SAJATJA: a Google oldalan a cimzettet
            // maga a token azonositja, csomagnev nelkul.
            bundleId: recipient.bundleId,
            title: input.title,
            body: input.body,
            data: input.data,
            badge: input.badgeOf?.(recipient.userId),
          }),
      });
    if (this.fcm.configured())
      routes.push({
        platform: "ANDROID",
        send: (recipient) =>
          this.fcm.send({
            deviceToken: recipient.token,
            title: input.title,
            body: input.body,
            data: input.data,
          }),
      });
    if (routes.length === 0) return empty;

    /**
     * A KET UT EREDMENYE EGY LISTABA FUT OSSZE, ES EZ SZANDEKOS: a naplo EGY
     * bejegyzest kap ertesitesenkent, nem utankent egyet. Aki holnap megkerdezi,
     * hogy szoltunk-e a kollegának, egy sort akar olvasni, nem kettot, amik
     * kulon-kulon feligazak.
     */
    const results = (
      await Promise.all(
        routes.map(async (route) => {
          const recipients = await this.deviceTokens.recipients(
            targetUserIds,
            route.platform,
          );
          return Promise.all(
            recipients.map(async (recipient) => {
              const result = await route.send(recipient);
              if (!result.ok && result.retired)
                await this.deviceTokens.retire(recipient.token);
              return { recipient, result };
            }),
          );
        }),
      )
    ).flat();
    if (results.length === 0) return empty;

    const summary = results.reduce<AssignmentSummary>(
      (totals, { result }) => ({
        sent: totals.sent + (result.ok ? 1 : 0),
        retired: totals.retired + (!result.ok && result.retired ? 1 : 0),
        failed: totals.failed + (!result.ok && !result.retired ? 1 : 0),
      }),
      empty,
    );

    // Written down whether it went well or not. A log line answers the
    // question while somebody is watching; this answers it tomorrow, when
    // somebody asks whether the technician was told at all.
    await input.record(
      results.map(({ recipient, result }) => ({
        userId: recipient.userId,
        delivered: result.ok,
        ...(result.ok
          ? {}
          : { reason: result.reason, retired: result.retired }),
      })),
    );

    if (summary.failed > 0) this.logger.warn(input.failureLine(summary));

    return summary;
  }
}
