import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { Prisma } from "@acropora/database";

import {
  CANCEL_QUESTION_CODE,
  cancelQuantities,
  cancelQuestion,
} from "./cancel-after-count.js";
import { CancelPurchaseInvoiceDto } from "./dto/cancel-purchase-invoice.dto.js";

const at = (day: number) => new Date(Date.UTC(2027, 0, day, 12));
const effect = (variantId: string, quantity: number, day: number) => ({
  variantId,
  quantity: new Prisma.Decimal(quantity),
  postedAt: at(day),
});
const read = (
  effects: Parameters<typeof cancelQuantities>[0],
  counts: Record<string, number>,
) =>
  Object.fromEntries(
    [
      ...cancelQuantities(
        effects,
        new Map(Object.entries(counts).map(([id, day]) => [id, at(day)])),
      ),
    ].map(([id, value]) => [
      id,
      [
        value.net.toNumber(),
        value.sinceCount.toNumber(),
        value.countedAt?.getUTCDate() ?? null,
      ],
    ]),
  );

describe("what a cancel may take back after a stock count", () => {
  it("only the goods booked in before the product's own count are the count's", () => {
    assert.deepEqual(
      read(
        [
          effect("before", 5, 2),
          effect("after", 5, 7),
          effect("uncounted", 5, 2),
        ],
        { before: 5, after: 5 },
      ),
      { before: [5, 0, 5], after: [5, 5, null], uncounted: [5, 5, null] },
    );
  });

  it("a correction after the count is on top of the counted stock; one before it is in the count", () => {
    assert.deepEqual(
      read(
        [
          effect("more", 5, 2),
          effect("more", 2, 7),
          effect("less", 5, 2),
          effect("less", -2, 3),
        ],
        { more: 5, less: 5 },
      ),
      { more: [7, 2, 5], less: [3, 0, 5] },
    );
  });

  it("goods taken out again before the count leave nothing to ask about", () => {
    assert.deepEqual(
      read([effect("v", 5, 2), effect("v", -5, 3), effect("v", 4, 7)], {
        v: 5,
      }),
      { v: [4, 4, null] },
    );
  });

  it("the question names the products and the last count's day, three names at most", () => {
    const body = (names: string[]) =>
      cancelQuestion(
        names.map((name, index) => ({ name, countedAt: at(4 + index) })),
      ).getResponse() as { code: string; message: string };
    assert.deepEqual(body(["Só", "Szén"]), {
      code: CANCEL_QUESTION_CODE,
      message:
        "A számla felvétele óta leltár volt (2027. 01. 05.), és a számla 2 termékének készletét már az adja, amit ott számoltatok: Só, Szén. Elment ez az áru a leltár óta, például visszaküldtétek?",
    });
    assert.match(
      body(["A", "B", "C", "D", "E"]).message,
      /: A, B, C és még 2\./,
    );
  });

  it("the answer is a real yes or no: a text is refused, a missing one is allowed", () => {
    const errors = (countedGoodsLeft: unknown) =>
      validateSync(
        plainToInstance(CancelPurchaseInvoiceDto, {
          reason: "Rossz számla",
          ...(countedGoodsLeft === undefined ? {} : { countedGoodsLeft }),
        }),
      ).length;
    assert.deepEqual(
      [errors(undefined), errors(true), errors(false), errors("false")],
      [0, 0, 0, 1],
    );
  });
});
