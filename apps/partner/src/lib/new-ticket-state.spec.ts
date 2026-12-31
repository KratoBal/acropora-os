import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { departmentNote, fieldsLocked } from "./new-ticket-state.js";

describe("the partner's new ticket: when the fields are closed", () => {
  const open = { submitting: false, unresolved: false, createdId: null };

  it("open before a send, closed while it runs, after a lost answer and once the ticket exists", () => {
    assert.equal(fieldsLocked(open), false);
    assert.equal(fieldsLocked({ ...open, submitting: true }), true);
    assert.equal(fieldsLocked({ ...open, unresolved: true }), true);
    assert.equal(fieldsLocked({ ...open, createdId: "job-1" }), true);
  });
});

describe("the partner's new ticket: the note under the site list", () => {
  it("a failed load asks for a reload, and does not say that no site is assigned", () => {
    const note = departmentNote({ loading: false, failed: true, count: 0 });
    assert.match(note ?? "", /Töltse újra a lapot/);
    assert.doesNotMatch(note ?? "", /nincs helyszín rendelve/);
  });

  it("an empty list that did load says so; while loading or with sites, nothing", () => {
    assert.match(
      departmentNote({ loading: false, failed: false, count: 0 }) ?? "",
      /nincs helyszín rendelve/,
    );
    assert.equal(
      departmentNote({ loading: true, failed: false, count: 0 }),
      null,
    );
    assert.equal(
      departmentNote({ loading: false, failed: false, count: 2 }),
      null,
    );
  });
});
