import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import type { GameAdminService } from "./game-admin.service.js";
import { GameStudioService } from "./game-studio.service.js";

/*
  THE LIVE STUDIO'S DRAW (task os-sorsolas-studio-kulcs-20261222). What turns this red: a field beyond the closed list (a
  full address, a seed, an entrant); a winner or their masked address before there is a draw; a week with no candidate drawn (final
  and empty); a press that is not on record; a key that works revoked, expired, unknown, or after its issuer is inactive or
  lost the right to draw; a raw key kept or listed; the picture path of a week the public route would refuse.
*/
const NOW = new Date("2026-12-26T18:00:00Z");
const HOLDER = { keyId: "k1", userId: "u1" };
const FIELDS = [
  "kind",
  "questionId",
  "week",
  "state",
  "prizeName",
  "prizeImagePath",
  "candidates",
  "tickets",
  "blocked",
  "drawId",
  "drawnAt",
  "ticket",
  "winnerName",
  "winnerEmailMasked",
];

const DRAWN = {
  drawId: "d1",
  winnerName: "Kovács P.",
  winnerEmailMasked: "p***@example.invalid",
  ticket: 4,
  tickets: 9,
  drawnAt: "2026-12-26T18:00:00.000Z",
};

type Live = Awaited<ReturnType<GameAdminService["liveDraw"]>>;
const live = (over: Partial<Live> = {}): Live => ({
  kind: "WEEKLY",
  questionId: "q1",
  week: "2026-W52",
  prizeName: "Szivattyú",
  prizeImageId: "img1",
  candidates: 3,
  tickets: 3,
  blocked: null,
  drawn: null,
  ...over,
});

function studio(before: Live, after: Live = live({ drawn: DRAWN })) {
  const started: unknown[][] = [];
  const audit: { action: string; userId: string; entityId: string }[] = [];
  const admin = {
    liveDraw: async () => before,
    runLiveDraw: async (...args: unknown[]) => {
      started.push(args);
      return after;
    },
  } as unknown as GameAdminService;
  const service = new GameStudioService(admin);
  service.now = () => NOW;
  service.database = {
    gameQuestion: {
      findUnique: async () => ({ opensAt: new Date("2026-12-01T00:00:00Z") }),
      findFirst: async () => null,
    },
    auditLog: {
      create: async ({ data }: { data: (typeof audit)[number] }) =>
        void audit.push(data),
    },
  } as never;
  return { service, started, audit };
}

describe("the studio's view of a draw", () => {
  it("is the closed list, ready without a winner", async () => {
    const view = await studio(live()).service.draw({ kind: "WEEKLY" });
    assert.deepEqual(Object.keys(view), FIELDS);
    assert.equal(view.state, "ready");
    assert.equal(view.winnerName, null);
    assert.equal(view.winnerEmailMasked, null);
    assert.equal(view.prizeImagePath, "/jatek/nyeremeny-kep/q1");
  });

  it("drawn: the short name and the masked address, nothing more of the winner", async () => {
    const view = await studio(live({ drawn: DRAWN })).service.draw({
      kind: "WEEKLY",
    });
    assert.deepEqual(Object.keys(view), FIELDS);
    assert.equal(view.state, "drawn");
    assert.equal(view.winnerName, "Kovács P.");
    assert.equal(view.drawId, "d1");
    assert.equal(view.winnerEmailMasked, "p***@example.invalid");
    // no other field carries an address
    assert.doesNotMatch(
      JSON.stringify({ ...view, winnerEmailMasked: null }),
      /@/,
    );
  });

  it("not yet: the reason, or no candidate", async () => {
    const early = await studio(
      live({ blocked: "Még nem zárult le." }),
    ).service.draw({ kind: "WEEKLY" });
    assert.deepEqual(
      [early.state, early.blocked],
      ["notYet", "Még nem zárult le."],
    );
    const empty = await studio(
      live({ candidates: 0, tickets: 0 }),
    ).service.draw({ kind: "WEEKLY" });
    assert.deepEqual(
      [empty.state, empty.blocked],
      ["notYet", "Nincs sorsolható nevező."],
    );
  });

  it("no picture path for a week that is not the next one to open", async () => {
    const s = studio(live()).service;
    s.database.gameQuestion.findUnique = (async () => ({
      opensAt: new Date("2027-01-05T00:00:00Z"),
    })) as never;
    s.database.gameQuestion.findFirst = (async () => ({ id: "q0" })) as never;
    assert.equal((await s.draw({ kind: "WEEKLY" })).prizeImagePath, null);
    s.database.gameQuestion.findFirst = (async () => ({ id: "q1" })) as never;
    assert.notEqual((await s.draw({ kind: "WEEKLY" })).prizeImagePath, null);
  });
});

describe("the grand prize's picture", () => {
  it("the Christmas draw has one without a question, in the same closed list", async () => {
    const view = await studio(
      live({
        kind: "CHRISTMAS",
        questionId: null,
        week: null,
        prizeImageId: null,
      }),
    ).service.draw({ kind: "CHRISTMAS" });
    assert.deepEqual(Object.keys(view), FIELDS);
    assert.equal(view.prizeImagePath, "/jatek/nyeremeny-kep/fodij");
  });

  it("a week without its own picture does not borrow it", async () => {
    const view = await studio(live({ prizeImageId: null })).service.draw({
      kind: "WEEKLY",
    });
    assert.equal(view.prizeImagePath, null);
  });
});

describe("starting a draw", () => {
  it("runs the existing draw in the issuer's name, on record first", async () => {
    const { service, started, audit } = studio(live());
    const view = await service.start(
      { kind: "WEEKLY", questionId: "q1" },
      HOLDER,
      "203.0.113.7",
    );
    assert.equal(view.state, "drawn");
    assert.deepEqual(started, [[{ kind: "WEEKLY", questionId: "q1" }, "u1"]]);
    assert.deepEqual(
      audit.map((a) => [a.action, a.userId, a.entityId]),
      [["game.studio.draw", "u1", "k1"]],
    );
  });

  it("does not draw a week without a candidate, and records the press", async () => {
    const { service, started, audit } = studio(live({ candidates: 0 }));
    await assert.rejects(
      service.start({ kind: "WEEKLY", questionId: "q1" }, HOLDER, "x"),
      (e: { getResponse(): { code: string } }) =>
        e.getResponse().code === "NO_CANDIDATES",
    );
    assert.equal(started.length, 0);
    assert.equal(audit.length, 1);
  });

  it("an already drawn empty week still answers its result", async () => {
    const before = live({ candidates: 0, drawn: DRAWN });
    const { service, started } = studio(before, before);
    const view = await service.start({ kind: "CHRISTMAS" }, HOLDER, "x");
    assert.equal(view.state, "drawn");
    assert.equal(started.length, 1);
  });
});

/** A fake key store and user, enough for the keys' life. */
function keys(user: {
  isActive: boolean;
  role: string;
  permissionOverrides: { permission: string; effect: string }[];
}) {
  const rows: Record<string, unknown>[] = [];
  const service = new GameStudioService({} as GameAdminService);
  service.now = () => NOW;
  service.database = {
    gameStudioKey: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: "k1", revokedAt: null, ...data };
        rows.push(row);
        return row;
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        rows.find((r) => r.tokenHash === where.tokenHash) ?? null,
      update: async () => ({}),
      updateMany: async () => {
        const row = rows[0]!;
        if (row.revokedAt) return { count: 0 };
        row.revokedAt = NOW;
        return { count: 1 };
      },
    },
    user: { findUnique: async () => user },
    auditLog: { create: async () => ({}) },
  } as never;
  return { service, rows };
}
const OWNER = { isActive: true, role: "OWNER", permissionOverrides: [] };

describe("the studio key", () => {
  it("is kept as a hash, works until revoked", async () => {
    const { service, rows } = keys(OWNER);
    const made = await service.createKey({ name: "studio", days: 7 }, "u1");
    assert.equal(made.expiresAt.toISOString(), "2027-01-02T18:00:00.000Z");
    assert.equal(
      rows[0]!.tokenHash,
      createHash("sha256").update(made.key).digest("hex"),
    );
    assert.ok(!JSON.stringify(rows).includes(made.key));
    assert.deepEqual(await service.authenticate(made.key), HOLDER);
    assert.equal(await service.authenticate(`${made.key}x`), null);
    assert.deepEqual(await service.revokeKey("k1", "u1"), { revoked: true });
    assert.equal(await service.authenticate(made.key), null);
  });

  it("stops at its expiry", async () => {
    const { service } = keys(OWNER);
    const made = await service.createKey({ name: "studio", days: 1 }, "u1");
    service.now = () => new Date(made.expiresAt.getTime() - 1);
    assert.ok(await service.authenticate(made.key));
    service.now = () => made.expiresAt;
    assert.equal(await service.authenticate(made.key), null);
  });

  it("dies with the issuer's account or right to draw", async () => {
    for (const user of [
      { ...OWNER, isActive: false },
      { ...OWNER, role: "VIEWER" },
      {
        ...OWNER,
        permissionOverrides: [{ permission: "game.manage", effect: "REVOKE" }],
      },
    ]) {
      const { service } = keys(user);
      const made = await service.createKey({ name: "studio", days: 7 }, "u1");
      assert.equal(
        await service.authenticate(made.key),
        null,
        JSON.stringify(user),
      );
    }
  });
});
