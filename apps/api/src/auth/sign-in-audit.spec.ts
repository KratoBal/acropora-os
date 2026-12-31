import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { UnauthorizedException } from "@nestjs/common";

import { AccountSettingsService } from "../users/account-settings.service.js";
import type { UsersRepository } from "../users/users.repository.js";
import { AuthController } from "./auth.controller.js";
import type { AuthService } from "./auth.service.js";
import { LoginThrottle } from "./login-throttle.js";
import type { SignInAuditRepository } from "./sign-in-audit.repository.js";

/**
 * WHEN A ROW IS ASKED FOR. RED when: a sign-in leaves none; every wrong password does (the attempts come from outside); a lock of the account or
 * of the address is not told apart. What the row holds is the integration spec's question.
 */
const recorder = () => {
  const calls: string[] = [];
  const note =
    (name: string) =>
    async (...args: string[]) => {
      calls.push([name, ...args].join(" "));
    };
  return {
    calls,
    signIns: {
      signedIn: note("in"),
      accountLocked: note("account"),
      addressLocked: note("address"),
    } as unknown as SignInAuditRepository,
  };
};
const throttle = (accountFailures: number, addressFailures: number) =>
  new LoginThrottle({
    accountFailures,
    addressFailures,
    windowMs: 60_000,
    maxLockMs: 60_000,
    maxKeys: 100,
  });
const response = { cookie() {}, clearCookie() {}, setHeader() {} };
const request = { headers: {}, ip: "10.0.0.1" } as never;

function controller(brake: LoginThrottle, signIns: SignInAuditRepository) {
  return new AuthController(
    {
      loginWithPassword: async (_email: string, password: string) => {
        if (password !== "good") throw new UnauthorizedException();
        return { token: "t", expiresAt: "", user: { id: "u1", role: "ADMIN" } };
      },
    } as unknown as AuthService,
    { WEB_URL: "http://203.0.113.9" },
    brake,
    signIns,
  );
}

describe("the audit rows of the sign-in", () => {
  it("one for every sign-in, with the client", async () => {
    const { calls, signIns } = recorder();
    const c = controller(throttle(5, 30), signIns);
    const body = { email: "a@web.example", password: "good" };
    await c.loginWithPassword(body, response, request);
    await c.loginMobileWithPassword(body, request, response);
    await c.loginOndemandWithPassword(body, request, response);
    assert.deepEqual(calls, ["in u1 web", "in u1 mobile", "in u1 ondemand"]);
  });

  it("none for a wrong password, one when it locks", async () => {
    const { calls, signIns } = recorder();
    const c = controller(throttle(3, 4), signIns);
    const wrong = (email: string) =>
      c
        .loginWithPassword({ email, password: "bad" }, response, request)
        .catch(() => undefined);
    await wrong("a@web.example");
    await wrong("a@web.example");
    assert.deepEqual(calls, []);
    await wrong("a@web.example");
    assert.deepEqual(calls, ["account a@web.example web"]);
    await wrong("a@web.example"); // refused by the lock: not a new one
    assert.equal(calls.length, 1);
    await wrong("b@web.example");
    assert.deepEqual(calls.slice(1), ["address web"]);
  });

  it("the settings page's password question locks the same way", async () => {
    const { calls, signIns } = recorder();
    const service = new AccountSettingsService(
      { passwordHash: async () => null } as unknown as UsersRepository,
      throttle(2, 2),
      signIns,
    );
    const guess = () =>
      service
        .changePassword(
          { currentPassword: "bad", newPassword: "hosszu-uj-jelszo" } as never,
          "u1",
          { email: "a@web.example", address: "10.0.0.1" },
        )
        .catch(() => undefined);
    await guess();
    assert.deepEqual(calls, []);
    await guess();
    assert.deepEqual(calls, [
      "account a@web.example settings",
      "address settings",
    ]);
  });
});
