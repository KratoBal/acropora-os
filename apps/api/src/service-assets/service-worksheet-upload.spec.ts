import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { serviceWorksheetUploadRefusal } from "./service-worksheet-upload.js";

/**
 * A SZERVIZ MUNKALAP FELTÖLTÉSÉNEK SZABÁLYA (kártya e8d15fd8). MI PIROSÍT: ha a partner-oldali kérő feltöltheti; ha a lap nélküli feltöltés átmegy; ha egy eszköz, amelyik nem a laphoz tartozik, átmegy;
 * ha más fajtához is megadható a karbantartási lap (az értelmetlen mezőt elutasítjuk, nem hallgatjuk el).
 */
const base = {
  type: "SERVICE_WORKSHEET",
  serviceJobId: "job-1",
  internal: true,
  assetOnJob: true,
};

describe("serviceWorksheetUploadRefusal", () => {
  it("a belső író a laphoz tartozó eszközre feltöltheti", () => {
    assert.equal(serviceWorksheetUploadRefusal(base), null);
  });

  it("partner-oldali kérő nem tölthet fel szerviz munkalapot", () => {
    assert.equal(
      serviceWorksheetUploadRefusal({ ...base, internal: false }),
      "NOT_INTERNAL",
    );
  });

  it("lap nélkül nem megy, és a nem a laphoz tartozó eszköz sem", () => {
    assert.equal(
      serviceWorksheetUploadRefusal({ ...base, serviceJobId: undefined }),
      "MISSING_JOB",
    );
    assert.equal(
      serviceWorksheetUploadRefusal({ ...base, assetOnJob: false }),
      "ASSET_NOT_ON_JOB",
    );
  });

  it("más fajtához a karbantartási lap nem adható meg, lap nélkül viszont szabad", () => {
    assert.equal(
      serviceWorksheetUploadRefusal({ ...base, type: "OTHER" }),
      "JOB_WITHOUT_SERVICE_WORKSHEET",
    );
    assert.equal(
      serviceWorksheetUploadRefusal({
        ...base,
        type: "OTHER",
        serviceJobId: null,
      }),
      null,
    );
  });
});
