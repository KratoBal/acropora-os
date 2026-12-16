import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UnauthorizedException } from "@nestjs/common";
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
