import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ALL_SERVICE_JOB_STATUS_VALUES,
  PARTNER_STATUS_LABELS,
  partnerStatusLabel,
  partnerVisibleStatus,
  serviceJobTimeline,
  worksheetListLines,
  type ServiceJobAssetLink,
  type ServiceJobStatusEvent,
  type ServiceJobWorksheetLink,
} from "./service-job-management.js";

function event(
  id: string,
  createdAt: string,
  extra: Partial<ServiceJobStatusEvent> = {},
): ServiceJobStatusEvent {
  return {
    id,
    fromStatus: "NEW",
    toStatus: "TRIAGED",
    note: null,
    actorName: null,
    createdAt,
    ...extra,
  };
}

function worksheet(id: string, createdAt: string): ServiceJobWorksheetLink {
  return {
    id,
    number: null,
    subject: `targy-${id}`,
    createdAt,
    handedOverAt: null,
    status: "DRAFT",
    lineCount: 0,
    laborHours: "0",
  };
}

function asset(id: string, attachedAt: string): ServiceJobAssetLink {
  return {
    id,
    assetId: `asset-${id}`,
    assetNumber: "ESZ-1",
    assetName: "Szivattyú",
    assetCategoryName: null,
    attachedAt,
  };
}

function removal(id: string, removedAt: string) {
  return {
    id,
    fileName: "szivattyu.jpg",
    documentType: "PHOTO" as const,
    actorName: "Kiss Eszter",
    removedAt,
    uploadedByName: "Nagy Dániel",
    uploadedAt: "2026-09-14T08:00:00.000Z",
  };
}

describe("serviceJobTimeline: az általános karbantartás lépései", () => {
  const steps = {
    removedAt: "2026-09-10T08:00:00.000Z",
    atServiceAt: "2026-09-10T09:00:00.000Z",
    reinstalledAt: null,
    commissionedAt: null,
  };

  it("a rögzített lépések idővonal-bejegyzést kapnak, a rögzítetlenek nem", () => {
    const timeline = serviceJobTimeline({
      documentRemovals: [],
      events: [event("e1", "2026-09-01T08:00:00.000Z")],
      worksheets: [],
      assets: [],
      maintenanceSteps: steps,
    });
    assert.deepEqual(
      timeline.map((entry) => `${entry.kind}:${entry.sortKey}`),
      ["step:1", "step:0", "status:e1"],
    );
    const step = timeline[0];
    assert.equal(step?.kind === "step" ? step.step : null, "AT_SERVICE");
  });

  it("lépések nélkül (hibajegy, megelőző lap) nincs lépés-bejegyzés", () => {
    for (const maintenanceSteps of [undefined, null]) {
      const timeline = serviceJobTimeline({
        documentRemovals: [],
        events: [event("e1", "2026-09-01T08:00:00.000Z")],
        worksheets: [],
        assets: [],
        maintenanceSteps,
      });
      assert.deepEqual(
        timeline.map((entry) => entry.kind),
        ["status"],
      );
    }
  });
});

describe("serviceJobTimeline", () => {
  it("a három forrást egy sorba fésüli, legújabb felül", () => {
    const timeline = serviceJobTimeline({
      documentRemovals: [],
      events: [event("e1", "2026-09-01T08:00:00.000Z")],
      worksheets: [worksheet("w1", "2026-09-03T08:00:00.000Z")],
      assets: [asset("a1", "2026-09-02T08:00:00.000Z")],
    });

    assert.deepEqual(
      timeline.map((entry) => entry.kind),
      ["worksheet", "asset", "status"],
    );
  });

  /**
   * EZ AZ ÁLLÍTÁS A RENDEZÉST MÉRI, NEM A MEGLÉTET.
   *
   * A bemenet szándékosan MÁR időrendben érkezik forrásonként, de a három
   * forrás egymáshoz képest keverve: egy egyszerű összefűzés (a rendezés
   * elhagyása) itt `status, status, worksheet` sorrendet adna, tehát ez az
   * állítás pirosodik ki, ha a szabály elveszik.
   */
  it("a forrásokon ÁTMENŐ időrendet tartja, nem a forrásonkéntit", () => {
    const timeline = serviceJobTimeline({
      documentRemovals: [],
      events: [
        event("e-regi", "2026-09-01T08:00:00.000Z"),
        event("e-uj", "2026-09-05T08:00:00.000Z"),
      ],
      worksheets: [worksheet("w-kozepso", "2026-09-03T08:00:00.000Z")],
      assets: [],
    });

    assert.deepEqual(
      timeline.map((entry) => entry.sortKey),
      ["e-uj", "w-kozepso", "e-regi"],
    );
  });

  /**
   * AZONOS IDŐBÉLYEG NEM RITKA: a jegy keletkezésekor a naplósor és a
   * csatolások egy tranzakcióban születnek. Determinált másodlagos kulcs nélkül
   * ugyanaz a jegy két lekérdezésen más sorrendben jönne vissza.
   */
  it("azonos időbélyegnél is ugyanazt a sorrendet adja, kétszer futtatva", () => {
    const azonos = "2026-09-02T08:00:00.000Z";
    const input = {
      events: [event("e2", azonos), event("e1", azonos)],
      worksheets: [worksheet("w1", azonos)],
      assets: [asset("a1", azonos)],
      documentRemovals: [],
    };

    const elso = serviceJobTimeline(input).map((entry) => entry.sortKey);
    const masodik = serviceJobTimeline(input).map((entry) => entry.sortKey);

    assert.deepEqual(elso, masodik);
    assert.deepEqual(elso, ["a1", "e1", "e2", "w1"]);
  });

  it("üres jegyen üres naplót ad, nem hibázik", () => {
    assert.deepEqual(
      serviceJobTimeline({
        events: [],
        worksheets: [],
        assets: [],
        documentRemovals: [],
      }),
      [],
    );
  });

  /**
   * A NEGYEDIK FORRÁS UGYANABBA AZ IDŐRENDBE ÁLL BE, nem a lista végére.
   *
   * A törlés a jegy életének egy PILLANATA, és a napló épp arról szól, mi mikor
   * történt. Egy külön listába tett törlés-sor ugyanolyan igaz lenne, és a
   * kérdésre („mi történt ezzel a jeggyel") nem válaszolna.
   *
   * A FIXTÚRA ÚGY VAN IDŐZÍTVE, HOGY A TÖRLÉS KÖZÉPRE ESSEN: ha az összefésülés
   * a lista végére fűzné (rendezés nélkül), ez az állítás pirosodik. Egy olyan
   * minta, ahol a törlés amúgy is a legújabb, nem tudna elbukni.
   */
  it("a törölt csatolmány beáll az időrendbe, nem a lista végére", () => {
    const timeline = serviceJobTimeline({
      events: [event("e-regi", "2026-09-01T08:00:00.000Z")],
      worksheets: [worksheet("w-uj", "2026-09-05T08:00:00.000Z")],
      assets: [],
      documentRemovals: [removal("d-kozepso", "2026-09-03T08:00:00.000Z")],
    });

    assert.deepEqual(
      timeline.map((entry) => entry.kind),
      ["worksheet", "document", "status"],
    );
  });

  /**
   * ÉS A SOR VISZI A FÁJLNEVET ÉS A TÖRLŐT - mert a dokumentum sora addigra
   * NINCS MEG. Ha az összefésülés csak az időbélyeget vinné át, a napló azt
   * mondaná, hogy „történt valami", és épp azt nem, hogy MI tűnt el.
   */
  it("a törölt csatolmány sora viszi a fájlnevet és a törlőt", () => {
    const [entry] = serviceJobTimeline({
      events: [],
      worksheets: [],
      assets: [],
      documentRemovals: [removal("d1", "2026-09-03T08:00:00.000Z")],
    });

    assert.equal(entry?.kind, "document");
    if (entry?.kind !== "document") return;
    assert.equal(entry.removal.fileName, "szivattyu.jpg");
    assert.equal(entry.removal.actorName, "Kiss Eszter");
    /* A TIPUS IS ATJUT: enelkul a naplo azt mondana, hogy egy FAJL tunt el, de
       nem azt, hogy a bizonyito fenykep volt-e. */
    assert.equal(entry.removal.documentType, "PHOTO");
    /* ES A FELTOLTES ADATAI IS: a torles a dokumentum SORAT viszi el, amiben
       eddig ez allt. Ha a bejegyzes nem venne at, egy torles ket dolgot
       semmisitene meg -- a fajlt es azt, hogy ki hozta. */
    assert.equal(entry.removal.uploadedByName, "Nagy Dániel");
    assert.equal(entry.removal.uploadedAt, "2026-09-14T08:00:00.000Z");
  });
});

/**
 * A PARTNERI ÁLLAPOT-LEKÉPEZÉS, AMI 2026-09-21-EN IDE KÖLTÖZÖTT.
 *
 * A VISELKEDÉST a szerver oldali spec (`service-job-status.spec.ts`) méri a
 * burkolókon keresztül, és az továbbra is fut. Ami CSAK itt mérhető: hogy a
 * felsorolás teljes, és hogy a csomag gyökeréből tényleg elérhető -- a
 * partnerportál onnan importálja, nem a modulból.
 */
describe("a partneri állapot-leképezés", () => {
  /**
   * A FELSOROLÁS A LEKÉPEZÉS KULCSAIBÓL SZÁRMAZIK, nem kézzel írt tömbből.
   *
   * MI PIROSÍT: egy kilencedik állapot, amihez nem írtak leképezést -- akkor a
   * `Record` miatt már a fordítás elhasal --, vagy egy külön, kézzel írt
   * lista, ami elcsúszik. A darabszám azért áll itt számmal, mert egy
   * `length > 0` állítás egy elcsúszott listát is zölden hagyna.
   */
  it("mind a nyolc belső állapot szerepel a felsorolásban", () => {
    assert.equal(ALL_SERVICE_JOB_STATUS_VALUES.length, 8);
    assert.deepEqual([...ALL_SERVICE_JOB_STATUS_VALUES].sort(), [
      "CANCELLED",
      "COMPLETED",
      "IN_PROGRESS",
      "NEW",
      "SCHEDULED",
      "TRIAGED",
      "WAITING_FOR_CUSTOMER",
      "WAITING_FOR_PARTS",
    ]);
  });

  /**
   * POZITÍV KONTROLL: minden állapot NEM ÜRES feliratot kap. Enélkül a fenti
   * állítás akkor is zöld lenne, ha a leképezés üres sztringeket adna --
   * és a partner egy üres állapotot látna a lapján.
   */
  it("minden belső állapotnak van nem üres partneri felirata", () => {
    for (const status of ALL_SERVICE_JOB_STATUS_VALUES) {
      assert.ok(partnerVisibleStatus(status), `nincs párja: ${status}`);
      /*
        A KUSZOB 2, NEM 3, ES EZT A SAJAT ALLITASOM MERTE KI: a legrovidebb
        valodi felirat az „Uj", ami KET karakter. Egy magasabb kuszob nem a
        csonka feliratot fogta volna meg, hanem a legrovidebb helyeset.
      */
      assert.ok(
        partnerStatusLabel(status).length >= 2,
        `üres vagy csonka felirat: ${status}`,
      );
    }
  });

  /**
   * A NÉGY LÁTSZÓ ÁLLAPOT NEVE A PARTNER NYELVE. A „Feldolgozás alatt" szó
   * szerint Balázstól van (2026-08-26).
   */
  it("a négy látszó állapot neve a partneré", () => {
    assert.deepEqual(PARTNER_STATUS_LABELS, {
      NEW: "Új",
      IN_PROGRESS: "Feldolgozás alatt",
      COMPLETED: "Elkészült",
      CLOSED: "Lezárva",
    });
  });
});

describe("worksheetListLines", () => {
  // A FŐ SOR SOSEM ÜRES, ÉS A SZÁM NEM ÁLL KÉTSZER (barracuda, #1891 review).
  // Mi pirosít: üres vagy csak szóközös tárgynál üres fő sor, vagy a szám a
  // fő sorban ÉS alatta is.
  it("puts the subject first and the number (or Még nincs száma) under it", () => {
    assert.deepEqual(
      worksheetListLines({ number: "ML-2026-00814", subject: " Szűrőcsere " }),
      { main: "Szűrőcsere", detail: "ML-2026-00814" },
    );
    assert.deepEqual(
      worksheetListLines({ number: null, subject: "Szűrőcsere" }),
      {
        main: "Szűrőcsere",
        detail: "Még nincs száma",
      },
    );
  });

  it("moves the number up for an empty subject, and drops the second line", () => {
    assert.deepEqual(
      worksheetListLines({ number: "ML-2026-00814", subject: "   " }),
      {
        main: "ML-2026-00814",
        detail: null,
      },
    );
    assert.deepEqual(worksheetListLines({ number: null, subject: "" }), {
      main: "Még nincs száma",
      detail: null,
    });
  });
});
