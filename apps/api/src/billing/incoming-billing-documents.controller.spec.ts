import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { IncomingApprovalDto } from "./dto/incoming-review.dto.js";
import { IncomingBillingDocumentsController } from "./incoming-billing-documents.controller.js";

/**
 * Recording an incoming invoice is a finance write, not the outgoing invoice
 * right. Since 2026-10-08 SALES holds billing.create (Balázs: sales may issue
 * invoices); if these two routes still asked for it, sales could also record
 * and approve incoming invoices, which that decision does not cover.
 */
describe("incoming invoice review rights", () => {
  for (const handler of [
    "saveReview",
    "approveReview",
    "correctNumber",
    "closeReviewAsCopy",
    "reopenClosedCopy",
  ] as const)
    it(`${handler} asks for finance.manage, not billing.create`, () => {
      const required = Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        IncomingBillingDocumentsController.prototype[handler],
      ) as string[] | undefined;
      assert.deepEqual(required, [PERMISSIONS.FINANCE_MANAGE]);
    });
});

// card e0424f64: the answer to the "is it in already" question is not a value of the invoice
describe("the approval's body", () => {
  const VALUES = { supplierName: "Kitalált Kft.", grossAmount: "81.30" };
  for (const [name, body, values, confirmed] of [
    ["values alone", VALUES, VALUES, false],
    [
      "values and the confirmation",
      { ...VALUES, confirmedNotDuplicate: true },
      VALUES,
      true,
    ],
    [
      "the confirmation alone: the stored reading is approved",
      { confirmedNotDuplicate: true },
      null,
      true,
    ],
    ["nothing", undefined, null, false],
  ] as const)
    it(name, async () => {
      const calls: unknown[][] = [];
      const controller = new IncomingBillingDocumentsController(
        {} as never,
        {
          approve: async (...args: unknown[]) => void calls.push(args),
        } as never,
      );
      await controller.approveReview(
        "mailbox:m",
        body as never,
        {
          id: "user-1",
        } as never,
      );
      assert.deepEqual(calls, [["mailbox:m", values, "user-1", confirmed]]);
    });

  it("the confirmation is a boolean or nothing", () => {
    const refused = (value: unknown) =>
      validateSync(
        plainToInstance(IncomingApprovalDto, { confirmedNotDuplicate: value }),
      ).some((error) => error.property === "confirmedNotDuplicate");
    assert.deepEqual([true, false, undefined, "true", 1].map(refused), [
      false,
      false,
      false,
      true,
      true,
    ]);
  });
});

// acrobot 49617: the number correction's input guards stand before any database call
describe("incoming number correction input", () => {
  const controller = Object.create(
    IncomingBillingDocumentsController.prototype,
  ) as IncomingBillingDocumentsController;
  const user = { id: "user-1" } as never;
  it("refuses a day that does not exist and a number of spaces, with 400", async () => {
    await assert.rejects(
      controller.correctNumber(
        "row-1",
        { documentNumber: "R1", issueDate: "2026-02-30" },
        user,
      ),
      BadRequestException,
    );
    await assert.rejects(
      controller.correctNumber(
        "row-1",
        { documentNumber: "   ", issueDate: "2026-11-06" },
        user,
      ),
      BadRequestException,
    );
  });
});
