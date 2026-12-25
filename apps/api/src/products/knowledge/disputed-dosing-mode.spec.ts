import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { modeAllowsDose } from "./disputed-dosing-mode.js";

const PERSON = null;
const RULE = "AUTO_V1";
const fact = (
  status: string,
  value: string | null,
  acceptedByRule: string | null,
) => ({ status, value, acceptedByRule });
const result = (status: string, value: string | null) => ({ status, value });
const CONFLICT = result("CONFLICTING_SOURCES", null);

/*
  A DISPUTED MODE TAKES THE DOSE AWAY (card f492ae16). WHAT TURNS IT RED: a conflict read as "no mode recorded"; a mode the
  accept rule left to a person not looked at; a person's decision overruled by the conflict they resolved.
*/
describe("modeAllowsDose", () => {
  it("nothing known of the mode, or FIXED: the dose may be said", () => {
    for (const [f, latest] of [
      [null, null],
      [null, result("VERIFIED", "FIXED")],
      [null, result("SUGGESTED", "FIXED")],
      [fact("VERIFIED", "FIXED", RULE), result("VERIFIED", "FIXED")],
      [fact("VERIFIED", "FIXED", RULE), null],
      [fact("SUGGESTED", "FIXED", PERSON), result("SUGGESTED", "FIXED")],
    ] as const)
      assert.equal(
        modeAllowsDose(f, latest),
        true,
        JSON.stringify([f, latest]),
      );
  });

  it("the sources disagree: not, accepted as a conflict or not", () => {
    assert.equal(modeAllowsDose(null, CONFLICT), false);
    assert.equal(
      modeAllowsDose(fact("CONFLICTING_SOURCES", null, PERSON), CONFLICT),
      false,
    );
    // accepted as a conflict: a later run without it does not settle it
    assert.equal(
      modeAllowsDose(fact("CONFLICTING_SOURCES", null, PERSON), null),
      false,
    );
  });

  it("another mode, or an unproven one, that nobody has accepted: not", () => {
    for (const latest of [
      result("VERIFIED", "TEST_DEPENDENT"),
      result("SUGGESTED", "TEST_DEPENDENT"),
      result("VERIFIED", "NO_DATA"),
      result("UNVERIFIED", null),
      result("POSSIBLE_WRONG_VALUE", null),
      result("UNVERIFIED", "FIXED"),
    ])
      assert.equal(modeAllowsDose(null, latest), false, JSON.stringify(latest));
  });

  it("an accepted other mode: not, a suggested one too", () => {
    for (const status of ["VERIFIED", "SUGGESTED"])
      assert.equal(
        modeAllowsDose(fact(status, "TEST_DEPENDENT", PERSON), null),
        false,
      );
  });

  it("a person's FIXED settles the conflict it was picked from; the rule's does not settle a later one", () => {
    assert.equal(
      modeAllowsDose(fact("VERIFIED", "FIXED", PERSON), CONFLICT),
      true,
    );
    assert.equal(
      modeAllowsDose(fact("VERIFIED", "FIXED", RULE), CONFLICT),
      false,
    );
  });
});
