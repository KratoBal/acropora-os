import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/*
  THE UNAS POINTS REACH THE TILL (c6607f50). The sale, the lookup and the scheduler ask for `PosLoyaltyUnasService` with
  `@Optional()`, so a missing wiring is no start-up error: the till would quietly stay on the webshop ledger, and the service specs,
  which hand the service to the constructors, would stay green. WHAT TURNS THIS RED: the POS module no longer providing the service,
  or any of the three asking for it by its TYPE (a `Pick<...>` type leaves only `Object` for Nest, and `@Optional()` then injects
  nothing). Reads the source without its comments; it proves the lines, not a running app.
*/
const code = (path: string): string =>
  readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("the till gets the UNAS points service", () => {
  it("the POS module provides it, with the UNAS port and the UNAS module", () => {
    const module = code("src/pos/pos.module.ts");
    assert.match(
      module,
      /providers:\s*\[[\s\S]*\bPosLoyaltyUnasService\b[\s\S]*\]/,
    );
    assert.match(
      module,
      /provide:\s*UNAS_POINTS_PORT,\s*useExisting:\s*UnasPointsAdapter/,
    );
    assert.match(module, /imports:\s*\[[^\]]*\bUnasImportModule\b[^\]]*\]/);
  });

  for (const file of [
    "src/pos/pos-sale.service.ts",
    "src/pos/pos-loyalty.service.ts",
    "src/pos/pos-loyalty.scheduler.ts",
  ])
    it(`${file} asks for it by its token`, () => {
      assert.match(
        code(file),
        /@Optional\(\)\s*@Inject\(PosLoyaltyUnasService\)\s*private readonly unas\b/,
      );
    });
});

describe("the scheduler gets the point reversal service (d21d0594)", () => {
  it("the POS module provides it, and the scheduler asks for it by its token", () => {
    assert.match(
      code("src/pos/pos.module.ts"),
      /providers:\s*\[[\s\S]*\bPosLoyaltyReversalService\b[\s\S]*\]/,
    );
    assert.match(
      code("src/pos/pos-loyalty.scheduler.ts"),
      /@Optional\(\)\s*@Inject\(PosLoyaltyReversalService\)\s*private readonly reversals\b/,
    );
  });
});
