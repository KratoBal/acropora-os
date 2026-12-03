import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applePassAuthorized, applePassAuthToken } from "./apple-pass-auth.js";

/**
 * THE APPLE PASS'S AUTHENTICATION TOKEN. MI PIROSÍT: ha a token egy másik vevő sorszámán is átmegy, ha egy másik titokkal készült token
 * átmegy, ha a sorszámból kitalálható (nem a titokból jön), ha a fejléc más sémával vagy hiányosan is elfogadott, vagy ha egy rossz
 * hosszú token kivételt dob a hamis helyett.
 */
const SECRET = "s".repeat(40);

describe("apple pass authentication token", () => {
  it("is stable for a serial and secret (an update must not change it)", () => {
    assert.equal(
      applePassAuthToken(SECRET, "VEVO-0001"),
      applePassAuthToken(SECRET, "VEVO-0001"),
    );
  });

  it("differs per serial and per secret, and is long enough not to be guessed", () => {
    const token = applePassAuthToken(SECRET, "VEVO-0001");
    assert.notEqual(token, applePassAuthToken(SECRET, "VEVO-0002"));
    assert.notEqual(token, applePassAuthToken("t".repeat(40), "VEVO-0001"));
    assert.ok(token.length >= 16, "Apple wants at least 16 characters");
    assert.ok(!token.includes("VEVO"), "it must not carry the serial");
  });

  it("accepts only `ApplePass <the token of THIS serial>`", () => {
    const token = applePassAuthToken(SECRET, "VEVO-0001");
    assert.equal(
      applePassAuthorized(SECRET, "VEVO-0001", `ApplePass ${token}`),
      true,
    );
    // another customer's pass, another secret, another scheme, a bare token, nothing
    assert.equal(
      applePassAuthorized(SECRET, "VEVO-0002", `ApplePass ${token}`),
      false,
    );
    assert.equal(
      applePassAuthorized("t".repeat(40), "VEVO-0001", `ApplePass ${token}`),
      false,
    );
    assert.equal(
      applePassAuthorized(SECRET, "VEVO-0001", `Bearer ${token}`),
      false,
    );
    assert.equal(applePassAuthorized(SECRET, "VEVO-0001", token), false);
    assert.equal(applePassAuthorized(SECRET, "VEVO-0001", undefined), false);
    assert.equal(applePassAuthorized(SECRET, "VEVO-0001", "ApplePass "), false);
  });

  it("answers false, not a throw, for a token of the wrong length", () => {
    assert.equal(
      applePassAuthorized(SECRET, "VEVO-0001", "ApplePass x"),
      false,
    );
    assert.equal(
      applePassAuthorized(SECRET, "VEVO-0001", `ApplePass ${"x".repeat(500)}`),
      false,
    );
  });
});
