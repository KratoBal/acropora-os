import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { HttpException } from "@nestjs/common";

import type { AquaWizConnectionRepository } from "./aquawiz-connection.repository.js";
import { AquaWizConnectionService } from "./aquawiz-connection.service.js";
import {
  AquaWizConnectionError,
  type AquaWizConnectionSettingRecord,
} from "./aquawiz-connection.types.js";
import { AquaWizCredentialCryptoService } from "./aquawiz-credential-crypto.service.js";

const PASSWORD = "S3cret-pw!-do-not-leak";

function emptySetting(): AquaWizConnectionSettingRecord {
  return {
    id: "aquawiz",
    username: null,
    serialNumber: null,
    aquariumId: null,
    encryptedCredentials: null,
    encryptionIv: null,
    authenticationTag: null,
    keyVersion: null,
    credentialRevision: 0,
    credentialUpdatedAt: null,
    updatedAt: new Date("2026-12-11T20:00:00Z"),
  };
}

/** An in-memory stand-in with the revision check of the real repository; `failWith` makes the next write throw. */
class FakeRepository {
  record: AquaWizConnectionSettingRecord | null = emptySetting();
  updates: Parameters<AquaWizConnectionRepository["update"]>[0][] = [];
  failWith: Error | null = null;

  async getSetting() {
    return this.record;
  }

  async update(input: Parameters<AquaWizConnectionRepository["update"]>[0]) {
    this.updates.push(input);
    if (this.failWith) throw this.failWith;
    const record = this.record!;
    if (input.credential) {
      if (record.credentialRevision + 1 !== input.credential.revision)
        throw new AquaWizConnectionError(
          "AQUAWIZ_CONNECTION_CONCURRENT_UPDATE",
        );
      record.encryptedCredentials =
        input.credential.envelope.encryptedCredentials;
      record.encryptionIv = input.credential.envelope.encryptionIv;
      record.authenticationTag = input.credential.envelope.authenticationTag;
      record.keyVersion = input.credential.envelope.keyVersion;
      record.credentialRevision = input.credential.revision;
      record.credentialUpdatedAt = input.now;
    }
    Object.assign(record, input.fields);
    record.updatedAt = input.now;
    return record;
  }

  async clearPassword(_actorUserId: string, now: Date) {
    const record = this.record!;
    record.encryptedCredentials = null;
    record.encryptionIv = null;
    record.authenticationTag = null;
    record.keyVersion = null;
    record.credentialRevision += 1;
    record.credentialUpdatedAt = now;
    return record;
  }
}

const saved = { ...process.env };

function build() {
  const repository = new FakeRepository();
  const service = new AquaWizConnectionService(
    repository as unknown as AquaWizConnectionRepository,
    new AquaWizCredentialCryptoService(),
  );
  return { repository, service };
}

const fullBody = {
  username: "owner@example.test",
  password: PASSWORD,
  serialNumber: "KH0001-AB",
  aquariumId: "cm0aquarium",
};

async function rejection(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof HttpException, "an HttpException");
    return error;
  }
  assert.fail("expected a rejection");
}

describe("AquaWizConnectionService", () => {
  beforeEach(() => {
    process.env.AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION = "1";
    process.env.AQUAWIZ_CREDENTIAL_MASTER_KEY_V1 = Buffer.alloc(32, 3).toString(
      "base64",
    );
  });
  afterEach(() => {
    for (const key of Object.keys(process.env))
      if (key.startsWith("AQUAWIZ_CREDENTIAL_")) delete process.env[key];
    Object.assign(process.env, saved);
  });

  it("an untouched connection reads as not configured, with no modification time", async () => {
    const { service } = build();

    assert.deepEqual(await service.get(), {
      username: null,
      serialNumber: null,
      aquariumId: null,
      passwordSet: false,
      modifiedAt: null,
      credentialKey: "CONFIGURED",
    });
  });

  it("the view says whether the server's key is there, and the read works without it (card bcd5481e)", async () => {
    const { service } = build();
    delete process.env.AQUAWIZ_CREDENTIAL_MASTER_KEY_V1;
    assert.equal((await service.get()).credentialKey, "NOT_CONFIGURED");
    delete process.env.AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION;
    assert.equal((await service.get()).credentialKey, "NOT_CONFIGURED");
    process.env.AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION = "1";
    process.env.AQUAWIZ_CREDENTIAL_MASTER_KEY_V1 = "bm90LWEta2V5";
    assert.equal((await service.get()).credentialKey, "INVALID");
    process.env.AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION = "x";
    assert.equal((await service.get()).credentialKey, "NOT_CONFIGURED");
    // the view never carries the key itself
    process.env.AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION = "1";
    process.env.AQUAWIZ_CREDENTIAL_MASTER_KEY_V1 = Buffer.alloc(32, 7).toString(
      "base64",
    );
    const view = await service.get();
    assert.equal(view.credentialKey, "CONFIGURED");
    assert.ok(
      !JSON.stringify(view).includes(
        process.env.AQUAWIZ_CREDENTIAL_MASTER_KEY_V1,
      ),
    );
  });

  it("never returns the password: not in the view of the save, not in a later read", async () => {
    const { service, repository } = build();

    const afterSave = await service.update(fullBody, "user-1");
    const afterRead = await service.get();

    for (const view of [afterSave, afterRead]) {
      const json = JSON.stringify(view);
      assert.ok(
        !json.includes(PASSWORD),
        "the password text is not in the JSON",
      );
      assert.deepEqual(
        { ...view, modifiedAt: undefined },
        {
          username: "owner@example.test",
          serialNumber: "KH0001-AB",
          aquariumId: "cm0aquarium",
          passwordSet: true,
          modifiedAt: undefined,
          credentialKey: "CONFIGURED",
        },
      );
    }
    // positive control: the password really was stored, as ciphertext, so the check above is not green on an empty write
    const stored = repository.record!.encryptedCredentials;
    assert.ok(stored && stored.length > 0);
    assert.ok(!Buffer.from(stored).toString("utf8").includes(PASSWORD));
    assert.ok(!JSON.stringify(repository.updates).includes(PASSWORD));
  });

  it("an empty or absent password keeps the stored one (same envelope, same revision)", async () => {
    const { service, repository } = build();
    await service.update(fullBody, "user-1");
    const before = Buffer.from(repository.record!.encryptedCredentials!);
    const revision = repository.record!.credentialRevision;

    await service.update(
      { username: "other@example.test", password: "" },
      "user-1",
    );
    await service.update({ serialNumber: "KH0002-ZZ" }, "user-1");

    assert.equal(repository.updates.at(-1)!.credential, null);
    assert.equal(repository.updates.at(-2)!.credential, null);
    assert.deepEqual(
      Buffer.from(repository.record!.encryptedCredentials!),
      before,
    );
    assert.equal(repository.record!.credentialRevision, revision);
    assert.equal(repository.record!.username, "other@example.test");
    assert.equal((await service.resolve()).password, PASSWORD);
  });

  it("a new password replaces the old under the next revision, and resolve returns it", async () => {
    const { service, repository } = build();
    await service.update(fullBody, "user-1");

    await service.update({ password: "second-password" }, "user-1");

    assert.equal(repository.record!.credentialRevision, 2);
    assert.equal((await service.resolve()).password, "second-password");
  });

  it("an update with nothing to change writes nothing", async () => {
    const { service, repository } = build();

    await service.update({}, "user-1");
    await service.update({ password: "" }, "user-1");

    assert.equal(repository.updates.length, 0);
  });

  it("clearing the password removes the envelope and the connection stops resolving", async () => {
    const { service, repository } = build();
    await service.update(fullBody, "user-1");

    const view = await service.clearPassword("user-1");

    assert.equal(view.passwordSet, false);
    assert.equal(repository.record!.encryptedCredentials, null);
    assert.equal(
      (await rejection(service.resolve())).message,
      "AQUAWIZ_CONNECTION_NOT_CONFIGURED",
    );
  });

  it("resolve needs every part: a missing aquarium, serial number or user name is 'not configured', not a half login", async () => {
    for (const omit of ["username", "serialNumber", "aquariumId"] as const) {
      const { service, repository } = build();
      await service.update(fullBody, "user-1");
      repository.record![omit] = null;

      const error = await rejection(service.resolve());

      assert.equal(error.message, "AQUAWIZ_CONNECTION_NOT_CONFIGURED", omit);
      assert.equal(error.getStatus(), 409);
    }
  });

  it("refuses to store a password without a usable master key, and writes nothing", async () => {
    delete process.env.AQUAWIZ_CREDENTIAL_MASTER_KEY_V1;
    const { service, repository } = build();

    const error = await rejection(service.update(fullBody, "user-1"));

    assert.equal(error.message, "AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED");
    assert.equal(error.getStatus(), 503);
    assert.equal(repository.updates.length, 0);
    // the plain fields do not need the key
    await service.update({ username: "owner@example.test" }, "user-1");
    assert.equal(repository.updates.length, 1);
  });

  it("answers an invalid body with one code and a 400, and an unknown aquarium with a 422", async () => {
    const { service, repository } = build();

    const invalid = await rejection(
      service.update({ serialNumber: "../x" }, "user-1"),
    );
    assert.equal(invalid.message, "AQUAWIZ_CONNECTION_INPUT_INVALID");
    assert.equal(invalid.getStatus(), 400);

    repository.failWith = new AquaWizConnectionError(
      "AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND",
    );
    const missing = await rejection(
      service.update({ aquariumId: "nope" }, "user-1"),
    );
    assert.equal(missing.message, "AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND");
    assert.equal(missing.getStatus(), 422);
  });

  it("a database error that quotes the password never reaches the caller: one code, no message", async () => {
    const { service, repository } = build();
    repository.failWith = new Error(`insert failed for value ${PASSWORD}`);

    const error = await rejection(service.update(fullBody, "user-1"));

    assert.equal(error.message, "AQUAWIZ_CONNECTION_FAILED");
    assert.ok(!JSON.stringify(error.getResponse()).includes(PASSWORD));
    assert.ok(!error.message.includes(PASSWORD));
  });

  it("a serialization failure of two parallel saves is a conflict, not an unknown error", async () => {
    const { service, repository } = build();
    repository.failWith = Object.assign(new Error("write conflict"), {
      code: "P2034",
    });

    const error = await rejection(service.update(fullBody, "user-1"));

    assert.equal(error.message, "AQUAWIZ_CONNECTION_CONCURRENT_UPDATE");
    assert.equal(error.getStatus(), 409);
  });

  it("reports a missing settings row as a configuration error, not as an empty connection", async () => {
    const { service, repository } = build();
    repository.record = null;

    const error = await rejection(service.get());

    assert.equal(error.message, "AQUAWIZ_CONNECTION_CONFIGURATION_MISSING");
  });
});
