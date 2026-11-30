import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { assetPhotoClientKey, ownerPhotoOperationId } from "./queue-order";

/*
  AZ ESZKÖZ-DOKUMENTUM SZERVER-KULCSA (barracuda 63979). MI PIROSÍT: ha a kulcs a szerver mintáján (`^[A-Za-z0-9_.:-]{8,128}$`) kívül esne
  (a fájl útja `/`-t visz, a szerver 400-zal örökre elakasztaná a képet); ha ugyanaz a sor nem ugyanazt a kulcsot adná (az online
  próbálkozás és a sorból újraküldött akkor két sor lenne); ha két külön kép egy kulcsra esne.
*/
const MINTA = /^[A-Za-z0-9_.:-]{8,128}$/;

describe("assetPhotoClientKey", () => {
  it("a szerver mintájába fér, ugyanabból ugyanaz, két képből kettő", () => {
    const a = ownerPhotoOperationId({
      entityType: "asset",
      ownerId: "a1",
      uri: "file:///data/user/0/x/kep-1.jpg",
    });
    const b = ownerPhotoOperationId({
      entityType: "asset",
      ownerId: "a1",
      uri: "file:///data/user/0/x/kep-2.jpg",
    });
    assert.match(assetPhotoClientKey(a), MINTA);
    assert.equal(assetPhotoClientKey(a), assetPhotoClientKey(a));
    assert.notEqual(assetPhotoClientKey(a), assetPhotoClientKey(b));
    assert.match(assetPhotoClientKey(a), /^asph-/);
  });
});
