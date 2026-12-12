import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  stockTrackingVerdict,
  unitChangeVerdict,
  type LocalProductFacts,
} from "./local-product-stock-rules.js";

/*
  A KÉSZLETKEZELÉS ÉS A MÉRTÉKEGYSÉG ÁTÍRÁSA (acrobot 71040, kártya 94f8e5d0). MI PIROSÍT: ha a UNAS-termék vagy az átvett termék átírható lenne; ha a készletes termék készlettel vagy mozgással
  kikapcsolható lenne; ha a pénztárban már eladott, készlet nélküli termék készletkezelt lehetne; ha a mértékegység készlet mellett átírható lenne; ha a tiltás indoka üres lenne; ha az
  egyértelmű eset (üres, mozgás nélküli termék) is tiltott lenne; ha az azonos érték átkapcsolása hibát adna.
*/
const local = (over: Partial<LocalProductFacts> = {}): LocalProductFacts => ({
  origin: "LOCAL",
  catalogAuthority: "ACROPORA",
  hasNonZeroStock: false,
  movementLines: 0,
  posSaleLines: 0,
  ...over,
});

const code = (verdict: ReturnType<typeof stockTrackingVerdict>) =>
  verdict.allowed ? "ok" : verdict.code;

describe("stockTrackingVerdict", () => {
  it("only an OS-created Acropora product may be switched", () => {
    for (const facts of [
      local({ origin: "UNAS" }),
      local({ origin: null }),
      local({ catalogAuthority: "UNAS" }),
      local({ catalogAuthority: null }),
    ]) {
      assert.equal(code(stockTrackingVerdict(facts, true, false)), "NOT_LOCAL");
      assert.equal(unitChangeVerdict(facts).allowed, false);
    }
  });

  it("switching off is clear only with no stock, no reservation and no movement", () => {
    assert.equal(code(stockTrackingVerdict(local(), true, false)), "ok");
    assert.equal(
      code(stockTrackingVerdict(local({ hasNonZeroStock: true }), true, false)),
      "HAS_STOCK",
    );
    assert.equal(
      code(stockTrackingVerdict(local({ movementLines: 3 }), true, false)),
      "HAS_MOVEMENTS",
    );
    // a készlet a mozgásnál előbb szól: az a teendő az első
    assert.equal(
      code(
        stockTrackingVerdict(
          local({ hasNonZeroStock: true, movementLines: 3 }),
          true,
          false,
        ),
      ),
      "HAS_STOCK",
    );
  });

  it("switching on is clear only while the product was never sold at the till", () => {
    assert.equal(code(stockTrackingVerdict(local(), false, true)), "ok");
    // a készletmozgás a bekapcsolást nem akadályozza (készlet nélkül nem keletkezett), a pénztári eladás igen
    assert.equal(
      code(stockTrackingVerdict(local({ movementLines: 2 }), false, true)),
      "ok",
    );
    assert.equal(
      code(stockTrackingVerdict(local({ posSaleLines: 1 }), false, true)),
      "SOLD_WITHOUT_STOCK",
    );
  });

  it("an unchanged value is allowed whatever the facts are", () => {
    const busy = local({
      hasNonZeroStock: true,
      movementLines: 9,
      posSaleLines: 9,
    });
    assert.equal(code(stockTrackingVerdict(busy, true, true)), "ok");
    assert.equal(code(stockTrackingVerdict(busy, false, false)), "ok");
  });

  it("every refusal says why, in Hungarian, and names the way out where there is one", () => {
    const refusals = [
      stockTrackingVerdict(local({ hasNonZeroStock: true }), true, false),
      stockTrackingVerdict(local({ movementLines: 1 }), true, false),
      stockTrackingVerdict(local({ posSaleLines: 1 }), false, true),
      unitChangeVerdict(local({ hasNonZeroStock: true })),
      unitChangeVerdict(local({ origin: "UNAS" })),
    ];
    for (const verdict of refusals) {
      assert.equal(verdict.allowed, false);
      if (!verdict.allowed) assert.ok(verdict.message.length > 40);
    }
    const hasStock = stockTrackingVerdict(
      local({ hasNonZeroStock: true }),
      true,
      false,
    );
    assert.ok(!hasStock.allowed && /leltárral/.test(hasStock.message));
  });
});

describe("unitChangeVerdict", () => {
  it("is free on an empty product and refused with stock or reservation", () => {
    assert.equal(unitChangeVerdict(local()).allowed, true);
    // a mozgás maga nem akadály: a mozgás-sor a saját egységét hordozza, a készlet nulla
    assert.equal(unitChangeVerdict(local({ movementLines: 5 })).allowed, true);
    const refused = unitChangeVerdict(local({ hasNonZeroStock: true }));
    assert.ok(!refused.allowed && refused.code === "HAS_STOCK");
  });
});
