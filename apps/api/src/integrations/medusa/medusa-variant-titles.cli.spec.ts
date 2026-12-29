import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { variantNameOf } from "../../orders/webshop-orders/webshop-line-variant.js";
import { isOnlyDefaultOption } from "./medusa-default-variant.js";
import { runVariantTitles } from "./medusa-variant-titles.cli.js";

const DEFAULT = [{ title: "Kivitel", values: [{ value: "Alap" }] }];
const product = (
  id: string,
  title: string,
  variantTitles: string[],
  options = DEFAULT,
) => ({
  id,
  title,
  options,
  variants: variantTitles.map((t, i) => ({ id: `${id}_v${i}`, title: t })),
});

/*
  FAILS IF: the dry run writes; a matching name is rewritten; a product with a real choice has a variant renamed; a
  second page is not read; a failed write is silent.
*/
describe("medusa:variant-titles", () => {
  const PRODUCTS = [
    product("a", "Aqua Light 200 W", ["Rena 150W"]),
    product("b", "Red Sea 20 kg", ["Red Sea 20 kg"]),
    product("c", "Heater", ["150 W", "200 W"]),
    product(
      "d",
      "Pump",
      ["5 m"],
      [{ title: "Méret", values: [{ value: "5 m" }] }],
    ),
    product("e", "New name", ["Old name"]),
  ];
  const run = async (apply: boolean, fail = false) => {
    const writes: unknown[] = [];
    let output = "";
    const code = await runVariantTitles(
      apply,
      {
        listProductVariantNames: async (offset, limit) => ({
          products: PRODUCTS.slice(offset, offset + limit),
          count: PRODUCTS.length,
        }),
        updateVariantTitle: async (p, v, title) => {
          if (fail && p === "a") throw new Error("502");
          writes.push([p, v, title]);
        },
      },
      { stdout: (s) => (output += s), stderr: (s) => (output += s) },
      2,
    );
    return { code, writes, output };
  };

  it("lists and writes nothing without --apply", async () => {
    const dry = await run(false);
    assert.deepEqual(dry.writes, []);
    assert.equal(dry.code, 0);
    assert.match(dry.output, /a: "Rena 150W" -> "Aqua Light 200 W"/);
    assert.match(dry.output, /átírandó változatnév: 2/);
  });

  it("renames only the stale default variants", async () => {
    const applied = await run(true);
    assert.deepEqual(applied.writes, [
      ["a", "a_v0", "Aqua Light 200 W"],
      ["e", "e_v0", "New name"],
    ]);
    assert.equal(applied.code, 0);
  });

  it("says which write failed, goes on, and ends with an error", async () => {
    const failed = await run(true, true);
    assert.equal(failed.code, 1);
    assert.deepEqual(failed.writes, [["e", "e_v0", "New name"]]);
    assert.match(failed.output, /a: HIBA: 502/);
  });
});

describe("a line of a product with nothing to choose", () => {
  const line = (options: typeof DEFAULT | null) => ({
    product_title: "Aqua Light 200 W",
    variant_title: "Rena 150W",
    variant: options ? { product: { options } } : null,
  });

  it("names no variant on the order page and the invoice", () => {
    assert.equal(variantNameOf(line(DEFAULT)), null);
  });

  it("keeps a chosen variant, and falls back to the names when the variant is gone", () => {
    assert.equal(
      variantNameOf(
        line([
          { title: "Kivitel", values: [{ value: "Alap" }, { value: "Pro" }] },
        ]),
      ),
      "Rena 150W",
    );
    assert.equal(variantNameOf(line(null)), "Rena 150W");
    assert.equal(isOnlyDefaultOption([]), false);
  });
});
