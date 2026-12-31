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
    assert.match(
      source,
      /const locked = fieldsLocked\(\{\s*submitting,\s*unresolved,\s*createdId,?\s*\}\)/,
    );
    assert.match(source, /<fieldset disabled=\{locked\}/);
  });

  /*
    TWO WAYS THE FORM COULD GET STUCK OR DROP A CHANGE (barracuda, #3679). WHAT TURNS IT RED: a request sent with no department (the
    server refuses it), or a second send after the ticket exists (it answers with the old ticket, the edit is lost).
  */
  it("asks for the department before sending, and cannot send again once the ticket exists", () => {
    const check = source.indexOf("if (!departmentId) {");
    assert.ok(check > 0 && check < source.indexOf("partnerApi.createTicket("));
    assert.match(source, /<PilotFormField label="Helyszín" required>/);
    assert.match(source, /disabled=\{submitting \|\| createdId !== null\}/);
  });
});
