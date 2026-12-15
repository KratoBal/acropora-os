import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";

import {
  UnasApiError,
  buildUnasCheckCustomerXml,
  parseUnasCheckCustomerResponse,
  type UnasApiClient,
} from "../../imports/unas/unas-api.client.js";
import type { UnasAuthService } from "../../imports/unas/unas-auth.service.js";
import type { ServiceTokenRepository } from "../../tasks/service-token.repository.js";
import { WEBSHOP_MAIL_TOKEN_ID_ENV } from "../webshop-mail/webshop-mail.config.js";
import { WEBSHOP_WALLET_TOKEN_ID_ENV } from "../webshop-wallet/webshop-wallet.config.js";
import { WEBSHOP_UNAS_LOGIN_TOKEN_ID_ENV } from "./webshop-unas-login.config.js";
import { WebshopUnasLoginController } from "./webshop-unas-login.controller.js";
import { WebshopUnasLoginGuard } from "./webshop-unas-login.guard.js";

/*
  THE WEBSHOP'S OLD UNAS PASSWORD CHECK (V1 K6, the lazy password transfer). WHAT TURNS THIS RED: an answer other than the measured
  `<Result>false</Result>` and an exact `<Result>true</Result>` taken as a yes (an unexpected UNAS answer must let nobody in); the
  password or the username not escaped in the request; the mail's or the wallet's token, or no configured token, opening this door;
  a UNAS failure answered as `valid: false` or `true` instead of 503, or logging the password or the username.
*/
describe("checkCustomer: the request and the strict answer", () => {
  it("sends User and Password, escaped", () => {
    const xml = buildUnasCheckCustomerXml({
      username: " anna@example.test ",
      password: "a<b&c>\"d'",
    });
    assert.match(xml, /<User>anna@example\.test<\/User>/);
    assert.ok(xml.includes("<Password>a&lt;b&amp;c&gt;"), xml);
    assert.ok(!xml.includes("a<b&c>"), xml);
    assert.throws(
      () => buildUnasCheckCustomerXml({ username: " ", password: "x" }),
      UnasApiError,
    );
    assert.throws(
      () => buildUnasCheckCustomerXml({ username: "a", password: "" }),
      UnasApiError,
    );
  });

  it("true only for <Result>true</Result>, false for the measured false; every other shape is an error, never a yes", () => {
    assert.equal(
      parseUnasCheckCustomerResponse(
        '<?xml version="1.0"?><Result>true</Result>',
      ),
      true,
    );
    assert.equal(
      parseUnasCheckCustomerResponse(
        '<?xml version="1.0"?><Result>false</Result>',
      ),
      false,
    );
    for (const other of [
      "<Result>yes</Result>",
      "<Result></Result>",
      "<Customer><Id>1</Id></Customer>",
      "<Customers><Customer><Result>true</Result></Customer></Customers>",
    ])
      assert.throws(
        () => parseUnasCheckCustomerResponse(other),
        (e: unknown) => (e as UnasApiError).code === "RESPONSE_SHAPE_INVALID",
        other,
      );
    assert.throws(
      () =>
        parseUnasCheckCustomerResponse("<Error><Message>x</Message></Error>"),
      (e: unknown) => (e as UnasApiError).code === "API_REJECTED",
    );
  });
});

const token = (id: string) => ({
  id,
  name: id,
  slug: id,
  tokenHash: "hash",
  userId: null,
  dailyLimit: 200,
  lastUsedAt: null,
  revokedAt: null,
  createdAt: new Date("2026-12-15T20:00:00.000Z"),
});
const context = (authorization?: string) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization } }),
    }),
  }) as unknown as ExecutionContext;
const repository = (found: ReturnType<typeof token> | null) =>
  ({ findActive: async () => found }) as unknown as ServiceTokenRepository;
const configured: NodeJS.ProcessEnv = {
  [WEBSHOP_UNAS_LOGIN_TOKEN_ID_ENV]: "token-unas-login",
  [WEBSHOP_WALLET_TOKEN_ID_ENV]: "token-webshop-wallet",
  [WEBSHOP_MAIL_TOKEN_ID_ENV]: "token-webshop-mail",
};

describe("WebshopUnasLoginGuard", () => {
  it("accepts its own token only: the wallet's, the mail's and an unknown one fail alike", async () => {
    assert.equal(
      await new WebshopUnasLoginGuard(
        repository(token("token-unas-login")),
        configured,
      ).canActivate(context("Bearer raw")),
      true,
    );
    for (const other of [
      token("token-webshop-wallet"),
      token("token-webshop-mail"),
      null,
    ])
      await assert.rejects(
        new WebshopUnasLoginGuard(repository(other), configured).canActivate(
          context("Bearer raw"),
        ),
        UnauthorizedException,
      );
  });

  it("refuses everything when its token is not configured, and a missing or non-Bearer header", async () => {
    await assert.rejects(
      new WebshopUnasLoginGuard(
        repository(token("token-unas-login")),
        {},
      ).canActivate(context("Bearer raw")),
      UnauthorizedException,
    );
    for (const header of [undefined, "Basic raw", "Bearer"])
      await assert.rejects(
        new WebshopUnasLoginGuard(
          repository(token("token-unas-login")),
          configured,
        ).canActivate(context(header)),
        UnauthorizedException,
      );
  });
});

describe("WebshopUnasLoginController", () => {
  const controller = (answer: boolean | Error) => {
    const calls: { token: string; username: string; password: string }[] = [];
    const api = {
      checkCustomer: async (
        unasToken: string,
        request: { username: string; password: string },
      ) => {
        calls.push({ token: unasToken, ...request });
        if (answer instanceof Error) throw answer;
        return answer;
      },
    } as unknown as UnasApiClient;
    const auth = {
      getToken: async () => "unas-session",
    } as unknown as UnasAuthService;
    return { c: new WebshopUnasLoginController(api, auth), calls };
  };

  it("answers the UNAS's boolean, with the UNAS session and the body's username and password", async () => {
    const yes = controller(true);
    assert.deepEqual(
      await yes.c.check({
        username: "anna@example.test",
        password: "regi-jelszo",
      }),
      { valid: true },
    );
    assert.deepEqual(yes.calls, [
      {
        token: "unas-session",
        username: "anna@example.test",
        password: "regi-jelszo",
      },
    ]);
    assert.deepEqual(
      await controller(false).c.check({ username: "x", password: "y" }),
      { valid: false },
    );
  });

  it("a UNAS failure or an unexpected answer is 503, never a valid or invalid, and its log line holds no password or username", async () => {
    for (const failure of [
      new UnasApiError("RESPONSE_SHAPE_INVALID"),
      new UnasApiError("NETWORK_FAILED"),
      new Error("boom"),
    ]) {
      const { c } = controller(failure);
      const lines: string[] = [];
      (c as unknown as { logger: { warn: (m: string) => void } }).logger = {
        warn: (m: string) => lines.push(m),
      };
      await assert.rejects(
        c.check({ username: "anna@example.test", password: "regi-jelszo" }),
        ServiceUnavailableException,
      );
      assert.ok(
        lines.every((l) => !l.includes("regi-jelszo") && !l.includes("anna@")),
        lines.join("|"),
      );
    }
  });
});
