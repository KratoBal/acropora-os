import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  nativeSchemeFor,
  resolveColorScheme,
  statusBarStyleFor,
} from "./theme-preference";

describe("resolveColorScheme", () => {
  it("explicit light/dark választás felülír mindent", () => {
    assert.equal(
      resolveColorScheme({ preference: "light", system: "dark" }),
      "light",
    );
    assert.equal(
      resolveColorScheme({ preference: "dark", system: "light" }),
      "dark",
    );
  });

  it("'system' választásnál a rendszer állása dönt", () => {
    assert.equal(
      resolveColorScheme({ preference: "system", system: "light" }),
      "light",
    );
    assert.equal(
      resolveColorScheme({ preference: "system", system: "dark" }),
      "dark",
    );
  });

  it("még el nem mentett választásnál (null) is a rendszer dönt", () => {
    assert.equal(
      resolveColorScheme({ preference: null, system: "light" }),
      "light",
    );
  });

  /**
   * KALIBRÁCIÓ: ha az alapértelmezés "light" lenne, ez az állítás "light"-ot
   * adna -- pont azt az esetet fedi, amikor sem a mentett választás, sem a
   * rendszer nem tudható.
   */
  it("teljesen ismeretlen rendszer-állásnál a sötét az alapértelmezés", () => {
    assert.equal(
      resolveColorScheme({ preference: null, system: null }),
      "dark",
    );
    assert.equal(
      resolveColorScheme({ preference: "system", system: null }),
      "dark",
    );
  });
});

describe("statusBarStyleFor: az ikonok a háttérrel ellentétesek", () => {
  it("sötét sémán világos ikonok, világoson sötétek", () => {
    assert.equal(statusBarStyleFor("dark"), "light");
    assert.equal(statusBarStyleFor("light"), "dark");
  });

  it("a mentett világos választás sötét rendszeren is sötét ikonokat ad (a kezdőlap ÉS a push-olt képernyők ugyanezt kapják)", () => {
    const scheme = resolveColorScheme({ preference: "light", system: "dark" });
    assert.equal(statusBarStyleFor(scheme), "dark");
  });
});

describe("nativeSchemeFor: az ablak natív stílusa az app választását követi", () => {
  it("explicit light/dark választásnál azt adja át (a világos app sötét rendszeren is világos állapotsávot kap)", () => {
    assert.equal(nativeSchemeFor("light"), "light");
    assert.equal(nativeSchemeFor("dark"), "dark");
  });

  it("'system' vagy még be nem töltött választásnál unspecified: a rendszer saját állását követi", () => {
    assert.equal(nativeSchemeFor("system"), "unspecified");
    assert.equal(nativeSchemeFor(null), "unspecified");
  });

  it("a hatályos séma és a natív stílus nem mondhat ellent a választásnak: ha az app világos, a natív sem sötét", () => {
    for (const system of ["light", "dark", null] as const) {
      const scheme = resolveColorScheme({ preference: "light", system });
      assert.equal(scheme, nativeSchemeFor("light"));
    }
  });
});
