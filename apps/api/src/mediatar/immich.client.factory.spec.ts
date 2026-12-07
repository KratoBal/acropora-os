import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichHttpClient } from "./immich-http.client.js";
import { ImmichStubClient } from "./immich-stub.client.js";
import { immichClientFor } from "./immich.client.factory.js";

const quiet = { log: () => undefined, error: () => undefined } as never;
const env = (over: object) => over as unknown as NodeJS.ProcessEnv;

describe("immichClientFor: the stub unless live is asked for, and live never falls back", () => {
  it("is the stub with no setting and with any value but live", () => {
    for (const mode of [undefined, "", "stub", "test", "LIVE", "true"])
      assert.ok(
        immichClientFor(
          env(mode === undefined ? {} : { IMMICH_API_MODE: mode }),
          fetch,
          quiet,
        ) instanceof ImmichStubClient,
        String(mode),
      );
  });

  it("is the HTTP client in live mode with an address and a key, and the stub is not contacted", () => {
    const c = immichClientFor(
      env({
        IMMICH_API_MODE: "live",
        IMMICH_BASE_URL: "http://immich.internal:2283",
        IMMICH_API_KEY: "k",
      }),
      fetch,
      quiet,
    );
    assert.ok(c instanceof ImmichHttpClient);
  });

  it("live with a missing or malformed setting: every call answers NOT_CONFIGURED, the health check says so, and it is NOT the stub", async () => {
    const bad = [
      { IMMICH_API_MODE: "live" },
      { IMMICH_API_MODE: "live", IMMICH_BASE_URL: "http://h" },
      { IMMICH_API_MODE: "live", IMMICH_API_KEY: "k" },
      {
        IMMICH_API_MODE: "live",
        IMMICH_BASE_URL: "ftp://h",
        IMMICH_API_KEY: "k",
      },
      {
        IMMICH_API_MODE: "live",
        IMMICH_BASE_URL: "http://h",
        IMMICH_API_KEY: "has space",
      },
    ];
    for (const setting of bad) {
      const c = immichClientFor(env(setting), fetch, quiet);
      assert.ok(
        !(c instanceof ImmichStubClient) && !(c instanceof ImmichHttpClient),
        JSON.stringify(setting),
      );
      await assert.rejects(
        c.search({}),
        (e: Error) =>
          e instanceof ImmichApiError && e.code === "not_configured",
      );
      assert.deepEqual(await c.status(), {
        ok: false,
        version: null,
        errorCode: "not_configured",
        mode: "live",
        smartSearch: false,
      });
    }
  });

  it("logs the mode, and the log of a bad live setting does not contain the key", () => {
    const lines: string[] = [];
    const logger = {
      log: (m: string) => lines.push(m),
      error: (m: string) => lines.push(m),
    } as never;
    immichClientFor(
      env({
        IMMICH_API_MODE: "live",
        IMMICH_BASE_URL: "http://h",
        IMMICH_API_KEY: "bad key value",
      }),
      fetch,
      logger,
    );
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /live but not usable/);
    assert.ok(!lines[0]!.includes("bad key value"));
  });
});
