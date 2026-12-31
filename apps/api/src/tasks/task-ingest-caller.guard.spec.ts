import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import {
  type ExecutionContext,
  ForbiddenException,
  Logger,
} from "@nestjs/common";

import { ServiceTokenGuard } from "./service-token.guard.js";
import {
  TASK_INGEST_CALLERS,
  TaskIngestCallerGuard,
} from "./task-ingest-caller.guard.js";
import { TaskIngestController } from "./task-ingest.controller.js";

const contextFor = (serviceToken?: { slug: string; tokenHash: string }) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ serviceToken }) }),
  }) as unknown as ExecutionContext;

describe("who may send tasks to the ingest", () => {
  it("is the two fleet senders and nobody else", () => {
    assert.deepEqual([...TASK_INGEST_CALLERS], ["acrobot", "polip"]);
    const guard = new TaskIngestCallerGuard();
    for (const slug of TASK_INGEST_CALLERS)
      assert.equal(
        guard.canActivate(contextFor({ slug, tokenHash: "h" })),
        true,
      );
  });

  it("refuses another token and logs its slug, not the token", () => {
    const warn = mock.method(Logger.prototype, "warn", () => undefined);
    try {
      const guard = new TaskIngestCallerGuard();
      for (const token of [
        { slug: "content-agent", tokenHash: "secret-hash" },
        { slug: "Acrobot", tokenHash: "secret-hash" },
        undefined,
      ])
        assert.throws(
          () => guard.canActivate(contextFor(token)),
          ForbiddenException,
        );
      const lines = warn.mock.calls.map((call) => String(call.arguments[0]));
      assert.equal(lines.length, 3);
      assert.match(lines[0]!, /"content-agent"/);
      assert.ok(lines.every((line) => !line.includes("secret-hash")));
    } finally {
      warn.mock.restore();
    }
  });

  it("stands on the ingest route after the token check", () => {
    // the order matters: the second guard reads what the first one attached
    assert.deepEqual(Reflect.getMetadata("__guards__", TaskIngestController), [
      ServiceTokenGuard,
      TaskIngestCallerGuard,
    ]);
  });
});
