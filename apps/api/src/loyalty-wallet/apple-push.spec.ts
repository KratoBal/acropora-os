import assert from "node:assert/strict";
import {
  createSecureServer,
  type Http2SecureServer,
  type ServerHttp2Stream,
} from "node:http2";
import type { AddressInfo } from "node:net";
import type { TLSSocket } from "node:tls";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { LoyaltyCardChanges } from "../loyalty-card-texts/loyalty-card-changes.js";
import { createTestPki, opensslAvailable } from "../testing/wallet-test-pki.js";

import {
  apnsConnector,
  apnsReason,
  isDeadToken,
  pushPassUpdates,
  type ApnsAnswer,
  type ApnsConnect,
} from "./apple-push.js";
import type { AppleRegistrationsRepository } from "./apple-registrations.repository.js";
import {
  APPLE_PUSH_DELAY_MS,
  AppleWalletPushes,
} from "./apple-wallet-push.service.js";
import type {
  AppleWalletConfig,
  LoyaltyWalletConfig,
} from "./loyalty-wallet.config.js";

/*
  THE APPLE WALLET PUSH (card ec749b25, step 3; acrobot 65848). WHAT TURNS RED: a connection opened with no registered device; a device
  pushed twice; a dead token (410, or 400 BadDeviceToken) whose registrations stay, or a live one removed on another error; one failure
  stopping the run, or the connection left open; the request not a POST to /3/device/<token> with the Pass Type ID as apns-topic, an empty
  JSON body and the signer certificate as the client certificate; a push without the switch, the base or Apple; a run of changes making
  more than one push, or one firing before the quiet time; a request APNs never answers holding the run forever (barracuda, #3192: the
  timeout's NGHTTP2_CANCEL emits neither 'error' nor 'end'), so the next device is not pushed and the session stays open.
*/

const APPLE: AppleWalletConfig = {
  passTypeId: "pass.hu.acropora.torzskartya",
  teamId: "TEAM123456",
  signerCertPem: "cert",
  signerKeyPem: "key",
  keyPassphrase: undefined,
  wwdrPem: "wwdr",
  digest: "sha256",
};

/** The registration store in memory: push tokens and their rows. */
function memoryStore(tokens: string[]) {
  const rows = [...tokens];
  const removed: string[] = [];
  const store = {
    allPushTokens: async () => [...new Set(rows)],
    removeByPushToken: async (token: string) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1)
        if (rows[i] === token) rows.splice(i, 1);
      removed.push(token);
      return before - rows.length;
    },
  };
  return { store, rows, removed };
}

/** A fake APNs: an answer per token, the order of sends, how many connections opened and closed. */
function fakeApns(answers: Record<string, ApnsAnswer | "throw">) {
  const sent: string[] = [];
  let opened = 0;
  let closed = 0;
  const open: ApnsConnect = () => {
    opened += 1;
    return {
      send: async (token) => {
        sent.push(token);
        const answer = answers[token] ?? { status: 200, reason: null };
        if (answer === "throw") throw new Error("reset");
        return answer;
      },
      close: () => void (closed += 1),
    };
  };
  return { open, sent, counts: () => ({ opened, closed }) };
}

describe("pushPassUpdates", () => {
  it("no registered device: no connection at all", async () => {
    const apns = fakeApns({});
    const outcome = await pushPassUpdates(
      APPLE,
      memoryStore([]).store,
      apns.open,
    );
    assert.equal(outcome.devices, 0);
    assert.deepEqual(apns.counts(), { opened: 0, closed: 0 });
  });

  it("a token of another topic (400 DeviceTokenNotForTopic) is removed, not pushed again on the next change (barracuda, 2026-12-03, point 7)", async () => {
    const { store, removed } = memoryStore(["ok-1", "topic"]);
    const apns = fakeApns({
      topic: { status: 400, reason: "DeviceTokenNotForTopic" },
    });
    const outcome = await pushPassUpdates(APPLE, store, apns.open);
    assert.deepEqual(
      [outcome.sent, outcome.removed, outcome.failed],
      [1, 1, 0],
    );
    assert.deepEqual(removed, ["topic"]);
  });

  it("each device once; a dead token's registrations are removed, other errors only counted, and the run goes on to the end", async () => {
    const { store, rows, removed } = memoryStore([
      "ok-1",
      "gone",
      "gone",
      "bad",
      "busy",
      "reset",
      "ok-2",
    ]);
    const apns = fakeApns({
      gone: { status: 410, reason: "Unregistered" },
      bad: { status: 400, reason: "BadDeviceToken" },
      busy: { status: 429, reason: "TooManyRequests" },
      reset: "throw",
    });
    const outcome = await pushPassUpdates(APPLE, store, apns.open);
    assert.deepEqual(
      apns.sent,
      ["ok-1", "gone", "bad", "busy", "reset", "ok-2"],
      "each push token once",
    );
    assert.deepEqual(outcome, {
      devices: 6,
      sent: 2,
      removed: 3,
      failed: 2,
      failures: ["HTTP 429 TooManyRequests", "APNS_REQUEST_FAILED"],
    });
    assert.deepEqual(removed, ["gone", "bad"]);
    assert.deepEqual(
      rows,
      ["ok-1", "busy", "reset", "ok-2"],
      "only the dead tokens' rows are gone",
    );
    assert.deepEqual(apns.counts(), { opened: 1, closed: 1 });
  });

  it("an unreadable registration table or a connection that does not open is a counted failure, not a throw", async () => {
    const broken = {
      allPushTokens: async () => {
        throw new Error("db down");
      },
      removeByPushToken: async () => 0,
    };
    const apns = fakeApns({});
    assert.deepEqual(
      (await pushPassUpdates(APPLE, broken, apns.open)).failures,
      ["REGISTRATIONS_UNREADABLE"],
    );
    assert.equal(apns.counts().opened, 0);
    const outcome = await pushPassUpdates(
      APPLE,
      memoryStore(["a", "b"]).store,
      () => {
        throw new Error("no tls");
      },
    );
    assert.deepEqual(
      [outcome.failed, outcome.failures],
      [2, ["APNS_CONNECT_FAILED"]],
    );
  });

  it("only 410 and a 400 BadDeviceToken or DeviceTokenNotForTopic are a dead token; the reason is a short code or nothing", () => {
    assert.equal(isDeadToken({ status: 410, reason: null }), true);
    assert.equal(isDeadToken({ status: 400, reason: "BadDeviceToken" }), true);
    assert.equal(
      isDeadToken({ status: 400, reason: "DeviceTokenNotForTopic" }),
      true,
    );
    assert.equal(
      isDeadToken({ status: 403, reason: "DeviceTokenNotForTopic" }),
      false,
    );
    assert.equal(isDeadToken({ status: 400, reason: "BadTopic" }), false);
    assert.equal(isDeadToken({ status: 403, reason: "BadCertificate" }), false);
    assert.equal(
      apnsReason('{"reason":"Unregistered","timestamp":1}'),
      "Unregistered",
    );
    assert.equal(apnsReason("<html>"), null);
    assert.equal(apnsReason('{"reason":"a b"}'), null);
  });
});

describe(
  "the real HTTP/2 request, against a local TLS server",
  { skip: !opensslAvailable() && "openssl is not available" },
  () => {
    let server: Http2SecureServer;
    let host = "";
    const seen: Array<Record<string, unknown>> = [];
    const pki = opensslAvailable() ? createTestPki() : null;

    beforeEach(async () => {
      seen.length = 0;
      server = createSecureServer({
        cert: pki!.signerCertPem,
        key: pki!.signerKeyPem,
        requestCert: true,
        rejectUnauthorized: false,
      });
      server.on("session", (session) => sessions.add(session));
      server.on("stream", (stream: ServerHttp2Stream, headers) => {
        let body = "";
        stream.setEncoding("utf8");
        stream.on("data", (chunk: string) => (body += chunk));
        stream.on("end", () => {
          const peer = (
            stream.session?.socket as TLSSocket
          ).getPeerCertificate();
          seen.push({
            ...headers,
            body,
            clientCert: Boolean(peer && Object.keys(peer).length),
          });
          // a device APNs never answers: the stream stays open, no response at all
          if (String(headers[":path"]).endsWith("hang")) return;
          const dead = String(headers[":path"]).endsWith("gone");
          stream.respond({ ":status": dead ? 410 : 200 });
          stream.end(dead ? '{"reason":"Unregistered"}' : "");
        });
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      host = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    // a session left open (a run that forgot to close its connection) must fail the test below, not hang the suite: destroy what remains
    const sessions = new Set<{ destroy(): void }>();
    afterEach(
      () =>
        new Promise<void>((resolve) => {
          for (const session of sessions) session.destroy();
          sessions.clear();
          server.close(() => resolve());
        }),
    );

    /**
     * The server side sees a client's session close AFTER the run returned (the FIN travels, the socket 'close' event follows), so a
     * count taken right after the run is a race (main 2dffbddf: 1 !== 0). Poll until no connection is left, up to a deadline, and return
     * the last count: a run that really forgot to close still fails, after the deadline instead of at once.
     */
    async function connectionsOnceClosed(deadlineMs = 5000): Promise<number> {
      const count = () =>
        new Promise<number>((resolve) =>
          server.getConnections((_, open) => resolve(open)),
        );
      const stopAt = Date.now() + deadlineMs;
      let open = await count();
      while (open > 0 && Date.now() < stopAt) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        open = await count();
      }
      return open;
    }

    it("POSTs an empty JSON to /3/device/<token> with the Pass Type ID as apns-topic and the signer certificate as the client certificate", async () => {
      const apple = {
        ...APPLE,
        signerCertPem: pki!.signerCertPem,
        signerKeyPem: pki!.signerKeyPem,
      };
      const open = apnsConnector(host, {
        ca: pki!.caPem,
        checkServerIdentity: () => undefined,
      });
      const { store, removed } = memoryStore(["abc+/=_-token0001", "gone"]);
      const outcome = await pushPassUpdates(apple, store, open);
      assert.deepEqual(
        [outcome.sent, outcome.removed, outcome.failed],
        [1, 1, 0],
      );
      assert.deepEqual(removed, ["gone"]);
      assert.equal(seen.length, 2);
      const first = seen[0]!;
      assert.equal(first[":method"], "POST");
      assert.equal(
        first[":path"],
        `/3/device/${encodeURIComponent("abc+/=_-token0001")}`,
      );
      assert.equal(first["apns-topic"], "pass.hu.acropora.torzskartya");
      assert.equal(
        first["apns-push-type"],
        undefined,
        "no push type: Apple names none for a pass",
      );
      assert.equal(
        first["authorization"],
        undefined,
        "certificate-based: no bearer token",
      );
      assert.equal(first.body, "{}");
      assert.equal(first.clientCert, true);
      // the run closed its connection: no session is left open on the server
      assert.equal(
        await connectionsOnceClosed(),
        0,
        "the connection is closed after the run",
      );
    });

    it(
      "a request APNs never answers ends in the timeout: counted as APNS_TIMEOUT, the next device still pushed, the session closed",
      { timeout: 10_000 },
      async () => {
        const apple = {
          ...APPLE,
          signerCertPem: pki!.signerCertPem,
          signerKeyPem: pki!.signerKeyPem,
        };
        const open = apnsConnector(
          host,
          { ca: pki!.caPem, checkServerIdentity: () => undefined },
          300,
        );
        const outcome = await pushPassUpdates(
          apple,
          memoryStore(["token-that-will-hang", "token-next-0001"]).store,
          open,
        );
        assert.deepEqual(
          [outcome.sent, outcome.failed, outcome.failures],
          [1, 1, ["APNS_TIMEOUT"]],
        );
        assert.deepEqual(
          seen.map((request) => request[":path"]),
          ["/3/device/token-that-will-hang", "/3/device/token-next-0001"],
          "both requests arrived; the first got no answer, and the run went on to the second",
        );
        assert.equal(
          await connectionsOnceClosed(),
          0,
          "the session is closed after the run",
        );
      },
    );
  },
);

describe("AppleWalletPushes: after a card change, once, after the quiet time", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const config = (
    over: Partial<LoyaltyWalletConfig> = {},
  ): LoyaltyWalletConfig => ({
    enabled: true,
    webUrl: "https://os.example.test",
    linkSecret: "k".repeat(40),
    linkTtlDays: 180,
    apple: APPLE,
    google: null,
    problems: [],
    ...over,
  });
  const store = (tokens: string[]) =>
    memoryStore(tokens).store as unknown as AppleRegistrationsRepository;

  it("a run of changes is one push run, APPLE_PUSH_DELAY_MS after the last one", async () => {
    const changes = new LoyaltyCardChanges();
    const apns = fakeApns({});
    new AppleWalletPushes(store(["d1", "d2"]), config(), changes, apns.open);
    changes.emit("texts");
    mock.timers.tick(APPLE_PUSH_DELAY_MS - 1000);
    changes.emit("images");
    mock.timers.tick(APPLE_PUSH_DELAY_MS - 1);
    await settle();
    assert.equal(
      apns.sent.length,
      0,
      "not before the quiet time after the LAST change",
    );
    mock.timers.tick(1);
    for (let i = 0; i < 5; i += 1) await settle();
    assert.deepEqual(apns.sent, ["d1", "d2"]);
    assert.deepEqual(apns.counts(), { opened: 1, closed: 1 });
  });

  it("without the switch, the base or Apple a change opens no connection, and a run by hand is skipped", async () => {
    for (const over of [
      { enabled: false },
      { webUrl: "" },
      { linkSecret: "short" },
      { apple: null },
    ]) {
      const changes = new LoyaltyCardChanges();
      const apns = fakeApns({});
      const pushes = new AppleWalletPushes(
        store(["d1"]),
        config(over),
        changes,
        apns.open,
      );
      changes.emit("texts");
      mock.timers.tick(APPLE_PUSH_DELAY_MS * 2);
      for (let i = 0; i < 3; i += 1) await settle();
      assert.equal(apns.counts().opened, 0);
      assert.ok("skipped" in (await pushes.pushNow()));
    }
  });
});

describe("AppleWalletPushes keeps each run's outcome for the health view (task t-20261203-wallet-egeszseg)", () => {
  const config = (): LoyaltyWalletConfig => ({
    enabled: true,
    webUrl: "https://os.example.test",
    linkSecret: "k".repeat(40),
    linkTtlDays: 180,
    apple: APPLE,
    google: null,
    problems: [],
  });
  const keep = () => {
    const rows: Array<Record<string, unknown>> = [];
    return {
      rows,
      repo: {
        record: async (row: Record<string, unknown>) => void rows.push(row),
      } as never,
    };
  };
  const pushes = (
    tokens: string[],
    answers: Record<string, ApnsAnswer | "throw">,
    runs: unknown,
  ) =>
    new AppleWalletPushes(
      memoryStore(tokens).store as unknown as AppleRegistrationsRepository,
      config(),
      undefined,
      fakeApns(answers).open,
      runs as never,
    );

  it("a run where every device is accepted is `ok`, with the counts and no code", async () => {
    const kept = keep();
    await pushes(["d1", "d2"], {}, kept.repo).pushNow();
    assert.deepEqual(kept.rows, [
      {
        kind: "APPLE_PUSH",
        outcome: "ok",
        code: null,
        devices: 2,
        sent: 2,
        removed: 0,
        failed: 0,
      },
    ]);
  });

  it("some accepted and some failed is `partial`, all failed is `failed`, and the failure codes travel as codes, not as text", async () => {
    const partial = keep();
    await pushes(
      ["d1", "d2"],
      { d2: { status: 500, reason: "InternalServerError" } },
      partial.repo,
    ).pushNow();
    assert.equal(partial.rows[0]!.outcome, "partial");
    assert.equal(partial.rows[0]!.sent, 1);
    assert.equal(partial.rows[0]!.failed, 1);
    assert.match(String(partial.rows[0]!.code), /500|InternalServerError/);
    const failed = keep();
    await pushes(["d1"], { d1: "throw" }, failed.repo).pushNow();
    assert.equal(failed.rows[0]!.outcome, "failed");
    assert.equal(failed.rows[0]!.sent, 0);
  });

  it("a dead token's removal is counted as removed, and the run is `ok` when nothing else failed", async () => {
    const kept = keep();
    await pushes(
      ["d1"],
      { d1: { status: 410, reason: "Unregistered" } },
      kept.repo,
    ).pushNow();
    assert.equal(kept.rows[0]!.removed, 1);
    assert.equal(kept.rows[0]!.outcome, "ok");
  });

  it("a run with no registered device is not kept (nothing was pushed), and a run that is skipped is not either", async () => {
    const kept = keep();
    await pushes([], {}, kept.repo).pushNow();
    const off = keep();
    const notSet = new AppleWalletPushes(
      memoryStore(["d1"]).store as unknown as AppleRegistrationsRepository,
      { ...config(), apple: null },
      undefined,
      fakeApns({}).open,
      off.repo,
    );
    assert.ok("skipped" in (await notSet.pushNow()));
    assert.deepEqual([kept.rows.length, off.rows.length], [0, 0]);
  });

  it("a recorder that fails does not change what the run answers", async () => {
    const broken = {
      record: async () => {
        throw new Error("db down");
      },
    };
    const outcome = await pushes(["d1"], {}, broken).pushNow();
    assert.ok(!("skipped" in outcome) && outcome.sent === 1);
  });
});
