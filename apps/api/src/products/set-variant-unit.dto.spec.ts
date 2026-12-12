// a class-validator dekorátorai a metaadatot olvassák, amit élesben a `main.ts` telepít
import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";

import { SetProductStockTrackedDto } from "./dto/set-product-stock-tracked.dto.js";
import { SetVariantUnitDto } from "./dto/set-variant-unit.dto.js";

/**
 * A MÉRTÉKEGYSÉG ÉS A KÉSZLETKEZELÉS BEMENETE (kártya 94f8e5d0, acrobot 71040). MI PIROSÍT: ha az üres, a csak szóközt tartalmazó, a 16 karakternél hosszabb vagy a nem szöveges
 * mértékegység átmegy; ha a nem logikai készletkezelés-érték (szöveg, szám, hiányzó) átmegy; ha a rendes értékek elakadnak.
 */
const unitInvalid = (body: Record<string, unknown>) =>
  validateSync(plainToInstance(SetVariantUnitDto, body)).length > 0;
const stockInvalid = (body: Record<string, unknown>) =>
  validateSync(plainToInstance(SetProductStockTrackedDto, body)).length > 0;

describe("SetVariantUnitDto", () => {
  it("takes a short non-blank unit", () => {
    for (const unit of ["db", "l", "alkalom", "0123456789abcdef"])
      assert.equal(unitInvalid({ unit }), false, unit);
  });
  it("refuses a blank, an over-long, a non-text and a missing unit", () => {
    for (const unit of ["", "   ", "0123456789abcdefg", 5, null, true])
      assert.equal(unitInvalid({ unit }), true, String(unit));
    assert.equal(unitInvalid({}), true);
  });
});

describe("SetProductStockTrackedDto", () => {
  it("takes true and false only", () => {
    for (const stockTracked of [true, false])
      assert.equal(stockInvalid({ stockTracked }), false);
    for (const stockTracked of ["true", 1, 0, null])
      assert.equal(stockInvalid({ stockTracked }), true, String(stockTracked));
    assert.equal(stockInvalid({}), true);
  });
});
