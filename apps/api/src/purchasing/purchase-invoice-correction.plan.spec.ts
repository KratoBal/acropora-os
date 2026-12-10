import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  planLineCorrections,
  stockDeltasOf,
  type CorrectableLine,
  type CorrectionVariant,
} from "./purchase-invoice-correction.plan.js";

/*
  CORRECTING A RECORDED INVOICE'S LINES (2026-12-10, Luca's half-recorded invoice). What turns this red: a line linked later not receiving its WHOLE quantity; a quantity change moving more
  or less than the difference; a change on an unlinked line moving stock; a product swap on a linked line, a change on a reserved line, a package product, an unclear authority going through;
  the same line twice; nothing changing passing as a correction; two lines of one product not adding up in the movement.
*/
const D = (v: number | string) => new Prisma.Decimal(v);
const line = (over: Partial<CorrectableLine> = {}): CorrectableLine => ({
  id: "l1",
  variantId: null,
  actualQuantity: D(15),
  unit: "db",
  reservations: 0,
  ...over,
});
const variant = (over: Partial<CorrectionVariant> = {}): CorrectionVariant => ({
  sku: "TLF-SVG-30",
  unit: "db",
  catalogAuthority: "UNAS",
  isPackageProduct: false,
  ...over,
});
const variants = (
  entries: Array<[string, CorrectionVariant]> = [["v1", variant()]],
) => new Map(entries);

describe("planLineCorrections", () => {
  it("link: the unlinked line's whole quantity is received for the product (Luca's 30 lines)", () => {
    const [change] = planLineCorrections(
      [line()],
      [{ lineId: "l1", variantId: "v1" }],
      variants(),
    );
    assert.equal(change!.link, true);
    assert.equal(change!.variantId, "v1");
    assert.equal(change!.delta.toString(), "15");
    assert.equal(change!.syncToUnas, true);
    assert.equal(change!.unit, "db");
  });

  it("link together with a new quantity: the NEW quantity is received", () => {
    const [change] = planLineCorrections(
      [line()],
      [{ lineId: "l1", variantId: "v1", actualQuantity: 12 }],
      variants(),
    );
    assert.equal(change!.delta.toString(), "12");
    assert.equal(change!.quantityBefore, "15");
    assert.equal(change!.quantityAfter, "12");
  });

  it("quantity on a linked line: only the DIFFERENCE moves (more is a receipt, less a take-out)", () => {
    const linked = line({ variantId: "v1" });
    const [more] = planLineCorrections(
      [linked],
      [{ lineId: "l1", actualQuantity: 20 }],
      variants(),
    );
    const [less] = planLineCorrections(
      [linked],
      [{ lineId: "l1", actualQuantity: 11 }],
      variants(),
    );
    assert.equal(more!.delta.toString(), "5");
    assert.equal(less!.delta.toString(), "-4");
    assert.equal(more!.link, false);
  });

  it("quantity on an unlinked line: the line changes, nothing moves", () => {
    const [change] = planLineCorrections(
      [line()],
      [{ lineId: "l1", actualQuantity: 9 }],
      variants(),
    );
    assert.equal(change!.delta.toString(), "0");
    assert.equal(change!.variantId, null);
    assert.equal(change!.quantityAfter, "9");
  });

  it("refused: a product swap on a linked line", () => {
    assert.throws(
      () =>
        planLineCorrections(
          [line({ variantId: "v1" })],
          [{ lineId: "l1", variantId: "v2" }],
          variants([
            ["v1", variant()],
            ["v2", variant({ sku: "X" })],
          ]),
        ),
      /már termékhez kötött/,
    );
  });

  it("refused: a quantity change on a line a project holds stock for", () => {
    assert.throws(
      () =>
        planLineCorrections(
          [line({ variantId: "v1", reservations: 1 })],
          [{ lineId: "l1", actualQuantity: 3 }],
          variants(),
        ),
      /projektfoglalás/,
    );
  });

  it("refused: a package product, an unclear authority, an unknown product", () => {
    assert.throws(
      () =>
        planLineCorrections(
          [line()],
          [{ lineId: "l1", variantId: "v1" }],
          variants([["v1", variant({ isPackageProduct: true })]]),
        ),
      /csomagtermék/,
    );
    assert.throws(
      () =>
        planLineCorrections(
          [line()],
          [{ lineId: "l1", variantId: "v1" }],
          variants([["v1", variant({ catalogAuthority: null })]]),
        ),
      /besorolása nem egyértelmű/,
    );
    assert.throws(
      () =>
        planLineCorrections(
          [line()],
          [{ lineId: "l1", variantId: "zzz" }],
          variants(),
        ),
      /ismeretlen termék/,
    );
  });

  it("refused: a line of another invoice, the same line twice, nothing said, a bad quantity", () => {
    assert.throws(
      () =>
        planLineCorrections(
          [line()],
          [{ lineId: "other", variantId: "v1" }],
          variants(),
        ),
      /nem ehhez a számlához/,
    );
    assert.throws(
      () =>
        planLineCorrections(
          [line()],
          [
            { lineId: "l1", variantId: "v1" },
            { lineId: "l1", actualQuantity: 3 },
          ],
          variants(),
        ),
      /kétszer szerepel/,
    );
    assert.throws(
      () => planLineCorrections([line()], [{ lineId: "l1" }], variants()),
      /sem a termék, sem a mennyiség/,
    );
    assert.throws(
      () =>
        planLineCorrections(
          [line()],
          [{ lineId: "l1", actualQuantity: -1 }],
          variants(),
        ),
      /érvénytelen mennyiség/,
    );
  });

  it("refused: nothing changes at all", () => {
    assert.throws(
      () =>
        planLineCorrections(
          [line({ variantId: "v1" })],
          [{ lineId: "l1", actualQuantity: 15 }],
          variants(),
        ),
      /semmi nem változik/,
    );
  });

  it("an ACROPORA product is not pushed to UNAS", () => {
    const [change] = planLineCorrections(
      [line()],
      [{ lineId: "l1", variantId: "v1" }],
      variants([["v1", variant({ catalogAuthority: "ACROPORA" })]]),
    );
    assert.equal(change!.syncToUnas, false);
  });
});

describe("planLineCorrections on a DRAFT (nothing received yet)", () => {
  const draft = { draft: true };
  it("a linked line's product may be swapped, and no change carries a stock difference", () => {
    const [change] = planLineCorrections(
      [line({ variantId: "v1" })],
      [{ lineId: "l1", variantId: "v2" }],
      variants([
        ["v1", variant()],
        ["v2", variant({ sku: "V2" })],
      ]),
      draft,
    );
    assert.equal(change!.variantId, "v2");
    assert.equal(change!.link, true);
    assert.equal(change!.delta.toString(), "0");
    assert.deepEqual(stockDeltasOf([change!]), []);
  });

  it("a quantity change on a linked line, even a reserved one, is a plain edit with no stock difference", () => {
    const [change] = planLineCorrections(
      [line({ variantId: "v1", reservations: 1 })],
      [{ lineId: "l1", actualQuantity: 3 }],
      variants(),
      draft,
    );
    assert.equal(change!.quantityAfter, "3");
    assert.equal(change!.delta.toString(), "0");
    assert.equal(change!.link, false);
  });

  it("link plus quantity on an unlinked line: the line gets the product and the new quantity, nothing to receive yet", () => {
    const [change] = planLineCorrections(
      [line()],
      [{ lineId: "l1", variantId: "v1", actualQuantity: 12 }],
      variants(),
      draft,
    );
    assert.deepEqual(
      [change!.variantId, change!.quantityAfter, change!.delta.toString()],
      ["v1", "12", "0"],
    );
  });

  it("naming the product the line already has is no change; nothing else changing is refused", () => {
    assert.throws(
      () =>
        planLineCorrections(
          [line({ variantId: "v1" })],
          [{ lineId: "l1", variantId: "v1" }],
          variants(),
          draft,
        ),
      /semmi nem változik/,
    );
  });

  it("the rules about the product stay: a package product and an unclear authority are refused on a draft too", () => {
    assert.throws(
      () =>
        planLineCorrections(
          [line()],
          [{ lineId: "l1", variantId: "v1" }],
          variants([["v1", variant({ isPackageProduct: true })]]),
          draft,
        ),
      /csomagtermék/,
    );
    assert.throws(
      () =>
        planLineCorrections(
          [line({ variantId: "v0" })],
          [{ lineId: "l1", variantId: "v1" }],
          variants([
            ["v0", variant()],
            ["v1", variant({ catalogAuthority: null })],
          ]),
          draft,
        ),
      /besorolása nem egyértelmű/,
    );
  });

  it("without the draft option the old rules hold: no swap on a linked line", () => {
    assert.throws(
      () =>
        planLineCorrections(
          [line({ variantId: "v1" })],
          [{ lineId: "l1", variantId: "v2" }],
          variants([
            ["v1", variant()],
            ["v2", variant({ sku: "V2" })],
          ]),
        ),
      /már termékhez kötött/,
    );
  });
});

describe("stockDeltasOf", () => {
  it("two lines of one product add up in one movement line; zero and unlinked changes are left out", () => {
    const planned = planLineCorrections(
      [
        line({ id: "a" }),
        line({ id: "b", actualQuantity: D(5) }),
        line({ id: "c", actualQuantity: D(7) }),
        line({ id: "d", variantId: "v2", actualQuantity: D(4) }),
      ],
      [
        { lineId: "a", variantId: "v1" },
        { lineId: "b", variantId: "v1" },
        { lineId: "c", actualQuantity: 1 },
        { lineId: "d", actualQuantity: 1 },
      ],
      variants([
        ["v1", variant()],
        ["v2", variant({ sku: "V2", catalogAuthority: "ACROPORA" })],
      ]),
    );
    const deltas = stockDeltasOf(planned);
    assert.deepEqual(
      deltas.map((d) => [d.variantId, d.sku, d.delta.toString(), d.syncToUnas]),
      [
        ["v1", "TLF-SVG-30", "20", true],
        ["v2", "V2", "-3", false],
      ],
    );
  });

  it("a product whose lines net to zero is left out", () => {
    const planned = planLineCorrections(
      [
        line({ id: "a", variantId: "v1", actualQuantity: D(10) }),
        line({ id: "b", variantId: "v1", actualQuantity: D(10) }),
      ],
      [
        { lineId: "a", actualQuantity: 15 },
        { lineId: "b", actualQuantity: 5 },
      ],
      variants(),
    );
    assert.deepEqual(stockDeltasOf(planned), []);
  });
});
