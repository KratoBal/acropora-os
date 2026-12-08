import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mediaProjectsRoot } from "./media-project.config.js";

/*
  THE PROJECTS ROOT SETTING (task mediatar-projektek-s1). What turns this red: an address that is not `smb://host/share` taken as the root (a
  web address, one with a user or password in it, one with no share); the Finder path not under /Volumes/<share>; a trailing slash kept
  (a double slash in every path); an escaped share name left escaped in the Finder path.
*/
describe("mediaProjectsRoot", () => {
  it("takes smb://host/share and more, drops the trailing slash, and mounts it under /Volumes", () => {
    assert.deepEqual(mediaProjectsRoot("smb://nas.belso/projektek/"), {
      url: "smb://nas.belso/projektek",
      finderBase: "/Volumes/projektek",
    });
    assert.deepEqual(mediaProjectsRoot(" smb://10.0.0.5/video/projektek "), {
      url: "smb://10.0.0.5/video/projektek",
      finderBase: "/Volumes/video/projektek",
    });
    assert.deepEqual(mediaProjectsRoot("smb://nas/Video%20Projektek"), {
      url: "smb://nas/Video%20Projektek",
      finderBase: "/Volumes/Video Projektek",
    });
  });

  it("unset, or not such an address, is null", () => {
    for (const raw of [
      undefined,
      "",
      "   ",
      "nas.belso/projektek",
      "https://nas.belso/projektek",
      "afp://nas.belso/projektek",
      "smb://nas.belso",
      "smb://nas.belso/",
      "smb://user:jelszo@nas.belso/projektek",
      "smb://user@nas.belso/projektek",
      "smb://nas.belso/projektek?x=1",
      "smb://nas.belso/projektek#x",
      "smb://nas.belso/%2e%2e/projektek",
      "smb://nas.belso/video/../projektek",
      "smb://nas.belso/./projektek",
      "smb://nas.belso/projektek/%2E",
      "smb://nas.belso/a%2Fb",
    ])
      assert.equal(mediaProjectsRoot(raw), null, String(raw));
  });
});
