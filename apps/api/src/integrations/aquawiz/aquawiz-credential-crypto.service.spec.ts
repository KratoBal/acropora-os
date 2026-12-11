import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { encryptNavCredentials } from "../nav/nav-credential-crypto.service.js";
import {
  decryptAquaWizPassword,
  encryptAquaWizPassword,
} from "./aquawiz-credential-crypto.service.js";

const key = Buffer.alloc(32, 7).toString("base64");
const environment = {
  AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION: "1",
  AQUAWIZ_CREDENTIAL_MASTER_KEY_V1: key,
};

describe("AquaWiz password encryption", () => {
  it("round-trips the password and the stored bytes do not contain it", () => {
    const plaintext = "correct-horse-battery-staple";
    const envelope = encryptAquaWizPassword(plaintext, 3, environment, () =>
      Buffer.alloc(12, 9),
    );

    assert.equal(envelope.keyVersion, "1");
    assert.equal(envelope.encryptionIv.length, 12);
    assert.equal(envelope.authenticationTag.length, 16);
    assert.ok(
      !envelope.encryptedCredentials.toString("utf8").includes(plaintext),
    );
    assert.equal(decryptAquaWizPassword(envelope, 3, environment), plaintext);
  });

  it("uses a fresh random IV by default, so the same password never encrypts to the same bytes", () => {
    const first = encryptAquaWizPassword("same", 1, environment);
    const second = encryptAquaWizPassword("same", 1, environment);

    assert.notDeepEqual(first.encryptionIv, second.encryptionIv);
    assert.notDeepEqual(
      first.encryptedCredentials,
      second.encryptedCredentials,
    );
  });

  it("binds the ciphertext to the credential revision", () => {
    const envelope = encryptAquaWizPassword("secret", 3, environment, () =>
      Buffer.alloc(12, 5),
    );

    assert.throws(
      () => decryptAquaWizPassword(envelope, 4, environment),
      /AQUAWIZ_CREDENTIAL_DECRYPT_FAILED/,
    );
  });

  it("binds the ciphertext to the integration: a NAV envelope under the very same key bytes does not open as an AquaWiz password", () => {
    const navEnvironment = {
      NAV_CREDENTIAL_ACTIVE_KEY_VERSION: "1",
      NAV_CREDENTIAL_MASTER_KEY_V1: key,
    };
    const navEnvelope = encryptNavCredentials("secret", 3, navEnvironment, () =>
      Buffer.alloc(12, 5),
    );

    assert.throws(
      () => decryptAquaWizPassword(navEnvelope, 3, environment),
      /AQUAWIZ_CREDENTIAL_DECRYPT_FAILED/,
    );
  });

  it("does not open with a different master key or a tampered tag", () => {
    const envelope = encryptAquaWizPassword("secret", 1, environment);

    assert.throws(
      () =>
        decryptAquaWizPassword(envelope, 1, {
          ...environment,
          AQUAWIZ_CREDENTIAL_MASTER_KEY_V1: Buffer.alloc(32, 8).toString(
            "base64",
          ),
        }),
      /AQUAWIZ_CREDENTIAL_DECRYPT_FAILED/,
    );
    const tampered = {
      ...envelope,
      authenticationTag: Buffer.alloc(16, 1),
    };
    assert.throws(
      () => decryptAquaWizPassword(tampered, 1, environment),
      /AQUAWIZ_CREDENTIAL_DECRYPT_FAILED/,
    );
  });

  it("rejects a malformed envelope before it touches the key", () => {
    const envelope = encryptAquaWizPassword("secret", 1, environment);

    assert.throws(
      () =>
        decryptAquaWizPassword(
          { ...envelope, encryptionIv: Buffer.alloc(11) },
          1,
          {},
        ),
      /AQUAWIZ_CREDENTIAL_ENVELOPE_INVALID/,
    );
  });

  it("rejects missing, short and non-base64 master keys, and a missing or unknown active version", () => {
    assert.throws(
      () =>
        encryptAquaWizPassword("secret", 1, {
          AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION: "1",
        }),
      /AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED/,
    );
    assert.throws(
      () => encryptAquaWizPassword("secret", 1, {}),
      /AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED/,
    );
    assert.throws(
      () =>
        encryptAquaWizPassword("secret", 1, {
          AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION: "1",
          AQUAWIZ_CREDENTIAL_MASTER_KEY_V1: "not-base64",
        }),
      /AQUAWIZ_CREDENTIAL_MASTER_KEY_INVALID/,
    );
    assert.throws(
      () =>
        encryptAquaWizPassword("secret", 1, {
          AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION: "1",
          AQUAWIZ_CREDENTIAL_MASTER_KEY_V1: Buffer.alloc(16, 1).toString(
            "base64",
          ),
        }),
      /AQUAWIZ_CREDENTIAL_MASTER_KEY_INVALID/,
    );
    assert.throws(
      () =>
        encryptAquaWizPassword("secret", 1, {
          AQUAWIZ_CREDENTIAL_ACTIVE_KEY_VERSION: "01",
          AQUAWIZ_CREDENTIAL_MASTER_KEY_V1: key,
        }),
      /AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED/,
    );
  });

  it("does not read the NAV key: only AQUAWIZ_CREDENTIAL_* variables count", () => {
    assert.throws(
      () =>
        encryptAquaWizPassword("secret", 1, {
          NAV_CREDENTIAL_ACTIVE_KEY_VERSION: "1",
          NAV_CREDENTIAL_MASTER_KEY_V1: key,
        }),
      /AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED/,
    );
  });
});
