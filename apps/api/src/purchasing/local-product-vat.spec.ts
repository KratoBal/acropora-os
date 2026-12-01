import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { localProductVatRate } from "./local-product-vat.js";

/*
  A SZÁMLASORBÓL FELVETT ÚJ TERMÉK ÁFA-KULCSA (kártya f95615b5, acrobot 64395). MI PIROSÍT: ha a kézzel beírt kulcsot a
  származtatott felülírja; ha egy EU-s (fordított adózású) számla termékei kulcsot kapnak; ha a NAV-számla terméke a
  számla-szintű kulcsot kapja a saját sora helyett; ha a nulla vagy a hiányzó kulcs helyére kitalált kulcs kerül.
*/
const rate = (input: Parameters<typeof localProductVatRate>[0]) =>
  localProductVatRate(input)?.toString() ?? null;

describe("localProductVatRate", () => {
  it("a typed rate wins, even zero", () => {
    assert.equal(
      rate({
        explicit: 5,
        source: "HU_NAV",
        invoiceVatRate: 27,
        navLineVatRate: 27,
      }),
      "5",
    );
    assert.equal(
      rate({
        explicit: 0,
        source: "HU_MANUAL",
        invoiceVatRate: 27,
        navLineVatRate: null,
      }),
      "0",
    );
  });

  it("a NAV invoice gives its line's own rate, not the invoice's", () => {
    assert.equal(
      rate({
        explicit: undefined,
        source: "HU_NAV",
        invoiceVatRate: 27,
        navLineVatRate: 5,
      }),
      "5",
    );
    assert.equal(
      rate({
        explicit: undefined,
        source: "HU_NAV",
        invoiceVatRate: 27,
        navLineVatRate: null,
      }),
      null,
    );
  });

  it("a manual domestic invoice gives the invoice's one rate; an EU invoice gives none", () => {
    assert.equal(
      rate({
        explicit: undefined,
        source: "HU_MANUAL",
        invoiceVatRate: 27,
        navLineVatRate: null,
      }),
      "27",
    );
    assert.equal(
      rate({
        explicit: undefined,
        source: "EU",
        invoiceVatRate: 27,
        navLineVatRate: 27,
      }),
      null,
    );
  });

  it("CONTROL: a zero or missing derived rate stays empty, never a guess", () => {
    assert.equal(
      rate({
        explicit: null,
        source: "HU_NAV",
        invoiceVatRate: 27,
        navLineVatRate: 0,
      }),
      null,
    );
    assert.equal(
      rate({
        explicit: undefined,
        source: "HU_MANUAL",
        invoiceVatRate: 0,
        navLineVatRate: null,
      }),
      null,
    );
    assert.equal(
      rate({
        explicit: undefined,
        source: "HU_MANUAL",
        invoiceVatRate: undefined,
        navLineVatRate: null,
      }),
      null,
    );
  });
});
