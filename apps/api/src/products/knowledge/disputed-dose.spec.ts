import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { doseStands, type DoseResult } from "./disputed-dose.js";

const DOSE = "1 ml/100 L/day";
const PAGE = "https://gyarto.example.invalid/amino";
const OTHER_PAGE = "https://gyarto.example.invalid/impresszum";
const RULE = "AUTO_V1";

const result = (
  status: string,
  value: string | null = null,
  read: string[] = [PAGE],
): DoseResult => ({
  status,
  value,
  pages: status === "VERIFIED" ? read : [],
  read,
});
const ACCEPTED = result("VERIFIED", DOSE);
const CONFLICT = result("CONFLICTING_SOURCES");
/** The run did not reach the page; it says nothing of the dose. */
const NOT_READ = result("MISSING", null, []);
/** The page was read, and no dose came from it. */
const READ_WITHOUT = result("MISSING");

const byRule = { value: DOSE, acceptedByRule: RULE, pages: [PAGE] };
const byPerson = { ...byRule, acceptedByRule: null };

/*
  A DOSE ONLY THE RULE ACCEPTED, AND A LATER RUN (task t-20261225-vitatott-adag). WHAT TURNS IT RED: a later conflict, another
  value or a page without the dose lets the old one out; a run that could not read the page takes it away, or hides an earlier
  conflict; a person's decision is overruled.
*/
describe("doseStands", () => {
  it("the newest result says the same dose: it stands", () => {
    assert.equal(doseStands(byRule, [ACCEPTED]), true);
    assert.equal(doseStands(byRule, [ACCEPTED, CONFLICT]), true);
  });

  it("the sources disagree now, or say another dose: it does not", () => {
    for (const later of [
      CONFLICT,
      // found on other pages than the dose's own: it still says something
      result("CONFLICTING_SOURCES", null, [OTHER_PAGE]),
      result("VERIFIED", "2 ml/100 L/day"),
      result("UNVERIFIED"),
      result("POSSIBLE_WRONG_VALUE"),
      result("SUGGESTED", DOSE),
    ])
      assert.equal(
        doseStands(byRule, [later, ACCEPTED]),
        false,
        JSON.stringify(later),
      );
  });

  it("the page was read again and gave no dose: it does not", () => {
    assert.equal(doseStands(byRule, [READ_WITHOUT, ACCEPTED]), false);
  });

  it("the page was not read: nothing was learned, the result before it counts", () => {
    assert.equal(doseStands(byRule, [NOT_READ, ACCEPTED]), true);
    // the brand's imprint was read, the product's page was not
    assert.equal(
      doseStands(byRule, [result("MISSING", null, [OTHER_PAGE]), ACCEPTED]),
      true,
    );
    assert.equal(doseStands(byRule, [NOT_READ, CONFLICT, ACCEPTED]), false);
    assert.equal(
      doseStands(byRule, [NOT_READ, NOT_READ, READ_WITHOUT, ACCEPTED]),
      false,
    );
  });

  it("the page moved: the address the newest VERIFIED result stands on is the dose's too", () => {
    const MOVED = "https://gyarto.example.invalid/uj/amino";
    const thereToo = result("VERIFIED", DOSE, [MOVED]);
    const goneThere = result("MISSING", null, [MOVED]);
    assert.equal(doseStands(byRule, [thereToo, ACCEPTED]), true);
    assert.equal(doseStands(byRule, [goneThere, thereToo, ACCEPTED]), false);
    // the page it was accepted from counts on, too
    assert.equal(doseStands(byRule, [READ_WITHOUT, thereToo, ACCEPTED]), false);
    // nobody has ever found the dose there: the page says nothing of it
    assert.equal(doseStands(byRule, [goneThere, ACCEPTED]), true);
  });

  it("one page is one page, with a slash, a query or another case", () => {
    for (const same of [`${PAGE}/`, `${PAGE}?variant=2`, `${PAGE}#adag`])
      assert.equal(
        doseStands(byRule, [result("MISSING", null, [same]), ACCEPTED]),
        false,
        same,
      );
    const accepted = { ...byRule, pages: [`${PAGE}/`] };
    const elsewhere = result("VERIFIED", DOSE, [OTHER_PAGE]);
    assert.equal(doseStands(accepted, [READ_WITHOUT, elsewhere]), false);
  });

  it("with no result that says anything, it does not", () => {
    assert.equal(doseStands(byRule, []), false);
    assert.equal(doseStands(byRule, [NOT_READ]), false);
  });

  it("a person's dose stands, whatever a later run found", () => {
    for (const results of [[], [CONFLICT, ACCEPTED], [READ_WITHOUT]])
      assert.equal(doseStands(byPerson, results), true);
  });
});
