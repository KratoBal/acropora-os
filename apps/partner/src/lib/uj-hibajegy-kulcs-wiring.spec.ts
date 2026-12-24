import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/*
  THE PARTNER'S NEW TICKET (card 82f375ec). The portal has no component tests, so the wiring is read from the source. WHAT TURNS IT RED: the
  form stops sending the idempotency key the server dedupes on, or lets the fields change under a key whose first answer was lost.
*/
const source = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../src/components/new-ticket.tsx",
  ),
  "utf8",
);

describe("the partner's new ticket keeps one key per form", () => {
  it("sends the key with the request, and makes it once", () => {
    assert.match(source, /useRef\(crypto\.randomUUID\(\)\)/);
    assert.match(source, /clientOperationId: operationId\.current/);
  });

  it("locks the fields after a lost answer, by the shared rule", () => {
    assert.match(source, /isRefusalStatus\(cause\.status\)/);
    assert.match(source, /<fieldset disabled=\{unresolved\}/);
  });
});
