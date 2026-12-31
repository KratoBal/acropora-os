import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Prisma } from "@acropora/database";

import { revokeUserSessions } from "./session-revocation.js";

/**
 * The api package's root, from wherever the runner stands: the compiled specs
 * live under `test-dist/` with no `src/` in the path, so the source is found
 * from the working directory (the package itself, or the repository root).
 */
function apiRoot(): string {
  return existsSync(join(process.cwd(), "src/users"))
    ? process.cwd()
    : join(process.cwd(), "apps/api");
}

type Call = { op: "deleteMany" | "updateMany"; args: Record<string, unknown> };

function fakeTx(counts = { deleted: 2, ended: 1 }) {
  const calls: Call[] = [];
  const tx = {
    session: {
      deleteMany: async (args: Record<string, unknown>) => {
        calls.push({ op: "deleteMany", args });
        return { count: counts.deleted };
      },
      updateMany: async (args: Record<string, unknown>) => {
        calls.push({ op: "updateMany", args });
        return { count: counts.ended };
      },
    },
  } as unknown as Pick<Prisma.TransactionClient, "session">;
  return { tx, calls };
}

describe("revokeUserSessions", () => {
  it("deletes every session of THAT user but the assistant's (web, mobile, OnDemand)", async () => {
    const { tx, calls } = fakeTx();
    await revokeUserSessions(tx, "user-7", new Date("2026-12-06T12:00:00Z"));
    const del = calls.find((c) => c.op === "deleteMany");
    assert.deepEqual(del?.args, {
      where: { userId: "user-7", kind: { not: "ASSISTANT_READONLY" } },
    });
  });

  it("spares exactly the session whose token hash is given, and never an assistant session", async () => {
    const { tx, calls } = fakeTx();
    await revokeUserSessions(
      tx,
      "user-7",
      new Date("2026-12-06T12:00:00Z"),
      "hash-of-the-requesters-token",
    );
    const del = calls.find((c) => c.op === "deleteMany");
    assert.deepEqual(del?.args, {
      where: {
        userId: "user-7",
        kind: { not: "ASSISTANT_READONLY" },
        NOT: { tokenHash: "hash-of-the-requesters-token" },
      },
    });
    const upd = calls.find((c) => c.op === "updateMany");
    assert.equal(JSON.stringify(upd?.args).includes("hash-of"), false);
  });

  it("ends the live assistant sessions by setting their expiry to now, not by deleting", async () => {
    const { tx, calls } = fakeTx();
    const now = new Date("2026-12-06T12:00:00Z");
    await revokeUserSessions(tx, "user-7", now);
    const upd = calls.find((c) => c.op === "updateMany");
    assert.deepEqual(upd?.args, {
      where: {
        userId: "user-7",
        kind: "ASSISTANT_READONLY",
        expiresAt: { gt: now },
      },
      data: { expiresAt: now },
    });
    // the audit rows of assistant sessions are never deleted
    assert.equal(calls.filter((c) => c.op === "deleteMany").length, 1);
  });

  it("reports how many of each it ended", async () => {
    const { tx } = fakeTx({ deleted: 3, ended: 2 });
    assert.deepEqual(await revokeUserSessions(tx, "user-7"), {
      user: 3,
      assistant: 2,
    });
  });
});

/**
 * THE WIRING, NOT ONLY THE HELPER: a helper nobody calls revokes nothing. The
 * password change must end the sessions in the SAME transaction as the new
 * hash (`tx`, not the global client), after the hash is written. The end-to-end
 * proof, a real old token answering 401, is the integration spec next to this
 * file; this one runs without a database.
 */
describe("users.repository setPassword", () => {
  const source = readFileSync(
    join(apiRoot(), "src/users/users.repository.ts"),
    "utf8",
  )
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const start = source.indexOf("setPassword(id: string");
  const body = source.slice(start, source.indexOf("setActive(", start));

  it("ends the old sessions through the transaction client, after writing the hash", () => {
    assert.ok(start > 0 && body.length > 100, "setPassword was found");
    const hash = body.indexOf("passwordHash, passwordUpdatedAt");
    const revoke = body.indexOf("revokeUserSessions(tx, id)");
    assert.ok(hash > 0, "the hash is written");
    assert.ok(revoke > hash, "the sessions end after the hash, in `tx`");
  });

  it("puts the number of ended sessions into the audit row", () => {
    assert.match(body, /revokedSessions: revoked\.user/);
    assert.match(body, /revokedAssistantSessions: revoked\.assistant/);
  });
});

/**
 * THE SAME WIRING FOR THE DEACTIVATION (B31): a deactivated account's sessions
 * end in the transaction that flips the flag, and ONLY on deactivation (a
 * reactivation has nothing alive to end). Both writes retry a lost
 * serialization race as a whole transaction (P2034, barracuda on #3258).
 */
describe("users.repository setActive", () => {
  const source = readFileSync(
    join(apiRoot(), "src/users/users.repository.ts"),
    "utf8",
  )
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const start = source.indexOf("setActive(id: string");
  const body = source.slice(start, source.indexOf("private event(", start));

  it("ends the sessions through the transaction client, and only when deactivating", () => {
    assert.ok(start > 0 && body.length > 100, "setActive was found");
    assert.match(
      body,
      /const revoked = isActive \? null : await revokeUserSessions\(tx, id\)/,
    );
  });

  it("puts the numbers of ended sessions into the audit row of a deactivation", () => {
    assert.match(body, /revokedSessions: revoked\.user/);
    assert.match(body, /revokedAssistantSessions: revoked\.assistant/);
  });

  it("retries a lost serialization race for the password change and for the deactivation", () => {
    assert.match(body, /retryOnSerializationConflict\(/);
    const passwordStart = source.indexOf("setPassword(id: string");
    const passwordBody = source.slice(
      passwordStart,
      source.indexOf("setActive(", passwordStart),
    );
    assert.match(passwordBody, /retryOnSerializationConflict\(/);
  });
});
