import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MACHINE_ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  USER_ROLES,
} from "./auth.js";
import {
  SOURCING_ITEM_STATUSES,
  SOURCING_LOST_REASON_CHOICES,
  SOURCING_TURNS,
  isSourcingItemOverdue,
  isSourcingItemStale,
  isSourcingRequestOpen,
  sourcingItemNextStatuses,
  sourcingItemNextStep,
  sourcingItemTurn,
  sourcingMergeGroups,
  sourcingMergeKey,
  sourcingMergeProblem,
  sourcingRequestTurn,
  sourcingStatusesOfTurn,
  sourcingTransitionProblem,
  type SourcingMergeFacts,
} from "./sourcing-requests.js";

/*
  BESZERZÉSTÁMOGATÁS S1 (beszerzes-s1). WHAT TURNS THIS RED: a role getting the sourcing rights it was not given (a machine
  role, the service, a viewer) or losing one it was (Luca's MANAGER account, acrobot 72356); a status step the plan does not
  allow becoming possible, or an allowed one refused; the price or the lost reason no longer required; an item on its
  expected day counted as overdue, or an arrived one. S2 (beszerzes-s2): a stale edge other than three whole days; an
  overdue or stale item not made the shop's turn; a request not shown under its most urgent item; a main button that
  skips a step or offers one after the hand-over; a status in no turn or in two; a closing reason Balázs did not name.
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

describe("stale and whose turn (S2)", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const DAY = 86_400_000;

  it("a given price is stale after exactly three whole days, not a minute before", () => {
    assert.equal(
      isSourcingItemStale(
        { status: "PRICE_GIVEN", statusChangedAt: ago(3 * DAY) },
        now,
      ),
      true,
    );
    assert.equal(
      isSourcingItemStale(
        {
          status: "PRICE_GIVEN",
          statusChangedAt: ago(3 * DAY - 60_000).toISOString(),
        },
        now,
      ),
      false,
    );
    assert.equal(
      isSourcingItemStale(
        { status: "ORDERED", statusChangedAt: ago(30 * DAY) },
        now,
      ),
      false,
    );
  });

  it("an overdue or stale item is the shop's turn whatever its status says", () => {
    const turn = (
      status: (typeof SOURCING_ITEM_STATUSES)[number],
      overdue = false,
      stale = false,
    ) => sourcingItemTurn({ status, overdue, stale });
    assert.equal(turn("ORDERED"), "IN_TRANSIT");
    assert.equal(turn("ORDERED", true), "MINE");
    assert.equal(turn("PRICE_GIVEN"), "CUSTOMER");
    assert.equal(turn("PRICE_GIVEN", false, true), "MINE");
    assert.equal(turn("CUSTOMER_NOTIFIED"), "CUSTOMER");
    assert.equal(turn("ARRIVED"), "MINE");
    assert.equal(turn("LOST"), "CLOSED");
  });

  it("a request shows under its most urgent item's turn; without items it is closed", () => {
    assert.equal(sourcingRequestTurn(["CLOSED", "IN_TRANSIT", "MINE"]), "MINE");
    assert.equal(sourcingRequestTurn(["IN_TRANSIT", "CUSTOMER"]), "CUSTOMER");
    assert.equal(sourcingRequestTurn(["CLOSED", "IN_TRANSIT"]), "IN_TRANSIT");
    assert.equal(sourcingRequestTurn([]), "CLOSED");
  });

  it("every status stands in exactly one turn", () => {
    const listed = SOURCING_TURNS.flatMap((turn) =>
      sourcingStatusesOfTurn(turn),
    );
    assert.deepEqual([...listed].sort(), [...SOURCING_ITEM_STATUSES].sort());
  });

  it("the main button is the next step on the way; LOST starts over; nothing after the hand-over", () => {
    assert.deepEqual(
      SOURCING_ITEM_STATUSES.map((status) => [
        status,
        sourcingItemNextStep(status),
      ]),
      [
        ["NEW", "RESEARCHING"],
        ["RESEARCHING", "PRICE_GIVEN"],
        ["PRICE_GIVEN", "ACCEPTED"],
        ["ACCEPTED", "ORDERED"],
        ["ORDERED", "ARRIVED"],
        ["ARRIVED", "CUSTOMER_NOTIFIED"],
        ["CUSTOMER_NOTIFIED", "HANDED_OVER"],
        ["HANDED_OVER", null],
        ["LOST", "NEW"],
      ],
    );
    for (const status of SOURCING_ITEM_STATUSES) {
      const next = sourcingItemNextStep(status);
      if (next) assert.ok(sourcingItemNextStatuses(status).includes(next));
    }
  });

  it("a closing offers the three reasons Balázs named (22:24 UTC)", () => {
    assert.deepEqual(
      [...SOURCING_LOST_REASON_CHOICES],
      ["CHANGED_MIND", "UNAVAILABLE", "BOUGHT_ELSEWHERE"],
    );
  });
});

// Luca, 2026-12-15: pieces of the same thing entered one by one become one item. WHAT TURNS THIS RED: a rule that merges two
// different things, or merges items that disagree on a status, a price, a supplier or a day (a merge must decide nothing).
describe("sourcing merge rule", () => {
  const facts = (
    over: Partial<SourcingMergeFacts> = {},
  ): SourcingMergeFacts => ({
    productId: null,
    description: "Kitalált sókeverő",
    species: null,
    size: null,
    status: "NEW",
    lostReason: null,
    quotedPrice: 12000,
    purchasePrice: null,
    supplierId: null,
    supplierName: null,
    expectedArrivalOn: null,
    ...over,
  });

  it("the same thing: the product, else the text, species and size, ignoring case and spacing", () => {
    assert.equal(
      sourcingMergeKey(facts()),
      sourcingMergeKey(facts({ description: "  kitalált   SÓKEVERŐ " })),
    );
    assert.notEqual(
      sourcingMergeKey(facts()),
      sourcingMergeKey(
        facts({ description: "Kitalált sókeverő", size: "nagy" }),
      ),
    );
    assert.equal(
      sourcingMergeKey(facts({ productId: "p1", description: "A" })),
      sourcingMergeKey(facts({ productId: "p1", description: "B" })),
    );
  });

  it("everything beyond the count must agree", () => {
    assert.equal(sourcingMergeProblem(facts(), facts()), null);
    for (const other of [
      facts({ description: "Más" }),
      facts({ status: "RESEARCHING" }),
      facts({ quotedPrice: 9000 }),
      facts({ purchasePrice: 5000 }),
      facts({ supplierName: "Kitalált Kft." }),
      facts({ expectedArrivalOn: "2026-12-20" }),
    ])
      assert.ok(sourcingMergeProblem(facts(), other), JSON.stringify(other));
  });

  it("groups only what can be merged, first item first", () => {
    const items = [
      { id: "a", f: facts() },
      { id: "b", f: facts({ quotedPrice: 9000 }) },
      { id: "c", f: facts({ description: "kitalált sókeverő" }) },
      { id: "d", f: facts({ description: "Más" }) },
    ];
    assert.deepEqual(
      sourcingMergeGroups(items, (item) => item.f).map((group) =>
        group.map((item) => item.id),
      ),
      [["a", "c"]],
    );
  });
});
