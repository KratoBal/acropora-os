import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  accountChangePush,
  accountChangeText,
  type AuditRow,
  roleGivesMore,
  WATCHED,
} from "./account-change-notice.js";

/**
 * WHAT THE ADMINS ARE TOLD. RED when: a change that gives rights says nothing; one that takes them away, or an ordinary edit, sends a push; the
 * words do not say whose account it is and what became of it.
 */
const row = (action: string, metadata: unknown = {}, userId = "admin") =>
  ({
    id: "a1",
    action,
    entityId: "target",
    userId,
    metadata,
    createdAt: new Date("2026-12-31T00:05:00Z"),
  }) satisfies AuditRow;
const text = (...args: Parameters<typeof row>) =>
  accountChangeText(row(...args), "Kitalált Anna");

describe("the notice of an account change", () => {
  it("tells about everything that gives rights", () => {
    const cases: [string, unknown, string][] = [
      [
        "user.created",
        { role: "WAREHOUSE" },
        "Új felhasználó: Kitalált Anna (Raktár)",
      ],
      ["user.activated", {}, "Újra bekapcsolt fiók: Kitalált Anna"],
      ["user.password-changed", {}, "Más állított új jelszót: Kitalált Anna"],
      [
        "user.permissions-changed",
        { gained: ["finance.view", "x"], lost: ["y"] },
        "Kitalált Anna: 2 új jog",
      ],
      [
        "user.updated",
        { changedFields: ["role"], role: { from: "SERVICE", to: "ADMIN" } },
        "Kitalált Anna: Szerviz helyett Admin",
      ],
      [
        "user.updated",
        { changedFields: [], customerId: { from: "c1", to: null } },
        "Kitalált Anna: már nem vevőhöz kötött",
      ],
      ["service_token.created", { name: "Import" }, "Új gépi token: Import"],
      [
        "medusa.connection.credential-rotated",
        {},
        "Kicserélve: a webshop kulcsa",
      ],
    ];
    for (const [action, metadata, expected] of cases)
      assert.equal(text(action, metadata), expected);
  });

  it("is silent about the rest", () => {
    assert.equal(text("user.password-changed", {}, "target"), null);
    assert.equal(text("user.permissions-changed", { gained: [] }), null);
    assert.equal(text("user.updated", { changedFields: ["nickname"] }), null);
    assert.equal(
      text("user.updated", { role: { from: "ADMIN", to: "SERVICE" } }),
      null,
    );
    assert.equal(
      text("user.updated", { customerId: { from: null, to: "c1" } }),
      null,
    );
    assert.equal(
      text("user.updated", { customerId: { from: "c1", to: "c2" } }),
      null,
    );
    assert.equal(text("user.deactivated"), null);
  });

  it("asks for no action it has no words for", () => {
    const telling: Record<string, unknown> = {
      "user.updated": { role: { from: "SERVICE", to: "ADMIN" } },
      "user.permissions-changed": { gained: ["x"] },
    };
    for (const action of WATCHED.actions)
      assert.ok(text(action, telling[action]), action);
  });

  it("knows a role that may do more, and takes an unknown one for more", () => {
    assert.equal(roleGivesMore("SERVICE", "ADMIN"), true);
    assert.equal(roleGivesMore("ADMIN", "SERVICE"), false);
    assert.equal(roleGivesMore("ADMIN", "ADMIN"), false);
    assert.equal(roleGivesMore("SERVICE", "NEW_ROLE"), true);
  });

  it("puts who and when into the push, by the Budapest clock", () => {
    const at = new Date("2026-12-30T23:05:00Z");
    const push = accountChangePush([{ text: "Új", actor: "Béla", at }]);
    assert.equal(push.title, "Változás a hozzáférésekben");
    assert.match(push.body, /^Új\. Béla, 12\. 31\. 00:05$/);
    assert.match(
      accountChangePush([{ text: "Új", actor: null, at }]).body,
      /^Új\. Szerverparancs, /,
    );
  });

  it("one push for many: four lines and the number of the rest", () => {
    const at = new Date("2026-12-30T23:05:00Z");
    const { title, body } = accountChangePush(
      Array.from({ length: 6 }, (_, i) => ({ text: `v${i}`, actor: "B", at })),
    );
    assert.equal(title, "6 változás a hozzáférésekben");
    const lines = body.split("\n");
    assert.equal(lines.length, 5);
    assert.match(lines[3]!, /^v3/);
    assert.equal(lines[4], "és még 2");
  });
});
