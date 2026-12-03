import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  toWorksheetListItem,
  type WorksheetSummaryRow,
} from "./worksheets.types.js";

/**
 * THE LIST ROW'S LABOUR HOURS AND LINKED JOB (service redesign E4, Balázs,
 * 2026-10-04): the web list's "Munkaóra" and "Hibajegy" columns and the
 * phone's "Felelős: … · 4,0 óra" line.
 *
 * Both are read-only and come from what the sheet's own detail already
 * returns: the hours from the same rule (`sumWorksheetLaborHours`), the job
 * as the same `{ id, jobNumber }` pair. A partner therefore sees nothing on
 * its list that its sheet detail does not already show.
 */
function row(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "ws-1",
    number: "ML-2026-00001",
    createdAt: new Date("2026-10-03T21:30:00.000Z"),
    updatedAt: new Date("2026-10-04T08:00:00.000Z"),
    hiddenAt: null,
    customer: { displayName: "Kitalált Partner Kft." },
    department: { id: "unit-1", code: "KIT" },
    assignees: [],
    serviceJob: {
      id: "job-1",
      jobNumber: "HJ-2026-0001",
      kind: "REPAIR" as const,
    },
    _count: { versions: 1 },
    versions: [
      {
        version: 1,
        status: "DRAFT",
        subject: "Kitalált munka",
        grossAmount: new Prisma.Decimal("0"),
        _count: { lines: 3 },
        lines: [
          // 1.5 h done by two people: 3 h
          {
            kind: "LABOR",
            quantity: new Prisma.Decimal("1.5"),
            workerCount: 2,
          },
          // 1 h alone: 1 h
          { kind: "LABOR", quantity: new Prisma.Decimal("1"), workerCount: 1 },
          // material: no hours, whatever its quantity
          { kind: "OTHER", quantity: new Prisma.Decimal("5"), workerCount: 1 },
        ],
      },
    ],
    ...overrides,
  } as unknown as WorksheetSummaryRow;
}

describe("a munkalap-lista sora", () => {
  // card 28f31715: the partner overview's "aláírásra vár" reads it; the partner's sheet detail gates on the same timestamp
  it("says whether the newest version was sent for signature, not when", () => {
    const sent = (sentForSignatureAt: Date | null) =>
      toWorksheetListItem(
        row({
          versions: [
            {
              version: 1,
              status: "AWAITING_SIGNATURE",
              subject: "Kitalált munka",
              grossAmount: new Prisma.Decimal("0"),
              sentForSignatureAt,
              _count: { lines: 0 },
              lines: [],
            },
          ],
        }),
      ).sentForSignature;
    assert.equal(sent(new Date("2026-11-25T10:00:00.000Z")), true);
    assert.equal(sent(null), false);
  });

  // card 6e2d07b0: the partner portal marks a sheet that awaits THIS user's signature; it needs who the sheet was sent to. MI PIROSIT: a
  // recipient that is dropped from the row (every sheet looks like someone else's), or an undefined instead of null when the account was deleted
  it("carries who the newest version was sent to (null when the recipient account is gone)", () => {
    const sentTo = (sentForSignatureToUserId: string | null) =>
      toWorksheetListItem(
        row({
          versions: [
            {
              version: 1,
              status: "AWAITING_SIGNATURE",
              subject: "Kitalált munka",
              grossAmount: new Prisma.Decimal("0"),
              sentForSignatureAt: new Date("2026-11-30T19:00:00.000Z"),
              sentForSignatureToUserId,
              _count: { lines: 0 },
              lines: [],
            },
          ],
        }),
      ).sentForSignatureToUserId;
    assert.equal(sentTo("user-1"), "user-1");
    assert.equal(sentTo(null), null);
  });

  it("kiadja a jelenlegi verzió összes munkaóráját", () => {
    assert.equal(toWorksheetListItem(row()).laborHours, "4");
  });

  it("tétel nélküli lapnál a munkaóra nulla, nem hiány", () => {
    const item = toWorksheetListItem(
      row({
        versions: [
          {
            version: 1,
            status: "DRAFT",
            subject: "Üres",
            grossAmount: new Prisma.Decimal("0"),
            _count: { lines: 0 },
            lines: [],
          },
        ],
      }),
    );
    assert.equal(item.laborHours, "0");
  });

  it("kiadja a megnyitás pillanatát ISO-ként (a Megnyitva oszlop és szűrő alapja, a785e580)", () => {
    assert.equal(
      toWorksheetListItem(row()).createdAt,
      "2026-10-03T21:30:00.000Z",
    );
  });

  it("kiadja a kapcsolódó hibajegyet", () => {
    assert.deepEqual(toWorksheetListItem(row()).serviceJob, {
      id: "job-1",
      jobNumber: "HJ-2026-0001",
      kind: "REPAIR",
    });
  });

  // a karbantartási lap nem hibajegy: a jegy fajtája megy a sorban, hogy a hivatkozás a Karbantartás alá vigyen (Balázs, 2026-11-18)
  it("a karbantartási lap fajtáját is kiadja", () => {
    assert.equal(
      toWorksheetListItem(
        row({
          serviceJob: {
            id: "job-2",
            jobNumber: "HJ-2026-0002",
            kind: "MAINTENANCE",
          },
        }),
      ).serviceJob?.kind,
      "MAINTENANCE",
    );
  });

  it("hibajegy nélküli lapnál a mező null", () => {
    assert.equal(
      toWorksheetListItem(row({ serviceJob: null })).serviceJob,
      null,
    );
  });

  it("az ár nem kerül a sorba a munkaóra miatt", () => {
    // the hours read only kind, quantity and worker count; the list row keeps
    // exactly the one amount it had before (grossAmount), nothing more
    const item = toWorksheetListItem(row());
    const keys = Object.keys(item).filter((key) => /amount|price/i.test(key));
    assert.deepEqual(keys, ["grossAmount"]);
  });
});
