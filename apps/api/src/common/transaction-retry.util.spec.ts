import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { retryOnSerializationConflict } from "./transaction-retry.util.js";

class FakePrismaKnownRequestError extends Error {
  code: string;
  meta?: unknown;
  constructor(code: string, message = "fake prisma error", meta?: unknown) {
    super(message);
    this.code = code;
    this.meta = meta;
  }
}

describe("retryOnSerializationConflict", () => {
  it("returns the result immediately on first-attempt success without retrying", async () => {
    let calls = 0;
    const result = await retryOnSerializationConflict(async () => {
      calls += 1;
      return "ok";
    });
    assert.equal(result, "ok");
    assert.equal(calls, 1);
  });

  it("retries a fresh call of operation() on P2034 and succeeds once it stops conflicting", async () => {
    let calls = 0;
    const result = await retryOnSerializationConflict(async () => {
      calls += 1;
      if (calls < 3) throw new FakePrismaKnownRequestError("P2034");
      return `succeeded-on-attempt-${calls}`;
    });
    assert.equal(result, "succeeded-on-attempt-3");
    assert.equal(calls, 3);
  });

  it("rethrows immediately (no retry) for any non-P2034 error, even a real business error", async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        retryOnSerializationConflict(async () => {
          calls += 1;
          throw new Error("A leltár nem található.");
        }),
      /A leltár nem található\./,
    );
    assert.equal(calls, 1, "must not retry a non-serialization error");
  });

  it("rethrows immediately for a P2002 (unrelated Prisma error code), no retry", async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        retryOnSerializationConflict(async () => {
          calls += 1;
          throw new FakePrismaKnownRequestError("P2002");
        }),
      (error: unknown) =>
        error instanceof FakePrismaKnownRequestError && error.code === "P2002",
    );
    assert.equal(calls, 1);
  });

  it("retries a serialization failure and a deadlock Prisma does not name, and no other unnamed error", async () => {
    const callsFor = async (error: unknown) => {
      let calls = 0;
      await retryOnSerializationConflict(async () => {
        calls += 1;
        if (calls === 1) throw error;
      }).catch(() => undefined);
      return calls;
    };
    const unknown = (text: string, name = "PrismaClientUnknownRequestError") =>
      Object.assign(new Error(text), { name });
    const DEADLOCK =
      'PostgresError { code: "40P01", message: "deadlock detected", severity: "ERROR" }';
    const raw = (meta?: unknown, code = "P2010") =>
      new FakePrismaKnownRequestError(code, "x", meta);
    assert.deepEqual(
      [
        await callsFor(raw({ code: "40001" })),
        await callsFor(raw({ code: "40P01" })),
        // a broken constraint, a raw error without its state, and the state on another Prisma error
        await callsFor(raw({ code: "23505" })),
        await callsFor(raw()),
        await callsFor(raw({ code: "40P01" }, "P2002")),
        // a model write's deadlock has no Prisma code, only its text
        await callsFor(unknown(DEADLOCK)),
        await callsFor(unknown(DEADLOCK.replace("40P01", "23505"))),
        await callsFor(unknown(DEADLOCK, "Error")),
      ],
      [2, 2, 1, 1, 1, 2, 1, 1],
    );
  });

  it("gives up and rethrows the P2034 error after exhausting maxAttempts, never exceeding the cap", async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        retryOnSerializationConflict(async () => {
          calls += 1;
          throw new FakePrismaKnownRequestError("P2034");
        }, 3),
      (error: unknown) =>
        error instanceof FakePrismaKnownRequestError && error.code === "P2034",
    );
    assert.equal(
      calls,
      3,
      "must attempt exactly maxAttempts times, no more, no fewer",
    );
  });

  it("each attempt is an independent call to operation() - no shared/leaked state assumed", async () => {
    const attemptsSeen: number[] = [];
    await retryOnSerializationConflict(async () => {
      const thisAttempt = attemptsSeen.length + 1;
      attemptsSeen.push(thisAttempt);
      if (thisAttempt < 2) throw new FakePrismaKnownRequestError("P2034");
      return "done";
    });
    assert.deepEqual(attemptsSeen, [1, 2]);
  });
});
