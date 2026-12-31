import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  lstatSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { MEDIA_PROJECT_FOLDERS } from "@acropora/types";
import ssh2, { type Connection } from "ssh2";

import {
  MediaProjectNasError,
  SftpProjectFolderWriter,
  hostKeyFingerprint,
  projectFolder,
  projectFolderPaths,
  type RemoteFolders,
  type RemoteKind,
} from "./media-project-nas.writer.js";

/*
  THE PROJECT FOLDER ON THE NAS (card ac6f3a34). What turns this red: a folder made outside `root/YYYY/code`; a folder that is there
  made again or anything deleted; a file or a link where a folder should be written through or over; a missing subfolder not filled in;
  a wrong host key that still gets the password; a refused login or a dead address that is not told as such.
*/
const CODE = "2026-12-kalcium-alapok";
const PROJECT = `2026/${CODE}`;
const ALL = [
  "2026",
  PROJECT,
  ...MEDIA_PROJECT_FOLDERS.map((f) => `${PROJECT}/${f}`),
];

/** A NAS in memory: what stands at each absolute path, and every folder it was asked to make. */
function memory(root: string, there: Record<string, RemoteKind> = {}) {
  const kinds = new Map<string, RemoteKind>([
    [root, "folder"],
    ...Object.entries(there),
  ]);
  const made: string[] = [];
  const remote: RemoteFolders = {
    kind: async (path) => kinds.get(path) ?? "none",
    rootIsFolder: async (path) => kinds.get(path) === "folder",
    makeFolder: async (path) => {
      made.push(path);
      kinds.set(path, "folder");
    },
  };
  return { remote, kinds, made };
}

describe("projectFolderPaths", () => {
  it("the year, the project, then the eleven, all under the year; a text that is not a code makes no path", () => {
    assert.deepEqual(projectFolderPaths(CODE), ALL);
    for (const bad of [
      "../2026-12-x",
      "2026-12-x/../../etc",
      "2026-12-X",
      "2026-13-x",
      "2026-12-",
      "/2026-12-x",
    ])
      assert.throws(() => projectFolderPaths(bad), /not a project code/, bad);
  });
});

describe("projectFolder on any NAS", () => {
  it("nothing there: makes the year, the project and the eleven, in this order, under the root only", async () => {
    const nas = memory("/projektek");
    const result = await projectFolder(nas.remote, "/projektek", CODE, true);
    assert.deepEqual(
      nas.made,
      ALL.map((p) => `/projektek/${p}`),
    );
    assert.deepEqual(result, {
      state: "complete",
      missing: [],
      made: ALL,
      reason: null,
    });
  });

  it("a root of / joins without a double slash", async () => {
    const nas = memory("/");
    await projectFolder(nas.remote, "/", CODE, true);
    assert.equal(nas.made[0], "/2026");
    assert.ok(nas.made.every((p) => !p.startsWith("//")));
  });

  it("all there: makes nothing; part there: makes only the missing ones", async () => {
    const full = memory(
      "/p",
      Object.fromEntries(ALL.map((p) => [`/p/${p}`, "folder" as const])),
    );
    assert.deepEqual(await projectFolder(full.remote, "/p", CODE, true), {
      state: "complete",
      missing: [],
      made: [],
      reason: null,
    });
    assert.equal(full.made.length, 0);
    const part = memory("/p", {
      "/p/2026": "folder",
      [`/p/${PROJECT}`]: "folder",
      [`/p/${PROJECT}/01_nyersanyag`]: "folder",
    });
    const result = await projectFolder(part.remote, "/p", CODE, true);
    assert.equal(result.state, "complete");
    assert.equal(result.made.length, 10);
    assert.ok(!result.made.includes(`${PROJECT}/01_nyersanyag`));
    assert.ok(
      !part.made.includes("/p/2026") && !part.made.includes(`/p/${PROJECT}`),
    );
  });

  it("a look writes nothing: missing project (the year not told), partial, complete", async () => {
    const none = memory("/p");
    const missing = await projectFolder(none.remote, "/p", CODE, false);
    assert.equal(missing.state, "missing");
    assert.deepEqual(missing.missing, ALL.slice(1));
    assert.equal(none.made.length, 0);
    const part = memory("/p", {
      "/p/2026": "folder",
      [`/p/${PROJECT}`]: "folder",
      [`/p/${PROJECT}/00_projekt`]: "folder",
    });
    const partial = await projectFolder(part.remote, "/p", CODE, false);
    assert.equal(partial.state, "partial");
    assert.deepEqual(partial.missing, ALL.slice(3));
    assert.equal(part.made.length, 0);
  });

  it("a file or a link where a folder should be: not_a_folder, at that place, and nothing made through it or after it", async () => {
    for (const at of ["2026", PROJECT, `${PROJECT}/02_proxy`]) {
      const nas = memory("/p", {
        ...(at === "2026" ? {} : { "/p/2026": "folder" }),
        [`/p/${at}`]: "other",
      });
      const before = nas.made.length;
      await assert.rejects(
        projectFolder(nas.remote, "/p", CODE, true),
        (error: unknown) => {
          assert.ok(error instanceof MediaProjectNasError);
          assert.equal(error.reason, "not_a_folder");
          assert.equal(error.at, at);
          return true;
        },
      );
      assert.ok(
        nas.made.every((p) => !p.startsWith(`/p/${at}/`)),
        at,
      );
      assert.ok(nas.made.length - before <= ALL.indexOf(at), at);
    }
  });

  it("no root: root_missing, and nothing is made (the root is never made)", async () => {
    const nas = memory("/p");
    nas.kinds.delete("/p");
    await assert.rejects(projectFolder(nas.remote, "/p", CODE, true), {
      reason: "root_missing",
    });
    assert.equal(nas.made.length, 0);
  });

  it("a folder made by someone else in between counts as there; a real refusal is write_failed at that folder", async () => {
    const race = memory("/p");
    race.remote.makeFolder = async (path) => {
      race.kinds.set(path, "folder");
      throw new Error("Failure");
    };
    const result = await projectFolder(race.remote, "/p", CODE, true);
    assert.equal(result.state, "complete");
    assert.deepEqual(result.made, []);
    const refused = memory("/p", { "/p/2026": "folder" });
    refused.remote.makeFolder = async () => {
      throw new Error("Permission denied");
    };
    await assert.rejects(projectFolder(refused.remote, "/p", CODE, true), {
      reason: "write_failed",
      at: PROJECT,
    });
  });
});

/**
 * ssh2 1.17.0 writes a broken ed25519 pair when the public key starts with a zero byte (its keygen strips the byte as
 * padding), about 1 key in 256: its own parser answers "Malformed OpenSSH public key". Generate until both halves parse;
 * the limit keeps any other breakage loud.
 */
function usableHostKey() {
  let last: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const key = ssh2.utils.generateKeyPairSync("ed25519");
    const parsed = ssh2.utils.parseKey(key.public);
    const secret = ssh2.utils.parseKey(key.private);
    if (parsed instanceof Error) last = parsed;
    else if (secret instanceof Error) last = secret;
    else return { key, parsed };
  }
  throw last;
}

describe("SftpProjectFolderWriter over a real SFTP server", () => {
  const { key, parsed } = usableHostKey();
  const fingerprint = hostKeyFingerprint(parsed.getPublicSSH());
  const S_IFDIR = 0o040000;
  const S_IFREG = 0o100000;
  const S_IFLNK = 0o120000;
  let base = "";
  let server: InstanceType<typeof ssh2.Server>;
  let port = 0;
  const passwordsSeen: string[] = [];
  const mkdirs: string[] = [];
  // the connections logged in at once (barracuda 69542: one SSH connection to the NAS at a time)
  let active = 0;
  let mostAtOnce = 0;

  const attrsOf = (path: string, follow: boolean) => {
    const found = follow ? statSync(path) : lstatSync(path);
    const type = found.isSymbolicLink()
      ? S_IFLNK
      : found.isDirectory()
        ? S_IFDIR
        : S_IFREG;
    return { mode: type | 0o755, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 };
  };

  before(async () => {
    base = mkdtempSync(join(tmpdir(), "nas-sftp-"));
    mkdirSync(join(base, "projektek"));
    const { STATUS_CODE } = ssh2.utils.sftp;
    server = new ssh2.Server(
      { hostKeys: [key.private] },
      (client: Connection) => {
        client.on("authentication", (ctx) => {
          if (ctx.method !== "password") return ctx.reject(["password"]);
          passwordsSeen.push(ctx.password);
          if (ctx.username === "os-projekt-iro" && ctx.password === "jo jelszo")
            ctx.accept();
          else ctx.reject(["password"]);
        });
        client.on("ready", () => {
          client.on("session", (acceptSession) => {
            acceptSession().on("sftp", (acceptSftp) => {
              const sftp = acceptSftp();
              const local = (path: string) => join(base, path);
              const answer = (reqid: number, path: string, follow: boolean) => {
                try {
                  sftp.attrs(reqid, attrsOf(local(path), follow));
                } catch {
                  sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
                }
              };
              sftp.on("LSTAT", (reqid, path) => answer(reqid, path, false));
              sftp.on("STAT", (reqid, path) => answer(reqid, path, true));
              sftp.on("MKDIR", (reqid, path) => {
                mkdirs.push(path);
                try {
                  mkdirSync(local(path));
                  sftp.status(reqid, STATUS_CODE.OK);
                } catch {
                  sftp.status(reqid, STATUS_CODE.FAILURE);
                }
              });
            });
          });
        });
        client.on("ready", () => {
          active += 1;
          mostAtOnce = Math.max(mostAtOnce, active);
        });
        client.on("close", () => (active = Math.max(0, active - 1)));
        client.on("error", () => {});
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    port = (server.address() as AddressInfo).port;
  });

  after(() => {
    server.close();
    rmSync(base, { recursive: true, force: true });
  });

  const writer = (
    change: Partial<{
      password: string;
      hostKeySha256: string;
      port: number;
      root: string;
    }> = {},
  ) =>
    new SftpProjectFolderWriter({
      host: "127.0.0.1",
      port,
      user: "os-projekt-iro",
      password: "jo jelszo",
      root: "/projektek",
      hostKeySha256: fingerprint,
      ...change,
    });

  it("makes the folder and the eleven on the NAS, then a look says complete and a second make makes nothing", async () => {
    const made = await writer().make(CODE);
    assert.equal(made.state, "complete");
    assert.deepEqual(made.made, ALL);
    assert.deepEqual(
      readdirSync(join(base, "projektek", PROJECT)).sort(),
      [...MEDIA_PROJECT_FOLDERS].sort(),
    );
    assert.deepEqual(await writer().look(CODE), {
      state: "complete",
      missing: [],
      made: [],
      reason: null,
    });
    const count = mkdirs.length;
    assert.deepEqual((await writer().make(CODE)).made, []);
    assert.equal(mkdirs.length, count, "nothing asked to be made again");
  });

  it("a subfolder taken away (by hand): the look says partial, the make fills in only that one and keeps a file in the folder", async () => {
    rmSync(join(base, "projektek", PROJECT, "05_zene"), { recursive: true });
    writeFileSync(
      join(base, "projektek", PROJECT, "01_nyersanyag", "felvetel.mov"),
      "x",
    );
    const look = await writer().look(CODE);
    assert.equal(look.state, "partial");
    assert.deepEqual(look.missing, [`${PROJECT}/05_zene`]);
    assert.deepEqual((await writer().make(CODE)).made, [`${PROJECT}/05_zene`]);
    assert.ok(
      statSync(
        join(base, "projektek", PROJECT, "01_nyersanyag", "felvetel.mov"),
      ).isFile(),
    );
  });

  it("a link where the year's folder should be (it could lead out of the share): refused, nothing made through it", async () => {
    const outside = mkdtempSync(join(tmpdir(), "nas-kivul-"));
    const code = "2027-01-link-proba";
    symlinkSync(outside, join(base, "projektek", "2027"));
    try {
      await assert.rejects(writer().make(code), {
        reason: "not_a_folder",
        at: "2027",
      });
      assert.deepEqual(readdirSync(outside), []);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("calls at once go one after the other: the NAS never sees two logged-in connections from the API", async () => {
    const one = writer();
    mostAtOnce = 0;
    const answers = await Promise.all([
      one.look(CODE),
      one.look(CODE),
      one.make(CODE),
    ]);
    assert.ok(answers.every((a) => a.state === "complete"));
    assert.equal(mostAtOnce, 1);
  });

  it("a failed call does not hold up the next one", async () => {
    const one = writer({ root: "/nincs-ilyen" });
    const [first, second] = await Promise.allSettled([
      one.make(CODE),
      one.look(CODE),
    ]);
    assert.equal(first.status, "rejected");
    assert.equal(second.status, "rejected");
    assert.equal(
      (second as PromiseRejectedResult).reason.reason,
      "root_missing",
    );
  });

  it("another host key: host_key, and the password is never sent", async () => {
    const seen = passwordsSeen.length;
    await assert.rejects(writer({ hostKeySha256: "B".repeat(43) }).make(CODE), {
      reason: "host_key",
    });
    assert.equal(passwordsSeen.length, seen);
  });

  it("a wrong password: login; a root that is not there: root_missing; no NAS at the address: unreachable", async () => {
    await assert.rejects(writer({ password: "rossz" }).make(CODE), {
      reason: "login",
    });
    await assert.rejects(writer({ root: "/nincs-ilyen" }).make(CODE), {
      reason: "root_missing",
    });
    const dead = await new Promise<number>((resolve) => {
      const probe = new ssh2.Server({ hostKeys: [key.private] }, () => {});
      probe.listen(0, "127.0.0.1", () => {
        const free = (probe.address() as AddressInfo).port;
        probe.close(() => resolve(free));
      });
    });
    await assert.rejects(writer({ port: dead }).make(CODE), {
      reason: "unreachable",
    });
  });
});
