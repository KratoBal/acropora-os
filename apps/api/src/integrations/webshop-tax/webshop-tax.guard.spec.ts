import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpException, UnauthorizedException } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";

import type { ServiceTokenRepository } from "../../tasks/service-token.repository.js";
import { WEBSHOP_MAIL_TOKEN_ID_ENV } from "../webshop-mail/webshop-mail.config.js";
import { WEBSHOP_TAX_TOKEN_ID_ENV } from "./webshop-tax.config.js";
import { WebshopTaxGuard } from "./webshop-tax.guard.js";

const token = (id: string) => ({
  id,
  name: id,
  slug: id,
  tokenHash: "hash",
  userId: null,
  dailyLimit: 200,
  lastUsedAt: null,
  revokedAt: null,
  createdAt: new Date("2026-12-16T20:00:00.000Z"),
});

const context = (authorization?: string) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization } }),
    }),
  }) as unknown as ExecutionContext;

const repository = (found: ReturnType<typeof token> | null) =>
  ({ findActive: async () => found }) as unknown as ServiceTokenRepository;

const configured: NodeJS.ProcessEnv = {
  [WEBSHOP_TAX_TOKEN_ID_ENV]: "token-webshop-tax",
  [WEBSHOP_MAIL_TOKEN_ID_ENV]: "token-webshop-mail",
};

/**
 * THE COMPANY-DATA LOOKUP'S OWN DOOR. WHAT TURNS THIS RED: the mail renderer's live token opening this route (a token that renders mails must not look up taxpayers);
 * an unset configuration accepting anything; a missing or non-Bearer header reaching the token store; a revoked or unknown token passing.
 */
describe("WebshopTaxGuard", () => {
  it("accepts its own token", async () => {
    const guard = new WebshopTaxGuard(
      repository(token("token-webshop-tax")),
      configured,
    );
    assert.equal(await guard.canActivate(context("Bearer raw")), true);
  });

  it("refuses the mail renderer's live token, as if it were unknown", async () => {
    const guard = new WebshopTaxGuard(
      repository(token("token-webshop-mail")),
      configured,
    );
    await assert.rejects(
      guard.canActivate(context("Bearer raw")),
      UnauthorizedException,
    );
  });

  it("refuses an unknown or revoked token (the store finds none)", async () => {
    const guard = new WebshopTaxGuard(repository(null), configured);
    await assert.rejects(
      guard.canActivate(context("Bearer raw")),
      UnauthorizedException,
    );
  });

  it("refuses everything when its token is not configured", async () => {
    const guard = new WebshopTaxGuard(
      repository(token("token-webshop-tax")),
      {},
    );
    await assert.rejects(
      guard.canActivate(context("Bearer raw")),
      UnauthorizedException,
    );
  });

  it("refuses a missing or non-Bearer header without a lookup", async () => {
    let lookups = 0;
    const guard = new WebshopTaxGuard(
      {
        findActive: async () => (lookups++, token("token-webshop-tax")),
      } as unknown as ServiceTokenRepository,
      configured,
    );
    await assert.rejects(guard.canActivate(context()), UnauthorizedException);
    await assert.rejects(
      guard.canActivate(context("Basic raw")),
      UnauthorizedException,
    );
    assert.equal(lookups, 0);
  });
});

/**
 * THE RECORD'S DAILY LIMIT (barracuda #3566). WHAT TURNS THIS RED: calls past the record's own `dailyLimit` still passing (the NAV quota is the OS's to protect
 * if the shop's limits slip); the limit not being the RECORD's (a fixed number for every token); the count not starting over the next UTC day; a refused
 * try (an unknown token, the wrong record) counting against the day; a call refused as over the limit being answered with anything but a 429.
 */
describe("WebshopTaxGuard, the daily limit", () => {
  const DAY1 = Date.parse("2026-12-16T10:00:00.000Z");
  const DAY2 = Date.parse("2026-12-17T00:00:01.000Z");
  const limited = (limit: number) => ({
    ...token("token-webshop-tax"),
    dailyLimit: limit,
  });
  const guardAt = (limit: number, clock: { now: number }) =>
    new WebshopTaxGuard(
      repository(limited(limit)),
      configured,
      () => clock.now,
    );

  it("lets the record's own limit through and answers the next call with a 429", async () => {
    const clock = { now: DAY1 };
    const guard = guardAt(3, clock);
    for (let i = 0; i < 3; i++)
      assert.equal(await guard.canActivate(context("Bearer raw")), true);
    await assert.rejects(
      guard.canActivate(context("Bearer raw")),
      (error: unknown) => {
        assert.ok(error instanceof HttpException);
        assert.equal(error.getStatus(), 429);
        return true;
      },
    );
  });

  it("follows the record's own number, not a fixed one", async () => {
    const clock = { now: DAY1 };
    const small = guardAt(1, clock);
    assert.equal(await small.canActivate(context("Bearer raw")), true);
    await assert.rejects(
      small.canActivate(context("Bearer raw")),
      HttpException,
    );
    const large = guardAt(5, clock);
    for (let i = 0; i < 5; i++)
      assert.equal(await large.canActivate(context("Bearer raw")), true);
  });

  it("starts the count over on the next UTC day", async () => {
    const clock = { now: DAY1 };
    const guard = guardAt(2, clock);
    await guard.canActivate(context("Bearer raw"));
    await guard.canActivate(context("Bearer raw"));
    await assert.rejects(
      guard.canActivate(context("Bearer raw")),
      HttpException,
    );
    clock.now = DAY2;
    assert.equal(await guard.canActivate(context("Bearer raw")), true);
  });

  it("does not count a refused try (an unknown token, the mail token, no header) against the day", async () => {
    const clock = { now: DAY1 };
    const unknown = new WebshopTaxGuard(
      repository(null),
      configured,
      () => clock.now,
    );
    const mail = new WebshopTaxGuard(
      repository(token("token-webshop-mail")),
      configured,
      () => clock.now,
    );
    for (let i = 0; i < 10; i++) {
      await assert.rejects(
        unknown.canActivate(context("Bearer raw")),
        UnauthorizedException,
      );
      await assert.rejects(
        mail.canActivate(context("Bearer raw")),
        UnauthorizedException,
      );
      await assert.rejects(
        unknown.canActivate(context()),
        UnauthorizedException,
      );
    }
    // the same guard instance, with its own record, still has its whole day
    const own = guardAt(2, clock);
    assert.equal(await own.canActivate(context("Bearer raw")), true);
    assert.equal(await own.canActivate(context("Bearer raw")), true);
  });
});
