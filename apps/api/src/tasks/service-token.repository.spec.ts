import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ExecutionContext } from "@nestjs/common";

import { WEBSHOP_WALLET_TOKEN_ID_ENV } from "../integrations/webshop-wallet/webshop-wallet.config.js";
import { WebshopWalletGuard } from "../integrations/webshop-wallet/webshop-wallet.guard.js";
import { ServiceTokenRepository } from "./service-token.repository.js";

/*
  WHAT TURNS THIS RED: a call let through by a guard leaves `lastUsedAt` empty; a revoked token records a use; a failed write
  stops the call; every call writes, instead of at most one a minute.
*/
const row = (over: Record<string, unknown> = {}) => ({
  id: "token-1",
  name: "Bolt",
  slug: "bolt",
  tokenHash: "hash",
  userId: null,
  dailyLimit: 200,
  lastUsedAt: null as Date | null,
  revokedAt: null as Date | null,
  createdAt: new Date("2026-10-05T20:00:00.000Z"),
  ...over,
});

const repository = (
  stored: ReturnType<typeof row>,
  write?: () => Promise<unknown>,
) => {
  const writes: Date[] = [];
  const tokens = new ServiceTokenRepository();
  (tokens as unknown as { database: unknown }).database = {
    serviceToken: {
      findUnique: async () => ({ ...stored }),
      update: async ({ data }: { data: { lastUsedAt: Date } }) => {
        await write?.();
        writes.push(data.lastUsedAt);
        stored.lastUsedAt = data.lastUsedAt;
        return stored;
      },
    },
  };
  return { tokens, writes };
};

const context = {
  switchToHttp: () => ({
    getRequest: () => ({ headers: { authorization: "Bearer raw" } }),
  }),
} as unknown as ExecutionContext;

describe("ServiceTokenRepository: last use", () => {
  it("is recorded when a guard lets a call through", async () => {
    const stored = row();
    const { tokens } = repository(stored);
    const guard = new WebshopWalletGuard(tokens, {
      [WEBSHOP_WALLET_TOKEN_ID_ENV]: "token-1",
    });

    assert.equal(await guard.canActivate(context), true);

    assert.ok(stored.lastUsedAt);
  });

  it("is written at most once a minute", async () => {
    const recent = repository(row({ lastUsedAt: new Date() }));
    await recent.tokens.findActive("raw");
    assert.equal(recent.writes.length, 0);

    const old = repository(row({ lastUsedAt: new Date(Date.now() - 61_000) }));
    await old.tokens.findActive("raw");
    await old.tokens.findActive("raw");
    assert.equal(old.writes.length, 1);
  });

  it("is not recorded for a revoked token", async () => {
    const { tokens, writes } = repository(row({ revokedAt: new Date() }));

    assert.equal(await tokens.findActive("raw"), null);

    assert.equal(writes.length, 0);
  });

  it("does not stop the call when the write fails", async () => {
    const { tokens } = repository(row(), async () => {
      throw new Error("the database is not there");
    });

    assert.equal((await tokens.findActive("raw"))?.id, "token-1");
  });
});
