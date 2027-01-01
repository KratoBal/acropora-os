import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  describePhotoQueueing,
  planPhotosAfterRecord,
  queuePhotosForRecording,
  sendAsRecorder,
} from "./photo-after-record";
import type { SaveOutcome } from "../offline/save-or-queue";

/**
 * A ROGZITESNEK NEGY VEGE VAN, ES A KEP SORSA MIND A NEGYNEL MAS.
 *
 * A ket utolso (`rejected`, `lost`) a veszelyes: ott a kep a kezunkben marad,
 * es ha hallgatunk rola, a szerelo azt hiszi, felment.
 */

const kep = (nev: string) => ({
  uri: `file:///${nev}`,
  name: nev,
  type: "image/jpeg",
});

describe("mi lesz a helyszíni képpel", () => {
  it("MENTETT rögzítésnél a kép MOST megy fel", () => {
    const terv = planPhotosAfterRecord({ type: "saved", id: "eszkoz-1" }, [
      kep("a.jpg"),
    ]);
    assert.deepEqual(terv, {
      type: "upload",
      ownerId: "eszkoz-1",
      files: [kep("a.jpg")],
    });
  });

  it("SORBA KERÜLT rögzítésnél a kép a MŰVELET-AZONOSÍTÓ alá megy", () => {
    /*
      Nem a szerver-oldali eszkoz-azonosito ala: az a felvitel felmenetelekor
      keletkezik, es itt MEG NEM LETEZIK. A muvelet-azonosito koti ossze a
      kettot, amig a szerver-azonosito nincs meg.
    */
    const terv = planPhotosAfterRecord(
      { type: "queued", operationId: "asset-create:V2196:t", message: "" },
      [kep("a.jpg")],
    );
    assert.deepEqual(terv, {
      type: "queue",
      recordingOperationId: "asset-create:V2196:t",
      files: [kep("a.jpg")],
    });
  });

  for (const outcome of [
    { type: "rejected", message: "a szerver elutasította" },
    { type: "lost", message: "a felvitel elveszett" },
  ] as SaveOutcome[]) {
    it(`${outcome.type} rögzítésnél KIMONDJUK, hogy a képnek nincs gazdája`, () => {
      /*
        MI PIROSIT: egy csendes eldobas. A kep ilyenkor sehova nem kerul, es ha
        nem szolunk rola, a szerelo azt hiszi, felment -- a hiba pedig napokkal
        kesobb, mashol derul ki.
      */
      const terv = planPhotosAfterRecord(outcome, [kep("a.jpg")]);
      assert.equal(terv.type, "dropped");
      assert.match(
        terv.type === "dropped" ? terv.message : "",
        /nem jött létre/,
      );
    });
  }

  it("kép NÉLKÜL nincs teendő és nincs mit mondani", () => {
    // ISMERT POZITIV KONTROLL a fentiekhez: e nelkul egy "mindig szol"
    // valtozat is atmenne rajtuk.
    assert.deepEqual(
      planPhotosAfterRecord({ type: "saved", id: "eszkoz-1" }, []),
      { type: "none" },
    );
    assert.deepEqual(
      planPhotosAfterRecord({ type: "lost", message: "elveszett" }, []),
      { type: "none" },
    );
  });
});

describe("a sorba tétel eredménye", () => {
  it("teljes sikernél egy mondat, panasz nélkül", () => {
    assert.match(
      describePhotoQueueing({ queued: 2, failed: 0 }) ?? "",
      /2 fénykép is vár feltöltésre/,
    );
  });

  it("RÉSZLEGES sikernél a kimaradt képet KÜLÖN mondja", () => {
    /*
      EZ AZ ALLITAS A FUGGVENY LETEZESENEK OKA. Egy "3 kep var feltoltesre"
      mondat egy negyedik, elveszett kep mellett is IGAZ lenne -- es epp az a
      kep veszne el csendben, amirol a szerelo azt hiszi, megvan.
    */
    const s = describePhotoQueueing({ queued: 3, failed: 1 });
    assert.match(s ?? "", /3 fénykép vár feltöltésre/);
    assert.match(s ?? "", /1 viszont NEM került a sorba/);
  });

  it("ha EGY sem került be, az nem részleges siker", () => {
    const s = describePhotoQueueing({ queued: 0, failed: 2 });
    assert.match(s ?? "", /2 fényképet NEM sikerült/);
    assert.doesNotMatch(s ?? "", /vár feltöltésre/);
  });

  it("nulla képnél nincs mondat", () => {
    assert.equal(describePhotoQueueing({ queued: 0, failed: 0 }), null);
  });
});

describe("a képek sorba tétele", () => {
  it("minden kép a ROGZITES azonosítója alá kerül, tartalomból képzett kulccsal", async () => {
    /*
      A payload a rogzites MUVELET-azonositojat viszi, nem a szerver-oldali
      eszkoz-azonositot: az a felvitel felmenetelekor keletkezik, es itt meg
      nem letezik. A sor KULCSA a tartalombol szuletik, tehat a ketszer
      megnyomott gomb ugyanazt a sort adja.
    */
    const sorok: { id: string; recording: string }[] = [];
    const r = await queuePhotosForRecording({
      recordingOperationId: "asset-create:V2196:t",
      files: [kep("a.jpg"), kep("b.jpg")],
      createdAt: "2026-09-03T09:00:00Z",
      enqueue: async (input) => {
        sorok.push({
          id: input.id,
          /**
           * A MEZO 2026-09-17 OTA ELHAGYHATO A TIPUSON (egy MAR LETEZO
           * gazdahoz tartozo kep senkire nem var), EZEN AZ UTON VISZONT
           * KOTELEZO: itt a rogzites MEG NEM ment fel.
           *
           * NEM `!`-tal hallgattatom el a fordítót: a hianyzo ertek IGY
           * LATSZANA az alabbi osszevetesben, nev szerint -- egy felkialtojel
           * ugyanezt csendben atengedne.
           */
          recording: input.payload.recordingOperationId ?? "(HIÁNYZIK)",
        });
        return { ok: true, operationId: input.id };
      },
    });
    assert.deepEqual(r, { queued: 2, failed: 0 });
    assert.deepEqual(
      sorok.map((s) => s.recording),
      ["asset-create:V2196:t", "asset-create:V2196:t"],
    );
    // A ket kulcs KULONBOZIK (a fajl utja is benne van), es UGYANAZ a kep
    // ugyanahhoz a rogziteshez ugyanazt adna.
    assert.equal(new Set(sorok.map((s) => s.id)).size, 2);
    assert.match(sorok[0]?.id ?? "", /^asset-photo:asset-create:V2196:t:/);
  });

  it("egy elbukott beszúrás NEM állítja meg a többit, de MEGSZÁMOLJUK", async () => {
    /*
      MI PIROSIT: ha a ciklus az elso hibanal kilepne, vagy ha a bukast
      elnyelnenk. Az elso ket kepet vinne el, a masodik egyet -- es mindketto
      CSENDBEN: a szerelo egy zold mondatot latna.
    */
    const r = await queuePhotosForRecording({
      recordingOperationId: "r1",
      files: [kep("a.jpg"), kep("b.jpg"), kep("c.jpg")],
      createdAt: "2026-09-03T09:00:00Z",
      enqueue: async (input) =>
        input.payload.name === "b.jpg"
          ? { ok: false, error: "tele a lemez" }
          : { ok: true, operationId: input.id },
    });
    assert.deepEqual(r, { queued: 2, failed: 1 });
  });

  it("kép nélkül nem hív semmit", async () => {
    // ISMERT POZITIV KONTROLL a fentiekhez: e nelkul egy "mindig hiv egyet"
    // valtozat is atmenne rajtuk.
    let hivas = 0;
    const r = await queuePhotosForRecording({
      recordingOperationId: "r1",
      files: [],
      createdAt: "2026-09-03T09:00:00Z",
      enqueue: async (input) => {
        hivas += 1;
        return { ok: true, operationId: input.id };
      },
    });
    assert.equal(hivas, 0);
    assert.deepEqual(r, { queued: 0, failed: 0 });
  });
});

// What must fail: a batch sent after the recorder left, a refused batch lost, or a failure swallowed while the recorder is there.
describe("sendAsRecorder", () => {
  const files = ["a", "b", "c"].map((name) => ({
    uri: `file:///${name}.jpg`,
    name: `${name}.jpg`,
    type: "image/jpeg",
  }));
  const run = (over: {
    goneAfter?: number;
    failAt?: number;
    gone?: boolean;
  }) => {
    const sent: string[] = [];
    const queued: { id: string; ownerId: string }[] = [];
    let gone = over.gone ?? false;
    const message = sendAsRecorder({
      entityType: "asset",
      ownerId: "asset-1",
      createdAt: "2027-01-01T10:00:00.000Z",
      batches: files.map((file) => [file]),
      ownerGone: () => gone,
      upload: async (batch) => {
        if (sent.length === over.failAt) {
          if (over.goneAfter !== undefined) gone = true;
          throw new Error("elutasítva");
        }
        sent.push(batch[0]!.name);
        if (sent.length === over.goneAfter) gone = true;
        return batch.length;
      },
      enqueue: async (row) => {
        queued.push({ id: row.id, ownerId: row.ownerId });
        return { ok: true };
      },
    });
    return { message, sent, queued };
  };

  it("sends everything while the recorder is signed in", async () => {
    const r = run({});
    assert.equal(await r.message, "3 fénykép feltöltve.");
    assert.equal(r.queued.length, 0);
  });

  it("stops sending once the recorder is gone, and queues the rest under the record", async () => {
    const r = run({ goneAfter: 1 });
    assert.equal(
      await r.message,
      "1 fénykép feltöltve. 2 fénykép is vár feltöltésre a rögzítés mellett.",
    );
    assert.deepEqual(r.sent, ["a.jpg"]);
    assert.deepEqual(r.queued, [
      { id: "owner-photo:asset:asset-1:file:///b.jpg", ownerId: "asset-1" },
      { id: "owner-photo:asset:asset-1:file:///c.jpg", ownerId: "asset-1" },
    ]);
  });

  it("queues everything when the recorder left before the first upload", async () => {
    const r = run({ gone: true });
    await r.message;
    assert.deepEqual(r.sent, []);
    assert.equal(r.queued.length, 3);
  });

  it("queues the batch that was refused because the session changed under it", async () => {
    const r = run({ failAt: 1, goneAfter: 99 });
    await r.message;
    assert.equal(r.queued.length, 2);
  });

  it("throws a failure while the recorder is still there", async () => {
    const r = run({ failAt: 1 });
    await assert.rejects(r.message, /elutasítva/);
    assert.equal(r.queued.length, 0);
  });
});
