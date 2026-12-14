import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MACHINE_ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  USER_ROLES,
} from "./auth.js";
import {
  isSourcingItemOverdue,
  isSourcingRequestOpen,
  sourcingItemNextStatuses,
  sourcingTransitionProblem,
} from "./sourcing-requests.js";

/*
  BESZERZÉSTÁMOGATÁS S1 (beszerzes-s1). WHAT TURNS THIS RED: a role getting the sourcing rights it was not given (a machine
  role, the service, a viewer) or losing one it was (Luca's MANAGER account, acrobot 72356); a status step the plan does not
  allow becoming possible, or an allowed one refused; the price or the lost reason no longer required; an item on its
  expected day counted as overdue, or an arrived one.
*/
describe("the sourcing rights by role", () => {
  const holds = (role: (typeof USER_ROLES)[number]) => ({
    view: ROLE_PERMISSIONS[role].includes(PERMISSIONS.SOURCING_VIEW),
    manage: ROLE_PERMISSIONS[role].includes(PERMISSIONS.SOURCING_MANAGE),
  });

  it("the MANAGER template carries both (Luca's account is a MANAGER)", () => {
    assert.deepEqual(holds("MANAGER"), { view: true, manage: true });
  });

  it("OWNER, ADMIN and SALES both, WAREHOUSE only the view", () => {
    assert.deepEqual(holds("OWNER"), { view: true, manage: true });
    assert.deepEqual(holds("ADMIN"), { view: true, manage: true });
    assert.deepEqual(holds("SALES"), { view: true, manage: true });
    assert.deepEqual(holds("WAREHOUSE"), { view: true, manage: false });
  });

  it("no other role, and no machine role, holds either", () => {
    const granted = ["OWNER", "ADMIN", "MANAGER", "SALES", "WAREHOUSE"];
    for (const role of USER_ROLES) {
      if (granted.includes(role)) continue;
      assert.deepEqual(
        holds(role),
        { view: false, manage: false },
        `${role} must not hold the sourcing rights`,
      );
    }
    for (const role of MACHINE_ROLES)
      assert.equal(holds(role).view || holds(role).manage, false, role);
  });
});

describe("the item's status steps", () => {
  it("forward to any later step, back one, and LOST from an open status", () => {
    assert.deepEqual(sourcingItemNextStatuses("PRICE_GIVEN"), [
      "ACCEPTED",
      "ORDERED",
      "ARRIVED",
      "CUSTOMER_NOTIFIED",
      "HANDED_OVER",
      "RESEARCHING",
      "LOST",
    ]);
    assert.deepEqual(sourcingItemNextStatuses("NEW"), [
      "RESEARCHING",
      "PRICE_GIVEN",
      "ACCEPTED",
      "ORDERED",
      "ARRIVED",
      "CUSTOMER_NOTIFIED",
      "HANDED_OVER",
      "LOST",
    ]);
  });

  it("a handed-over item can only be corrected one step back; a lost one only starts over", () => {
    assert.deepEqual(sourcingItemNextStatuses("HANDED_OVER"), [
      "CUSTOMER_NOTIFIED",
    ]);
    assert.deepEqual(sourcingItemNextStatuses("LOST"), ["NEW"]);
  });

  it("refuses a step that is not offered, and says why", () => {
    const none = { quotedPrice: null, lostReason: null };
    assert.match(
      sourcingTransitionProblem("ORDERED", "RESEARCHING", none) ?? "",
      /nem léphet/,
    );
    assert.match(
      sourcingTransitionProblem("NEW", "NEW", none) ?? "",
      /már ebben/,
    );
    assert.match(
      sourcingTransitionProblem("LOST", "ACCEPTED", none) ?? "",
      /nem léphet/,
    );
  });

  it("from PRICE_GIVEN on the quoted price is required; before it, not", () => {
    const noPrice = { quotedPrice: null, lostReason: null };
    assert.match(
      sourcingTransitionProblem("RESEARCHING", "PRICE_GIVEN", noPrice) ?? "",
      /árat/,
    );
    assert.match(
      sourcingTransitionProblem("NEW", "ACCEPTED", noPrice) ?? "",
      /árat/,
    );
    assert.equal(
      sourcingTransitionProblem("NEW", "RESEARCHING", noPrice),
      null,
    );
    assert.equal(
      sourcingTransitionProblem("RESEARCHING", "PRICE_GIVEN", {
        quotedPrice: 12000,
        lostReason: null,
      }),
      null,
    );
  });

  it("LOST needs its reason", () => {
    assert.match(
      sourcingTransitionProblem("PRICE_GIVEN", "LOST", {
        quotedPrice: 1,
        lostReason: null,
      }) ?? "",
      /okát/,
    );
    assert.equal(
      sourcingTransitionProblem("PRICE_GIVEN", "LOST", {
        quotedPrice: 1,
        lostReason: "TOO_EXPENSIVE",
      }),
      null,
    );
  });
});

describe("open and overdue", () => {
  it("a request is open while any item is open", () => {
    assert.equal(
      isSourcingRequestOpen([{ status: "LOST" }, { status: "ORDERED" }]),
      true,
    );
    assert.equal(
      isSourcingRequestOpen([{ status: "LOST" }, { status: "HANDED_OVER" }]),
      false,
    );
  });

  it("overdue only after the expected day, and only before it arrived", () => {
    const item = (status: "ORDERED" | "ARRIVED", day: string | null) => ({
      status,
      expectedArrivalOn: day,
    });
    assert.equal(
      isSourcingItemOverdue(item("ORDERED", "2026-12-13"), "2026-12-14"),
      true,
    );
    assert.equal(
      isSourcingItemOverdue(item("ORDERED", "2026-12-14"), "2026-12-14"),
      false,
    );
    assert.equal(
      isSourcingItemOverdue(item("ARRIVED", "2026-12-01"), "2026-12-14"),
      false,
    );
    assert.equal(
      isSourcingItemOverdue(item("ORDERED", null), "2026-12-14"),
      false,
    );
  });
});
