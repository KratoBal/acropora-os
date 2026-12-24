import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthenticatedUser } from "@acropora/types";

import { icpLetterView, type IcpLetterRow } from "./icp-letter.service.js";

/** WHAT TURNS THIS RED: the draft or the model's input reaching anyone outside staff, or an edit offered where no write is taken. */
const row: IcpLetterRow = {
  text: "The English letter of [név].",
  aiInput: "model input",
  draftText: "vázlat, még nem jóváhagyott",
  approvedText: null,
  approvedAt: null,
  updatedAt: new Date("2026-12-24T10:00:00.000Z"),
  approvedBy: null,
};
const user = (extra: Partial<AuthenticatedUser>): AuthenticatedUser => ({
  id: "u",
  email: "u@example.invalid",
  displayName: "U",
  role: "OWNER",
  customerId: null,
  supplierId: null,
  ...extra,
});
const own = { ownerAccountId: null };

describe("icpLetterView", () => {
  it("gives a partner the letter and only an approved summary", () => {
    const partner = user({ role: "PARTNER_SERVICE", supplierId: "s" });
    const view = icpLetterView(row, partner, own);
    assert.equal(view.staff, null);
    assert.doesNotMatch(JSON.stringify(view), /vázlat|model input/);
    const signed = {
      ...row,
      approvedText: "jóváhagyott",
      approvedBy: { displayName: "Jóváhagyó Kolléga" },
    };
    const approved = icpLetterView(signed, partner, own);
    assert.equal(approved.approvedText, "jóváhagyott");
    assert.equal(approved.staff, null);
    // the approver's name stays inside
    assert.equal(approved.approvedByName, null);
    assert.doesNotMatch(JSON.stringify(approved), /Jóváhagyó Kolléga/);
    assert.equal(
      icpLetterView(signed, user({}), own).approvedByName,
      "Jóváhagyó Kolléga",
    );
  });

  it("gives staff the draft and the input, editable only with the right and never on a ReefClub aquarium", () => {
    const owner = icpLetterView(row, user({}), own);
    assert.equal(owner.staff!.draftText, row.draftText);
    assert.equal(owner.staff!.aiInput, "model input");
    assert.equal(owner.staff!.canEdit, true);
    assert.equal(
      icpLetterView(row, user({ role: "VIEWER" }), own).staff!.canEdit,
      false,
    );
    assert.equal(
      icpLetterView(row, user({}), { ownerAccountId: "a" }).staff!.canEdit,
      false,
    );
  });
});
