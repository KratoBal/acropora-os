import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";
import { type BadRequestException, ValidationPipe } from "@nestjs/common";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { WebshopOrderStatusChangeDto } from "./dto/webshop-order-status-change.dto.js";
import { WebshopOrdersController } from "./webshop-orders.controller.js";

const required = (handler: keyof WebshopOrdersController) =>
  Reflect.getMetadata(
    REQUIRED_PERMISSIONS_KEY,
    WebshopOrdersController.prototype[handler],
  ) as string[] | undefined;

/**
 * Since 2026-10-08 SALES holds billing.issue (Balázs: sales may issue
 * invoices). Issuing from an order stays on that right; recording a received
 * transfer is a payment, so it asks for finance.manage, which SALES does not
 * hold.
 */
describe("webshop order billing rights", () => {
  it("issuing an invoice or a delivery note asks for billing.issue", () => {
    for (const handler of ["issueInvoice", "issueDeliveryNote"] as const)
      assert.deepEqual(
        required(handler),
        [PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.BILLING_ISSUE],
        handler,
      );
  });

  it("recording a received transfer asks for finance.manage, not billing.issue", () => {
    for (const handler of [
      "recordTransferReceived",
      "syncTransferToShop",
    ] as const)
      assert.deepEqual(
        required(handler),
        [PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.FINANCE_MANAGE],
        handler,
      );
  });
});

/*
  A KISZÁLLÍTÁSI KAPU FELÜLBÍRÁLÁSÁNAK JOGA A VÉGPONTON (kártya 33a0d3c7). MI PIROSÍT: ha a váltás végpontja a felülbírálás jogát nem a
  kérő jogából veszi (mindenkinél igaz vagy hamis), vagy az indok nem jut el a szolgáltatásig; ha a végpont jogot kér a felülbírálás
  helyett a rendelés-kezelés mellé (a váltás maga ugyanaz maradt: orders.manage).
*/
describe("webshop order status change: the shipping gate override", () => {
  const user = (role: "OWNER" | "ADMIN" | "MANAGER" | "SALES") =>
    ({
      id: `${role}-user`,
      email: "x@acropora.hu",
      displayName: role,
      role,
      customerId: null,
      supplierId: null,
    }) as AuthenticatedUser;

  const call = (
    as: AuthenticatedUser,
    overrideReason?: string,
    personalDelivery?: boolean,
    pickup: {
      withoutInvoice?: string;
      closeUnpaid?: boolean;
    } = {},
  ) => {
    const seen: unknown[][] = [];
    const orders = {
      changeStatus: async (...args: unknown[]) => void seen.push(args),
    };
    // the other nine services are not touched by this handler
    const controller = new (
      WebshopOrdersController as unknown as new (
        orders: unknown,
      ) => WebshopOrdersController
    )(orders);
    void controller.changeStatus(
      "order_38",
      {
        status: "out_for_delivery",
        overrideReason,
        personalDelivery,
        ...pickup,
      } as never,
      as,
    );
    return seen[0]!;
  };

  it("the endpoint still needs only orders.manage: the override is decided by the service from the caller's own right", () => {
    assert.deepEqual(required("changeStatus"), [PERMISSIONS.ORDERS_MANAGE]);
  });

  it("the owner and the admin may override; the manager and sales may not", () => {
    for (const [role, can] of [
      ["OWNER", true],
      ["ADMIN", true],
      ["MANAGER", false],
      ["SALES", false],
    ] as const) {
      const args = call(user(role), "Csomag a portálon feladva");
      assert.deepEqual(
        (args[5] as { canOverride: boolean }).canOverride,
        can,
        role,
      );
    }
  });

  it("the personal delivery choice reaches the service as a plain true, for every role, with no right needed", () => {
    for (const role of ["OWNER", "ADMIN", "MANAGER", "SALES"] as const) {
      const args = call(user(role), undefined, true);
      assert.equal(
        (args[5] as { personalDelivery: boolean }).personalDelivery,
        true,
        role,
      );
    }
    for (const absent of [undefined, false]) {
      const args = call(user("MANAGER"), undefined, absent);
      assert.equal(
        (args[5] as { personalDelivery: boolean }).personalDelivery,
        false,
      );
    }
  });

  it("the pickup's closing reaches the service as it was chosen; the missing money counts only when it was said", () => {
    const choice = (pickup?: Parameters<typeof call>[3]) => {
      const { withoutInvoice, closeUnpaid } = call(
        user("SALES"),
        undefined,
        undefined,
        pickup,
      )[5] as Record<string, unknown>;
      return [withoutInvoice, closeUnpaid];
    };
    assert.deepEqual(
      choice({
        withoutInvoice: "later",
        closeUnpaid: true,
      }),
      ["later", true],
    );
    assert.deepEqual(choice(), [undefined, false]);
  });

  // RED when: a page open since before the decision can still close on a receipt, or is refused without a word about why
  it("a receipt is refused before the service: a collected order is always invoiced (Balázs, 2026-12-31)", async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const body = (more: object) =>
      pipe.transform(
        { status: "closed", ...more },
        { type: "body", metatype: WebshopOrderStatusChangeDto },
      );
    assert.equal(
      (await body({ withoutInvoice: "later" })).withoutInvoice,
      "later",
    );
    const said = async (more: object) => {
      try {
        await body(more);
      } catch (error) {
        return (error as BadRequestException).getResponse() as {
          message: string[];
        };
      }
      return assert.fail("it went through");
    };
    assert.deepEqual((await said({ withoutInvoice: "receipt" })).message, [
      "Boltban átvett rendeléshez mindig számla kell, nyugtával nem zárható le. Frissítsd az oldalt.",
    ]);
    await said({ withoutInvoice: "later", receiptNumber: "2876/00003" });
  });

  it("the reason reaches the service as the caller wrote it", () => {
    const args = call(user("OWNER"), "Csomag a portálon feladva");
    assert.equal(
      (args[5] as { overrideReason?: string }).overrideReason,
      "Csomag a portálon feladva",
    );
  });
});

/**
 * The loyalty points on the order page (card dfb79916): reading asks for orders.view, a manual credit or debit for
 * orders.manage. Whether a manual credit should ask for more (it can later pay for goods) is a business decision, not
 * made here: this pins what is decided so that a change is a visible edit.
 */
describe("webshop order loyalty rights", () => {
  it("reads with orders.view and moves points with orders.manage", () => {
    assert.deepEqual(required("loyalty"), [PERMISSIONS.ORDERS_VIEW]);
    assert.deepEqual(required("adjustLoyalty"), [PERMISSIONS.ORDERS_MANAGE]);
  });
});

/**
 * THE MPL DAY'S CLOSE (card 0588e52b, d2): it closes every MPL parcel of the day at the Posta, so it asks for orders.manage, as the
 * parcel itself does. Without the right a viewer would close the day for everyone.
 */
describe("the MPL day's close rights", () => {
  it("asks for orders.manage", () => {
    assert.deepEqual(required("closeMplDay"), [PERMISSIONS.ORDERS_MANAGE]);
    assert.deepEqual(required("cancelParcel"), [PERMISSIONS.ORDERS_MANAGE]);
  });
});

// card 95d0169f. RED when: settling a signal asks for no right, or for one the people who close the pickups do not hold; who did it is not passed on
describe("settling a signal by hand", () => {
  it("asks for the order right, and carries who", async () => {
    for (const handler of [
      "settleSignal",
      "reopenSignal",
      "settleSentBackRefund",
      "reopenSentBackRefund",
    ] as const)
      assert.deepEqual(required(handler), [PERMISSIONS.ORDERS_MANAGE], handler);
    const seen: unknown[][] = [];
    const controller = new (
      WebshopOrdersController as unknown as new (
        orders: unknown,
      ) => WebshopOrdersController
    )({
      settleSignal: async (...args: unknown[]) => void seen.push(args),
      reopenSignal: async (...args: unknown[]) =>
        void seen.push(["reopen", ...args]),
    });
    const body = {
      signal: "pickup_unpaid",
      basis: "transfer",
      reason: "A pénztárnál fizetett",
    } as const;
    await controller.settleSignal("order_1", body, {
      id: "user_1",
    } as AuthenticatedUser);
    await controller.reopenSignal("order_1", body, {
      id: "user_1",
    } as AuthenticatedUser);
    assert.deepEqual(seen, [
      ["order_1", body, "user_1"],
      ["reopen", "order_1", body, "user_1"],
    ]);
  });

  // card a8daad20. RED when: one of the two routes does the other's work, or somebody else is named
  it("a card refund the bank sent back: settling settles, taking back takes back", async () => {
    const seen: unknown[][] = [];
    const edits = {
      settleSentBackRefund: async (...args: unknown[]) =>
        void seen.push(["settle", ...args]),
      reopenSentBackRefund: async (...args: unknown[]) =>
        void seen.push(["reopen", ...args]),
    };
    const controller = new (
      WebshopOrdersController as unknown as new (
        ...services: unknown[]
      ) => WebshopOrdersController
    )(...Array<undefined>(6).fill(undefined), edits);
    const ref = { refundId: "ref_1", stripeId: "re_1", covered: false };
    const input = {
      ...ref,
      how: "transferred",
      reason: "Átutaltam ma",
    } as const;
    const user = { id: "user_1", displayName: "Kiss" } as AuthenticatedUser;
    await controller.settleSentBackRefund("order_1", input, user);
    await controller.reopenSentBackRefund("order_1", ref, user);
    assert.deepEqual(seen, [
      ["settle", "order_1", input, user],
      ["reopen", "order_1", ref, user],
    ]);
  });
});
