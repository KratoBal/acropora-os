import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  accountChangeNotice,
  accountChangeText,
  type AuditRow,
  concernedEmail,
  isAlarm,
  roleGivesMore,
  WATCHED,
} from "./account-change-notice.js";
import { isNight } from "./night.js";

/**
 * WHAT THE ADMINS ARE TOLD. RED when: a change they have to hear about says nothing, an ordinary edit sends a push, or the words do not say
 * whose account it is and what became of it.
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

  it("tells every change of an owner's or an admin's role, address and state", () => {
    const adminEmail = "a@web.example";
    const cases: [string, Record<string, unknown>, string][] = [
      ["user.deactivated", {}, "Kikapcsolt admin fiók: Kitalált Anna"],
      [
        "user.updated",
        { role: { from: "ADMIN", to: "SERVICE" } },
        "Kitalált Anna: Admin helyett Szerviz",
      ],
      [
        "user.updated",
        { email: { from: adminEmail, to: "b@web.example" } },
        "Kitalált Anna: új e-mail cím",
      ],
    ];
    for (const [action, metadata, expected] of cases) {
      assert.equal(text(action, { ...metadata, adminEmail }), expected);
      assert.equal(
        concernedEmail(row(action, { ...metadata, adminEmail })),
        adminEmail,
      );
      // the same of anybody else: no notice, nobody to write to
      assert.equal(text(action, metadata), null);
      assert.equal(concernedEmail(row(action, metadata)), null);
    }
  });

  it("asks for no action it has no words for", () => {
    const telling: Record<string, unknown> = {
      "user.updated": { role: { from: "SERVICE", to: "ADMIN" } },
      "user.permissions-changed": { gained: ["x"] },
      "user.deactivated": { adminEmail: "a@web.example" },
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

  it("an alarm is a change of an admin's account, or of one that was an admin's until now", () => {
    const account = (isAdmin: boolean) =>
      new Map([["target", { name: "A", email: "a@web.example", isAdmin }]]);
    const changed = row("user.password-changed");
    assert.equal(isAlarm(changed, account(true)), true);
    assert.equal(isAlarm(changed, account(false)), false);
    assert.equal(isAlarm(changed, new Map()), false);
    const lowered = row("user.updated", { adminEmail: "a@web.example" });
    assert.equal(isAlarm(lowered, account(false)), true);
    const token = (boundUserId: string | null) =>
      row("service_token.created", { boundUserId });
    assert.equal(isAlarm(token("target"), account(true)), true);
    assert.equal(isAlarm(token("target"), account(false)), false);
  });

  it("the night is from ten to eight in Budapest, in winter and in summer", () => {
    const night = (iso: string) => isNight(new Date(iso));
    assert.deepEqual(
      ["06:59", "07:00", "20:59", "21:00", "23:30"].map((time) =>
        night(`2026-12-31T${time}:00Z`),
      ),
      [true, false, false, true, true],
    );
    assert.deepEqual(
      ["05:59", "06:00", "19:59", "20:00", "22:30"].map((time) =>
        night(`2026-07-01T${time}:00Z`),
      ),
      [true, false, false, true, true],
    );
  });

  it("puts who and when into the push, by the Budapest clock", () => {
    const at = new Date("2026-12-30T23:05:00Z");
    const push = accountChangeNotice([
      { id: "a1", text: "Új", actor: "Béla", at },
    ]);
    assert.equal(push.title, "Változás a hozzáférésekben");
    assert.match(push.body, /^Új\. Béla, 12\. 31\. 00:05$/);
    assert.match(
      accountChangeNotice([{ id: "a1", text: "Új", actor: null, at }]).body,
      /^Új\. Szerverparancs, /,
    );
  });

  it("many changes: the whole list, and a short form for the push that names what it shows", () => {
    const at = new Date("2026-12-30T23:05:00Z");
    const many = (length: number) =>
      accountChangeNotice(
        Array.from({ length }, (_, i) => ({
          id: `a${i}`,
          text: `v${i}`,
          actor: "B",
          at,
        })),
      );
    const { title, body, subjects, short } = many(6);
    assert.equal(title, "6 változás a hozzáférésekben");
    assert.deepEqual([body.split("\n").length, subjects.length], [6, 6]);
    const lines = short!.body.split("\n");
    assert.equal(lines.length, 5);
    assert.match(lines[3]!, /^v3/);
    assert.equal(lines[4], "és még 2, a teljes lista e-mailben");
    assert.deepEqual(
      short!.subjects.map(({ id }) => id),
      ["a0", "a1", "a2", "a3"],
    );
    assert.equal(many(4).short, undefined);
  });
});
