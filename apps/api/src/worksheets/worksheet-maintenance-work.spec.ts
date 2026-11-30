import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  finishDecision,
  finishTime,
  photoAsset,
  redrawsIssuedSheet,
  workStepTime,
} from "./worksheet-maintenance-work.js";
import { sheetPhotoGroups } from "./worksheet-sheet-content.js";

/*
  A KARBANTARTÁS A TELEFONON (kártya 593d8014; döntések: acrobot 63878, murena 63875). MI PIROSÍT: ha a sorból később beérkező kezdés a
  szerver idejét kapja a telefoné helyett, vagy a jövőbe mutató idő átmegy; ha a befejezés a kezdés elé eshet; ha egy idegen eszköz
  azonosítója a lapra kerülhet, vagy több eszköznél a szerver találgat; ha a befejezés Utána fotó, kezdés vagy leírás nélkül átmegy, vagy egy
  lezárt verzió leírását írná; ha az aláírt lap automatikusan újrarajzolódna; ha a régi, fázis nélküli fotók alcímet kapnának (a régi lapok
  PDF-je megváltozna), vagy a fázisok nem a munka sorrendjében jönnének.
*/
const now = new Date("2026-11-30T22:00:00.000Z");

describe("workStepTime / finishTime", () => {
  it("a telefon ideje marad, ha a múltban van", () => {
    assert.equal(
      workStepTime("2026-11-30T20:15:00.000Z", now).toISOString(),
      "2026-11-30T20:15:00.000Z",
    );
  });
  it("hiányzó vagy érvénytelen időnél a szerver ideje", () => {
    assert.equal(workStepTime(undefined, now), now);
    assert.equal(workStepTime("nem dátum", now), now);
  });
  it("a jövőbe mutató időt a mostanira vágja", () => {
    assert.equal(workStepTime("2026-12-01T09:00:00.000Z", now), now);
  });
  it("a befejezés nem lehet a kezdés előtt", () => {
    const started = new Date("2026-11-30T21:00:00.000Z");
    assert.equal(
      finishTime("2026-11-30T20:00:00.000Z", started, now).toISOString(),
      started.toISOString(),
    );
    assert.equal(
      finishTime("2026-11-30T21:30:00.000Z", started, now).toISOString(),
      "2026-11-30T21:30:00.000Z",
    );
  });
});

describe("photoAsset", () => {
  it("a választott eszköz csak a lap eszközei közül jöhet", () => {
    assert.deepEqual(photoAsset(["a1", "a2"], "a2", "BEFORE"), {
      ok: true,
      assetId: "a2",
    });
    assert.deepEqual(photoAsset(["a1", "a2"], "idegen", "BEFORE"), {
      ok: false,
    });
    assert.deepEqual(photoAsset([], "a1", undefined), { ok: false });
  });
  it("egy eszközös lapon a fázisos kép magától az eszközhöz kötődik", () => {
    assert.deepEqual(photoAsset(["a1"], undefined, "AFTER"), {
      ok: true,
      assetId: "a1",
    });
  });
  it("több eszköznél és fázis nélküli képnél nincs találgatás", () => {
    assert.deepEqual(photoAsset(["a1", "a2"], undefined, "AFTER"), {
      ok: true,
      assetId: null,
    });
    assert.deepEqual(photoAsset(["a1"], undefined, undefined), {
      ok: true,
      assetId: null,
    });
  });
});

describe("finishDecision", () => {
  const draft = {
    id: "v1",
    status: "DRAFT",
    closedAt: null,
    description: null,
  };
  const base = {
    startedAt: new Date("2026-11-30T21:00:00.000Z"),
    afterPhotoCount: 1,
    requestedDescription: "Szűrőcsere, tisztítás." as string | undefined,
    version: draft as {
      id: string;
      status: string;
      closedAt: string | null;
      description: string | null;
    },
  };
  it("a kért leírás a piszkozat verzióba megy", () => {
    assert.deepEqual(finishDecision(base), {
      ok: true,
      draftVersion: { id: "v1", description: "Szűrőcsere, tisztítás." },
    });
  });
  it("kezdés, Utána fotó és leírás nélkül nem fejezhető be", () => {
    assert.deepEqual(finishDecision({ ...base, startedAt: null }), {
      ok: false,
      reason: "NOT_STARTED",
    });
    assert.deepEqual(finishDecision({ ...base, afterPhotoCount: 0 }), {
      ok: false,
      reason: "NO_AFTER_PHOTO",
    });
    assert.deepEqual(finishDecision({ ...base, requestedDescription: "   " }), {
      ok: false,
      reason: "NO_DESCRIPTION",
    });
  });
  it("a verzióban már meglévő leírás elég, és nem íródik felül üressel", () => {
    assert.deepEqual(
      finishDecision({
        ...base,
        requestedDescription: undefined,
        version: { ...draft, description: "Korábban írt leírás" },
      }),
      { ok: true, draftVersion: null },
    );
  });
  it("lezárt verzió leírását nem írja; leírás nélkül ott sem fejezhető be", () => {
    const closed = {
      ...draft,
      status: "AWAITING_SIGNATURE",
      closedAt: "2026-11-30T21:40:00.000Z",
    };
    assert.deepEqual(finishDecision({ ...base, version: closed }), {
      ok: false,
      reason: "NO_DESCRIPTION",
    });
    assert.deepEqual(
      finishDecision({
        ...base,
        version: { ...closed, description: "A lezáráskori leírás" },
      }),
      { ok: true, draftVersion: null },
    );
  });
});

describe("redrawsIssuedSheet", () => {
  it("csak fázisos kép, lezárt és nem aláírt verzió", () => {
    const closed = { status: "AWAITING_SIGNATURE", closedAt: "2026-11-30" };
    assert.equal(redrawsIssuedSheet("AFTER", closed), true);
    assert.equal(redrawsIssuedSheet(undefined, closed), false);
    assert.equal(
      redrawsIssuedSheet("AFTER", { status: "DRAFT", closedAt: null }),
      false,
    );
    assert.equal(
      redrawsIssuedSheet("AFTER", { status: "SIGNED", closedAt: "2026-11-30" }),
      false,
    );
  });
});

describe("sheetPhotoGroups", () => {
  it("fázis nélküli képek: egy csoport, alcím nélkül (a régi lapok rajza nem változik)", () => {
    const photos = [{ id: 1 }, { id: 2, phase: null }];
    assert.deepEqual(sheetPhotoGroups(photos), [{ title: null, photos }]);
    assert.deepEqual(sheetPhotoGroups([]), []);
  });
  it("fázisos képek a munka sorrendjében, a fázis nélküliek Egyéb alatt a végén", () => {
    const groups = sheetPhotoGroups([
      { id: 1, phase: "AFTER" as const },
      { id: 2, phase: null },
      { id: 3, phase: "BEFORE" as const },
      { id: 4, phase: "REPLACED_PARTS" as const },
      { id: 5, phase: "BEFORE" as const },
    ]);
    assert.deepEqual(
      groups.map((group) => [group.title, group.photos.map((p) => p.id)]),
      [
        ["Előtte", [3, 5]],
        ["Cserélt alkatrészek", [4]],
        ["Utána", [1]],
        ["Egyéb", [2]],
      ],
    );
  });
});
