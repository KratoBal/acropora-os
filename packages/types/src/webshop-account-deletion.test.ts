import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isWebshopCustomerId,
  parseWebshopAccountDeletionInput,
} from "./webshop-account-deletion.js";

/* MI PIROSÍT: a kérés eredetének kimondása nélkül is elmegy a törlés; cím helyett bármi átmegy; más azonosító kerül az útba. */
describe("the account deletion's input", () => {
  it("takes an address and the owner's request, trimmed", () => {
    assert.deepEqual(
      parseWebshopAccountDeletionInput({
        email: " anna@example.test ",
        askedByOwner: true,
      }),
      { ok: true, value: { email: "anna@example.test", askedByOwner: true } },
    );
  });

  it("names what is missing", () => {
    for (const [input, keys] of [
      [{ email: "anna@example.test" }, ["askedByOwner"]],
      [{ email: "anna@example.test", askedByOwner: "true" }, ["askedByOwner"]],
      [{ email: "anna", askedByOwner: true }, ["email"]],
      [{ email: `${"a".repeat(320)}@x`, askedByOwner: true }, ["email"]],
      [null, ["email", "askedByOwner"]],
    ] as const) {
      const parsed = parseWebshopAccountDeletionInput(input);
      assert.deepEqual(parsed.ok ? [] : Object.keys(parsed.errors), keys);
    }
  });

  it("knows the shop's customer id", () => {
    assert.equal(isWebshopCustomerId("cus_01JABCDEF123"), true);
    for (const id of [
      "cus_1",
      "cus_01JABCDEF123/../x",
      "order_01JABCDEF123",
      7,
    ])
      assert.equal(isWebshopCustomerId(id), false);
  });
});
