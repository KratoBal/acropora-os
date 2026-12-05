import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AssetDeletionBlockers } from "@acropora/types";

import type { RetainedDocument } from "../documents/document-retention-guard.js";
import { assetDeletionRefusal } from "./asset-deletion.js";

// the retained list is a required parameter; every case below that is not about it passes none
const refusalOf = (
  blockers: AssetDeletionBlockers,
  retained: readonly RetainedDocument[] = [],
) => assetDeletionRefusal(blockers, retained);

const none = {
  serviceJobs: 0,
  maintenanceSheets: 0,
  worksheetLines: 0,
  childAssets: 0,
  operationsTemplates: 0,
};

describe("assetDeletionRefusal", () => {
  it("üres eszközre nincs visszatartás", () => {
    assert.equal(refusalOf(none), null);
  });

  /**
   * A HAROM AG KULON ALLITAST KAP, ES EZ NEM ALAPOSSAG.
   *
   * Egy osszevont "van rajta valami" ellenorzes eseten mind a harom eset
   * ugyanazt a valaszt adna, tehat egyetlen teszt SEM tudna megkulonboztetni
   * oket: ha valaki elrontja a munkalap-agat, a hibajegyre irt allitas zolden
   * fedne el. Kulon szamlalokkal mindegyik ag onalloan tud elbukni.
   */
  it("mindegyik feltétel ÖNMAGÁBAN visszatart", () => {
    assert.match(refusalOf({ ...none, serviceJobs: 1 }) ?? "", /hibajegy/);
    // a karbantartási lap NEM hibajegy (acrobot 56109): saját szó, és a hibajegy szó nem áll benne
    const maintenance = refusalOf({ ...none, maintenanceSheets: 1 }) ?? "";
    assert.match(maintenance, /1 karbantartási lap/);
    assert.doesNotMatch(maintenance, /hibajegy/);
    assert.match(
      refusalOf({ ...none, worksheetLines: 1 }) ?? "",
      /munkalapsor/,
    );
    assert.match(refusalOf({ ...none, childAssets: 1 }) ?? "", /alárendelt/);
    // az üzemeltetési napló sablonja (task os-uzemeltetesi-naplo, barracuda #2497): a kivezetett is akadály, és ezt kimondja
    assert.match(
      refusalOf({ ...none, operationsTemplates: 1 }) ?? "",
      /1 üzemeltetési naplósablon \(a kivezetett is\)/,
    );
  });

  /** A visszautasitas MEGMONDJA, mi tartja vissza, nem csak azt, hogy valami. */
  it("több feltétel esetén MINDEGYIKET megnevezi", () => {
    const message =
      refusalOf({
        serviceJobs: 2,
        maintenanceSheets: 6,
        worksheetLines: 3,
        childAssets: 4,
        operationsTemplates: 5,
      }) ?? "";
    assert.match(message, /2 hibajegy/);
    assert.match(message, /6 karbantartási lap/);
    assert.match(message, /3 munkalapsor/);
    assert.match(message, /4 alárendelt/);
    assert.match(message, /5 üzemeltetési naplósablon/);
  });

  /**
   * A NEGATIV SZAM NEM ENGED AT. Egy szamlalo elvben nem lehet negativ, de a
   * feltetel `> 0` alakja miatt egy `>= 0`-ra atirt valtozat csendben mindent
   * atengedne -- ez az allitas az, ami ezt megfogja.
   */
  it("csak a NULLA jelent szabad utat", () => {
    assert.equal(refusalOf({ ...none, serviceJobs: 0 }), null);
    assert.notEqual(refusalOf({ ...none, serviceJobs: 1 }), null);
  });
  it("a megőrzés alatt álló dokumentum tilt, megnevezi a dokumentumot és az okot, és a többi akadály mellett is szól", () => {
    const retained = [
      {
        id: "d1",
        fileName: "szamla.pdf",
        reason: "örök megőrzésű, nem jár le",
        held: false,
        retentionClass: "PERMANENT",
        retentionUntil: null,
      },
    ];
    const alone = refusalOf(none, retained) ?? "";
    // one colon, the file name and why; no class code, no raw id (acrobot 66517)
    assert.equal(
      alone,
      "Az eszköz nem törölhető, mert megőrzés alatt álló dokumentum tartozik hozzá: „szamla.pdf” (örök megőrzésű, nem jár le).",
    );
    const together = refusalOf({ ...none, childAssets: 1 }, retained) ?? "";
    assert.equal(
      together,
      "Az eszköz nem törölhető, mert tartozik hozzá: 1 alárendelt eszköz. Ezenkívül megőrzés alatt álló dokumentum tartozik hozzá: „szamla.pdf” (örök megőrzésű, nem jár le).",
    );
    assert.equal(refusalOf(none, []), null);
  });
});
