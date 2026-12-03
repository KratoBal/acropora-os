import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { PosController } from "./pos.controller.js";
import type { PosInternalUseService } from "./pos-internal-use.service.js";
import type { PosLoyaltyReversalService } from "./pos-loyalty-reversal.service.js";
import type { PosLoyaltyUnasService } from "./pos-loyalty-unas.service.js";
import type { PosLoyaltyService } from "./pos-loyalty.service.js";
import type { PosProductSearchService } from "./pos-product-search.service.js";
import type { PosSaleService } from "./pos-sale.service.js";

function permissionsFor(method: (...args: never[]) => unknown) {
  return Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method);
}

describe("PosController permissions", () => {
  it("requires orders.view to search products and read sales", () => {
    assert.deepEqual(permissionsFor(PosController.prototype.searchProducts), [
      PERMISSIONS.ORDERS_VIEW,
    ]);
    assert.deepEqual(permissionsFor(PosController.prototype.listSales), [
      PERMISSIONS.ORDERS_VIEW,
    ]);
    assert.deepEqual(permissionsFor(PosController.prototype.getSale), [
      PERMISSIONS.ORDERS_VIEW,
    ]);
  });

  it("the DIVERGED UNAS redemption closes by hand only with orders.manage, with a note of at least 10 characters (e295215d)", async () => {
    assert.deepEqual(
      permissionsFor(PosController.prototype.resolveRedemption),
      [PERMISSIONS.ORDERS_MANAGE],
    );
    const { validate } = await import("class-validator");
    const { plainToInstance } = await import("class-transformer");
    const { ResolvePosRedemptionDto } =
      await import("./dto/resolve-pos-redemption.dto.js");
    const errors = async (note: unknown) =>
      (await validate(plainToInstance(ResolvePosRedemptionDto, { note })))
        .length;
    assert.equal(await errors("rovid"), 1);
    // ten spaces around one letter is not a note: the length is measured after the trim
    assert.equal(await errors(`          x          `), 1);
    assert.equal(await errors(undefined), 1);
    assert.equal(await errors("x".repeat(501)), 1);
    assert.equal(await errors("A webshopban kezzel javitottam."), 0);
    const calls: unknown[] = [];
    const controller = new PosController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        resolveDiverged: async (...args: unknown[]) => {
          calls.push(args);
          return { id: "red-1", state: "UNDONE", reason: "RESOLVED_BY_HAND" };
        },
      } as never,
    );
    await controller.resolveRedemption(
      "red-1",
      { note: "A webshopban kezzel javitottam." },
      { id: "user-9" } as never,
    );
    assert.deepEqual(calls, [
      ["red-1", "user-9", "A webshopban kezzel javitottam."],
    ]);
  });

  it("requires orders.manage to record a new sale", () => {
    assert.deepEqual(permissionsFor(PosController.prototype.createSale), [
      PERMISSIONS.ORDERS_MANAGE,
    ]);
  });

  it("the internal use (card ec51e614): the same rights as a sale, view to read, manage to record", () => {
    assert.deepEqual(
      [
        permissionsFor(PosController.prototype.listInternalUses),
        permissionsFor(PosController.prototype.getInternalUse),
        permissionsFor(PosController.prototype.createInternalUse),
      ],
      [
        [PERMISSIONS.ORDERS_VIEW],
        [PERMISSIONS.ORDERS_VIEW],
        [PERMISSIONS.ORDERS_MANAGE],
      ],
    );
  });

  // card ada14a7c: the monthly view reads with the right to read; it is declared before `:id`, or "summary" would match as an id
  it("the internal-use summary needs orders.view and comes before the :id route", () => {
    assert.deepEqual(
      permissionsFor(PosController.prototype.internalUseSummary),
      [PERMISSIONS.ORDERS_VIEW],
    );
    const order = Object.getOwnPropertyNames(PosController.prototype);
    assert.ok(
      order.indexOf("internalUseSummary") < order.indexOf("getInternalUse"),
      order.join(", "),
    );
  });
});

describe("PosController customer lookup (e295215d, 3rd slice)", () => {
  it("is read with orders.view, like the product search", () => {
    assert.deepEqual(permissionsFor(PosController.prototype.lookupCustomer), [
      PERMISSIONS.ORDERS_VIEW,
    ]);
  });

  const controllerWith = (found: unknown) =>
    new PosController(
      {} as PosProductSearchService,
      {} as PosSaleService,
      {} as PosInternalUseService,
      { lookup: async () => found } as unknown as PosLoyaltyService,
      {} as unknown as PosLoyaltyUnasService,
      {} as unknown as PosLoyaltyReversalService,
    );

  it("answers the customer the number names, and 404 for an unknown number", async () => {
    const customer = {
      id: "c1",
      customerNumber: "VEVO-1",
      name: "Teszt Vevő",
      email: "teszt@example.com",
      loyaltyBalance: 120,
    };
    assert.deepEqual(
      await controllerWith(customer).lookupCustomer({ number: "vevo-1" }),
      customer,
    );
    await assert.rejects(
      () => controllerWith(null).lookupCustomer({ number: "nincs" }),
      /Nincs ilyen vevőszám/,
    );
  });
});

describe("PosController delegation", () => {
  it("passes the current user's id when recording a sale", async () => {
    let capturedUserId: string | undefined;
    const controller = new PosController(
      {} as PosProductSearchService,
      {
        createSale: async (_input: unknown, userId: string) => {
          capturedUserId = userId;
          return {
            detail: {},
            stockWarnings: [],
            successCount: 0,
            failedCount: 0,
          };
        },
      } as unknown as PosSaleService,
      {} as PosInternalUseService,
      {} as PosLoyaltyService,
      {} as unknown as PosLoyaltyUnasService,
      {} as unknown as PosLoyaltyReversalService,
    );

    await controller.createSale({ paymentMethod: "CASH", lines: [] }, {
      id: "user-42",
    } as never);

    assert.equal(capturedUserId, "user-42");
  });

  it("passes the q query param through to the search service", async () => {
    let capturedQuery: string | undefined;
    const controller = new PosController(
      {
        search: async (q: string | undefined) => {
          capturedQuery = q;
          return [];
        },
      } as unknown as PosProductSearchService,
      {} as PosSaleService,
      {} as PosInternalUseService,
      {} as PosLoyaltyService,
      {} as unknown as PosLoyaltyUnasService,
      {} as unknown as PosLoyaltyReversalService,
    );

    await controller.searchProducts({ q: "reef" });

    assert.equal(capturedQuery, "reef");
  });

  it("passes the current user's id when recording an internal use (card ec51e614)", async () => {
    let captured: unknown[] = [];
    const controller = new PosController(
      {} as PosProductSearchService,
      {} as PosSaleService,
      {
        create: async (input: unknown, userId: string) => {
          captured = [input, userId];
          return { detail: {}, stockWarnings: [] };
        },
      } as unknown as PosInternalUseService,
      {} as PosLoyaltyService,
      {} as unknown as PosLoyaltyUnasService,
      {} as unknown as PosLoyaltyReversalService,
    );
    const input = { note: "x", lines: [{ variantId: "v", quantity: 1 }] };
    await controller.createInternalUse(input, { id: "user-7" } as never);
    assert.deepEqual(captured, [input, "user-7"]);
  });
});

describe("PosController: the UNAS points issues (c6607f50)", () => {
  it("hands the service's list on, behind orders.manage", async () => {
    const issues = [{ salesOrderId: "s1", state: "DIVERGED" }];
    const controller = new PosController(
      {} as PosProductSearchService,
      {} as PosSaleService,
      {} as PosInternalUseService,
      {} as PosLoyaltyService,
      { issues: async () => issues } as unknown as PosLoyaltyUnasService,
      {} as unknown as PosLoyaltyReversalService,
    );
    assert.equal(await controller.loyaltyUnasIssues(), issues);
  });
});

describe("PosController: the point reversal (d21d0594)", () => {
  it("reads with orders.view, reverses and lists the issues with orders.manage", () => {
    assert.deepEqual(
      [
        permissionsFor(PosController.prototype.saleLoyaltyReversals),
        permissionsFor(PosController.prototype.reverseSaleLoyalty),
        permissionsFor(PosController.prototype.loyaltyReversalIssues),
      ],
      [
        [PERMISSIONS.ORDERS_VIEW],
        [PERMISSIONS.ORDERS_MANAGE],
        [PERMISSIONS.ORDERS_MANAGE],
      ],
    );
  });

  it("passes the sale, the request and the current user's id on", async () => {
    let captured: unknown[] = [];
    const controller = new PosController(
      {} as PosProductSearchService,
      {} as PosSaleService,
      {} as PosInternalUseService,
      {} as PosLoyaltyService,
      {} as unknown as PosLoyaltyUnasService,
      {
        request: async (...args: unknown[]) => {
          captured = args;
          return { id: "r1" };
        },
      } as unknown as PosLoyaltyReversalService,
    );
    const input = {
      key: "pos-12345678",
      lines: [{ lineId: "l1", quantity: 1 }],
    };
    await controller.reverseSaleLoyalty("sale-1", input, {
      id: "user-9",
    } as never);
    assert.deepEqual(captured, ["sale-1", input, "user-9"]);
  });
});

describe("PosController: the UNAS dry run by customer (c6607f50)", () => {
  it("is behind orders.manage, and passes the customer id and the gross on", async () => {
    assert.deepEqual(
      permissionsFor(PosController.prototype.loyaltyUnasDryRun),
      [PERMISSIONS.ORDERS_MANAGE],
    );
    let captured: unknown;
    const controller = new PosController(
      {} as PosProductSearchService,
      {} as PosSaleService,
      {} as PosInternalUseService,
      {} as PosLoyaltyService,
      {
        dryRunForCustomer: async (input: unknown) => {
          captured = input;
          return { points: 300 };
        },
      } as unknown as PosLoyaltyUnasService,
      {} as unknown as PosLoyaltyReversalService,
    );
    await controller.loyaltyUnasDryRun({ customerId: "c1", gross: 10000 });
    assert.deepEqual(captured, { customerId: "c1", basisGross: 10000 });
  });
});
