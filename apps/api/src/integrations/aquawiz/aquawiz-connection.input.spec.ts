import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { normalizeAquaWizUpdate } from "./aquawiz-connection.input.js";

const invalid = /AQUAWIZ_CONNECTION_INPUT_INVALID/;

describe("normalizeAquaWizUpdate", () => {
  it("keeps only what was sent, and trims the user name and the serial number", () => {
    assert.deepEqual(
      normalizeAquaWizUpdate({
        username: "  user@example.test ",
        serialNumber: " KH1234-5678 ",
        aquariumId: "cm0aquarium",
      }),
      {
        username: "user@example.test",
        serialNumber: "KH1234-5678",
        aquariumId: "cm0aquarium",
      },
    );
    assert.deepEqual(normalizeAquaWizUpdate({}), {});
  });

  it("drops an empty password (keep the stored one) but passes a real one through untouched, spaces included", () => {
    assert.deepEqual(normalizeAquaWizUpdate({ password: "" }), {});
    assert.deepEqual(normalizeAquaWizUpdate({ password: " pw with spaces " }), {
      password: " pw with spaces ",
    });
  });

  it("clears the mapping with an explicit null, and rejects an empty id", () => {
    assert.deepEqual(normalizeAquaWizUpdate({ aquariumId: null }), {
      aquariumId: null,
    });
    assert.throws(() => normalizeAquaWizUpdate({ aquariumId: " " }), invalid);
  });

  it("rejects anything that is not a plain object, and every unknown key", () => {
    for (const body of [null, undefined, "x", 1, [], [{ username: "a" }]])
      assert.throws(() => normalizeAquaWizUpdate(body), invalid);
    assert.throws(
      () => normalizeAquaWizUpdate({ username: "a", token: "x" }),
      invalid,
    );
  });

  it("rejects wrong types, empty and over-long values", () => {
    assert.throws(() => normalizeAquaWizUpdate({ username: 1 }), invalid);
    assert.throws(() => normalizeAquaWizUpdate({ username: "  " }), invalid);
    assert.throws(
      () => normalizeAquaWizUpdate({ username: "a".repeat(201) }),
      invalid,
    );
    assert.throws(() => normalizeAquaWizUpdate({ username: "a\nb" }), invalid);
    assert.throws(() => normalizeAquaWizUpdate({ password: 5 }), invalid);
    assert.throws(
      () => normalizeAquaWizUpdate({ password: "p".repeat(257) }),
      invalid,
    );
    assert.throws(() => normalizeAquaWizUpdate({ aquariumId: 7 }), invalid);
  });

  it("closes the serial number alphabet: it ends up in a URL path", () => {
    for (const serial of [
      "KH12/../x",
      "KH12 34",
      "KH12.34",
      "KH%2e",
      "",
      "K",
      "-KH123",
      "KH?x=1",
    ])
      assert.throws(
        () => normalizeAquaWizUpdate({ serialNumber: serial }),
        invalid,
        serial,
      );
    assert.deepEqual(normalizeAquaWizUpdate({ serialNumber: "KH0001-AB_9" }), {
      serialNumber: "KH0001-AB_9",
    });
  });
});
