import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { nextStoredExpiry, refreshStoredExpiry } from "./sliding-expiry";
import type { StoredSession } from "./types";

/*
  A CSÚSZTATOTT LEJÁRAT A FEJLÉCBŐL (35a48fd7). MI PIROSÍT: ha egy kilépés vagy fiókváltás utáni késő válasz (más token) visszaírná a
  munkamenetet; ha egy régebbi, lassú válasz visszafelé mozdítaná a lejáratot; ha érvénytelen fejléc íródna; ha változatlan értéknél is írna
  a titok-tárba; ha a frissítés a session többi mezőjét (felhasználó, ellenőrzés ideje) elejtené.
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

describe("refreshStoredExpiry", () => {
  it("csak mozdulásnál ír, és a többi mezőt megtartja", async () => {
    const irasok: StoredSession[] = [];
    const store = {
      getSession: async () => stored,
      saveSession: async (session: StoredSession) => {
        irasok.push(session);
      },
    };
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
    assert.deepEqual(irasok, [
      { ...stored, expiresAt: "2027-01-30T00:00:00.000Z" },
    ]);
  });
});
