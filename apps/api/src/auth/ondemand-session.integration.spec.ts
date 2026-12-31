import "reflect-metadata";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { prisma } from "@acropora/database";

import { configureApp } from "../app.configuration.js";
import { AppModule } from "../app.module.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { hashPassword } from "../users/password.util.js";
import { UsersRepository } from "../users/users.repository.js";

// THE WHOLE APPLICATION, A REAL DATABASE: that `AppModule` uses the guard (`ondemand-session.spec.ts` builds its own module), that the new
// kind is in the database, and that a changed password ends it. Writes and deletes rows: only against a database named for testing.
const gate = integrationDatabaseGate(process.env);

describe(
  "the OnDemand session in the whole application",
  { skip: gate.mode === "skip" },
  () => {
    const email = `ondemand-session-${Date.now()}@example.invalid`;
    const password = "correct horse battery staple";
    let app: INestApplication;
    let base: string;
    let userId = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const user = await prisma.user.create({
        data: {
          email,
          displayName: "OnDemand session",
          role: "OWNER",
          isActive: true,
          passwordHash: await hashPassword(password),
          passwordUpdatedAt: new Date(),
        },
      });
      userId = user.id;
      app = await NestFactory.create(AppModule, { logger: false });
      configureApp(app);
      await app.listen(0, "127.0.0.1");
      const { port } = app.getHttpServer().address() as AddressInfo;
      base = `http://127.0.0.1:${port}`;
    });
    after(async () => {
      await app?.close();
      if (!userId) return;
      await prisma.domainEvent.deleteMany({ where: { aggregateId: userId } });
      await prisma.auditLog.deleteMany({ where: { entityId: userId } });
      // the sessions go with the user (Cascade)
      await prisma.user.delete({ where: { id: userId } });
    });

    const status = async (token: string, path: string, method = "GET") =>
      (
        await fetch(`${base}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}` },
        })
      ).status;
    async function signIn(client: "ondemand" | "mobile"): Promise<string> {
      const response = await fetch(`${base}/auth/${client}/login/password`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(response.status, 201);
      return ((await response.json()) as { token: string }).token;
    }

    it("reaches the projects and nothing else, where the same person's phone reaches the rest; a changed password ends it", async () => {
      const ondemand = await signIn("ondemand");
      const phone = await signIn("mobile");
      assert.equal(await status(ondemand, "/auth/me"), 200);
      assert.equal(await status(ondemand, "/mediatar/projects"), 200);
      for (const path of ["/customers", "/users", "/service/assets"]) {
        assert.equal(await status(ondemand, path), 403, path);
        assert.equal(await status(phone, path), 200, path);
      }

      await new UsersRepository().setPassword(
        userId,
        { password: "a different long passphrase" },
        userId,
      );
      assert.equal(await status(ondemand, "/auth/me"), 401);
      assert.equal(await status(phone, "/auth/me"), 401);
      assert.equal(await prisma.session.count({ where: { userId } }), 0);
    });
  },
);
