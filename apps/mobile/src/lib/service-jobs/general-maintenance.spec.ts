import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  jobStepOperationId,
  nextGeneralStep,
  readQueuedJobStep,
  serviceWorksheetOperationId,
  showsGeneralMaintenance,
  stepStates,
  summarizeQueuedGeneralMaintenance,
} from "./general-maintenance";

/*
  AZ ÁLTALÁNOS KARBANTARTÁS A TELEFONON (e8d15fd8). MI PIROSÍT: ha a blokk nem GENERAL lapon is megjelenne; ha a sorban váró későbbi lépés
  mellett a korábbiak nyitottnak látszanának (a szerver kitölti őket, murena 63910), vagy a gomb már kész lépést kínálna; ha a lépés vagy a
  szerviz-munkalap sor-azonosítója két külön dolgot egy sorra ejtene; ha egy idegen lap szerviz-munkalapja beleszámítana.
*/
const ures = {
  removedAt: null,
  atServiceAt: null,
  reinstalledAt: null,
  commissionedAt: null,
};

describe("showsGeneralMaintenance", () => {
  it("csak GENERAL fajtájú karbantartási lapon", () => {
    assert.equal(
      showsGeneralMaintenance({
        kind: "MAINTENANCE",
        maintenanceKind: "GENERAL",
      }),
      true,
    );
    assert.equal(
      showsGeneralMaintenance({
        kind: "MAINTENANCE",
        maintenanceKind: "PREVENTIVE",
      }),
      false,
    );
    assert.equal(showsGeneralMaintenance({ kind: "MAINTENANCE" }), false);
    assert.equal(
      showsGeneralMaintenance({ kind: "REPAIR", maintenanceKind: "GENERAL" }),
      false,
    );
  });
});

describe("stepStates és nextGeneralStep", () => {
  it("üres lapon az első lépés jön", () => {
    const s = stepStates(ures, {});
    assert.equal(nextGeneralStep(s), "REMOVED");
    assert.deepEqual(s.REMOVED, { state: "open" });
  });
  it("a szerver ideje kész, a következő a sorrendben utána jövő", () => {
    const s = stepStates(
      {
        ...ures,
        removedAt: "2026-11-30T20:00:00Z",
        atServiceAt: "2026-11-30T21:00:00Z",
      },
      {},
    );
    assert.equal(s.AT_SERVICE.state, "done");
    assert.equal(nextGeneralStep(s), "REINSTALLED");
  });
  it("a sorban váró későbbi lépés a korábbiakat is várónak mutatja, a gomb utána jön", () => {
    const s = stepStates(null, { REINSTALLED: "2026-11-30T22:00:00Z" });
    assert.deepEqual(s.REMOVED, {
      state: "queued",
      at: "2026-11-30T22:00:00Z",
    });
    assert.deepEqual(s.AT_SERVICE, {
      state: "queued",
      at: "2026-11-30T22:00:00Z",
    });
    assert.deepEqual(s.REINSTALLED, {
      state: "queued",
      at: "2026-11-30T22:00:00Z",
    });
    assert.equal(nextGeneralStep(s), "COMMISSIONED");
  });
  it("ha mind megvan, nincs gomb", () => {
    const s = stepStates(
      {
        removedAt: "a",
        atServiceAt: "b",
        reinstalledAt: "c",
        commissionedAt: "d",
      },
      {},
    );
    assert.equal(nextGeneralStep(s), null);
  });
});

describe("sor-azonosítók és a sor összegzése", () => {
  it("lépésenként és eszközönként külön sor", () => {
    assert.notEqual(
      jobStepOperationId("j1", "REMOVED"),
      jobStepOperationId("j1", "AT_SERVICE"),
    );
    assert.notEqual(
      serviceWorksheetOperationId({
        jobId: "j1",
        assetId: "a1",
        uri: "file:///x.jpg",
      }),
      serviceWorksheetOperationId({
        jobId: "j1",
        assetId: "a2",
        uri: "file:///x.jpg",
      }),
    );
  });
  it("a hiányos lépés-törzs nem küldhető", () => {
    assert.equal(readQueuedJobStep("{"), null);
    assert.equal(
      readQueuedJobStep(JSON.stringify({ step: "LOST", at: "x", label: "y" })),
      null,
    );
    assert.equal(
      readQueuedJobStep(JSON.stringify({ step: "REMOVED", label: "y" })),
      null,
    );
  });
  it("csak ennek a lapnak a szerviz-munkalapjai számítanak", () => {
    const sum = summarizeQueuedGeneralMaintenance(
      [
        {
          payload_json: JSON.stringify({
            step: "AT_SERVICE",
            at: "t",
            label: "KL-1",
          }),
        },
      ],
      [
        {
          payload_json: JSON.stringify({
            uri: "a",
            documentType: "SERVICE_WORKSHEET",
            serviceJobId: "j1",
          }),
        },
        {
          payload_json: JSON.stringify({
            uri: "b",
            documentType: "SERVICE_WORKSHEET",
            serviceJobId: "j2",
          }),
        },
        { payload_json: JSON.stringify({ uri: "c" }) },
      ],
      "j1",
    );
    assert.deepEqual(sum, { steps: { AT_SERVICE: "t" }, serviceWorksheets: 1 });
  });
});
