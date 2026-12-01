// a class-validator dekorátorai a metaadatot olvassák, amit élesben a `main.ts` telepít
import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";

import { SetVariantVatRateDto } from "./dto/set-variant-vat-rate.dto.js";

/**
 * A VÁLTOZAT ÁFA-KULCSA (kártya f95615b5, acrobot 64432): csak a pénztár kulcsai (27, 18, 5), vagy null. MI PIROSÍT: ha
 * egy szabad szám, egy szöveges kulcs, a 0 vagy a hiányzó mező átmegy; ha a három kulcs vagy a törlés elakad.
 */
const hibas = (body: Record<string, unknown>) =>
  validateSync(plainToInstance(SetVariantVatRateDto, body)).length > 0;

describe("SetVariantVatRateDto", () => {
  it("takes the till's three rates, and null to clear", () => {
    for (const vatRate of [27, 18, 5, null])
      assert.equal(hibas({ vatRate }), false, String(vatRate));
  });

  it("refuses a free number, a text rate, zero and a missing field", () => {
    for (const vatRate of [0, 20, 27.5, "27", "AAM", -5])
      assert.equal(hibas({ vatRate }), true, String(vatRate));
    assert.equal(hibas({}), true);
  });
});
