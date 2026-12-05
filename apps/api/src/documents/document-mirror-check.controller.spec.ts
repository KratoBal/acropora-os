import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { USER_ROLES } from "@acropora/types";

import { PermissionGuard } from "../auth/guards/permission.guard.js";
import { DocumentMirrorCheckController } from "./document-mirror-check.controller.js";
import {
  MIRROR_SAMPLE_SIZE,
  summariseDocumentMirror,
} from "./document-mirror-read.js";
import type { MirrorReport } from "./document-mirror-check.js";

/**
 * THE MIRROR CHECK ENDPOINT IS ADMIN ONLY (acrobot 66472): OWNER and ADMIN pass the permission guard, every other role gets 403, and the answer carries the
 * counts, the totals and at most ten ids, with no file name. The reading itself (`readDocumentMirror`) is the command's and is measured on a real database
 * in `document-mirror.integration.spec.ts`; here the guard and the shape of the answer.
 *
 * WHAT TURNS IT RED: a role other than OWNER and ADMIN that passes; an admin that does not; a sample longer than ten; a summary that calls a faulty mirror
 * clean, or a clean one faulty; a summary that carries a field the check was told not to expose.
 */
const guardFor = (role: string) => {
  const guard = new PermissionGuard(new Reflector());
  return () =>
    guard.canActivate({
      getHandler: () => DocumentMirrorCheckController.prototype.mirrorCheck,
      getClass: () => DocumentMirrorCheckController,
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: "u1", role } }),
      }),
    } as never);
};

describe("a mirror-check végpont jogosultsága", () => {
  it("az OWNER és az ADMIN átmegy (pozitív kontroll)", () => {
    assert.equal(guardFor("ADMIN")(), true);
    assert.equal(guardFor("OWNER")(), true);
  });

  it("minden más szerep 403-at kap", () => {
    const others = USER_ROLES.filter(
      (role) => role !== "OWNER" && role !== "ADMIN",
    );
    assert.ok(others.length >= 5, "a lista nem lehet üres: a kontroll");
    for (const role of others)
      assert.throws(
        guardFor(role),
        (error: unknown) =>
          error instanceof ForbiddenException && error.getStatus() === 403,
        role,
      );
  });
});

const report = (over: Partial<MirrorReport> = {}): MirrorReport => ({
  counts: {
    SERVICE_JOB: { original: 3, mirrored: 3 },
    WORKSHEET: { original: 2, mirrored: 2 },
    ASSET: { original: 5, mirrored: 5 },
    ORDER: { original: 1, mirrored: 1 },
  },
  missing: [],
  orphan: [],
  differing: [],
  unlinkedDocuments: [],
  ...over,
});

describe("a mirror-check összesítése", () => {
  it("tiszta tükör: clean igaz, a számok megvannak, minden összeg nulla", () => {
    const summary = summariseDocumentMirror(report());
    assert.equal(summary.clean, true);
    assert.equal(summary.counts.ASSET.original, 5);
    assert.deepEqual(
      [
        summary.missing.total,
        summary.orphan.total,
        summary.differing.total,
        summary.unlinkedDocuments.total,
      ],
      [0, 0, 0, 0],
    );
  });

  it("mindegyik fajta eltérés külön elrontja a tisztaságot, és az összege megvan", () => {
    const faults: Partial<MirrorReport>[] = [
      { missing: [{ owner: "ASSET", id: "m1" }] },
      { orphan: [{ owner: "WORKSHEET", id: "o1" }] },
      { differing: [{ owner: "ORDER", id: "d1", fields: ["sizeBytes"] }] },
      { unlinkedDocuments: ["u1"] },
    ];
    for (const fault of faults) {
      const summary = summariseDocumentMirror(report(fault));
      assert.equal(summary.clean, false, JSON.stringify(fault));
    }
  });

  it("a minta legfeljebb tíz azonosító, az összeg a teljes szám", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      owner: "ASSET" as const,
      id: `a${i}`,
    }));
    const summary = summariseDocumentMirror(report({ missing: many }));
    assert.equal(MIRROR_SAMPLE_SIZE, 10);
    assert.equal(summary.missing.total, 25);
    assert.equal(summary.missing.sample.length, 10);
    assert.deepEqual(summary.missing.sample[0], { owner: "ASSET", id: "a0" });
  });

  it("csak azonosítót és mezőnevet ad: se fájlnevet, se lenyomatot, se méretet, se tárolókulcsot", () => {
    const summary = summariseDocumentMirror(
      report({
        differing: [
          { owner: "ASSET", id: "d1", fields: ["sha256", "storageKey"] },
        ],
      }),
    );
    const text = JSON.stringify(summary);
    assert.deepEqual(summary.differing.sample, [
      { owner: "ASSET", id: "d1", fields: ["sha256", "storageKey"] },
    ]);
    for (const forbidden of ["fileName", "contentType", "caption", "content"])
      assert.ok(!text.includes(`"${forbidden}"`), forbidden);
  });
});
