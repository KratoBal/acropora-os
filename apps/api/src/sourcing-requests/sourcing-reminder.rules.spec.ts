import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  dueSourcingReminders,
  SOURCING_REMINDER_MAX_PUSHES_PER_OWNER,
  sourcingReminderKey,
  sourcingReminderPushes,
  sourcingReminderSubject,
  type SourcingReminderCandidate,
  type SourcingReminderDue,
} from "./sourcing-reminder.rules.js";

/*
  THE SOURCING REMINDERS' RULES (beszerzes-s4). WHAT TURNS THIS RED: the expected day itself counted as overdue, or an
  arrived item reminded; a price given less than three whole days ago reminded; an item both overdue and stale told only
  once; a new expected day or a new price not a new cycle; more than one push for one request, or more than the cap to
  one owner without counting the rest as deferred; the newest request pushed before the oldest; the title not saying the
  signal, or the body not naming the customer and what was asked.
*/
const TODAY = "2026-12-15";
const NOW = new Date("2026-12-15T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const candidate = (
  data: Partial<SourcingReminderCandidate>,
): SourcingReminderCandidate => ({
  itemId: "item-1",
  requestId: "req-1",
  ownerId: "luca",
  contactName: "Kitalált Vevő",
  subject: "Acropora millepora, 5 cm",
  status: "ORDERED",
  expectedArrivalOn: null,
  statusChangedAt: new Date(NOW.getTime() - DAY),
  ...data,
});

describe("which signals are due", () => {
  it("overdue only after the expected day, and only before it arrived", () => {
    const due = dueSourcingReminders(
      [
        candidate({ itemId: "past", expectedArrivalOn: "2026-12-14" }),
        candidate({ itemId: "today", expectedArrivalOn: TODAY }),
        candidate({
          itemId: "arrived",
          status: "ARRIVED",
          expectedArrivalOn: "2026-12-01",
        }),
        candidate({ itemId: "no-day" }),
      ],
      TODAY,
      NOW,
    );
    assert.deepEqual(
      due.map((r) => [r.itemId, r.kind, r.cycle]),
      [["past", "OVERDUE", "2026-12-14"]],
    );
  });

  it("stale from exactly three whole days after the price, not a moment before", () => {
    const edge = new Date(NOW.getTime() - 3 * DAY);
    const due = dueSourcingReminders(
      [
        candidate({
          itemId: "edge",
          status: "PRICE_GIVEN",
          statusChangedAt: edge,
        }),
        candidate({
          itemId: "early",
          status: "PRICE_GIVEN",
          statusChangedAt: new Date(edge.getTime() + 1),
        }),
        candidate({
          itemId: "accepted",
          status: "ACCEPTED",
          statusChangedAt: edge,
        }),
      ],
      TODAY,
      NOW,
    );
    assert.deepEqual(
      due.map((r) => [r.itemId, r.kind, r.cycle]),
      [["edge", "STALE", edge.toISOString()]],
    );
  });

  it("an item both overdue and stale is two signals", () => {
    const due = dueSourcingReminders(
      [
        candidate({
          status: "PRICE_GIVEN",
          expectedArrivalOn: "2026-12-10",
          statusChangedAt: new Date(NOW.getTime() - 5 * DAY),
        }),
      ],
      TODAY,
      NOW,
    );
    assert.deepEqual(
      due.map((r) => r.kind),
      ["OVERDUE", "STALE"],
    );
  });

  it("a new expected day or a new price is a new cycle, so a new key", () => {
    const key = (cycle: string) =>
      sourcingReminderKey({ itemId: "item-1", kind: "OVERDUE", cycle });
    assert.notEqual(key("2026-12-10"), key("2026-12-12"));
    assert.notEqual(
      sourcingReminderKey({ itemId: "i", kind: "OVERDUE", cycle: "c" }),
      sourcingReminderKey({ itemId: "i", kind: "STALE", cycle: "c" }),
    );
  });
});

const due = (data: Partial<SourcingReminderDue>): SourcingReminderDue => ({
  itemId: "item-1",
  requestId: "req-1",
  ownerId: "luca",
  contactName: "Kitalált Vevő",
  subject: "Acropora millepora, 5 cm",
  kind: "OVERDUE",
  cycle: "2026-12-10",
  ...data,
});

describe("the pushes", () => {
  it("one push per request; one signal says which, several say how many", () => {
    const { pushes, deferred } = sourcingReminderPushes([
      due({ itemId: "a1", requestId: "A", cycle: "2026-12-10" }),
      due({
        itemId: "b1",
        requestId: "B",
        kind: "STALE",
        cycle: "2026-12-11T08:00:00.000Z",
        contactName: "Másik Vevő",
        subject: "Tridacna",
      }),
      due({
        itemId: "b2",
        requestId: "B",
        cycle: "2026-12-12",
        subject: "Zoanthus",
      }),
    ]);
    assert.equal(deferred, 0);
    assert.deepEqual(
      pushes.map((p) => [p.requestId, p.title, p.body, p.reminders.length]),
      [
        [
          "A",
          "Beszerzés: lejárt a várható érkezés",
          "Kitalált Vevő: Acropora millepora, 5 cm",
          1,
        ],
        [
          "B",
          "Beszerzés: 2 jelzés vár rád",
          "Másik Vevő: Tridacna; Zoanthus",
          2,
        ],
      ],
    );
  });

  it("the stale title names the days", () => {
    const { pushes } = sourcingReminderPushes([
      due({ kind: "STALE", cycle: "2026-12-11T08:00:00.000Z" }),
    ]);
    assert.equal(pushes[0]!.title, "Beszerzés: 3 napja nincs válasz az árra");
  });

  it("the oldest first, at most the cap to one owner, the rest deferred; another owner has their own cap", () => {
    const many = Array.from(
      { length: SOURCING_REMINDER_MAX_PUSHES_PER_OWNER + 2 },
      (_, i) =>
        due({
          itemId: `i${i}`,
          requestId: `R${i}`,
          // the last one is the oldest
          cycle: `2026-12-${String(12 - i).padStart(2, "0")}`,
        }),
    );
    const { pushes, deferred } = sourcingReminderPushes([
      ...many,
      due({ itemId: "other", requestId: "O", ownerId: "balazs" }),
    ]);
    const luca = pushes.filter((p) => p.ownerId === "luca");
    assert.equal(luca.length, SOURCING_REMINDER_MAX_PUSHES_PER_OWNER);
    assert.deepEqual(
      luca.map((p) => p.requestId),
      ["R4", "R3", "R2"],
    );
    assert.equal(deferred, 2);
    assert.equal(pushes.filter((p) => p.ownerId === "balazs").length, 1);
  });
});

describe("the subject", () => {
  it("the product's name first, then the text, then the species; the size and a count above one", () => {
    const base = {
      productName: null,
      description: null,
      species: null,
      size: null,
      quantity: 1,
    };
    assert.equal(
      sourcingReminderSubject({
        ...base,
        productName: "Termék",
        description: "Szöveg",
      }),
      "Termék",
    );
    assert.equal(
      sourcingReminderSubject({
        ...base,
        description: "Szöveg",
        species: "Faj",
      }),
      "Szöveg",
    );
    assert.equal(
      sourcingReminderSubject({
        ...base,
        species: "Faj",
        size: "5 cm",
        quantity: 3,
      }),
      "Faj, 5 cm (3 db)",
    );
  });
});
