import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  maintenanceGate,
  maintenancePhotoClientKey,
  maintenancePhotoOperationId,
  phaseCounts,
  photoAssetChoice,
  readQueuedWorksheetStep,
  showsMaintenanceSteps,
  summarizeQueuedMaintenance,
  worksheetStepOperationId,
} from "./maintenance-steps";

/*
  KARBANTARTÁS A TELEFONON (kártya 593d8014; acrobot 63878). MI PIROSÍT: ha a Kezdés Előtte kép nélkül, a Befejezés Utána kép vagy leírás
  nélkül engedne (a szerver ezt nem nézi, a kapu itt van); ha a sorban váró kép vagy kezdés nem számít bele (a gépteremben a munka nem lenne
  befejezhető); ha lezárt lapon gomb maradna; ha több eszköznél választás nélkül lehetne fényképezni; ha két fázis ugyanazon a fájlon egy
  sorra esne össze, vagy a szerver-kulcs nem felelne meg a szerver mintájának; ha egy hiányos lépés-törzs elküldhetőnek számítana.
*/
const nulla = { BEFORE: 0, DURING: 0, REPLACED_PARTS: 0, AFTER: 0 };

describe("showsMaintenanceSteps", () => {
  it("karbantartási lap alatt, vagy ha már elkezdődött", () => {
    assert.equal(
      showsMaintenanceSteps({ serviceJob: { kind: "MAINTENANCE" } }),
      true,
    );
    assert.equal(
      showsMaintenanceSteps({ serviceJob: { kind: "REPAIR" } }),
      false,
    );
    assert.equal(showsMaintenanceSteps({ serviceJob: null }), false);
    assert.equal(
      showsMaintenanceSteps({
        serviceJob: null,
        workStartedAt: "2026-11-30T20:00:00Z",
      }),
      true,
    );
  });
});

describe("phaseCounts", () => {
  it("a szerveren lévő és a sorban váró képek összeadódnak, a fázis nélküli kimarad", () => {
    assert.deepEqual(
      phaseCounts(
        [
          { phase: "BEFORE" },
          { phase: null },
          {},
          { phase: "AFTER" },
          { phase: "valami" },
        ],
        { BEFORE: 2, REPLACED_PARTS: 1 },
      ),
      { BEFORE: 3, DURING: 0, REPLACED_PARTS: 1, AFTER: 1 },
    );
  });
});

describe("maintenanceGate", () => {
  const alap = {
    counts: nulla,
    started: false,
    finished: false,
    closed: false,
    description: "",
  };
  it("Előtte kép nélkül nincs Kezdés, képpel van", () => {
    assert.equal(maintenanceGate(alap).canStart, false);
    assert.match(maintenanceGate(alap).startHint ?? "", /Előtte/);
    const g = maintenanceGate({ ...alap, counts: { ...nulla, BEFORE: 1 } });
    assert.equal(g.canStart, true);
    assert.equal(g.startHint, null);
  });
  it("a Befejezés kezdés, Utána kép és leírás nélkül nem megy", () => {
    const kesz = {
      ...alap,
      started: true,
      counts: { ...nulla, BEFORE: 1, AFTER: 1 },
      description: "Szűrőcsere",
    };
    assert.equal(maintenanceGate(kesz).canFinish, true);
    assert.equal(maintenanceGate({ ...kesz, started: false }).canFinish, false);
    assert.match(
      maintenanceGate({ ...kesz, counts: { ...nulla, BEFORE: 1 } })
        .finishHint ?? "",
      /Utána/,
    );
    assert.equal(
      maintenanceGate({ ...kesz, counts: { ...nulla, BEFORE: 1 } }).canFinish,
      false,
    );
    assert.match(
      maintenanceGate({ ...kesz, description: "  " }).finishHint ?? "",
      /leírás|írd le/,
    );
    assert.equal(
      maintenanceGate({ ...kesz, description: "  " }).canFinish,
      false,
    );
  });
  it("befejezett és lezárt lapon nincs gomb", () => {
    const kesz = {
      ...alap,
      started: true,
      counts: { ...nulla, BEFORE: 1, AFTER: 1 },
      description: "x",
    };
    assert.equal(maintenanceGate({ ...kesz, finished: true }).canFinish, false);
    assert.deepEqual(maintenanceGate({ ...kesz, closed: true }), {
      canStart: false,
      startHint: null,
      canFinish: false,
      finishHint: null,
    });
    assert.equal(
      maintenanceGate({
        ...alap,
        counts: { ...nulla, BEFORE: 1 },
        closed: true,
      }).canStart,
      false,
    );
  });
});

describe("photoAssetChoice", () => {
  it("egy vagy nulla eszköznél nincs választás, többnél kötelező és csak a lap eszköze lehet", () => {
    assert.deepEqual(photoAssetChoice([], null), { ok: true });
    assert.deepEqual(photoAssetChoice([{ assetId: "a1" }], null), { ok: true });
    const ket = [{ assetId: "a1" }, { assetId: "a2" }];
    assert.equal(photoAssetChoice(ket, null).ok, false);
    assert.equal(photoAssetChoice(ket, "idegen").ok, false);
    assert.deepEqual(photoAssetChoice(ket, "a2"), { ok: true, assetId: "a2" });
  });
});

describe("sor-azonosítók", () => {
  it("ugyanaz a fájl két fázisban két sor; a szerver-kulcs a szerver mintájába fér, és ugyanabból ugyanaz", () => {
    const elotte = maintenancePhotoOperationId({
      worksheetId: "w1",
      phase: "BEFORE",
      uri: "file:///x.jpg",
    });
    const utana = maintenancePhotoOperationId({
      worksheetId: "w1",
      phase: "AFTER",
      uri: "file:///x.jpg",
    });
    assert.notEqual(elotte, utana);
    const kulcs = maintenancePhotoClientKey(elotte);
    assert.match(kulcs, /^wsph-[A-Za-z0-9_.:-]{6,122}$/);
    assert.equal(kulcs.length <= 128, true);
    assert.equal(maintenancePhotoClientKey(elotte), kulcs);
    assert.notEqual(maintenancePhotoClientKey(utana), kulcs);
    assert.notEqual(
      worksheetStepOperationId("w1", "start"),
      worksheetStepOperationId("w1", "finish"),
    );
  });
});

describe("a sorba tett lépés", () => {
  it("a hiányos törzs nem küldhető; a befejezéshez leírás-mező kell", () => {
    assert.equal(readQueuedWorksheetStep("nem json"), null);
    assert.equal(
      readQueuedWorksheetStep(
        JSON.stringify({ step: "start", label: "BIO-1" }),
      ),
      null,
    );
    assert.equal(
      readQueuedWorksheetStep(
        JSON.stringify({
          step: "finish",
          at: "2026-11-30T20:00:00Z",
          label: "BIO-1",
        }),
      ),
      null,
    );
    assert.deepEqual(
      readQueuedWorksheetStep(
        JSON.stringify({
          step: "start",
          at: "2026-11-30T20:00:00Z",
          label: "BIO-1",
        }),
      ),
      { step: "start", at: "2026-11-30T20:00:00Z", label: "BIO-1" },
    );
  });
  it("az összegzés fázisonként számol, és a sorban álló kezdést és befejezést visszaadja", () => {
    const start = { step: "start", at: "2026-11-30T20:00:00Z", label: "BIO-1" };
    const osszeg = summarizeQueuedMaintenance([
      {
        operation: "upload-photo",
        payload_json: JSON.stringify({ uri: "a", phase: "BEFORE" }),
      },
      {
        operation: "upload-photo",
        payload_json: JSON.stringify({ uri: "b", phase: "BEFORE" }),
      },
      { operation: "upload-photo", payload_json: JSON.stringify({ uri: "c" }) },
      { operation: "upload-photo", payload_json: "hibás" },
      { operation: "update", payload_json: JSON.stringify(start) },
    ]);
    assert.deepEqual(osszeg, { photos: { BEFORE: 2 }, start, finish: null });
  });
});
