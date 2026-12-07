import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ImmichApiError } from "./immich-api.error.js";
import {
  immichApiKey,
  immichApiUrl,
  immichHttpConfig,
  immichMode,
  immichShareBaseUrl,
  immichTimeoutMs,
} from "./immich.config.js";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof ImmichApiError
      ? error.code
      : `other:${String(error)}`;
  }
  return "no error";
};

describe("immichMode: the stub unless live is asked for by name", () => {
  it("only the exact value live is live; the absence and any other value are the stub", () => {
    assert.equal(immichMode("live"), "live");
    assert.equal(immichMode(" live "), "live");
    for (const other of [
      undefined,
      "",
      "stub",
      "LIVE",
      "true",
      "1",
      "production",
    ])
      assert.equal(immichMode(other), "stub", String(other));
  });
});

describe("immichApiUrl: always the /api address, and nothing that is not a plain http(s) address", () => {
  it("adds /api, keeps an existing /api, drops trailing slashes, keeps a path prefix", () => {
    assert.equal(
      immichApiUrl("http://immich.internal:2283"),
      "http://immich.internal:2283/api",
    );
    assert.equal(
      immichApiUrl("http://immich.internal:2283/"),
      "http://immich.internal:2283/api",
    );
    assert.equal(
      immichApiUrl("http://immich.internal:2283/api"),
      "http://immich.internal:2283/api",
    );
    assert.equal(
      immichApiUrl("https://nas.example.org/photos/"),
      "https://nas.example.org/photos/api",
    );
    assert.equal(
      immichApiUrl(" https://nas.example.org/photos/api/ "),
      "https://nas.example.org/photos/api",
    );
  });

  it("refuses a missing, malformed, non-http, credential-carrying, query or fragment address with NOT_CONFIGURED", () => {
    for (const bad of [
      undefined,
      "",
      "   ",
      "immich.internal:2283",
      "ftp://immich.internal",
      "file:///etc/passwd",
      "http://user:pass@immich.internal",
      "http://immich.internal/?key=abc",
      "http://immich.internal/#x",
    ])
      assert.equal(
        code(() => immichApiUrl(bad)),
        "not_configured",
        String(bad),
      );
  });

  it("the error of a refused address does not repeat the address (it may carry a credential)", () => {
    try {
      immichApiUrl("http://user:topsecret@immich.internal");
      assert.fail("not refused");
    } catch (error) {
      assert.ok(!String((error as Error).message).includes("topsecret"));
    }
  });
});

describe("immichApiKey: a header value, and never echoed", () => {
  it("returns a trimmed key, refuses an empty one or one with a space, a control character or a line break", () => {
    assert.equal(immichApiKey("  abc123XYZ  "), "abc123XYZ");
    for (const bad of [
      undefined,
      "",
      "  ",
      "ab cd",
      "ab\ncd",
      "ab\r\nx-evil: 1",
      "ab\u0000cd",
      "ab\tcd",
    ])
      assert.equal(
        code(() => immichApiKey(bad)),
        "not_configured",
        JSON.stringify(bad),
      );
  });

  it("the error of a malformed key does not contain the key", () => {
    try {
      immichApiKey("leaky key value");
      assert.fail("not refused");
    } catch (error) {
      assert.ok(!String((error as Error).message).includes("leaky"));
    }
  });
});

describe("immichTimeoutMs", () => {
  it("defaults to 10 s, clamps to 1 to 60 s, ignores a value that is not a whole number", () => {
    assert.equal(immichTimeoutMs(undefined), 10_000);
    assert.equal(immichTimeoutMs(""), 10_000);
    assert.equal(immichTimeoutMs("abc"), 10_000);
    assert.equal(immichTimeoutMs("2.5"), 10_000);
    assert.equal(immichTimeoutMs("500"), 1_000);
    assert.equal(immichTimeoutMs("999999"), 60_000);
    assert.equal(immichTimeoutMs("15000"), 15_000);
  });
});

describe("immichHttpConfig", () => {
  it("reads the three settings from the environment", () => {
    assert.deepEqual(
      immichHttpConfig({
        IMMICH_BASE_URL: "http://immich.internal:2283",
        IMMICH_API_KEY: "k3y",
        IMMICH_TIMEOUT_MS: "5000",
      } as NodeJS.ProcessEnv),
      {
        apiUrl: "http://immich.internal:2283/api",
        apiKey: "k3y",
        timeoutMs: 5000,
        smartSearch: false,
      },
    );
  });

  it("smart search is on only for the exact value on; anything else is off (the stage instance runs without machine learning)", () => {
    const base = { IMMICH_BASE_URL: "http://h", IMMICH_API_KEY: "k" };
    assert.equal(
      immichHttpConfig({
        ...base,
        IMMICH_SMART_SEARCH: "on",
      } as NodeJS.ProcessEnv).smartSearch,
      true,
    );
    for (const v of [undefined, "", "off", "true", "1", "ON"])
      assert.equal(
        immichHttpConfig({
          ...base,
          IMMICH_SMART_SEARCH: v,
        } as NodeJS.ProcessEnv).smartSearch,
        false,
        String(v),
      );
  });

  it("a missing key or address is NOT_CONFIGURED, not a default", () => {
    assert.equal(
      code(() =>
        immichHttpConfig({ IMMICH_BASE_URL: "http://h" } as NodeJS.ProcessEnv),
      ),
      "not_configured",
    );
    assert.equal(
      code(() =>
        immichHttpConfig({ IMMICH_API_KEY: "k" } as NodeJS.ProcessEnv),
      ),
      "not_configured",
    );
  });
});

describe("immichShareBaseUrl: the PUBLIC address receivers open, https only, or null (then no link is made)", () => {
  it("takes a plain https address, drops a trailing slash, keeps a path", () => {
    assert.equal(
      immichShareBaseUrl("https://fotok.example.hu"),
      "https://fotok.example.hu",
    );
    assert.equal(
      immichShareBaseUrl("  https://fotok.example.hu/  "),
      "https://fotok.example.hu",
    );
    assert.equal(
      immichShareBaseUrl("https://example.hu/fotok/"),
      "https://example.hu/fotok",
    );
  });

  it("unset, blank, plain http (a link goes to outsiders), credentials, a query, a fragment or not an address are all null", () => {
    for (const bad of [
      undefined,
      "",
      "   ",
      "http://fotok.example.hu",
      "ftp://x.hu",
      "https://user:pw@fotok.example.hu",
      "https://fotok.example.hu/?a=1",
      "https://fotok.example.hu/#x",
      "fotok.example.hu",
      "nem cim",
    ])
      assert.equal(immichShareBaseUrl(bad), null, String(bad));
  });
});
