import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException } from "@nestjs/common";

import { WebshopCustomerDeletedController } from "./webshop-customer-deleted.controller.js";

/**
 * THE ROUTE TAKES ONLY A WEBSHOP CUSTOMER ID (commerce #1153). WHAT TURNS IT RED: a body without a `cus_` id reaching the repository; a good one
 * not reaching it.
 */
describe("WebshopCustomerDeletedController", () => {
  const setup = () => {
    const marked: string[] = [];
    const controller = new WebshopCustomerDeletedController({
      markDeleted: async (id: string) => {
        marked.push(id);
        return null;
      },
    } as never);
    return { controller, marked };
  };

  it("marks the named webshop customer", async () => {
    const { controller, marked } = setup();
    await controller.deleted({ customer_id: "cus_01MA1VDDDV43GQJSTP2VJ" });
    assert.deepEqual(marked, ["cus_01MA1VDDDV43GQJSTP2VJ"]);
  });

  it("refuses anything else, and marks nothing", async () => {
    const { controller, marked } = setup();
    for (const body of [
      null,
      {},
      { customer_id: 5 },
      { customer_id: "cust_x" },
      { customer_id: "cus_' or 1=1" },
    ])
      await assert.rejects(controller.deleted(body), BadRequestException);
    assert.deepEqual(marked, []);
  });
});
