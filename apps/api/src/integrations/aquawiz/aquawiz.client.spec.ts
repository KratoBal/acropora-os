import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import {
  AQUAWIZ_CLIENT_ERROR_CODES,
  AquaWizClient,
  AquaWizClientError,
  tokenExpiryMs,
  type AquaWizClientErrorCode,
  type AquaWizFetch,
} from "./aquawiz.client.js";

/**
 * A FAKE NETWORK, NOT THE MANUFACTURER. Every call goes through an injected `fetch` that records what was sent and answers from a script;
 * the global `fetch` is replaced for the whole file with one that counts a leak and throws, so a client that reached the real network
 * would be a red test, not a login at the manufacturer.
 */

const PASSWORD = "p4ss-never-to-be-seen-in-an-error";
const USERNAME = "owner@example.invalid";
const SERIAL = "KH0001-AB";
const NOW = 1_800_000_000_000;

interface Call {
  url: string;
  method: string | undefined;
  redirect: RequestRedirect | undefined;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

type Answer =
  | {
      status: number;
      body?: unknown;
      text?: string;
      headers?: Record<string, string>;
    }
  | { throws: Error };

function network(...script: Array<Answer | ((call: Call) => Answer)>) {
  const calls: Call[] = [];
  const unexpected: string[] = [];
  const fetchImpl: AquaWizFetch = async (input, init) => {
    const call: Call = {
      url: input,
      method: init.method,
      redirect: init.redirect,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    };
    calls.push(call);
    const next = script[calls.length - 1];
    if (!next) {
      unexpected.push(input);
      return new Response("{}", { status: 500 });
    }
    const answer = typeof next === "function" ? next(call) : next;
    if ("throws" in answer) throw answer.throws;
    return new Response(answer.text ?? JSON.stringify(answer.body ?? {}), {
      status: answer.status,
      headers: answer.headers,
    });
  };
  return { fetchImpl, calls, unexpected };
}

const signIn = (overrides: Record<string, unknown> = {}): Answer => ({
  status: 200,
  body: {
    access_token: "tok-1",
    tokenExp: 3600,
    user: { devices: [SERIAL, "bad serial/..", 5, "KH0002-ZZ"] },
    ...overrides,
  },
});

function client(
  net: { fetchImpl: AquaWizFetch },
  extra: { now?: () => number; region?: "global" | "china" } = {},
) {
  return new AquaWizClient({
    fetchImpl: net.fetchImpl,
    now: extra.now ?? (() => NOW),
    region: extra.region,
  });
}

async function codeOf(
  promise: Promise<unknown>,
): Promise<AquaWizClientErrorCode> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AquaWizClientError, "an AquaWizClientError");
    return error.code;
  }
  assert.fail("expected a rejection");
}

let leaked = 0;
const realFetch = globalThis.fetch;

describe("AquaWizClient", () => {
  before(() => {
    globalThis.fetch = (() => {
      leaked += 1;
      throw new Error("the real network was reached");
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
    assert.equal(leaked, 0, "no test may reach the global fetch");
  });

  describe("sign-in", () => {
    it("posts user, password and an empty token to the auth endpoint, with no Authorization header, and returns the device serials", async () => {
      const net = network(signIn());
      const c = client(net);

      const devices = await c.connect(`  ${USERNAME} `, PASSWORD);

      assert.equal(net.calls.length, 1);
      const [call] = net.calls;
      assert.equal(call!.url, "https://server.aquawiz.net/api/v1/KH/auth");
      assert.equal(call!.method, "POST");
      assert.deepEqual(call!.body, {
        user: USERNAME,
        password: PASSWORD,
        token: { access_token: "" },
      });
      assert.equal(call!.headers["Content-Type"], "application/json");
      assert.equal(call!.headers.Authorization, undefined);
      assert.deepEqual(devices, [SERIAL, "KH0002-ZZ"]);
    });

    it("the Chinese server is chosen by name from a closed list, and an unknown name is refused", async () => {
      const net = network(signIn());
      await client(net, { region: "china" }).connect(USERNAME, PASSWORD);
      assert.equal(
        net.calls[0]!.url,
        "https://server.aquawiz.cn/api/v1/KH/auth",
      );

      assert.throws(
        () => new AquaWizClient({ region: "https://evil.example" as never }),
        (error: unknown) =>
          error instanceof AquaWizClientError && error.code === "INPUT_INVALID",
      );
    });

    it("refuses empty or over-long credentials before any call", async () => {
      const net = network(signIn());
      for (const [user, password] of [
        ["", PASSWORD],
        ["   ", PASSWORD],
        [USERNAME, ""],
        ["u".repeat(255), PASSWORD],
        [USERNAME, "p".repeat(1025)],
      ] as const)
        assert.equal(
          await codeOf(client(net).connect(user, password)),
          "INPUT_INVALID",
        );
      assert.equal(net.calls.length, 0);
    });

    it("maps the answers to codes: 401 and 403 are LOGIN_FAILED, 429 RATE_LIMITED, other 4xx and 5xx their own", async () => {
      const cases: Array<[number, AquaWizClientErrorCode]> = [
        [401, "LOGIN_FAILED"],
        [403, "LOGIN_FAILED"],
        [429, "RATE_LIMITED"],
        [404, "HTTP_4XX"],
        [500, "HTTP_5XX"],
        [503, "HTTP_5XX"],
        [302, "HTTP_OTHER"],
      ];
      for (const [status, code] of cases) {
        // an HTML error page, as a gateway sends: the status alone decides, the body is never parsed
        const net = network({ status, text: "<html>gateway</html>" });
        assert.equal(
          await codeOf(client(net).connect(USERNAME, PASSWORD)),
          code,
          String(status),
        );
      }
    });

    it("a 200 without a usable token, or with an expired one, is an error, not a session", async () => {
      assert.equal(
        await codeOf(
          client(network(signIn({ access_token: "" }))).connect(
            USERNAME,
            PASSWORD,
          ),
        ),
        "RESPONSE_INVALID",
      );
      assert.equal(
        await codeOf(
          client(network(signIn({ access_token: undefined }))).connect(
            USERNAME,
            PASSWORD,
          ),
        ),
        "RESPONSE_INVALID",
      );
      for (const tokenExp of [undefined, 0, -5, "soon", NOW - 1000])
        assert.equal(
          await codeOf(
            client(network(signIn({ tokenExp }))).connect(USERNAME, PASSWORD),
          ),
          "SESSION_INVALID",
          String(tokenExp),
        );
    });

    it("a network failure, a timeout and a body that is not a JSON object are told apart", async () => {
      assert.equal(
        await codeOf(
          client(
            network({
              throws: new Error("connect ECONNREFUSED server.aquawiz.net"),
            }),
          ).connect(USERNAME, PASSWORD),
        ),
        "NETWORK_FAILED",
      );
      const timeout = Object.assign(new Error("the operation timed out"), {
        name: "TimeoutError",
      });
      assert.equal(
        await codeOf(
          client(network({ throws: timeout })).connect(USERNAME, PASSWORD),
        ),
        "TIMEOUT",
      );
      for (const text of ["not json", "[]", "null", '"x"'])
        assert.equal(
          await codeOf(
            client(network({ status: 200, text })).connect(USERNAME, PASSWORD),
          ),
          "RESPONSE_INVALID",
          text,
        );
      assert.equal(
        await codeOf(
          client(
            network({
              status: 200,
              // a VALID sign-in answer padded past the limit: without the limit it would be a session, so only the limit can refuse it
              text:
                JSON.stringify({ access_token: "t", tokenExp: 3600 }) +
                " ".repeat(2_000_000),
            }),
          ).connect(USERNAME, PASSWORD),
        ),
        "RESPONSE_INVALID",
      );
    });
  });

  describe("redirects", () => {
    it("every call, the sign-in included, tells fetch NOT to follow a redirect", async () => {
      const net = network(
        signIn(),
        { status: 200, body: { latest_kh: 7000, latest_time: NOW } },
        { status: 200, body: { results: [] } },
      );
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);
      await c.readLatest(SERIAL);
      await c.readHistory(SERIAL, new Date(NOW));

      assert.equal(net.calls.length, 3);
      assert.deepEqual(
        net.calls.map((call) => call.redirect),
        ["manual", "manual", "manual"],
      );
    });

    it("a 3xx to another host is HTTP_OTHER on every call, and the second address is never asked", async () => {
      for (const status of [301, 302, 307, 308]) {
        const location = { Location: "https://evil.example/collect" };
        const signInNet = network({ status, headers: location });
        assert.equal(
          await codeOf(client(signInNet).connect(USERNAME, PASSWORD)),
          "HTTP_OTHER",
          `sign-in ${status}`,
        );
        const readNet = network(signIn(), { status, headers: location });
        const c = client(readNet);
        await c.connect(USERNAME, PASSWORD);
        assert.equal(
          await codeOf(c.readLatest(SERIAL)),
          "HTTP_OTHER",
          `read ${status}`,
        );
        for (const net of [signInNet, readNet])
          assert.ok(
            net.calls.every((call) =>
              call.url.startsWith("https://server.aquawiz.net/"),
            ),
            "no call went anywhere but the manufacturer",
          );
      }
    });
  });

  describe("response size", () => {
    it("a 2xx body that ANNOUNCES more than the limit is refused before it is read", async () => {
      let bodyRead = false;
      const fetchImpl: AquaWizFetch = async () => {
        const response = new Response("{}", {
          status: 200,
          headers: { "content-length": "3000000" },
        });
        const text = response.text.bind(response);
        response.text = async () => {
          bodyRead = true;
          return text();
        };
        return response;
      };

      assert.equal(
        await codeOf(
          new AquaWizClient({ fetchImpl, now: () => NOW }).connect(
            USERNAME,
            PASSWORD,
          ),
        ),
        "RESPONSE_INVALID",
      );
      assert.equal(bodyRead, false);
    });

    it("an error answer's body is never read", async () => {
      let bodyRead = false;
      const fetchImpl: AquaWizFetch = async () => {
        const response = new Response("<html>oops</html>", { status: 502 });
        response.text = async () => {
          bodyRead = true;
          return "";
        };
        return response;
      };

      assert.equal(
        await codeOf(
          new AquaWizClient({ fetchImpl, now: () => NOW }).connect(
            USERNAME,
            PASSWORD,
          ),
        ),
        "HTTP_5XX",
      );
      assert.equal(bodyRead, false);
    });
  });

  describe("token expiry", () => {
    it("reads the three shapes the manufacturer uses: epoch ms, epoch seconds, a lifetime in seconds (capped at 30 days)", () => {
      assert.equal(tokenExpiryMs(NOW + 5000, NOW), NOW + 5000);
      assert.equal(tokenExpiryMs((NOW + 5000) / 1000, NOW), NOW + 5000);
      assert.equal(tokenExpiryMs(3600, NOW), NOW + 3_600_000);
      assert.equal(tokenExpiryMs(86_400 * 90, NOW), NOW + 30 * 86_400_000);
      assert.equal(tokenExpiryMs("3600", NOW), NOW + 3_600_000);
      for (const bad of [0, -1, "", "x", null, undefined, NaN, {}])
        assert.equal(tokenExpiryMs(bad, NOW), null);
    });
  });

  describe("latest reading", () => {
    it("posts to all_field with the Bearer token and the token in the body, and converts the thousandths", async () => {
      const net = network(signIn(), {
        status: 200,
        body: {
          latest_kh: 7850,
          latest_time: NOW - 60_000,
          field8: 8000,
          field14: 123,
        },
      });
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      const latest = await c.readLatest(SERIAL);

      const call = net.calls[1]!;
      assert.equal(
        call.url,
        `https://server.aquawiz.net/api/v1/KH/${SERIAL}/all_field`,
      );
      assert.equal(call.method, "POST");
      assert.equal(call.headers.Authorization, "Bearer tok-1");
      assert.deepEqual(call.body, {
        user: USERNAME,
        password: "",
        appid: 1,
        token: { access_token: "tok-1" },
      });
      assert.equal(latest.kh, 7.85);
      assert.equal(latest.targetKh, 8);
      assert.equal(latest.measuredAt!.getTime(), NOW - 60_000);
    });

    it("zero, negative, missing and non-numeric readings are null, never a value of 0; string numbers are read", async () => {
      const net = network(
        signIn(),
        { status: 200, body: { latest_kh: 0, latest_time: "x", field8: -3 } },
        {
          status: 200,
          body: { latest_kh: "7200", latest_time: String(NOW - 1000) },
        },
        { status: 200, body: {} },
      );
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      assert.deepEqual(await c.readLatest(SERIAL), {
        measuredAt: null,
        kh: null,
        targetKh: null,
      });
      const second = await c.readLatest(SERIAL);
      assert.equal(second.kh, 7.2);
      assert.equal(second.measuredAt!.getTime(), NOW - 1000);
      assert.deepEqual(await c.readLatest(SERIAL), {
        measuredAt: null,
        kh: null,
        targetKh: null,
      });
    });

    it("an implausible time (before 2000, or more than five minutes ahead) is null", async () => {
      const net = network(
        signIn(),
        { status: 200, body: { latest_kh: 7000, latest_time: 1000 } },
        {
          status: 200,
          body: { latest_kh: 7000, latest_time: NOW + 10 * 60_000 },
        },
        { status: 200, body: { latest_kh: 7000, latest_time: NOW + 60_000 } },
      );
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      assert.equal((await c.readLatest(SERIAL)).measuredAt, null);
      assert.equal((await c.readLatest(SERIAL)).measuredAt, null);
      assert.equal(
        (await c.readLatest(SERIAL)).measuredAt!.getTime(),
        NOW + 60_000,
      );
    });
  });

  describe("history", () => {
    it("posts the date as an ISO instant to graphs and returns the rows oldest first, one per instant, with the thousandths converted", async () => {
      const t1 = NOW - 3 * 3_600_000;
      const t2 = NOW - 2 * 3_600_000;
      const net = network(signIn(), {
        status: 200,
        body: {
          results: [
            [t2, { field22: 7900, field27: 8100, field28: 8050 }],
            [t1, { field22: 7800 }],
            [t1, { field22: 7810 }], // the same instant again: the later row wins
            [NOW - 3600_000, { field26: 5 }], // no value of ours: dropped
            [5, { field22: 7000 }], // implausible time: dropped
            "not a row",
            [t2],
            [NOW - 1000, "not fields"],
            [NOW - 500, { field22: 0, field27: 0 }], // zeros are no reading: dropped
          ],
        },
      });
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);
      const since = new Date(NOW - 7 * 86_400_000);

      const rows = await c.readHistory(SERIAL, since);

      const call = net.calls[1]!;
      assert.equal(
        call.url,
        `https://server.aquawiz.net/api/v1/query/device/${SERIAL}/graphs`,
      );
      assert.equal(call.headers.Authorization, "Bearer tok-1");
      assert.deepEqual(call.body, {
        user: USERNAME,
        password: "",
        appid: 1,
        date: since.toISOString(),
        token: { access_token: "tok-1" },
      });
      assert.deepEqual(
        rows.map((row) => [
          row.measuredAt.getTime(),
          row.kh,
          row.field27,
          row.field28,
        ]),
        [
          [t1, 7.81, null, null],
          [t2, 7.9, 8.1, 8.05],
        ],
      );
    });

    it("keeps at most the last 5000 rows", async () => {
      const results = Array.from({ length: 5_200 }, (_, i) => [
        NOW - (5_200 - i) * 60_000,
        { field22: 7000 + i },
      ]);
      const net = network(signIn(), { status: 200, body: { results } });
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      const rows = await c.readHistory(SERIAL, new Date(NOW - 86_400_000));

      assert.equal(rows.length, 5_000);
      assert.equal(rows.at(-1)!.kh, (7000 + 5_199) / 1000);
      assert.equal(rows[0]!.kh, (7000 + 200) / 1000);
    });

    it("an answer without a results list is RESPONSE_INVALID, and an invalid date is refused before any call", async () => {
      const net = network(signIn(), { status: 200, body: { nothing: true } });
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      assert.equal(
        await codeOf(c.readHistory(SERIAL, new Date(NOW))),
        "RESPONSE_INVALID",
      );
      const before = net.calls.length;
      assert.equal(
        await codeOf(c.readHistory(SERIAL, new Date("nope"))),
        "INPUT_INVALID",
      );
      assert.equal(net.calls.length, before);
    });
  });

  describe("serial numbers", () => {
    it("a serial outside the closed alphabet is refused before any read, so it never reaches a URL", async () => {
      const net = network(signIn());
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      for (const serial of [
        "../x",
        "KH 1",
        "KH1/2",
        "KH%2e",
        "",
        "K",
        "-KH12",
        "KH1?x=1",
        "a".repeat(65),
      ])
        assert.equal(
          await codeOf(c.readLatest(serial)),
          "SERIAL_INVALID",
          serial,
        );
      assert.equal(net.calls.length, 1, "only the sign-in went out");
    });
  });

  describe("session handling", () => {
    it("a read before connect is NOT_CONNECTED and makes no call, not even through the global fetch", async () => {
      const c = new AquaWizClient({ now: () => NOW });

      assert.equal(await codeOf(c.readLatest(SERIAL)), "NOT_CONNECTED");
      assert.equal(
        await codeOf(c.readHistory(SERIAL, new Date(NOW))),
        "NOT_CONNECTED",
      );
      assert.equal(leaked, 0);
    });

    it("a 401 on a read signs in once more and repeats the call once", async () => {
      const net = network(
        signIn(),
        { status: 401 },
        signIn({ access_token: "tok-2" }),
        { status: 200, body: { latest_kh: 7000, latest_time: NOW - 1000 } },
      );
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      const latest = await c.readLatest(SERIAL);

      assert.equal(latest.kh, 7);
      assert.deepEqual(
        net.calls.map((call) => call.url.split("/api/v1/")[1]),
        [
          "KH/auth",
          `KH/${SERIAL}/all_field`,
          "KH/auth",
          `KH/${SERIAL}/all_field`,
        ],
      );
      assert.equal(net.calls[3]!.headers.Authorization, "Bearer tok-2");
      assert.deepEqual(net.calls[2]!.body.token, { access_token: "" });
    });

    it("a second 401 is HTTP_401 and the client stops: no third attempt, no loop", async () => {
      const net = network(signIn(), { status: 401 }, signIn(), { status: 401 });
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      assert.equal(await codeOf(c.readLatest(SERIAL)), "HTTP_401");
      assert.equal(net.calls.length, 4);
      assert.deepEqual(net.unexpected, []);
    });

    it("when the 401 re-sign-in is itself rejected, the code is LOGIN_FAILED", async () => {
      const net = network(signIn(), { status: 401 }, { status: 401 });
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      assert.equal(await codeOf(c.readLatest(SERIAL)), "LOGIN_FAILED");
    });

    it("signs in again BEFORE a call when the token is within five minutes of its end, and not earlier", async () => {
      let now = NOW;
      const net = network(
        signIn({ tokenExp: 3600 }),
        { status: 200, body: { latest_kh: 7000, latest_time: NOW } },
        signIn({ access_token: "tok-2", tokenExp: 3600 }),
        { status: 200, body: { latest_kh: 7100, latest_time: NOW } },
      );
      const c = client(net, { now: () => now });
      await c.connect(USERNAME, PASSWORD);

      now = NOW + 3_600_000 - 6 * 60_000; // six minutes left: no refresh
      await c.readLatest(SERIAL);
      assert.equal(net.calls.length, 2);

      now = NOW + 3_600_000 - 4 * 60_000; // four minutes left: sign in first
      await c.readLatest(SERIAL);
      assert.equal(net.calls.length, 4);
      assert.equal(net.calls[3]!.headers.Authorization, "Bearer tok-2");
    });

    it("takes a rotated token from a read answer, and ignores an unusable one", async () => {
      const net = network(
        signIn(),
        {
          status: 200,
          body: {
            latest_kh: 7000,
            latest_time: NOW,
            access_token: "tok-rotated",
            tokenExp: 3600,
          },
        },
        {
          status: 200,
          body: {
            latest_kh: 7000,
            latest_time: NOW,
            access_token: "tok-bad",
            tokenExp: "x",
          },
        },
        { status: 200, body: { latest_kh: 7000, latest_time: NOW } },
      );
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      await c.readLatest(SERIAL);
      await c.readLatest(SERIAL);
      await c.readLatest(SERIAL);

      assert.equal(net.calls[1]!.headers.Authorization, "Bearer tok-1");
      assert.equal(net.calls[2]!.headers.Authorization, "Bearer tok-rotated");
      assert.equal(net.calls[3]!.headers.Authorization, "Bearer tok-rotated");
    });

    it("passes a timeout signal to every call", async () => {
      const seen: unknown[] = [];
      const fetchImpl: AquaWizFetch = async (_input, init) => {
        seen.push(init.signal);
        return new Response(
          JSON.stringify({ access_token: "t", tokenExp: 3600 }),
          { status: 200 },
        );
      };
      await new AquaWizClient({ fetchImpl, now: () => NOW }).connect(
        USERNAME,
        PASSWORD,
      );

      assert.ok(seen[0] instanceof AbortSignal);
    });
  });

  describe("secrets", () => {
    it("no error, in any failure, carries the password, the token, the user name, the URL, the request or the response text", async () => {
      const echo = `{"echo":"${PASSWORD}","token":"tok-1","url":"https://server.aquawiz.net/api/v1/KH/auth"}`;
      const failures: Array<() => Promise<unknown>> = [];
      for (const status of [401, 403, 404, 429, 500, 302])
        failures.push(() =>
          client(network({ status, text: echo })).connect(USERNAME, PASSWORD),
        );
      failures.push(() =>
        client(network({ status: 200, text: echo })).connect(
          USERNAME,
          PASSWORD,
        ),
      );
      failures.push(() =>
        client(
          network({
            throws: new Error(
              `getaddrinfo ENOTFOUND server.aquawiz.net ${PASSWORD} tok-1`,
            ),
          }),
        ).connect(USERNAME, PASSWORD),
      );
      failures.push(async () => {
        const c = client(
          network(signIn(), { status: 401 }, signIn(), { status: 401 }),
        );
        await c.connect(USERNAME, PASSWORD);
        return c.readLatest(SERIAL);
      });
      failures.push(async () => {
        const c = client(network(signIn(), { status: 200, text: echo }));
        await c.connect(USERNAME, PASSWORD);
        return c.readHistory(SERIAL, new Date(NOW));
      });

      for (const failure of failures) {
        let caught: unknown;
        try {
          await failure();
        } catch (error) {
          caught = error;
        }
        assert.ok(
          caught instanceof AquaWizClientError,
          "each failure is an AquaWizClientError",
        );
        const text = [
          caught.message,
          caught.stack ?? "",
          JSON.stringify(caught),
          String(caught),
          Object.getOwnPropertyNames(caught).join(","),
          JSON.stringify(Object.entries(caught)),
        ].join("\n");
        for (const secret of [
          PASSWORD,
          "tok-1",
          USERNAME,
          "aquawiz.net",
          "ENOTFOUND",
          "echo",
        ])
          assert.ok(!text.includes(secret), `the error holds "${secret}"`);
        assert.ok(AQUAWIZ_CLIENT_ERROR_CODES.includes(caught.code));
        assert.equal(caught.message, caught.code);
      }
      assert.ok(failures.length >= 10, "positive control: the scenarios ran");
    });

    it("the client object does not expose the password or the token as properties", async () => {
      const net = network(signIn());
      const c = client(net);
      await c.connect(USERNAME, PASSWORD);

      const surface =
        JSON.stringify(c) +
        Object.keys(c).join(",") +
        Object.getOwnPropertyNames(c).join(",");
      for (const secret of [PASSWORD, "tok-1", USERNAME])
        assert.ok(!surface.includes(secret), `the surface holds "${secret}"`);
    });
  });
});
