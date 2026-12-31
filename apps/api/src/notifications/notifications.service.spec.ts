import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ApnsMessage, ApnsResult } from "./apns.client.js";
import type { ApnsSending } from "./apns.sender.js";
import type { FcmMessage, FcmResult } from "./fcm.client.js";
import type { FcmSending } from "./fcm.sender.js";
import type { DeviceTokenRepository } from "./device-token.repository.js";
import type {
  MaterialRequestNotificationOutcome,
  NotificationLogRepository,
  NotificationOutcome,
  ServiceJobNotificationOutcome,
} from "./notification-log.repository.js";
import { NotificationsService } from "./notifications.service.js";

function sender(
  answer: (message: ApnsMessage) => ApnsResult = () => ({ ok: true }),
  configured = true,
) {
  const sent: ApnsMessage[] = [];
  const value = {
    configured: () => configured,
    send: async (message: ApnsMessage) => {
      sent.push(message);
      return answer(message);
    },
  } as unknown as ApnsSending;
  return { sender: value, sent };
}

/**
 * AZ ANDROIDOS KULDO DUPLAJA, ALAPBOL NEM BEALLITVA.
 *
 * Ez az alapertek nem kenyelem, hanem a valosag: egy fejlesztoi gepen nincs
 * szolgaltatasfiok-kulcs, es a kozos torzs a be nem allitott utat KIHAGYJA.
 * Igy a meglevo Apple-allitasok pontosan annyit merek, amennyit eddig -- koztuk
 * az a ketto, ami azt mondja, hogy CSAK `IOS` tokeneket kerunk le.
 *
 * Amelyik allitas a masodik utat meri, az adja meg a `configured = true` erteket.
 */
function fcmSender(
  answer: (message: FcmMessage) => FcmResult = () => ({ ok: true }),
  configured = false,
) {
  const sent: FcmMessage[] = [];
  const value = {
    configured: () => configured,
    send: async (message: FcmMessage) => {
      sent.push(message);
      return answer(message);
    },
  } as unknown as FcmSending;
  return { sender: value, sent };
}

function log() {
  const written: NotificationOutcome[] = [];
  const jobs: ServiceJobNotificationOutcome[] = [];
  const materialRequests: MaterialRequestNotificationOutcome[] = [];
  const steps: string[] = [];
  const value = {
    recordWorksheetAssignment: async (outcome: NotificationOutcome) => {
      written.push(outcome);
    },
    recordServiceJobAssignment: async (
      outcome: ServiceJobNotificationOutcome,
    ) => {
      jobs.push(outcome);
    },
    recordMaterialRequestCreated: async (
      outcome: MaterialRequestNotificationOutcome,
    ) => {
      materialRequests.push(outcome);
    },
    recordMaterialRequestReceived: async (
      outcome: MaterialRequestNotificationOutcome,
    ) => {
      materialRequests.push(outcome);
    },
    recordMaterialRequestStep: async (
      step: string,
      outcome: MaterialRequestNotificationOutcome,
    ) => {
      steps.push(step);
      materialRequests.push(outcome);
    },
  } as unknown as NotificationLogRepository;
  return { log: value, written, jobs, materialRequests, steps };
}

function tokens(
  rows: Array<{ userId: string; token: string; bundleId: string }>,
  onRetire?: (token: string) => void,
) {
  /**
   * A KERT PLATFORMOT IS ROGZITJUK, mert ez az egyetlen hely, ahol egyseg
   * szinten merheto: a valodi szures az adatbazisban tortenik.
   *
   * A KERT FELHASZNALO-AZONOSITOKAT IS, a push-atiranyitas merese miatt: az
   * allitja, hogy a `recipients()` MAR a redirectalt listat kapja, nem az
   * eredetit -- nem azt, hogy a VALASZ szukult, hanem hogy a KERDES maga.
   */
  const kertPlatformok: string[] = [];
  const kertUserIdk: (readonly string[])[] = [];
  const value = {
    recipients: async (userIds: readonly string[], platform: string) => {
      kertPlatformok.push(platform);
      kertUserIdk.push(userIds);
      return rows;
    },
    retire: async (token: string) => {
      onRetire?.(token);
      return { count: 1 };
    },
  } as unknown as DeviceTokenRepository;
  return Object.assign(value, {
    kertPlatformok,
    kertUserIdk,
  }) as DeviceTokenRepository & {
    kertPlatformok: string[];
    kertUserIdk: (readonly string[])[];
  };
}

const notice = {
  worksheetId: "worksheet-1",
  subject: "Szivattyú csere",
  userIds: ["user-2"],
};

describe("worksheet assignment notifications", () => {
  it("sends one notification per device, naming the sheet", async () => {
    const { sender: apns, sent } = sender();
    const service = new NotificationsService(
      tokens([
        {
          userId: "user-2",
          token: "aa".repeat(32),
          bundleId: "hu.acropora.os",
        },
        {
          userId: "user-2",
          token: "bb".repeat(32),
          bundleId: "hu.acropora.os.dev",
        },
      ]),
      apns,
      log().log,
      fcmSender().sender,
    );

    const summary = await service.deliverWorksheetAssignment(notice);

    assert.equal(summary.sent, 2);
    assert.equal(sent[0]?.body, "Szivattyú csere");
    assert.equal(sent[0]?.data?.worksheetId, "worksheet-1");
    // The topic follows the device, not a default: three app variants exist,
    // and Apple refuses a token sent under the wrong one.
    assert.deepEqual(
      sent.map((message) => message.bundleId),
      ["hu.acropora.os", "hu.acropora.os.dev"],
    );
  });

  /**
   * Apple saying the device is gone is the only answer that justifies
   * forgetting a token. Keeping it would mean sending into nothing on every
   * assignment from here on, and the failure would read as a delivery problem
   * rather than a phone that no longer exists.
   */
  it("forgets a token Apple has retired", async () => {
    const retired: string[] = [];
    const { sender: apns } = sender(() => ({
      ok: false,
      retired: true,
      reason: "BadDeviceToken",
    }));
    const service = new NotificationsService(
      tokens(
        [
          {
            userId: "user-2",
            token: "cc".repeat(32),
            bundleId: "hu.acropora.os",
          },
        ],
        (token) => retired.push(token),
      ),
      apns,
      log().log,
      fcmSender().sender,
    );

    const summary = await service.deliverWorksheetAssignment(notice);

    assert.equal(summary.retired, 1);
    assert.deepEqual(retired, ["cc".repeat(32)]);
  });

  /**
   * A timeout is not a dead device. Throwing the token away on any failure
   * would quietly unsubscribe a working phone the first time the network
   * hiccuped, and nobody would notice until an assignment went unanswered.
   */
  it("keeps a token when the failure might pass", async () => {
    const retired: string[] = [];
    const { sender: apns } = sender(() => ({
      ok: false,
      retired: false,
      reason: "timeout",
    }));
    const service = new NotificationsService(
      tokens(
        [
          {
            userId: "user-2",
            token: "dd".repeat(32),
            bundleId: "hu.acropora.os",
          },
        ],
        (token) => retired.push(token),
      ),
      apns,
      log().log,
      fcmSender().sender,
    );

    const summary = await service.deliverWorksheetAssignment(notice);

    assert.equal(summary.failed, 1);
    assert.deepEqual(retired, []);
  });

  it("does nothing at all when this deployment cannot send", async () => {
    const { sender: apns, sent } = sender(() => ({ ok: true }), false);
    const service = new NotificationsService(
      tokens([
        {
          userId: "user-2",
          token: "ee".repeat(32),
          bundleId: "hu.acropora.os",
        },
      ]),
      apns,
      log().log,
      fcmSender().sender,
    );

    const summary = await service.deliverWorksheetAssignment(notice);

    assert.deepEqual(summary, { sent: 0, retired: 0, failed: 0 });
    assert.deepEqual(sent, []);
  });

  it("stays quiet when nobody was added", async () => {
    const { sender: apns, sent } = sender();
    const service = new NotificationsService(
      tokens([]),
      apns,
      log().log,
      fcmSender().sender,
    );

    await service.deliverWorksheetAssignment({ ...notice, userIds: [] });

    assert.deepEqual(sent, []);
  });

  /**
   * A log line answers the question while somebody is watching the process.
   * This is for the question asked a day later - "was the technician told?" -
   * which a rotated log file cannot answer.
   *
   * The colleague is named, the device never is: a token is a credential for
   * reaching somebody's phone, and an event row is read by more people than
   * the device table is.
   */
  it("writes down who was reached and who was not, naming people and not devices", async () => {
    const written = log();
    const { sender: apns } = sender((message) =>
      message.bundleId === "hu.acropora.os"
        ? { ok: true }
        : { ok: false, retired: true, reason: "BadDeviceToken" },
    );
    const service = new NotificationsService(
      tokens([
        {
          userId: "user-2",
          token: "aa".repeat(32),
          bundleId: "hu.acropora.os",
        },
        {
          userId: "user-3",
          token: "bb".repeat(32),
          bundleId: "hu.acropora.os.dev",
        },
      ]),
      apns,
      written.log,
      fcmSender().sender,
    );

    await service.deliverWorksheetAssignment(notice);

    assert.equal(written.written.length, 1);
    const outcome = written.written[0]!;
    assert.equal(outcome.worksheetId, "worksheet-1");
    assert.deepEqual(
      outcome.attempts.map((attempt) => [attempt.userId, attempt.delivered]),
      [
        ["user-2", true],
        ["user-3", false],
      ],
    );
    assert.equal(outcome.attempts[1]?.reason, "BadDeviceToken");
    assert.equal(
      JSON.stringify(outcome).includes("aa".repeat(32)),
      false,
      "a device token must never reach the event log",
    );
  });
});

/**
 * A HIBAJEGY DELEGALASANAK ERTESITESE.
 *
 * A KOZOS TORZSET (kinek kuldunk, lejart token, naplo) a fenti munkalap-blokk
 * meri, es az itt POZITIV KONTROLL is: ha a kiemeles elrontotta volna a kuldest,
 * azok a szeletek pirosodnanak elsokent. Ez a blokk azt meri, ami KULONBOZIK.
 */
describe("a hibajegy delegálásának értesítése", () => {
  const jobNotice = {
    serviceJobId: "job-1",
    subject: "Nem indul a szivattyú",
    userIds: ["user-2"],
  };

  function serviceFor(written: ReturnType<typeof log>) {
    const { sender: apns, sent } = sender();
    return {
      sent,
      service: new NotificationsService(
        tokens([
          {
            userId: "user-2",
            token: "cc".repeat(32),
            bundleId: "hu.acropora.os",
          },
        ]),
        apns,
        written.log,
        fcmSender().sender,
      ),
    };
  }

  it("a jegy címét viszi a zárolt képernyőre, saját címmel", async () => {
    const written = log();
    const { service, sent } = serviceFor(written);

    const summary = await service.deliverServiceJobAssignment(jobNotice);

    assert.equal(summary.sent, 1);
    assert.equal(sent[0]?.title, "Új hibajegy került hozzád");
    assert.equal(sent[0]?.body, "Nem indul a szivattyú");
  });

  /*
    A PUSH CÍME A LAP FAJTÁJÁT MONDJA (hibajegy-maradek lista, F-jelű, acrobot 56144): a KT-lapra delegált kolléga "Új hibajegy került hozzád"-at kapott. MI PIROSÍT: ha a karbantartási lap push-a
    újra hibajegyet mond; ha a hibajegyé (fajta nélkül is) megváltozik.
  */
  it("a cím a lap fajtája szerint szól: karbantartási lap, különben hibajegy", async () => {
    const kt = serviceFor(log());
    await kt.service.deliverServiceJobAssignment({
      ...jobNotice,
      kind: "MAINTENANCE",
    });
    assert.equal(kt.sent[0]?.title, "Új karbantartási lap került hozzád");
    assert.equal(kt.sent[0]?.body, "Nem indul a szivattyú");
    const hj = serviceFor(log());
    await hj.service.deliverServiceJobAssignment({
      ...jobNotice,
      kind: "REPAIR",
    });
    assert.equal(hj.sent[0]?.title, "Új hibajegy került hozzád");
    const none = serviceFor(log());
    await none.service.deliverServiceJobAssignment(jobNotice);
    assert.equal(none.sent[0]?.title, "Új hibajegy került hozzád");
  });

  it("a célpont a jegy, típussal együtt", async () => {
    const written = log();
    const { service, sent } = serviceFor(written);

    await service.deliverServiceJobAssignment(jobNotice);

    assert.equal(sent[0]?.data?.targetType, "serviceJob");
    assert.equal(sent[0]?.data?.targetId, "job-1");
  });

  /**
   * A LÉNYEGI TAGADÁS: a jegy értesítése NEM viheti a `worksheetId` mezőt.
   *
   * A telefon a típus NÉLKÜLI, régi értesítéseknél visszaesik erre a mezőre, és
   * munkalap-azonosítóként olvassa (`push-target.ts`). Egy jegy azonosítójával
   * kitöltve vagy sehova nem vinne, vagy -- rosszabb -- egy véletlenül létező
   * MÁSIK munkalapot nyitna meg az ügyfél előtt.
   *
   * A MELLETTE ÁLLÓ POZITÍV KONTROLL a fenti munkalap-blokk „sends one
   * notification per device" szelete: ugyanez a mező OTT megvan. Enélkül ez az
   * állítás akkor is zöld lenne, ha a `data` egyáltalán nem érkezne meg.
   */
  it("a régi munkalap-mezőt NEM viszi, mert az hazugság lenne", async () => {
    const written = log();
    const { service, sent } = serviceFor(written);

    await service.deliverServiceJobAssignment(jobNotice);

    assert.equal(sent[0]?.data?.worksheetId, undefined);
  });

  /**
   * A NAPLÓ A JEGY SAJÁT ESEMÉNYE. Egy munkalap-esemény egy jegy
   * azonosítójával a napló olvasóját vinné félre: a munkalapok eseményeit
   * kérdezve egy jegy-eseményt kapna vissza.
   */
  it("a jegy naplóbejegyzését írja, nem a munkalapét", async () => {
    const written = log();
    const { service } = serviceFor(written);

    await service.deliverServiceJobAssignment(jobNotice);

    assert.equal(written.written.length, 0);
    assert.deepEqual(written.jobs, [
      {
        serviceJobId: "job-1",
        attempts: [{ userId: "user-2", delivered: true }],
      },
    ]);
  });

  it("üres címzett-listára nem küld és nem naplóz", async () => {
    const written = log();
    const { service, sent } = serviceFor(written);

    const summary = await service.deliverServiceJobAssignment({
      ...jobNotice,
      userIds: [],
    });

    assert.deepEqual(summary, { sent: 0, retired: 0, failed: 0 });
    assert.equal(sent.length, 0);
    assert.equal(written.jobs.length, 0);
  });
});

/**
 * A KULDO A SAJAT PLATFORMJARA KER CIMZETTET.
 *
 * === A MERT HELYZET, AMI EZT KIKENYSZERITETTE (2026-09-16) ===
 *
 * A `DevicePlatform` enum MA IS tartalmazza az `ANDROID` erteket, es a
 * regisztralo vegpont el is fogadja -- kuldo viszont egyedul az Apple fele van.
 * A cimzett-lekerdezes platformra nem szurt, tehat egy androidos telefon
 * sikeresen regisztralt volna, a Google-tokenjet az Apple-nek kuldtuk volna, az
 * elutasitja, es a `retired` ag TORLI a sort. Nem elmaradt ertesites: csendes,
 * ismetlodo regisztracio-vesztes egy telefonon, ami soha nem is kaphatott
 * volna.
 *
 * === MIT MER EZ, ES MIT NEM ===
 *
 * A VALODI szures az adatbazisban tortenik, azt az integracios spec meri. Itt
 * az all, hogy a kuldo egyaltalan MEGMONDJA, melyik platformot keri -- ez az a
 * fele, ami adatbazis nelkul is merheto, es ez az a fele, ami egy masodik kuldo
 * megirasakor elfelejtheto.
 */
describe("a küldő a saját platformjára kér címzettet", () => {
  // A jegy-ertesites mintaja a szomszed blokkban HELYI valtozo, tehat ide sajat
  // pelda kell -- masolas helyett a KET mezo, amit a fuggveny tenylegesen olvas.
  const jegyErtesites = {
    serviceJobId: "job-1",
    subject: "Szivattyú nem indul",
    userIds: ["user-2"],
  };
  const eszkozok = () =>
    tokens([
      { userId: "user-2", token: "aa".repeat(32), bundleId: "hu.acropora.os" },
    ]);

  it("munkalap-kiosztásnál IOS tokeneket kér", async () => {
    const { sender: apns } = sender();
    const store = eszkozok();
    const service = new NotificationsService(
      store,
      apns,
      log().log,
      fcmSender().sender,
    );

    await service.deliverWorksheetAssignment(notice);

    assert.deepEqual(store.kertPlatformok, ["IOS"]);
  });

  /**
   * A MASODIK UT KULON ALL, es nem disz: a ket kiosztas ket kulon fuggveny, es
   * a kozos torzs ELE mindketto sajat sorokat tesz. Egy masolt, de atirni
   * elfelejtett platform pontosan itt csuszna at.
   */
  it("hibajegy-kiosztásnál is IOS tokeneket kér", async () => {
    const { sender: apns } = sender();
    const store = eszkozok();
    const service = new NotificationsService(
      store,
      apns,
      log().log,
      fcmSender().sender,
    );

    await service.deliverServiceJobAssignment(jegyErtesites);

    assert.deepEqual(store.kertPlatformok, ["IOS"]);
  });

  /**
   * A MASODIK UT BEKOTESE -- ES EZ MAS KERDES, MINT A KULDO HELYESSEGE.
   *
   * Az FCM kuldo sajat allitasai (`fcm.client.spec.ts`, `fcm.config.spec.ts`) azt
   * merik, hogy a kuldo JOL viselkedik. Ezek azt, hogy a szolgaltatas HASZNALJA.
   * A ketto kulon romolhat el, es a szakadas NEMA: egy megirt, de be nem kotott
   * kuldo zolden all a keszletben, kozben a telefonra semmi nem megy.
   *
   * A KET FELETTI ALLITAS EGYBEN KONTROLL IS: ott az FCM NINCS beallitva, es
   * pontosan `["IOS"]` all. Ha a platform-valasztas elromlana, azok pirosodnanak.
   */
  function ketPlatformos() {
    const kertPlatformok: string[] = [];
    const nyugdijazott: string[] = [];
    const value = {
      recipients: async (_userIds: readonly string[], platform: string) => {
        kertPlatformok.push(platform);
        return platform === "ANDROID"
          ? [
              {
                userId: "user-2",
                token: "dd".repeat(32),
                bundleId: "hu.acropora.os",
              },
            ]
          : [
              {
                userId: "user-2",
                token: "aa".repeat(32),
                bundleId: "hu.acropora.os",
              },
            ];
      },
      retire: async (token: string) => {
        nyugdijazott.push(token);
        return { count: 1 };
      },
    } as unknown as DeviceTokenRepository;
    return Object.assign(value, {
      kertPlatformok,
      nyugdijazott,
    }) as DeviceTokenRepository & {
      kertPlatformok: string[];
      nyugdijazott: string[];
    };
  }

  it("beallitott androidos kuldonel MIND A KET platformot lekeri", async () => {
    const { sender: apns } = sender();
    const { sender: fcm } = fcmSender(() => ({ ok: true }), true);
    const store = ketPlatformos();
    const service = new NotificationsService(store, apns, log().log, fcm);

    await service.deliverWorksheetAssignment(notice);

    assert.deepEqual([...store.kertPlatformok].sort(), ["ANDROID", "IOS"]);
  });

  it("az androidos cimzettnek EL IS KULDI az uzenetet", async () => {
    const { sender: apns } = sender();
    const { sender: fcm, sent } = fcmSender(() => ({ ok: true }), true);
    const service = new NotificationsService(
      ketPlatformos(),
      apns,
      log().log,
      fcm,
    );

    const summary = await service.deliverWorksheetAssignment(notice);

    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.deviceToken, "dd".repeat(32));
    assert.equal(sent[0]?.body, "Szivattyú csere");
    assert.equal(sent[0]?.data?.worksheetId, "worksheet-1");
    // A KET UT EGY OSSZEGBE FUT: egy iOS es egy androidos cimzett.
    assert.equal(summary.sent, 2);
  });

  /**
   * AZ ELDOBOTT ANDROIDOS TOKEN UGYANUGY TOROLODIK, MINT AZ APPLE OLDALON. Ez a
   * harom kozos szabaly egyike, es a kozos torzsben all -- de hogy a MASODIK
   * uton is elsul, azt kulon kell merni.
   */
  it("a nyugdijazott androidos tokent torli", async () => {
    const { sender: apns } = sender();
    const { sender: fcm } = fcmSender(
      () => ({ ok: false, retired: true, reason: "UNREGISTERED" }),
      true,
    );
    const store = ketPlatformos();
    const service = new NotificationsService(store, apns, log().log, fcm);

    const summary = await service.deliverWorksheetAssignment(notice);

    assert.deepEqual(store.nyugdijazott, ["dd".repeat(32)]);
    assert.equal(summary.retired, 1);
    // AZ APPLE OLDAL ETTOL FUGGETLENUL SIKERES: a ket ut kulon all.
    assert.equal(summary.sent, 1);
  });
});

/**
 * AZ ANYAGIGENY-ERTESITESEK CELPONTJA -- 2026-09-23-TOL, A MOBIL SZELETTEL
 * EGYUTT.
 *
 * Addig ez a blokk nem letezett: a `data` mezo szandekosan ures volt (nincs
 * koppintheto celpont, lasd a szolgaltatas fejleceit a valtoztatas elott), es
 * egy `targetType`-ot varo allitas akkor hamisan bukott volna.
 *
 * A `targetId` A MUNKALAP AZONOSITOJA, NEM AZ IGENYE -- ez a lenyegi allitas,
 * ugyanabban a szellemben, mint a hibajegy blokk "a regi munkalap-mezot NEM
 * viszi" tesztje: egy rossz azonosito nem hibazna, csak MAS munkalapra vinne.
 */
describe("az anyagigény-értesítések célpontja", () => {
  const createdNotice = {
    materialRequestId: "request-1",
    worksheetId: "worksheet-9",
    worksheetLabel: "Bio Kft.",
    userIds: ["user-2"],
  };
  const receivedNotice = {
    materialRequestId: "request-1",
    worksheetId: "worksheet-9",
    worksheetLabel: "Bio Kft.",
    userIds: ["user-2"],
  };

  function serviceFor(written: ReturnType<typeof log>) {
    const { sender: apns, sent } = sender();
    return {
      sent,
      service: new NotificationsService(
        tokens([
          {
            userId: "user-2",
            token: "cc".repeat(32),
            bundleId: "hu.acropora.os",
          },
        ]),
        apns,
        written.log,
        fcmSender().sender,
      ),
    };
  }

  it("a LÉTREHOZÁS a munkalapot viszi célpontként", async () => {
    const written = log();
    const { service, sent } = serviceFor(written);

    await service.deliverMaterialRequestCreated(createdNotice);

    assert.equal(sent[0]?.data?.targetType, "materialRequest");
    assert.equal(sent[0]?.data?.targetId, "worksheet-9");
    // A regebbi telefon ismeretlen tipusnal erre esik vissza (2026-09-29).
    assert.equal(sent[0]?.data?.worksheetId, "worksheet-9");
  });

  it("a BEÉRKEZÉS UGYANARRA a munkalapra visz, mint a létrehozás", async () => {
    const written = log();
    const { service, sent } = serviceFor(written);

    await service.deliverMaterialRequestReceived(receivedNotice);

    assert.equal(sent[0]?.data?.targetType, "materialRequest");
    assert.equal(sent[0]?.data?.targetId, "worksheet-9");
    assert.equal(sent[0]?.data?.worksheetId, "worksheet-9");
  });

  /**
   * TESTVER-KONTROLL: ha valaki tevedesbol az IGENY azonositojat kuldene a
   * munkalape helyett, ez az allitas fogja meg -- a `worksheet-9` es a
   * `request-1` ma szandekosan KULONBOZIK.
   */
  it("V2: claim, order and withdrawal each say what happened, target the same worksheet, and are logged by step", async () => {
    const titles: string[] = [];
    for (const step of ["claimed", "ordered", "cancelled"] as const) {
      const written = log();
      const { service, sent } = serviceFor(written);
      await service.deliverMaterialRequestStep({ ...receivedNotice, step });
      assert.equal(sent[0]?.data?.targetType, "materialRequest");
      assert.equal(sent[0]?.data?.targetId, "worksheet-9");
      assert.deepEqual(written.steps, [step]);
      titles.push(sent[0]?.title ?? "");
    }
    assert.deepEqual(titles, [
      "Beszerzés átvéve",
      "Anyag megrendelve",
      "Anyagigény visszavonva",
    ]);
  });

  it("NEM az igény saját azonosítóját küldi", async () => {
    const written = log();
    const { service, sent } = serviceFor(written);

    await service.deliverMaterialRequestCreated(createdNotice);

    assert.notEqual(sent[0]?.data?.targetId, "request-1");
  });
});

/**
 * A PUSH-ATIRANYITAS -- LASD `push-redirect.ts`.
 *
 * A MERES A `recipients()`-nek atadott userId-listan all, NEM a kuldott
 * uzeneten: az allitas azt bizonyitja, hogy a KERDES iranyult at, nem csak a
 * valasz szurodott meg valahol kesobb.
 */
describe("the access notice", () => {
  it("counts as reached only whose every device took it: the others get a mail", async () => {
    const recorded: Parameters<
      NotificationLogRepository["recordAccessNotice"]
    >[0][] = [];
    const device = (userId: string, token: string) => ({
      userId,
      token,
      bundleId: "hu.acropora.os",
    });
    const service = new NotificationsService(
      tokens([
        device("both", "b1"),
        device("both", "b2"),
        device("half", "h1"),
        device("half", "h2"),
        device("gone", "g1"),
      ]),
      sender(({ deviceToken }) =>
        ["h2", "g1"].includes(deviceToken)
          ? { ok: false, retired: deviceToken === "g1", reason: "no" }
          : { ok: true },
      ).sender,
      {
        recordAccessNotice: async (outcome: (typeof recorded)[number]) => {
          recorded.push(outcome);
        },
      } as unknown as NotificationLogRepository,
      fcmSender().sender,
      {},
    );
    const subjects = [{ type: "AuditLog" as const, id: "a1" }];
    const answer = await service.deliverAccessNotice({
      subjects,
      userIds: ["both", "half", "gone", "without"],
      title: "t",
      body: "b",
    });
    assert.deepEqual(answer, { sent: 3, reachedUserIds: ["both"] });
    assert.deepEqual(
      [
        recorded[0]!.subjects,
        recorded[0]!.channel,
        recorded[0]!.attempts.length,
      ],
      [subjects, "push", 5],
    );
  });
});

describe("push redirect (staging)", () => {
  it("változó NÉLKÜL a MAI viselkedés: a valódi userId-k mennek a lekérdezésbe", async () => {
    const { sender: apns } = sender();
    const tok = tokens([]);
    const service = new NotificationsService(
      tok,
      apns,
      log().log,
      fcmSender().sender,
      {},
    );

    await service.deliverWorksheetAssignment(notice);

    assert.deepEqual(tok.kertUserIdk[0], ["user-2"]);
  });

  it("beállított változó mellett CSAK a próba-felhasználó(k) userId-je megy a lekérdezésbe", async () => {
    const { sender: apns } = sender();
    const tok = tokens([]);
    const service = new NotificationsService(
      tok,
      apns,
      log().log,
      fcmSender().sender,
      { PUSH_REDIRECT_TO_USER_IDS: "user-9" },
    );

    await service.deliverWorksheetAssignment(notice);

    // A VALODI CIMZETT ("user-2") SEHOL nem jelenik meg a lekérdezésben.
    assert.deepEqual(tok.kertUserIdk[0], ["user-9"]);
  });

  it("több próba-felhasználó is megadható, vesszővel tagolva", async () => {
    const { sender: apns } = sender();
    const tok = tokens([]);
    const service = new NotificationsService(
      tok,
      apns,
      log().log,
      fcmSender().sender,
      { PUSH_REDIRECT_TO_USER_IDS: "user-9, user-10" },
    );

    await service.deliverWorksheetAssignment(notice);

    assert.deepEqual(tok.kertUserIdk[0], ["user-9", "user-10"]);
  });

  /**
   * ÜRES EREDETI CIMZETT-LISTANAL AZ ATIRANYITAS SEM TALAL KI ERTESITEST: ha
   * nem lett volna semmi, akkor a proba-felhasznalonak sem kell mennie.
   */
  it("üres eredeti címzett-lista mellett nem küld a próba-felhasználónak sem", async () => {
    const { sender: apns } = sender();
    const tok = tokens([]);
    const service = new NotificationsService(
      tok,
      apns,
      log().log,
      fcmSender().sender,
      { PUSH_REDIRECT_TO_USER_IDS: "user-9" },
    );

    const summary = await service.deliverWorksheetAssignment({
      ...notice,
      userIds: [],
    });

    assert.equal(summary.sent, 0);
    assert.equal(tok.kertUserIdk.length, 0);
  });
});

describe("the message push carries each recipient's unread total (iOS badge)", () => {
  /*
    MI PIROSIT: mindenki ugyanazt a szamot kapja; a szam nem a cimzett
    ESZKOZEHEZ (felhasznalojahoz) kotodik; badge nelkuli ertesites badge-et kap.
  */
  it("each device gets its own owner's number; without numbers there is none", async () => {
    const { sender: apns, sent } = sender();
    const logged = log();
    const value = Object.assign(logged.log, {
      recordNewMessage: async () => undefined,
    });
    const service = new NotificationsService(
      tokens([
        {
          userId: "user-a",
          token: "aa".repeat(32),
          bundleId: "hu.acropora.os",
        },
        {
          userId: "user-b",
          token: "bb".repeat(32),
          bundleId: "hu.acropora.os",
        },
      ]),
      apns,
      value,
      fcmSender().sender,
    );
    await service.deliverNewMessage({
      messageId: "m1",
      conversationId: "c1",
      userIds: ["user-a", "user-b"],
      title: "Kovács Anna",
      body: "Szia",
      badges: { "user-a": 4, "user-b": 1 },
    });
    assert.deepEqual(
      sent.map((m) => [m.deviceToken.slice(0, 2), m.badge]),
      [
        ["aa", 4],
        ["bb", 1],
      ],
    );
    sent.length = 0;
    await service.deliverNewMessage({
      messageId: "m2",
      conversationId: "c1",
      userIds: ["user-a"],
      title: "Kovács Anna",
      body: "Szia",
    });
    assert.ok(sent.every((m) => m.badge === undefined));
  });
});

/**
 * A CÁPASULI PISZKOZAT ÉRTESÍTÉSE (kártya 49210cdd). Eddig `data: {}`-val ment,
 * és a koppintás a nyitólapra vitt (Balázs, 2026-10-06 17:05).
 * MI PIROSÍT: ha a célpont hiányzik, vagy nem a levél azonosítóját viszi.
 */
describe("a Cápasuli piszkozat értesítésének célpontja", () => {
  it("a telefon Piszkozatok listájára visz, a levél azonosítójával", async () => {
    const { sender: apns, sent } = sender();
    const written = log();
    const recorded: unknown[] = [];
    const service = new NotificationsService(
      tokens([
        {
          userId: "user-2",
          token: "dd".repeat(32),
          bundleId: "hu.acropora.os",
        },
      ]),
      apns,
      {
        ...written.log,
        recordServiceDraftsArrived: async (outcome: unknown) => {
          recorded.push(outcome);
        },
      } as unknown as NotificationLogRepository,
      fcmSender().sender,
    );

    await service.deliverServiceDraftsArrived({
      mailId: "mail-7",
      userIds: ["user-2"],
      count: 3,
    });

    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]?.data, {
      targetType: "serviceDrafts",
      targetId: "mail-7",
    });
    assert.equal(recorded.length, 1);
  });
});

/**
 * A TICKET@ LEVELBOL KESZULT VAZLAT ERTESITESE (kartya ec7b947b, S4a). MI PIROSIT: ha a celpont nem a Piszkozatok lista a level azonositojaval; ha
 * a cim a Capasuli piszkozatoke (a menedzser nem tudna, honnan jon); ha a szoveg nem a darabszamot mondja; ha a naplo-bejegyzes elmarad.
 */
describe("a ticket@ levélből készült vázlat értesítése", () => {
  it("a Piszkozatok listára visz a levél azonosítójával, saját címmel és a darabszámmal, és naplózza", async () => {
    const { sender: apns, sent } = sender();
    const written = log();
    const recorded: unknown[] = [];
    const service = new NotificationsService(
      tokens([
        {
          userId: "user-2",
          token: "dd".repeat(32),
          bundleId: "hu.acropora.os",
        },
      ]),
      apns,
      {
        ...written.log,
        recordServiceDraftsArrived: async (outcome: unknown) => {
          recorded.push(outcome);
        },
      } as unknown as NotificationLogRepository,
      fcmSender().sender,
    );

    await service.deliverTicketMailDraftsArrived({
      mailId: "mail-9",
      userIds: ["user-2"],
      count: 2,
    });

    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]?.data, {
      targetType: "serviceDrafts",
      targetId: "mail-9",
    });
    assert.match(String(sent[0]?.title), /ticket@/);
    assert.doesNotMatch(String(sent[0]?.title), /Cápasuli/);
    assert.match(String(sent[0]?.body), /^2 bejelentés/);
    assert.equal(recorded.length, 1);
  });
});
