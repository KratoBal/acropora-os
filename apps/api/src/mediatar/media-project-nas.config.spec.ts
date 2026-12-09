import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Logger } from "@nestjs/common";

import { mediaProjectNasConfig, sftpRoot } from "./media-project-nas.config.js";
import { mediaProjectNasWriter } from "./media-project-nas.provider.js";

/*
  THE PROJECT FOLDER WRITER'S SWITCH AND SETTINGS (card ac6f3a34). What turns this red: the writer on without the switch, or with the
  switch and a setting missing; a host key that is not a fingerprint let through (the password would go to whoever answers); a root with
  a dot segment or a relative one; the password in the start log.
*/
const FP = "SHA256:" + "A".repeat(43);
const ON = {
  MEDIATAR_NAS_FOLDERS_ENABLED: "true",
  MEDIATAR_NAS_SFTP_HOST: "100.98.191.44",
  MEDIATAR_NAS_SFTP_USER: "os-projekt-iro",
  MEDIATAR_NAS_SFTP_PASSWORD: "jelszo ami titok",
  MEDIATAR_NAS_SFTP_ROOT: "/projektek/",
  MEDIATAR_NAS_SFTP_HOST_KEY: FP,
};

describe("mediaProjectNasConfig", () => {
  it("off without the switch, or with anything but exactly true, and then no reason is logged", () => {
    for (const value of [undefined, "", "1", "yes", "TRUE", "on"])
      assert.deepEqual(
        mediaProjectNasConfig({ ...ON, MEDIATAR_NAS_FOLDERS_ENABLED: value }),
        { enabled: false, reason: null },
        String(value),
      );
  });

  it("on with every setting: port 22 by default, the root without its trailing slash, the fingerprint's base64 part, the password as it is", () => {
    assert.deepEqual(mediaProjectNasConfig(ON), {
      enabled: true,
      settings: {
        host: "100.98.191.44",
        port: 22,
        user: "os-projekt-iro",
        password: "jelszo ami titok",
        root: "/projektek",
        hostKeySha256: "A".repeat(43),
      },
    });
    const port = mediaProjectNasConfig({
      ...ON,
      MEDIATAR_NAS_SFTP_PORT: "2222",
    });
    assert.equal(port.enabled && port.settings.port, 2222);
  });

  it("switched on with a setting missing or wrong: off, and the reason names the setting", () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ MEDIATAR_NAS_SFTP_HOST: "" }, "MEDIATAR_NAS_SFTP_HOST"],
      [{ MEDIATAR_NAS_SFTP_HOST: "sftp://nas" }, "MEDIATAR_NAS_SFTP_HOST"],
      [{ MEDIATAR_NAS_SFTP_PORT: "0" }, "MEDIATAR_NAS_SFTP_PORT"],
      [{ MEDIATAR_NAS_SFTP_PORT: "70000" }, "MEDIATAR_NAS_SFTP_PORT"],
      [{ MEDIATAR_NAS_SFTP_PORT: "22a" }, "MEDIATAR_NAS_SFTP_PORT"],
      [{ MEDIATAR_NAS_SFTP_USER: "" }, "MEDIATAR_NAS_SFTP_USER"],
      [{ MEDIATAR_NAS_SFTP_USER: "a@b" }, "MEDIATAR_NAS_SFTP_USER"],
      [{ MEDIATAR_NAS_SFTP_PASSWORD: "" }, "MEDIATAR_NAS_SFTP_PASSWORD"],
      [{ MEDIATAR_NAS_SFTP_ROOT: "projektek" }, "MEDIATAR_NAS_SFTP_ROOT"],
      [
        { MEDIATAR_NAS_SFTP_ROOT: "/projektek/../etc" },
        "MEDIATAR_NAS_SFTP_ROOT",
      ],
      [{ MEDIATAR_NAS_SFTP_HOST_KEY: "" }, "MEDIATAR_NAS_SFTP_HOST_KEY"],
      [
        { MEDIATAR_NAS_SFTP_HOST_KEY: "MD5:aa:bb" },
        "MEDIATAR_NAS_SFTP_HOST_KEY",
      ],
      [
        { MEDIATAR_NAS_SFTP_HOST_KEY: "SHA256:short" },
        "MEDIATAR_NAS_SFTP_HOST_KEY",
      ],
    ];
    for (const [change, name] of cases) {
      const config = mediaProjectNasConfig({ ...ON, ...change });
      assert.equal(config.enabled, false, JSON.stringify(change));
      assert.ok(
        !config.enabled && config.reason?.startsWith(name),
        JSON.stringify(change),
      );
    }
  });

  it("the root: absolute, no dot segment, no backslash or control character; / itself is a root", () => {
    assert.equal(sftpRoot("/projektek"), "/projektek");
    assert.equal(sftpRoot(" /volume1//projektek/ "), "/volume1/projektek");
    assert.equal(sftpRoot("/"), "/");
    for (const bad of [
      undefined,
      "",
      "projektek",
      "/projektek/.",
      "/a/../b",
      "/a\\b",
      "/a\u0000b",
      "/a\nb",
    ])
      assert.equal(sftpRoot(bad), null, String(bad));
  });

  it("the provider: off without the switch; on, the start log names the host and the root, never the password", () => {
    const lines: string[] = [];
    const original = {
      log: Logger.prototype.log,
      error: Logger.prototype.error,
    };
    Logger.prototype.log = function (message: unknown) {
      lines.push(String(message));
    };
    Logger.prototype.error = function (message: unknown) {
      lines.push(String(message));
    };
    try {
      assert.equal(mediaProjectNasWriter({}), null);
      assert.equal(lines.length, 0);
      assert.ok(mediaProjectNasWriter(ON) !== null);
      assert.equal(
        mediaProjectNasWriter({ ...ON, MEDIATAR_NAS_SFTP_HOST_KEY: "" }),
        null,
      );
    } finally {
      Logger.prototype.log = original.log;
      Logger.prototype.error = original.error;
    }
    assert.equal(lines.length, 2);
    assert.match(lines[0]!, /100\.98\.191\.44:22, \/projektek/);
    assert.match(lines[1]!, /NOT made: MEDIATAR_NAS_SFTP_HOST_KEY/);
    assert.ok(lines.every((line) => !line.includes("jelszo")));
  });
});
