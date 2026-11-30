import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  packageEntryFileName,
  serviceJobPackageZip,
  uniqueEntryNames,
} from "./service-job-package-zip.js";

/**
 * A CSOMAG BEJEGYZÉSNEVEI EGYEDIEK (barracuda, #3087 a megjegyzés). MI PIROSÍT: ha két azonos nevű bejegyzés marad (kibontáskor felülírnák egymást); ha az első név is változik; ha a kis- és nagybetűs
 * ütközés átmegy; ha a szerviz munkalap neve útvonal-elválasztót vihet a ZIP-be.
 */
describe("uniqueEntryNames", () => {
  it("az első előfordulás marad, az ütköző ` (2)`, ` (3)` kiegészítést kap a kiterjesztés előtt", () => {
    assert.deepEqual(
      uniqueEntryNames(["szerviz.pdf", "szerviz.pdf", "szerviz.pdf", "ms.jpg"]),
      ["szerviz.pdf", "szerviz (2).pdf", "szerviz (3).pdf", "ms.jpg"],
    );
  });

  it("bármilyen kiterjesztéssel, kis- és nagybetűtől függetlenül ütközik", () => {
    assert.deepEqual(
      uniqueEntryNames(["Kép.JPG", "kép.jpg", "noext", "noext"]),
      ["Kép.JPG", "kép (2).jpg", "noext", "noext (2)"],
    );
  });

  it("az egyedi nevek változatlanok", () => {
    assert.deepEqual(uniqueEntryNames(["a.pdf", "b.pdf"]), ["a.pdf", "b.pdf"]);
  });
});

describe("serviceJobPackageZip", () => {
  it("két azonos nevű bejegyzésből két külön nevű lesz a csomagban", () => {
    const zip = serviceJobPackageZip([
      { name: "szerviz.pdf", bytes: Buffer.from("A") },
      { name: "szerviz.pdf", bytes: Buffer.from("B") },
    ]);
    assert.ok(zip.includes(Buffer.from("szerviz.pdf")));
    assert.ok(zip.includes(Buffer.from("szerviz (2).pdf")));
  });
});

describe("packageEntryFileName", () => {
  it("az útvonal-elválasztó aláhúzás lesz, a ZIP nem utasítja el a nevet", () => {
    const name = packageEntryFileName("szerviz-munkalap-", "ujj/..\\x.pdf");
    assert.equal(name, "szerviz-munkalap-ujj_.._x.pdf");
    assert.doesNotThrow(() =>
      serviceJobPackageZip([{ name, bytes: Buffer.from("A") }]),
    );
  });
});
