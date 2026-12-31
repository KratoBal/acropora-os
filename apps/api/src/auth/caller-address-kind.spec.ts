import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import {
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";

import { AuthController } from "./auth.controller.js";
import type { AuthService } from "./auth.service.js";
import {
  callerAddressKind,
  ownServerAddresses,
} from "./caller-address-kind.js";
import { LoginThrottle } from "./login-throttle.js";

const OWN = ["203.0.113.9", "2001:db8::9"];

describe("callerAddressKind", () => {
  it("names the server's own address, also written the dual-stack way", () => {
    for (const address of ["203.0.113.9", "::ffff:203.0.113.9", "2001:db8::9"])
      assert.equal(callerAddressKind(address, OWN), "own-server", address);
  });

  it("names a container network, the VPN and this machine private, and not their neighbours", () => {
    for (const address of [
      "10.0.1.7",
      "::ffff:172.18.0.4",
      "172.31.255.255",
      "192.168.1.2",
      "100.88.1.1",
      "127.0.0.1",
      "::1",
      "fd00::12",
      "fe80::1",
    ])
      assert.equal(callerAddressKind(address, OWN), "private", address);
    for (const address of ["172.32.0.1", "100.128.0.1", "11.0.0.1", "2a00::1"])
      assert.equal(callerAddressKind(address, OWN), "public", address);
  });

  it("does not call a public address somebody else's when its own is not known", () => {
    assert.equal(callerAddressKind("203.0.113.9", null), "public?");
    assert.equal(callerAddressKind("10.0.0.1", null), "private");
  });

  it("does not take a header's text for an address", () => {
    for (const address of ["unknown", "", "x\nFake log line", "1.2.3"])
      assert.equal(callerAddressKind(address, OWN), "unknown");
  });
});

describe("ownServerAddresses", () => {
  it("asks for the host of the web's public name", async () => {
    const asked: string[] = [];
    const own = await ownServerAddresses("https://web.example/x", async (h) => {
      asked.push(h);
      return OWN.map((address) => ({ address }));
    });
    assert.deepEqual([asked, own], [["web.example"], OWN]);
  });

  it("is null, never an error, when the name is missing, empty or does not resolve", async () => {
    const fails = () => Promise.reject(new Error("ENOTFOUND"));
    assert.equal(await ownServerAddresses(undefined), null);
    assert.equal(await ownServerAddresses("https://web.example", fails), null);
    assert.equal(
      await ownServerAddresses("https://web.example", async () => []),
      null,
    );
  });
});

describe("AuthController: the log line of a failed login", () => {
  const login = async (
    error: Error | null,
    client: "web" | "mobile" | "ondemand" = "web",
    forwarded = "203.0.113.9",
  ) => {
    const lines: string[] = [];
    const warn = mock.method(Logger.prototype, "warn", (line: string) => {
      lines.push(line);
    });
    try {
      const controller = new AuthController(
        {
          loginWithPassword: async () => {
            if (error) throw error;
            return { token: "t", expiresAt: new Date().toISOString() };
          },
        } as unknown as AuthService,
        // an address as the name: nothing is asked from outside
        { WEB_URL: "http://203.0.113.9" },
        new LoginThrottle(),
      );
      const body = { email: "valaki@web.example", password: "x" };
      const request = {
        headers: { "x-forwarded-for": forwarded },
        ip: "10.0.0.1",
      } as never;
      const response = {
        cookie() {},
        clearCookie() {},
        setHeader() {},
      };
      const answer =
        client === "mobile"
          ? controller.loginMobileWithPassword(body, request, response)
          : client === "ondemand"
            ? controller.loginOndemandWithPassword(body, request, response)
            : controller.loginWithPassword(body, response, request);
      await answer.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      warn.mock.restore();
    }
    return lines;
  };

  it("says the client and the kind of the address, and neither the address nor the e-mail", async () => {
    const wrong = new UnauthorizedException("rossz");
    assert.deepEqual(await login(wrong), [
      "Failed login: client=web address=own-server",
    ]);
    assert.deepEqual(await login(wrong, "mobile"), [
      "Failed login: client=mobile address=own-server",
    ]);
  });

  it("tells for the OnDemand whether its user's address arrived", async () => {
    const wrong = new UnauthorizedException("rossz");
    assert.deepEqual(await login(wrong, "ondemand"), [
      "Failed login: client=ondemand address=own-server",
    ]);
    assert.deepEqual(await login(wrong, "ondemand", "198.51.100.7"), [
      "Failed login: client=ondemand address=public",
    ]);
  });

  it("reads the server's own address once, not at every failed login", async () => {
    let reads = 0;
    const environment = {
      get WEB_URL() {
        reads += 1;
        return "http://203.0.113.9";
      },
    };
    const warn = mock.method(Logger.prototype, "warn", () => undefined);
    const controller = new AuthController(
      {
        loginWithPassword: () =>
          Promise.reject(new UnauthorizedException("rossz")),
      } as unknown as AuthService,
      environment,
      new LoginThrottle(),
    );
    for (let i = 0; i < 4; i += 1)
      await controller
        .loginWithPassword(
          { email: "valaki@web.example", password: "x" },
          { cookie() {}, clearCookie() {} },
          { headers: {}, ip: "10.0.0.1" } as never,
        )
        .catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    warn.mock.restore();
    assert.deepEqual([reads, warn.mock.callCount()], [1, 4]);
  });

  it("says nothing of a login that succeeds or fails for another reason", async () => {
    assert.deepEqual(await login(null), []);
    assert.deepEqual(await login(new ServiceUnavailableException("x")), []);
  });
});
