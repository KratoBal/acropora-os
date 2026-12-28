import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";
import { PrismaClient } from "@acropora/database";
import {
  restoreStage,
  type RestoreReport,
} from "@acropora/database/stage-anonymization";
import {
  integrationDatabaseGate,
  integrationDatabaseUrl,
} from "../common/integration-database.js";

/**
 * PUTTING THE STAGE'S OWN CREDENTIALS AND TEAM ACCOUNTS BACK (card 07b56a1f), on a real Postgres: the rows travel as JSON from
 * one database to another, which only a real server can prove (bytes, enums, timestamps).
 *
 * Two scratch databases, created and dropped here, with every real migration: the pre-run copy (`stage_pre_anon_ci_<random>`)
 * and the stage as the run leaves it (`stage_restored_ci_<random>`: tokens gone, e-mails faked, the Medusa key emptied). All
 * rows are invented. The CI connection string is gated by `integrationDatabaseGate`.
 */

const run = promisify(execFile);
const gate = integrationDatabaseGate(process.env);
const SUFFIX = randomBytes(4).toString("hex");
const BEFORE = `stage_pre_anon_ci_${SUFFIX}`;
const STAGE = `stage_restored_ci_${SUFFIX}`;

const withDatabase = (url: string, database: string): string => {
  const next = new URL(url);
  next.pathname = `/${database}`;
  return next.toString();
};

describe(
  "Stage restore after anonymization, on scratch Postgres databases",
  { skip: gate.mode === "skip" },
  () => {
    let admin: PrismaClient;
    let source: PrismaClient;
    let target: PrismaClient;
    let ids: { mail: string; stray: string; team: string; smoke: string };
    let dry: RestoreReport;
    let done: RestoreReport;
    const key = Buffer.from("nem-valodi-titkositott-kulcs");

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const baseUrl = integrationDatabaseUrl(process.env);
      admin = new PrismaClient();
      // the names are generated above from hex digits only, so they are safe as identifiers
      await admin.$executeRawUnsafe(`CREATE DATABASE "${BEFORE}"`);
      await run(
        "pnpm",
        [
          "--filter",
          "@acropora/database",
          "exec",
          "prisma",
          "migrate",
          "deploy",
        ],
        {
          env: {
            ...process.env,
            DATABASE_URL: withDatabase(baseUrl, BEFORE),
          },
        },
      );
      await admin.$executeRawUnsafe(
        `CREATE DATABASE "${STAGE}" TEMPLATE "${BEFORE}"`,
      );
      source = new PrismaClient({
        datasources: { db: { url: withDatabase(baseUrl, BEFORE) } },
      });
      target = new PrismaClient({
        datasources: { db: { url: withDatabase(baseUrl, STAGE) } },
      });

      const person = (email: string, name: string, passwordHash: string) =>
        source.user.create({
          data: { email, displayName: name, role: "ADMIN", passwordHash },
        });
      const team = await person(
        "proba.kollega@acropora.hu",
        "Proba Kollega",
        "eredeti-lenyomat-kollega",
      );
      const smoke = await person(
        "flotta-smoke-admin@acropora.hu",
        "Smoke Admin",
        "eredeti-lenyomat-smoke",
      );
      const outsider = await person(
        "kulsos.partner@example.invalid",
        "Kulsos Partner",
        "eredeti-lenyomat-kulsos",
      );
      const token = (slug: string) =>
        source.serviceToken.create({
          data: {
            name: slug,
            slug,
            tokenHash: `lenyomat-${slug}`,
            userId: team.id,
          },
        });
      const mail = await token("webshop-mail");
      const stray = await token("egy-regi-eles-token");
      await source.medusaConnectionSetting.create({
        data: {
          id: "default",
          credentialMode: "DATABASE",
          encryptedApiKey: key,
          encryptionIv: key,
          authenticationTag: key,
          credentialUpdatedAt: new Date("2026-11-01T10:00:00.000Z"),
          credentialUpdatedByUserId: team.id,
        },
      });
      ids = { mail: mail.id, stray: stray.id, team: team.id, smoke: smoke.id };

      // the stage as the run leaves it: the same people with faked addresses and the stage hash, no token, no key
      for (const [index, user] of [team, smoke, outsider].entries())
        await target.user.create({
          data: {
            id: user.id,
            email: `uabcdefghij${index}@teszt.acropora.invalid`,
            displayName: `Alnev ${index}`,
            role: "ADMIN",
            passwordHash: "stage-lenyomat",
          },
        });
      await target.medusaConnectionSetting.create({
        data: { id: "default", credentialMode: "DATABASE" },
      });

      const restore = (apply: boolean) =>
        restoreStage({
          source,
          target,
          environment: { ACROPORA_WEBSHOP_MAIL_TOKEN_ID: mail.id },
          apply,
          withUnas: false,
        });
      dry = await restore(false);
      assert.equal(await target.serviceToken.count(), 0, "a dry run wrote");
      done = await restore(true);
    });

    after(async () => {
      await source?.$disconnect();
      await target?.$disconnect();
      if (admin) {
        await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${STAGE}"`);
        await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${BEFORE}"`);
        await admin.$disconnect();
      }
    });

    it("puts back the configured token with its own id and hash, and leaves the unnamed one removed", async () => {
      const tokens = await target.serviceToken.findMany();
      assert.deepEqual(
        tokens.map((t) => [t.id, t.tokenHash, t.userId]),
        [[ids.mail, "lenyomat-webshop-mail", ids.team]],
      );
      assert.deepEqual(dry.tokens.restored, ["webshop-mail"]);
      assert.deepEqual(done.tokens.restored, ["webshop-mail"]);
      assert.deepEqual(done.tokens.leftRemoved, ["egy-regi-eles-token"]);
      assert.equal(done.complete, true);
    });

    it("puts the Medusa key back byte for byte", async () => {
      const setting = await target.medusaConnectionSetting.findUnique({
        where: { id: "default" },
      });
      assert.deepEqual(Buffer.from(setting!.encryptedApiKey!), key);
      assert.equal(setting!.credentialMode, "DATABASE");
      assert.equal(
        setting!.credentialUpdatedAt?.toISOString(),
        "2026-11-01T10:00:00.000Z",
      );
    });

    it("gives the team its addresses back, the stage password staying, and the smoke account its own password", async () => {
      const users = new Map(
        (await target.user.findMany()).map((u) => [u.id, u]),
      );
      assert.equal(users.get(ids.team)?.email, "proba.kollega@acropora.hu");
      assert.equal(users.get(ids.team)?.passwordHash, "stage-lenyomat");
      assert.equal(
        users.get(ids.smoke)?.email,
        "flotta-smoke-admin@acropora.hu",
      );
      assert.equal(
        users.get(ids.smoke)?.passwordHash,
        "eredeti-lenyomat-smoke",
      );
      const text = JSON.stringify([...users.values()]);
      assert.ok(!text.includes("kulsos.partner"), "an outsider came back");
      assert.deepEqual(done.accounts, { team: 1, smoke: 1, reefClub: 0 });
    });
  },
);
