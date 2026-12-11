import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";

import { AquaWizConnectionRepository } from "./aquawiz-connection.repository.js";
import { AquaWizConnectionService } from "./aquawiz-connection.service.js";
import { AquaWizCredentialCryptoService } from "./aquawiz-credential-crypto.service.js";
import { encryptAquaWizPassword } from "./aquawiz-credential-crypto.service.js";

/**
 * THE STORAGE, MEASURED AGAINST A REAL POSTGRESQL.
 *
 * What a faked client cannot prove: that the envelope lives in BYTEA columns and comes back byte for byte, that the revision lock lets
 * exactly one of two parallel saves through, that an unknown aquarium writes NOTHING (no field, no audit row), that deleting the mapped
 * aquarium clears the mapping instead of failing, and that the audit log carries field names and never a value.
 */
const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

const TEST_ACTOR_PREFIX = "aquawiz-connection-";
const AQUARIUM_NUMBER = `AQW-INT-${Date.now() % 1_000_000}`;
const REEFCLUB_AQUARIUM_NUMBER = `AQW-RC-${Date.now() % 1_000_000}`;
const PASSWORD = "integration-password-not-a-real-one";
const USERNAME = "integration-user@example.invalid";

const masterKeyEnvironment = {
  AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION: "1",
  AQUAWIZ_CREDENTIAL_MASTER_KEY_V1: Buffer.alloc(32, 5).toString("base64"),
};

async function resetSingleton() {
  await prisma.aquaWizConnectionSetting.update({
    where: { id: "aquawiz" },
    data: {
      username: null,
      serialNumber: null,
      aquariumId: null,
      encryptedCredentials: null,
      encryptionIv: null,
      authenticationTag: null,
      keyVersion: null,
      credentialRevision: 0,
      credentialUpdatedAt: null,
      credentialUpdatedByUserId: null,
    },
  });
}

describe(
  "AquaWizConnectionRepository integration",
  { skip: !runIntegration },
  () => {
    const repository = new AquaWizConnectionRepository();
    let actorId = "";
    let aquariumId = "";
    let reefClubAquariumId = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const actor = await prisma.user.create({
        data: {
          email: `${TEST_ACTOR_PREFIX}${Date.now()}@example.invalid`,
          displayName: "AquaWiz connection integration actor",
          role: "ADMIN",
        },
      });
      actorId = actor.id;
      aquariumId = (
        await prisma.aquarium.create({
          data: {
            aquariumNumber: AQUARIUM_NUMBER,
            name: "AquaWiz integration aquarium",
            ownershipType: "OWN",
          },
        })
      ).id;
      const account = await prisma.reefClubAccount.create({
        data: {
          email: `${TEST_ACTOR_PREFIX}rc-${Date.now()}@example.invalid`,
          consentVersion: "teszt-1",
          consentAt: new Date(),
        },
      });
      reefClubAquariumId = (
        await prisma.aquarium.create({
          data: {
            aquariumNumber: REEFCLUB_AQUARIUM_NUMBER,
            name: "AquaWiz integration private aquarium",
            ownershipType: "OWN",
            ownerAccountId: account.id,
          },
        })
      ).id;
      // The migration creates the single row. Asserted here, because without it every check below fails with the least telling error.
      assert.ok(
        await prisma.aquaWizConnectionSetting.findUnique({
          where: { id: "aquawiz" },
        }),
        "the migration must create the aquawiz row",
      );
      await resetSingleton();
      for (const [name, value] of Object.entries(masterKeyEnvironment))
        process.env[name] = value;
    });

    after(async () => {
      await prisma.auditLog.deleteMany({
        where: { entityType: "AquaWizConnectionSetting" },
      });
      await resetSingleton();
      await prisma.aquarium.deleteMany({
        where: {
          aquariumNumber: { in: [AQUARIUM_NUMBER, REEFCLUB_AQUARIUM_NUMBER] },
        },
      });
      await prisma.reefClubAccount.deleteMany({
        where: { email: { startsWith: TEST_ACTOR_PREFIX } },
      });
      if (actorId) await prisma.user.delete({ where: { id: actorId } });
      for (const name of Object.keys(masterKeyEnvironment))
        delete process.env[name];
      // The cleanup is measured, by prefix and not by the ids held in variables: a delete behind an `if` on an empty id would stay silent.
      // The settings row itself is a seeded singleton that is reset, not deleted, so it is not counted.
      nincsMaradek([
        {
          nev: "the suite's audit rows stayed after the cleanup",
          darab: await prisma.auditLog.count({
            where: { entityType: "AquaWizConnectionSetting" },
          }),
        },
        {
          nev: "the suite's user stayed after the cleanup",
          darab: await prisma.user.count({
            where: { email: { startsWith: TEST_ACTOR_PREFIX } },
          }),
        },
        {
          nev: "the suite's aquarium stayed after the cleanup",
          darab: await prisma.aquarium.count({
            where: {
              aquariumNumber: {
                in: [AQUARIUM_NUMBER, REEFCLUB_AQUARIUM_NUMBER],
              },
            },
          }),
        },
        {
          nev: "the suite's ReefClub account stayed after the cleanup",
          darab: await prisma.reefClubAccount.count({
            where: { email: { startsWith: TEST_ACTOR_PREFIX } },
          }),
        },
      ]);
    });

    it("stores the envelope in bytes and gives back exactly what went in, with the fields", async () => {
      const envelope = encryptAquaWizPassword(
        PASSWORD,
        1,
        masterKeyEnvironment,
      );

      const saved = await repository.update({
        fields: { username: USERNAME, serialNumber: "KH0001-AB", aquariumId },
        credential: { envelope, revision: 1 },
        actorUserId: actorId,
        now: new Date(),
      });

      assert.equal(saved.credentialRevision, 1);
      // not the return value of the save: read it again
      const reread = await repository.getSetting();
      assert.deepEqual(
        Buffer.from(reread!.encryptedCredentials!),
        envelope.encryptedCredentials,
      );
      assert.deepEqual(
        Buffer.from(reread!.encryptionIv!),
        envelope.encryptionIv,
      );
      assert.deepEqual(
        Buffer.from(reread!.authenticationTag!),
        envelope.authenticationTag,
      );
      assert.equal(reread!.keyVersion, "1");
      assert.equal(reread!.username, USERNAME);
      assert.equal(reread!.serialNumber, "KH0001-AB");
      assert.equal(reread!.aquariumId, aquariumId);
      assert.equal(reread!.credentialUpdatedAt !== null, true);
    });

    it("writes an audit row with field names only: no user name, no password, no serial number", async () => {
      const rows = await prisma.auditLog.findMany({
        where: {
          entityType: "AquaWizConnectionSetting",
          action: "aquawiz.connection.updated",
        },
      });

      assert.ok(rows.length >= 1, "positive control: a row exists to inspect");
      const text = JSON.stringify(rows);
      for (const secret of [PASSWORD, USERNAME, "KH0001-AB"])
        assert.ok(!text.includes(secret), `the audit text holds ${secret}`);
      assert.deepEqual(
        (rows[0]!.metadata as { changedFields: string[] }).changedFields.sort(),
        ["aquariumId", "password", "serialNumber", "username"],
      );
    });

    it("lets exactly one of two saves through that encrypted for the same next revision", async () => {
      const current = await repository.getSetting();
      const next = current!.credentialRevision + 1;
      const attempt = (password: string) =>
        repository.update({
          fields: {},
          credential: {
            envelope: encryptAquaWizPassword(
              password,
              next,
              masterKeyEnvironment,
            ),
            revision: next,
          },
          actorUserId: actorId,
          now: new Date(),
        });

      await attempt("first");
      await assert.rejects(
        attempt("second"),
        /AQUAWIZ_CONNECTION_CONCURRENT_UPDATE/,
      );

      assert.equal((await repository.getSetting())!.credentialRevision, next);
    });

    it("an unknown aquarium writes nothing: no field, no revision, no audit row", async () => {
      const before = await repository.getSetting();
      const auditBefore = await prisma.auditLog.count({
        where: { entityType: "AquaWizConnectionSetting" },
      });

      await assert.rejects(
        repository.update({
          fields: {
            username: "must-not-land@example.invalid",
            aquariumId: "no-such-aquarium",
          },
          credential: null,
          actorUserId: actorId,
          now: new Date(),
        }),
        /AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND/,
      );

      const after = await repository.getSetting();
      assert.equal(after!.username, before!.username);
      assert.equal(after!.aquariumId, before!.aquariumId);
      assert.equal(
        await prisma.auditLog.count({
          where: { entityType: "AquaWizConnectionSetting" },
        }),
        auditBefore,
      );
    });

    it("a private ReefClub aquarium is refused as the target, and nothing is written", async () => {
      const before = await repository.getSetting();
      const auditBefore = await prisma.auditLog.count({
        where: { entityType: "AquaWizConnectionSetting" },
      });
      assert.ok(
        await prisma.aquarium.findUnique({
          where: { id: reefClubAquariumId },
          select: { id: true },
        }),
        "positive control: the ReefClub aquarium exists, so the refusal is about its owner and not a missing row",
      );

      await assert.rejects(
        repository.update({
          fields: {
            username: "must-not-land@example.invalid",
            aquariumId: reefClubAquariumId,
          },
          credential: null,
          actorUserId: actorId,
          now: new Date(),
        }),
        /AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND/,
      );

      const after = await repository.getSetting();
      assert.equal(after!.username, before!.username);
      assert.equal(after!.aquariumId, before!.aquariumId);
      assert.equal(
        await prisma.auditLog.count({
          where: { entityType: "AquaWizConnectionSetting" },
        }),
        auditBefore,
      );
    });

    it("the target picker lists the internal active aquariums only (a shared ReefClub one, a private one and an inactive one are not in it) and writes no sharing-log entry", async () => {
      const inactive = await prisma.aquarium.create({
        data: {
          aquariumNumber: `${AQUARIUM_NUMBER}-X`,
          name: "AquaWiz integration inactive aquarium",
          ownershipType: "OWN",
          isActive: false,
        },
      });
      // the ReefClub aquarium is SHARED with the shop: the general list would show it AND log a read of it for every viewer
      await prisma.aquarium.update({
        where: { id: reefClubAquariumId },
        data: { sharedWithShopAt: new Date() },
      });
      const eventsBefore = await prisma.aquariumShareEvent.count({
        where: { aquariumId: reefClubAquariumId },
      });

      const targets = await repository.targetAquariums();

      const ids = targets.map((target) => target.id);
      assert.ok(
        ids.includes(aquariumId),
        "positive control: the internal aquarium is listed",
      );
      assert.ok(
        !ids.includes(reefClubAquariumId),
        "a shared ReefClub aquarium is not a target",
      );
      assert.ok(
        !ids.includes(inactive.id),
        "an inactive aquarium is not offered",
      );
      assert.deepEqual(Object.keys(targets[0]!).sort(), [
        "aquariumNumber",
        "id",
        "name",
      ]);
      assert.equal(
        await prisma.aquariumShareEvent.count({
          where: { aquariumId: reefClubAquariumId },
        }),
        eventsBefore,
        "listing the targets must not log a read of a customer's aquarium",
      );
      await prisma.aquarium.update({
        where: { id: reefClubAquariumId },
        data: { sharedWithShopAt: null },
      });
      await prisma.aquarium.delete({ where: { id: inactive.id } });
    });

    it("clears the mapping with null, and an absent aquariumId leaves it alone", async () => {
      await repository.update({
        fields: { serialNumber: "KH0002-ZZ" },
        credential: null,
        actorUserId: actorId,
        now: new Date(),
      });
      assert.equal((await repository.getSetting())!.aquariumId, aquariumId);

      await repository.update({
        fields: { aquariumId: null },
        credential: null,
        actorUserId: actorId,
        now: new Date(),
      });
      assert.equal((await repository.getSetting())!.aquariumId, null);
    });

    it("clearing the password removes the envelope, raises the revision and is audited", async () => {
      const before = await repository.getSetting();

      const cleared = await repository.clearPassword(actorId, new Date());

      assert.equal(cleared.encryptedCredentials, null);
      assert.equal(cleared.encryptionIv, null);
      assert.equal(cleared.authenticationTag, null);
      assert.equal(cleared.keyVersion, null);
      assert.equal(cleared.credentialRevision, before!.credentialRevision + 1);
      assert.equal(
        await prisma.auditLog.count({
          where: { action: "aquawiz.connection.password-cleared" },
        }),
        1,
      );
    });

    it("deleting the mapped aquarium clears the mapping instead of failing or deleting the setting", async () => {
      await repository.update({
        fields: { aquariumId },
        credential: null,
        actorUserId: actorId,
        now: new Date(),
      });

      await prisma.aquarium.delete({ where: { id: aquariumId } });

      const reread = await repository.getSetting();
      assert.ok(reread, "the setting row survives");
      assert.equal(reread!.aquariumId, null);
      // recreate it for the cleanup count and the service test below
      aquariumId = (
        await prisma.aquarium.create({
          data: {
            aquariumNumber: AQUARIUM_NUMBER,
            name: "AquaWiz integration aquarium",
            ownershipType: "OWN",
          },
        })
      ).id;
    });

    it("end to end through the service: save, read without the password, resolve the decrypted connection", async () => {
      await resetSingleton();
      const service = new AquaWizConnectionService(
        repository,
        new AquaWizCredentialCryptoService(),
      );

      const view = await service.update(
        {
          username: USERNAME,
          password: PASSWORD,
          serialNumber: "KH0003-CD",
          aquariumId,
        },
        actorId,
      );

      assert.ok(!JSON.stringify(view).includes(PASSWORD));
      assert.equal(view.passwordSet, true);
      assert.deepEqual(await service.resolve(), {
        username: USERNAME,
        password: PASSWORD,
        serialNumber: "KH0003-CD",
        aquariumId,
      });
    });
  },
);
