// a class-validator dekorátorai a metaadatot olvassák, amit élesben a `main.ts` telepít
import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";

import { StockCorrectionRequestDto } from "./dto/stock-correction.dto.js";
import {
  StockCorrectionConflict,
  StockCorrectionVariantNotFound,
  stockCorrectionVerdict,
  type StockCorrectionFacts,
} from "./stock-correction.js";
import {
  StockCorrectionService,
  type StockCorrectionTransactionDatabase,
} from "./stock-correction.service.js";

/**
 * ONE VARIANT'S STOCK SET BY HAND: the rules and the request (the writing itself is in stock-correction.integration.spec.ts, on a
 * real database). WHAT TURNS THIS RED: an UNAS-owned, untracked, service, package product or inactive variant allowed; an
 * Acropora-owned one taken over from UNAS refused; a negative or malformed target, a missing reason or a malformed current value
 * accepted; a refusal reaching the caller as anything but 409 with its code (and the current value when it moved), or an unknown
 * variant as anything but 404.
 */
const owned: StockCorrectionFacts = {
  catalogAuthority: "ACROPORA",
  stockTracked: true,
  type: "PHYSICAL",
  isPackageProduct: false,
  variantActive: true,
  newShopOnly: false,
};

describe("stockCorrectionVerdict", () => {
  it("an Acropora-owned, tracked, physical, non-package active variant may be corrected; each other fact refuses with its code", () => {
    assert.equal(stockCorrectionVerdict(owned), null);
    assert.equal(
      stockCorrectionVerdict({ ...owned, catalogAuthority: "UNAS" })?.code,
      "NOT_ACROPORA",
    );
    assert.equal(
      stockCorrectionVerdict({ ...owned, catalogAuthority: null })?.code,
      "NOT_ACROPORA",
    );
    assert.equal(
      stockCorrectionVerdict({ ...owned, stockTracked: false })?.code,
      "NOT_TRACKED",
    );
    assert.equal(
      stockCorrectionVerdict({ ...owned, type: "SERVICE" })?.code,
      "NOT_STOCKED",
    );
    assert.equal(
      stockCorrectionVerdict({ ...owned, isPackageProduct: true })?.code,
      "PACKAGE",
    );
    assert.equal(
      stockCorrectionVerdict({ ...owned, variantActive: false })?.code,
      "INACTIVE_VARIANT",
    );
  });
});

const errorsOf = (body: Record<string, unknown>) =>
  validateSync(plainToInstance(StockCorrectionRequestDto, body)).map(
    (e) => e.property,
  );

// a mistake of a count the old shop does not get is put right one by one; the other refusals stand
describe("stockCorrectionVerdict once the counts go to the new shop only", () => {
  const after = { ...owned, catalogAuthority: "UNAS", newShopOnly: true };
  it("lets an UNAS-owned variant be corrected, and only that is new", () => {
    assert.equal(stockCorrectionVerdict(after), null);
    assert.equal(
      stockCorrectionVerdict({ ...after, catalogAuthority: null })?.code,
      "NOT_ACROPORA",
    );
    assert.equal(
      stockCorrectionVerdict({ ...after, stockTracked: false })?.code,
      "NOT_TRACKED",
    );
    assert.equal(
      stockCorrectionVerdict({ ...after, isPackageProduct: true })?.code,
      "PACKAGE",
    );
  });
});

describe("StockCorrectionRequestDto", () => {
  const ok = {
    variantId: "v1",
    expectedOnHand: "2",
    onHand: "1",
    reason: "ml-ből darab",
  };
  it("accepts decimal text up to six places, a negative current value, and a trimmed reason", () => {
    assert.deepEqual(errorsOf(ok), []);
    assert.deepEqual(
      errorsOf({ ...ok, expectedOnHand: "-1.5", onHand: "20.125" }),
      [],
    );
    assert.equal(
      plainToInstance(StockCorrectionRequestDto, {
        ...ok,
        reason: "  leltár  ",
      }).reason,
      "leltár",
    );
  });
  it("refuses a negative or malformed target, a malformed current value, a number instead of text, and a missing or blank reason", () => {
    assert.deepEqual(errorsOf({ ...ok, onHand: "-1" }), ["onHand"]);
    assert.deepEqual(errorsOf({ ...ok, onHand: "1.1234567" }), ["onHand"]);
    assert.deepEqual(errorsOf({ ...ok, onHand: 1 }), ["onHand"]);
    assert.deepEqual(errorsOf({ ...ok, expectedOnHand: "két" }), [
      "expectedOnHand",
    ]);
    assert.deepEqual(errorsOf({ ...ok, reason: "   " }), ["reason"]);
    assert.deepEqual(
      errorsOf({ variantId: "v1", expectedOnHand: "2", onHand: "1" }),
      ["reason"],
    );
  });
});

const serviceThrowing = (error: unknown) =>
  new StockCorrectionService({
    $transaction: async () => {
      throw error;
    },
  } as unknown as StockCorrectionTransactionDatabase);

const body = plainToInstance(StockCorrectionRequestDto, {
  variantId: "v1",
  expectedOnHand: "2",
  onHand: "1",
  reason: "próba",
});

describe("StockCorrectionService", () => {
  it("a moved stock is 409 STOCK_CORRECTION_STOCK_CHANGED with the current value; a rule refusal is 409 with its code", async () => {
    await assert.rejects(
      serviceThrowing(
        new StockCorrectionConflict("STOCK_CHANGED", "közben változott", "1"),
      ).correct(body, "u1"),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        assert.deepEqual(error.getResponse(), {
          code: "STOCK_CORRECTION_STOCK_CHANGED",
          message: "közben változott",
          currentOnHand: "1",
        });
        return true;
      },
    );
    await assert.rejects(
      serviceThrowing(
        new StockCorrectionConflict("NOT_ACROPORA", "UNAS adja"),
      ).correct(body, "u1"),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        assert.deepEqual(error.getResponse(), {
          code: "STOCK_CORRECTION_NOT_ACROPORA",
          message: "UNAS adja",
        });
        return true;
      },
    );
  });
  it("a barcode as the new stock is 400 with a sentence, before the database is asked", async () => {
    await assert.rejects(
      serviceThrowing(new Error("nem szabad idáig jutnia")).correct(
        { ...body, onHand: "4260119450486" },
        "u1",
      ),
      (error: unknown) => {
        assert.ok(error instanceof BadRequestException);
        assert.match(
          error.message,
          /^A\(z\) 4260119450486 nem lehet darabszám/,
        );
        return true;
      },
    );
  });
  it("an unknown variant is 404; any other error goes through unchanged", async () => {
    await assert.rejects(
      serviceThrowing(new StockCorrectionVariantNotFound()).correct(body, "u1"),
      NotFoundException,
    );
    const other = new Error("adatbázis");
    await assert.rejects(
      serviceThrowing(other).correct(body, "u1"),
      (error: unknown) => error === other,
    );
  });
});
