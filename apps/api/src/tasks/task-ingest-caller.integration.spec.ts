/** A revoked token stays rejected, whatever its slug (real database). */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { hashSessionToken } from "../auth/session-token.util.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { ServiceTokenGuard } from "./service-token.guard.js";
import { ServiceTokenRepository } from "./service-token.repository.js";

const gate = integrationDatabaseGate(process.env);
const SLUG = "ingestrevoked";
const RAW = "revoked-ingest-token-for-the-guard-test";

const removeLeftovers = () =>
  prisma.serviceToken.deleteMany({ where: { slug: SLUG } });

describe(
  "a revoked service token on the ingest",
  { skip: gate.mode === "skip" },
  () => {
    const guard = new ServiceTokenGuard(new ServiceTokenRepository());
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization: `Bearer ${RAW}` } }),
      }),
    } as unknown as ExecutionContext;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      await prisma.serviceToken.create({
        data: { slug: SLUG, name: SLUG, tokenHash: hashSessionToken(RAW) },
      });
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
    });

    it("passes while live and is rejected once revoked", async () => {
      assert.equal(await guard.canActivate(context), true);
      await prisma.serviceToken.update({
        where: { slug: SLUG },
        data: { revokedAt: new Date() },
      });
      await assert.rejects(
        () => guard.canActivate(context),
        UnauthorizedException,
      );
    });
  },
);
