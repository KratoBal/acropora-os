import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { nextStoredExpiry, refreshStoredExpiry } from "./sliding-expiry";
import { createSerialQueue } from "./serial-queue";
import type { StoredSession } from "./types";

/*
  A CSÚSZTATOTT LEJÁRAT A FEJLÉCBŐL (35a48fd7). MI PIROSÍT: ha egy kilépés vagy fiókváltás utáni késő válasz (más token) visszaírná a
  munkamenetet; ha egy régebbi, lassú válasz visszafelé mozdítaná a lejáratot; ha érvénytelen fejléc íródna; ha változatlan értéknél is írna
  a titok-tárba; ha a frissítés a session többi mezőjét (felhasználó, ellenőrzés ideje) elejtené; ha egy kilépés az olvasás és az írás közé férne.
*/
const stored: StoredSession = {
  token: "tok-1",
  expiresAt: "2026-12-30T10:00:00.000Z",
  lastVerifiedAt: "2026-11-30T10:00:00.000Z",
};

describe("nextStoredExpiry", () => {
  it("előre mozdít, ha a token a tárolt", () => {
    assert.equal(
      nextStoredExpiry({
        stored,
        requestToken: "tok-1",
        header: "2026-12-30T22:00:00.000Z",
      }),
      "2026-12-30T22:00:00.000Z",
    );
  });
  it("más token, hiányzó vagy érvénytelen fejléc: nincs írás", () => {
    assert.equal(
      nextStoredExpiry({
        stored,
        requestToken: "tok-2",
        header: "2027-01-30T00:00:00.000Z",
      }),
      null,
    );
    assert.equal(
      nextStoredExpiry({
        stored,
        requestToken: null,
        header: "2027-01-30T00:00:00.000Z",
      }),
      null,
    );
    assert.equal(
      nextStoredExpiry({ stored, requestToken: "tok-1", header: null }),
      null,
    );
    assert.equal(
      nextStoredExpiry({ stored, requestToken: "tok-1", header: "holnap" }),
      null,
    );
    assert.equal(
      nextStoredExpiry({
        stored: null,
        requestToken: "tok-1",
        header: "2027-01-30T00:00:00.000Z",
      }),
      null,
    );
  });
  it("visszafelé és helyben nem mozdít", () => {
    assert.equal(
      nextStoredExpiry({
        stored,
        requestToken: "tok-1",
        header: "2026-12-29T00:00:00.000Z",
      }),
      null,
    );
    assert.equal(
      nextStoredExpiry({
        stored,
        requestToken: "tok-1",
        header: stored.expiresAt,
      }),
      null,
    );
  });
});

function fakeStore(kezdo: StoredSession | null, olvasasKesleltetes = 0) {
  const sorban = createSerialQueue();
  const allapot = { session: kezdo, irasok: 0 };
  // az olvasás az INDÍTÁSKOR kapja az értéket, és csak a válasz késik (mint a titok-tár natív hívásánál)
  const olvas = async () => {
    const ertek = allapot.session;
    await new Promise((r) => setTimeout(r, olvasasKesleltetes));
    return ertek;
  };
  return {
    allapot,
    updateSession: (
      next: (current: StoredSession | null) => StoredSession | null,
    ) =>
      sorban(async () => {
        const uj = next(await olvas());
        if (!uj) return false;
        allapot.session = uj;
        allapot.irasok += 1;
        return true;
      }),
    clearSession: () =>
      sorban(async () => {
        allapot.session = null;
      }),
  };
}

describe("refreshStoredExpiry", () => {
  it("csak mozdulásnál ír, és a többi mezőt megtartja", async () => {
    const store = fakeStore(stored);
    assert.equal(
      await refreshStoredExpiry(store, "tok-1", stored.expiresAt),
      false,
    );
    assert.equal(
      await refreshStoredExpiry(store, "tok-2", "2027-01-30T00:00:00.000Z"),
      false,
    );
    assert.equal(
      await refreshStoredExpiry(store, "tok-1", "2027-01-30T00:00:00.000Z"),
      true,
    );
    assert.equal(store.allapot.irasok, 1);
    assert.deepEqual(store.allapot.session, {
      ...stored,
      expiresAt: "2027-01-30T00:00:00.000Z",
    });
  });

  it("az olvasás és az írás közé eső kilépés után nem ír vissza munkamenetet (barracuda 63950)", async () => {
    /*
      MI PIROSÍT: ha a frissítés nem a tároló soros láncán olvas és ír. Akkor a lassú olvasás alatt lefutó kilépés után a frissítés a RÉGI
      tokenes munkamenetet írná vissza, és a telefon kilépés után is belépettnek látszana.
    */
    const store = fakeStore(stored, 20);
    const frissites = refreshStoredExpiry(
      store,
      "tok-1",
      "2027-01-30T00:00:00.000Z",
    );
    const kilepes = store.clearSession();
    await Promise.all([frissites, kilepes]);
    assert.equal(store.allapot.session, null);
  });
});
