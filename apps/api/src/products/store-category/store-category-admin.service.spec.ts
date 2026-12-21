import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConflictException } from "@nestjs/common";

import { StoreCategoryAdminError } from "./store-category-admin.repository.js";
import { StoreCategoryAdminService } from "./store-category-admin.service.js";

/*
  THE REFUSAL TO SWITCH A CATEGORY OFF, IN THE EDITOR'S WORDS (card 94f8e5d0). WHAT TURNS RED: the refusal answered as anything but a 409 with
  its code; the products it would leave without a category missing from the message (the editor shows the message, not the extra fields);
  the "and N more" tail missing when the sample is shorter than the count; the projection requested for a save that did not happen.
*/
const serviceRefusing = (affected: {
  count: number;
  sample: { sku: string | null; name: string }[];
}) => {
  let projected = 0;
  const service = new StoreCategoryAdminService(
    {
      update: async () => {
        throw new StoreCategoryAdminError(
          "HAS_SELLABLE_PRODUCTS",
          undefined,
          affected,
        );
      },
    } as never,
    { request: () => (projected += 1) } as never,
  );
  return { service, projections: () => projected };
};

describe("StoreCategoryAdminService, switching a category off", () => {
  it("answers 409 with the code, names the products, and counts the rest", async () => {
    const { service, projections } = serviceRefusing({
      count: 12,
      sample: [
        { sku: "ABC-1", name: "Reef só" },
        { sku: null, name: "Bolti termék" },
      ],
    });
    await assert.rejects(
      () =>
        service.update(
          "k",
          { isActive: false, expectedUpdatedAt: "2026-12-21T00:00:00.000Z" },
          "u",
        ),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as {
          message: string;
          code: string;
          affected: { count: number };
        };
        assert.equal(body.code, "HAS_SELLABLE_PRODUCTS");
        assert.equal(body.affected.count, 12);
        assert.match(
          body.message,
          /Érintett \(12\): Reef só \(ABC-1\), Bolti termék és még 10\./,
        );
        return true;
      },
    );
    assert.equal(projections(), 0);
  });
  it("leaves out the tail when every affected product is named", async () => {
    const { service } = serviceRefusing({
      count: 1,
      sample: [{ sku: "X", name: "Egy" }],
    });
    await assert.rejects(
      () =>
        service.update("k", { isActive: false, expectedUpdatedAt: "x" }, "u"),
      (error: unknown) => {
        const body = (error as ConflictException).getResponse() as {
          message: string;
        };
        assert.match(body.message, /Érintett \(1\): Egy \(X\)\.$/);
        return true;
      },
    );
  });
});
