import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { lineStockOf } from "./pos-sale.repository.js";
import {
  lineFootprints,
  planPosReturn,
  posReturnedGross,
  posReturnRefusal,
  returnableLines,
  returnLoyalty,
  shownRefusal,
  type EarlierReturn,
  type ReturnPlan,
  type ReturnRedemption,
  type ReturnRequestLine,
  type ReturnSale,
  type ReturnSaleLine,
} from "./pos-return.rules.js";

/*
  THE TILL RETURN'S RULES (card 0beddccf). WHAT TURNS IT RED: an older sale is split between its lines when that is a guess (two
  bundles, a changed bundle, a product that moved nothing); a damaged piece comes back to the stock with a later return; the parts of
  a line do not add up to what was paid or to what was taken; more comes back than was sold.
*/
const d = (value: string | number) => new Prisma.Decimal(value);
const part = (variantId: string, quantity: string | number) => ({
  variantId,
  quantity: d(quantity),
  unit: "db",
});

const simple = { bundle: null, stockTracked: true };
function line(over: Partial<ReturnSaleLine> = {}): ReturnSaleLine {
  return {
    id: "l-1",
    variantId: "a",
    description: "Só",
    quantity: d(1),
    unit: "db",
    lineGross: d(1000),
    stock: [],
    product: simple,
    ...over,
  };
}
function sale(
  lines: ReturnSaleLine[],
  movement: ReturnSale["movement"],
  over: Partial<ReturnSale> = {},
): ReturnSale {
  return {
    orderNumber: "POS-1",
    discountPercent: null,
    totalGross: lines.reduce((sum, row) => sum.plus(row.lineGross), d(0)),
    lines,
    movement,
    redemption: null,
    ...over,
  };
}
const ask = (
  lineId: string,
  quantity: number,
  restock = true,
): ReturnRequestLine => ({ lineId, quantity, restock });

/** The plan as the next return's "earlier", the way the repository stores it. */
function done(plan: ReturnPlan): EarlierReturn {
  assert.ok(plan.ok, plan.ok ? "" : plan.error);
  return {
    lines: plan.lines.map((row) => ({
      saleLineId: row.saleLineId,
      quantity: row.quantity,
      gross: d(row.gross),
    })),
    stock: [
      ...plan.lines.flatMap((row) =>
        row.stock.map((p) => ({ ...p, saleLineId: row.saleLineId })),
      ),
      ...plan.unassignedStock.map((p) => ({ ...p, saleLineId: null })),
    ],
    loyaltyPoints: plan.back.points,
  };
}
/** What goes back to the shelf: the damaged lines' pieces are accounted for, not returned. */
function shelf(plan: ReturnPlan): Record<string, string> {
  assert.ok(plan.ok, plan.ok ? "" : plan.error);
  const back: Record<string, string> = {};
  for (const p of [
    ...plan.lines.filter((row) => row.restock).flatMap((row) => row.stock),
    ...plan.unassignedStock,
  ])
    back[p.variantId] = d(back[p.variantId] ?? 0)
      .plus(p.quantity)
      .toString();
  return back;
}
const error = (plan: ReturnPlan): string => {
  assert.equal(plan.ok, false);
  return plan.ok ? "" : plan.error;
};

describe("planPosReturn: a sale with its own stock record", () => {
  // a bundle (a + 2 b) and one more b on its own: the movement only says b = 3
  const mixed = sale(
    [
      line({
        id: "bundle",
        variantId: "p",
        stock: [part("a", 1), part("b", 2)],
      }),
      line({ id: "single", variantId: "b", stock: [part("b", 1)] }),
    ],
    [part("a", 1), part("b", 3)],
  );

  it("brings back what THAT line took, though the movement has one figure for both", () => {
    const first = planPosReturn({
      sale: mixed,
      earlier: [],
      request: [ask("single", 1)],
    });
    assert.deepEqual(shelf(first), { b: "1" });
    const second = planPosReturn({
      sale: mixed,
      earlier: [done(first)],
      request: [ask("bundle", 1)],
    });
    assert.deepEqual(shelf(second), { a: "1", b: "2" });
  });

  it("does not read today's bundle: a changed make-up changes nothing", () => {
    const changed = {
      ...mixed,
      lines: mixed.lines.map((row) => ({
        ...row,
        product: { bundle: "unresolved" as const, stockTracked: true },
      })),
    };
    assert.deepEqual(
      shelf(
        planPosReturn({
          sale: changed,
          earlier: [],
          request: [ask("bundle", 1)],
        }),
      ),
      { a: "1", b: "2" },
    );
  });

  it("a part of a line that does not divide: the parts still add up to what was taken", () => {
    // 3 bundles took 1 piece of c in all (a third each)
    const thirds = sale(
      [line({ id: "l", quantity: d(3), stock: [part("c", 1)] })],
      [part("c", 1)],
    );
    const earlier: EarlierReturn[] = [];
    let total = d(0);
    for (let i = 0; i < 3; i++) {
      const plan = planPosReturn({
        sale: thirds,
        earlier,
        request: [ask("l", 1)],
      });
      total = total.plus(shelf(plan).c!);
      earlier.push(done(plan));
    }
    assert.equal(total.toString(), "1");
  });

  it("a hand-typed or stock-less line gives back money only", () => {
    const plan = planPosReturn({
      sale: sale([line({ variantId: null, product: null })], []),
      earlier: [],
      request: [ask("l-1", 1)],
    });
    assert.deepEqual(shelf(plan), {});
    assert.equal(plan.ok && plan.totalGross, 1000);
  });
});

describe("planPosReturn: an older sale, from before the stock record", () => {
  const bundleOf = (...parts: ReturnType<typeof part>[]) => ({
    bundle: parts,
    stockTracked: true,
  });
  const old = (product: ReturnSaleLine["product"]) =>
    sale(
      [
        line({ id: "bundle", variantId: "p", product }),
        line({ id: "c", variantId: "c", quantity: d(2) }),
      ],
      [part("a", 1), part("b", 1), part("c", 2)],
    );
  const same = old(bundleOf(part("a", 1), part("b", 1)));
  const changed = old(bundleOf(part("a", 1), part("x", 1)));

  it("one bundle that still adds up is split by line", () => {
    assert.deepEqual(
      shelf(
        planPosReturn({ sale: same, earlier: [], request: [ask("bundle", 1)] }),
      ),
      { a: "1", b: "1" },
    );
  });

  it("a changed or unresolvable bundle: only everything at once, straight from the movement, and nothing can be marked damaged", () => {
    for (const product of [
      changed.lines[0]!.product,
      { bundle: "unresolved" as const, stockTracked: true },
    ]) {
      const s = old(product);
      assert.equal(lineFootprints(s), null);
      const request = [ask("bundle", 1), ask("c", 2)];
      assert.match(
        error(planPosReturn({ sale: s, earlier: [], request: [ask("c", 2)] })),
        /minden megmaradt tétel egyszerre/,
      );
      assert.match(
        error(
          planPosReturn({
            sale: s,
            earlier: [],
            request: [ask("bundle", 1), ask("c", 1)],
          }),
        ),
        /minden megmaradt tétel egyszerre/,
      );
      assert.match(
        error(
          planPosReturn({
            sale: s,
            earlier: [],
            request: [ask("bundle", 1), ask("c", 2, false)],
          }),
        ),
        /Belső felhasználás/,
      );
      assert.deepEqual(
        shelf(planPosReturn({ sale: s, earlier: [], request })),
        {
          a: "1",
          b: "1",
          c: "2",
        },
      );
    }
  });

  it("the bundle changes AFTER a partial return: the rest still comes back, less what is accounted for, the damaged piece included", () => {
    const first = planPosReturn({
      sale: same,
      earlier: [],
      request: [ask("c", 1, false)],
    });
    assert.deepEqual(shelf(first), {});
    const rest = planPosReturn({
      sale: changed,
      earlier: [done(first)],
      request: [ask("bundle", 1), ask("c", 1)],
    });
    // c = 2 was taken, one came back damaged: only ONE goes on the shelf
    assert.deepEqual(shelf(rest), { a: "1", b: "1", c: "1" });
  });

  it("a damaged simple line first, the bundle last: the damaged pieces stay off the shelf", () => {
    const first = planPosReturn({
      sale: same,
      earlier: [],
      request: [ask("c", 2, false)],
    });
    const last = planPosReturn({
      sale: same,
      earlier: [done(first)],
      request: [ask("bundle", 1)],
    });
    assert.deepEqual(shelf(last), { a: "1", b: "1" });
  });

  it("two bundles whose make-up swapped add up, and are still not split", () => {
    const swapped = sale(
      [
        line({ id: "p", variantId: "p", product: bundleOf(part("b", 1)) }),
        line({ id: "q", variantId: "q", product: bundleOf(part("a", 1)) }),
      ],
      [part("a", 1), part("b", 1)],
    );
    assert.equal(lineFootprints(swapped), null);
    // a former bundle, today a simple product the movement does not know, counts as the second one
    const former = sale(
      [
        line({ id: "p", variantId: "p", product: simple }),
        line({
          id: "q",
          variantId: "q",
          product: bundleOf(part("a", 1), part("b", 1)),
        }),
      ],
      [part("a", 1), part("b", 1)],
    );
    assert.equal(lineFootprints(former), null);
  });

  it("without a bundle: by line, and a line that moved nothing brings nothing back", () => {
    const plain = sale(
      [
        line({ id: "a", variantId: "a", quantity: d(2) }),
        line({
          id: "water",
          variantId: "w",
          product: { bundle: null, stockTracked: false },
        }),
        line({ id: "typed", variantId: null, product: null }),
      ],
      [part("a", 2)],
    );
    assert.deepEqual(
      shelf(
        planPosReturn({
          sale: plain,
          earlier: [],
          request: [ask("a", 1), ask("water", 1), ask("typed", 1)],
        }),
      ),
      { a: "1" },
    );
  });
});

describe("planPosReturn: the money and the limits", () => {
  const paid = sale(
    [
      line({
        id: "l",
        quantity: d(3),
        lineGross: d(1000),
        stock: [part("a", 3)],
      }),
      line({
        id: "m",
        variantId: null,
        product: null,
        lineGross: d("500.5"),
      }),
    ],
    [part("a", 3)],
    // 10% off the receipt: 900 + 450.45, 1350 paid in whole forints
    { discountPercent: d(10), totalGross: d("1350.45") },
  );

  it("gives back what was paid, and the last part takes the rounding", () => {
    const earlier: EarlierReturn[] = [];
    const amounts: number[] = [];
    const third = sale(
      [line({ id: "l", quantity: d(3), stock: [part("a", 3)] })],
      [part("a", 3)],
    );
    for (let i = 0; i < 3; i++) {
      const plan = planPosReturn({
        sale: third,
        earlier,
        request: [ask("l", 1)],
      });
      assert.ok(plan.ok);
      amounts.push(plan.totalGross);
      earlier.push(done(plan));
    }
    assert.deepEqual(amounts, [333, 334, 333]);

    const all = planPosReturn({
      sale: paid,
      earlier: [],
      request: [ask("l", 3), ask("m", 1)],
    });
    assert.equal(all.ok && all.totalGross, 1350);
  });

  it("refuses more than is left, an unknown or repeated line, nothing and a quantity that is not one", () => {
    const first = done(
      planPosReturn({ sale: paid, earlier: [], request: [ask("l", 2)] }),
    );
    const plan = (request: ReturnRequestLine[], earlier = [first]) =>
      error(planPosReturn({ sale: paid, earlier, request }));
    assert.match(plan([ask("l", 2)]), /legfeljebb 1 db/);
    assert.match(plan([ask("l", 1), ask("l", 1)]), /csak egyszer/);
    assert.match(plan([ask("nope", 1)]), /nem ennek az eladásnak/);
    assert.match(plan([]), /Legalább egy tétel/);
    for (const quantity of [0, -1, Number.NaN])
      assert.match(plan([ask("l", quantity)]), /pozitív/);
    assert.match(plan([ask("l", 0.1234567)]), /hat tizedes/);
    const rest = done(
      planPosReturn({ sale: paid, earlier: [first], request: [ask("l", 1)] }),
    );
    assert.match(plan([ask("l", 1)], [first, rest]), /már minden darabot/);
  });

  it("the ceiling: a stock record that says more than the movement took is refused, not believed", () => {
    const wrong = sale([line({ stock: [part("a", 5)] })], [part("a", 1)]);
    assert.match(
      error(
        planPosReturn({ sale: wrong, earlier: [], request: [ask("l-1", 1)] }),
      ),
      /több árut tenne vissza/,
    );
  });

  it("returnableLines says what is left and what it is worth", () => {
    const first = done(
      planPosReturn({ sale: paid, earlier: [], request: [ask("l", 1)] }),
    );
    assert.deepEqual(returnableLines(paid, [first]), [
      {
        lineId: "l",
        quantity: "3",
        returnedQuantity: "1",
        returnableQuantity: "2",
        paidGross: "900",
        returnableGross: "600",
      },
      {
        lineId: "m",
        quantity: "1",
        returnedQuantity: "0",
        returnableQuantity: "1",
        paidGross: "450",
        returnableGross: "450",
      },
    ]);
  });
});

describe("posReturnRefusal", () => {
  const facts = {
    orderNumber: "POS-1",
    status: "COMPLETED",
    loyaltyRedeemedPoints: null,
    loyaltyRedeemedHuf: null,
    redemption: null,
  };
  it("a completed sale paid with money only", () => {
    assert.equal(posReturnRefusal(facts), null);
    assert.equal(
      posReturnRefusal({ ...facts, loyaltyRedeemedHuf: d(0) }),
      null,
    );
    assert.match(
      posReturnRefusal({ ...facts, status: "CANCELLED" })!,
      /nincs lezárva/,
    );
  });

  it("a sale paid with points: only when the record of the points fits the sale", () => {
    const withPoints = {
      ...facts,
      loyaltyRedeemedPoints: 250,
      loyaltyRedeemedHuf: d(500),
      redemption: points(250, { pointValueHuf: 2 }),
    };
    assert.equal(posReturnRefusal(withPoints), null);
    assert.match(
      posReturnRefusal({
        ...withPoints,
        redemption: points(250, { ledger: "UNAS", medusaCustomerId: null }),
      })!,
      /régi webshop/,
    );
    for (const redemption of [
      null,
      points(250, { pointValueHuf: 2, state: "UNDONE" }),
      points(249, { pointValueHuf: 2 }),
      points(250, { pointValueHuf: 1 }),
      points(250, { pointValueHuf: 2, medusaCustomerId: null }),
    ])
      assert.match(
        posReturnRefusal({ ...withPoints, redemption })!,
        /nem egyezik/,
        JSON.stringify(redemption),
      );
    // the worth fits, the number of points on the sale does not
    assert.match(
      posReturnRefusal({ ...withPoints, loyaltyRedeemedPoints: 249 })!,
      /nem egyezik/,
    );
  });
});

/*
  A SALE PAID WITH POINTS (card 3b24c63d). WHAT TURNS IT RED: the points are shared by the receipt's unrounded total; the earlier
  returns' points are not counted; a sale whose point was not worth 1 Ft comes back in parts, or keeps a damaged piece from being
  marked; the till gives back what an old page shows.
*/
function points(
  amount: number,
  over: Partial<ReturnRedemption> = {},
): ReturnRedemption {
  return {
    ledger: "MEDUSA",
    state: "COMPLETED",
    points: amount,
    pointValueHuf: 1,
    medusaCustomerId: "cus_1",
    ...over,
  };
}
describe("planPosReturn: a sale paid with points", () => {
  const two = (redemption: ReturnRedemption, over: Partial<ReturnSale> = {}) =>
    sale(
      [
        line({ id: "l", quantity: d(2), lineGross: d(200) }),
        line({ id: "m", variantId: "b", lineGross: d(100) }),
      ],
      [part("a", 2), part("b", 1)],
      { redemption, ...over },
    );
  const backOf = (plan: ReturnPlan) => {
    assert.ok(plan.ok, plan.ok ? "" : plan.error);
    return plan.back;
  };

  it("in parts: each takes the points that are still due, the last one the rest", () => {
    const of = two(points(100));
    const first = planPosReturn({
      sale: of,
      earlier: [],
      request: [ask("l", 1)],
    });
    const second = planPosReturn({
      sale: of,
      earlier: [done(first)],
      request: [ask("m", 1)],
    });
    const last = planPosReturn({
      sale: of,
      earlier: [done(first), done(second)],
      request: [ask("l", 1)],
    });
    assert.deepEqual([first, second, last].map(backOf), [
      { money: 67, points: 33 },
      { money: 67, points: 33 },
      { money: 66, points: 34 },
    ]);
  });

  it("shares by the lines' whole forints: a receipt discount that leaves a fraction does not take a point", () => {
    // 15% off 99 is 84.15; one line, paid with 84 points and nothing else
    const of = sale(
      [line({ id: "l", quantity: d(2), lineGross: d(99) })],
      [part("a", 2)],
      {
        discountPercent: d(15),
        totalGross: d("84.15"),
        redemption: points(84),
      },
    );
    assert.equal(returnLoyalty(of, [])!.paidGross, 84);
    assert.deepEqual(
      backOf(planPosReturn({ sale: of, earlier: [], request: [ask("l", 1)] })),
      { money: 0, points: 42 },
    );
  });

  it("a point that was not worth 1 Ft: only the whole sale at once, and a damaged piece of it still stays off the shelf", () => {
    const of = two(points(50, { pointValueHuf: 2 }));
    assert.equal(returnLoyalty(of, [])!.atOnce, true);
    assert.match(
      error(planPosReturn({ sale: of, earlier: [], request: [ask("l", 2)] })),
      /csak egyben/,
    );
    const whole = planPosReturn({
      sale: of,
      earlier: [],
      request: [ask("l", 2, false), ask("m", 1)],
    });
    assert.deepEqual(backOf(whole), { money: 200, points: 50 });
    assert.deepEqual(shelf(whole), { b: "1" });
  });

  it("a sale paid with money has no points side", () => {
    assert.equal(returnLoyalty(sale([line()], [part("a", 1)]), []), null);
  });

  it("the screen's figures have to be the server's; a money-only sale may come without them", () => {
    const of = two(points(100));
    const back = { money: 67, points: 33 };
    assert.equal(shownRefusal(of, back, back), null);
    for (const shown of [
      undefined,
      { money: 100, points: 0 },
      { money: 67, points: 32 },
      { money: 66, points: 33 },
    ])
      assert.match(shownRefusal(of, back, shown)!, /67 Ft és 33 pont/);
    const money = sale([line()], [part("a", 1)]);
    assert.equal(
      shownRefusal(money, { money: 1000, points: 0 }, undefined),
      null,
    );
    assert.match(
      shownRefusal(
        money,
        { money: 1000, points: 0 },
        { money: 900, points: 0 },
      )!,
      /1000 Ft\./,
    );
  });

  it("the lists say the money that was given back, without the points", () => {
    assert.equal(
      posReturnedGross([
        { totalGross: d(100), loyaltyHuf: d(33) },
        { totalGross: d(50), loyaltyHuf: d(0) },
      ]),
      "117",
    );
    assert.equal(posReturnedGross([]), null);
  });
});

describe("lineStockOf", () => {
  it("sums a component listed twice, and rounds once, to what the column holds", () => {
    const component = (variantId: string, quantityPerSale: string) => ({
      variantId,
      sku: variantId,
      productName: variantId,
      unit: "db",
      quantityPerSale: d(quantityPerSale),
      syncToUnas: false,
    });
    assert.deepEqual(
      lineStockOf({
        quantity: d(3),
        stockComponents: [
          component("a", "1"),
          component("a", "2"),
          component("b", "0.33333333"),
        ],
      }).map((row) => [row.variantId, row.quantity.toString()]),
      [
        ["a", "9"],
        ["b", "1"],
      ],
    );
  });
});
