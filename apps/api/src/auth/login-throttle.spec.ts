import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  HttpException,
  Module,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { AuthenticatedUser, Session } from "@acropora/types";

import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import type { CookieOptions, CookieResponse } from "./cookie.util.js";
import {
  accountKey,
  DEFAULT_LOGIN_THROTTLE,
  LoginThrottle,
} from "./login-throttle.js";

const MIN = 60_000;
const WINDOW = DEFAULT_LOGIN_THROTTLE.windowMs;

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function throttleWith(
  c: ReturnType<typeof clock>,
  options: Partial<typeof DEFAULT_LOGIN_THROTTLE> = {},
) {
  return new LoginThrottle({ ...DEFAULT_LOGIN_THROTTLE, ...options }, c.now);
}

function failTimes(
  t: LoginThrottle,
  address: string,
  account: string,
  times: number,
) {
  for (let i = 0; i < times; i += 1) t.recordFailure(address, account);
}

describe("LoginThrottle: the account", () => {
  const a = accountKey("kolléga@acropora.hu");

  it("lets four failures through and locks on the fifth, for one window", () => {
    const c = clock();
    const t = throttleWith(c);
    failTimes(t, "1.1.1.1", a, 4);
    assert.equal(t.check("1.1.1.1", a).allowed, true);
    assert.deepEqual(t.recordFailure("1.1.1.1", a), {
      account: true,
      address: false,
    });
    const decision = t.check("1.1.1.1", a);
    assert.equal(decision.allowed, false);
    assert.equal(decision.retryAfterSeconds, WINDOW / 1000);
  });

  it("locks the ACCOUNT whichever address the failures came from", () => {
    const c = clock();
    const t = throttleWith(c);
    for (let i = 0; i < 5; i += 1) t.recordFailure(`10.0.0.${i}`, a);
    assert.equal(t.check("10.9.9.9", a).allowed, false);
    assert.equal(
      t.check("10.9.9.9", accountKey("masik@acropora.hu")).allowed,
      true,
    );
  });

  it("opens again when the window has passed", () => {
    const c = clock();
    const t = throttleWith(c);
    failTimes(t, "1.1.1.1", a, 5);
    c.advance(WINDOW - 1);
    assert.equal(t.check("1.1.1.1", a).allowed, false);
    c.advance(1);
    assert.equal(t.check("1.1.1.1", a).allowed, true);
  });

  it("does not count the failures of an old window", () => {
    const c = clock();
    const t = throttleWith(c);
    failTimes(t, "1.1.1.1", a, 4);
    c.advance(WINDOW + 1);
    failTimes(t, "1.1.1.1", a, 4);
    assert.equal(t.check("1.1.1.1", a).allowed, true);
  });

  it("does not extend a lock by being asked about during it", () => {
    const c = clock();
    const t = throttleWith(c);
    failTimes(t, "1.1.1.1", a, 5);
    for (let i = 0; i < 20; i += 1) {
      c.advance(30_000);
      t.check("1.1.1.1", a);
    }
    // 20 x 30 s = 10 minutes into the 15-minute lock
    assert.equal(t.check("1.1.1.1", a).retryAfterSeconds, 5 * 60);
  });

  it("doubles every lock in a row and stops at the maximum", () => {
    const c = clock();
    const t = throttleWith(c);
    const seen: number[] = [];
    for (let lock = 0; lock < 8; lock += 1) {
      failTimes(t, "1.1.1.1", a, 5);
      const wait = t.check("1.1.1.1", a).retryAfterSeconds * 1000;
      seen.push(wait / MIN);
      // the lock ends, but the next failures come straight away: a streak
      c.advance(wait);
    }
    assert.deepEqual(seen, [15, 30, 60, 120, 240, 240, 240, 240]);
  });

  it("forgets the streak after a full quiet window once a lock has ended", () => {
    const c = clock();
    const t = throttleWith(c);
    failTimes(t, "1.1.1.1", a, 5);
    c.advance(WINDOW);
    failTimes(t, "1.1.1.1", a, 5);
    assert.equal(t.check("1.1.1.1", a).retryAfterSeconds, 30 * 60);
    c.advance(30 * MIN + WINDOW);
    failTimes(t, "1.1.1.1", a, 5);
    assert.equal(t.check("1.1.1.1", a).retryAfterSeconds, 15 * 60);
  });

  it("clears the account on a correct login, but not the address", () => {
    const c = clock();
    const t = throttleWith(c);
    failTimes(t, "1.1.1.1", a, 4);
    t.recordSuccess(a);
    failTimes(t, "1.1.1.1", a, 4);
    assert.equal(t.check("1.1.1.1", a).allowed, true);
    // the address kept its eight failures: 22 more lock it, whatever the account
    failTimes(t, "1.1.1.1", accountKey("x@y.hu"), 21);
    assert.equal(t.check("1.1.1.1", accountKey("z@y.hu")).allowed, true);
    t.recordFailure("1.1.1.1", accountKey("w@y.hu"));
    assert.equal(t.check("1.1.1.1", accountKey("v@y.hu")).allowed, false);
  });

  it("keys the account on the typed e-mail, trimmed and lower-cased", () => {
    assert.equal(
      accountKey("  Kolléga@Acropora.HU "),
      accountKey("kolléga@acropora.hu"),
    );
    assert.notEqual(accountKey("a@x.hu"), accountKey("b@x.hu"));
  });
});

describe("LoginThrottle: the reservation (attempts at once)", () => {
  const a = accountKey("kolléga@acropora.hu");

  it("admits only as many attempts at once as the account limit, however many ask", () => {
    const t = throttleWith(clock());
    let admitted = 0;
    for (let i = 0; i < 20; i += 1)
      if (t.acquire(`10.0.0.${i}`, a).allowed) admitted += 1;
    assert.equal(admitted, 5);
  });

  it("counts a failure that is already recorded together with those in flight", () => {
    const t = throttleWith(clock());
    failTimes(t, "1.1.1.1", a, 3);
    let admitted = 0;
    for (let i = 0; i < 10; i += 1)
      if (t.acquire("2.2.2.2", a).allowed) admitted += 1;
    assert.equal(admitted, 2);
  });

  it("admits only as many at once as the address limit, across accounts", () => {
    const t = throttleWith(clock());
    let admitted = 0;
    for (let i = 0; i < 60; i += 1)
      if (t.acquire("2.2.2.2", accountKey(`k${i}@acropora.hu`)).allowed)
        admitted += 1;
    assert.equal(admitted, 30);
  });

  it("gives the place back on release, so a correct login does not use one up", () => {
    const t = throttleWith(clock());
    for (let round = 0; round < 50; round += 1) {
      assert.equal(t.acquire("1.1.1.1", a).allowed, true);
      t.release("1.1.1.1", a);
    }
    assert.equal(t.pending, 0);
  });

  it("refuses for a full reservation with a short hint, not a lock", () => {
    const t = throttleWith(clock());
    for (let i = 0; i < 5; i += 1) t.acquire("1.1.1.1", a);
    const refused = t.acquire("1.1.1.1", a);
    assert.equal(refused.allowed, false);
    assert.ok(refused.retryAfterSeconds <= 10);
    // nothing was counted: once the five are released without a failure it is open
    for (let i = 0; i < 5; i += 1) t.release("1.1.1.1", a);
    assert.equal(t.acquire("1.1.1.1", a).allowed, true);
  });

  it("locks when the admitted attempts end as failures, and then refuses with the full wait", () => {
    const t = throttleWith(clock());
    for (let i = 0; i < 5; i += 1) t.acquire("1.1.1.1", a);
    for (let i = 0; i < 5; i += 1) {
      t.recordFailure("1.1.1.1", a);
      t.release("1.1.1.1", a);
    }
    const decision = t.acquire("1.1.1.1", a);
    assert.equal(decision.allowed, false);
    assert.equal(decision.retryAfterSeconds, WINDOW / 1000);
  });
});

describe("LoginThrottle: the address", () => {
  it("locks one address after thirty failures across many accounts, and only that one", () => {
    const c = clock();
    const t = throttleWith(c);
    for (let i = 0; i < 30; i += 1)
      t.recordFailure("2.2.2.2", accountKey(`szemely${i}@acropora.hu`));
    assert.equal(
      t.check("2.2.2.2", accountKey("uj@acropora.hu")).allowed,
      false,
    );
    assert.equal(
      t.check("3.3.3.3", accountKey("uj@acropora.hu")).allowed,
      true,
    );
  });

  it("does not lock an address at twenty-nine", () => {
    const c = clock();
    const t = throttleWith(c);
    for (let i = 0; i < 29; i += 1)
      t.recordFailure("2.2.2.2", accountKey(`szemely${i}@acropora.hu`));
    assert.equal(
      t.check("2.2.2.2", accountKey("uj@acropora.hu")).allowed,
      true,
    );
  });
});

describe("LoginThrottle: the memory is bounded", () => {
  it("never remembers more than maxKeys accounts or addresses", () => {
    const c = clock();
    const t = throttleWith(c, { maxKeys: 10 });
    for (let i = 0; i < 100; i += 1)
      t.recordFailure(`9.9.9.${i}`, accountKey(`hamis${i}@acropora.hu`));
    assert.ok(t.size.accounts <= 10);
    assert.ok(t.size.addresses <= 10);
  });

  it("drops expired entries before it drops a recent one", () => {
    const c = clock();
    const t = throttleWith(c, { maxKeys: 3 });
    const old = accountKey("regi@acropora.hu");
    t.recordFailure("1.1.1.1", old);
    c.advance(WINDOW + 1);
    const recent = [accountKey("a@acropora.hu"), accountKey("b@acropora.hu")];
    for (const r of recent) failTimes(t, "1.1.1.1", r, 4);
    // a fourth key: the expired one has to be the one that goes
    failTimes(t, "1.1.1.1", accountKey("c@acropora.hu"), 4);
    for (const r of recent)
      assert.equal(t.recordFailure("1.1.1.1", r).account, true);
  });
});

const user: AuthenticatedUser = {
  id: "user-1",
  email: "owner@acropora.hu",
  displayName: "Teszt Owner",
  role: "OWNER",
  customerId: null,
  supplierId: null,
};

function session(token: string): Session {
  return {
    id: "session-1",
    user,
    token,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

function webResponse() {
  const headers: Record<string, string> = {};
  const response: CookieResponse & {
    setHeader(name: string, value: string): void;
  } = {
    cookie(_name: string, _value: string, _options: CookieOptions) {},
    clearCookie() {},
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
  };
  return { response, headers };
}

const request = (address: string) =>
  ({ headers: { "x-forwarded-for": address }, ip: "127.0.0.1" }) as never;

/** An AuthService whose password check answers from a list, and counts its calls. */
function service(answers: Array<"ok" | "wrong" | "down">) {
  const state = { calls: 0 };
  const authService = {
    loginWithPassword: async () => {
      const answer = answers[state.calls] ?? "wrong";
      state.calls += 1;
      if (answer === "wrong") throw new UnauthorizedException("rossz");
      if (answer === "down") throw new ServiceUnavailableException("lent");
      return session("tok");
    },
  } as unknown as AuthService;
  return { authService, state };
}

describe("AuthController: the brake on both password logins", () => {
  const attempt = (
    controller: AuthController,
    email = "kolléga@acropora.hu",
    address = "5.5.5.5",
  ) =>
    controller.loginWithPassword(
      { email, password: "x" },
      webResponse().response,
      request(address),
    );

  it("answers 429 with Retry-After on the sixth wrong try and does not even check the password", async () => {
    const { authService, state } = service([]);
    const controller = new AuthController(
      authService,
      process.env,
      new LoginThrottle(),
    );
    for (let i = 0; i < 5; i += 1)
      await assert.rejects(attempt(controller), UnauthorizedException);
    const { response, headers } = webResponse();
    await assert.rejects(
      controller.loginWithPassword(
        { email: "kolléga@acropora.hu", password: "jo-jelszo" },
        response,
        request("5.5.5.5"),
      ),
      (error: unknown) => {
        assert.ok(error instanceof HttpException);
        assert.equal(error.getStatus(), 429);
        const body = error.getResponse() as {
          message: string;
          retryAfterSeconds: number;
        };
        assert.match(body.message, /Próbáld újra 15 perc múlva/);
        assert.equal(body.retryAfterSeconds, 900);
        return true;
      },
    );
    assert.equal(headers["Retry-After"], "900");
    assert.equal(
      state.calls,
      5,
      "the locked try never reached the password check",
    );
  });

  it("treats an unknown e-mail exactly like a real one", async () => {
    const { authService } = service([]);
    const controller = new AuthController(
      authService,
      process.env,
      new LoginThrottle(),
    );
    const nobody = "nincs-ilyen@example.invalid";
    for (let i = 0; i < 5; i += 1)
      await assert.rejects(attempt(controller, nobody), UnauthorizedException);
    await assert.rejects(
      attempt(controller, nobody),
      (error: unknown) =>
        error instanceof HttpException && error.getStatus() === 429,
    );
  });

  it("lets a correct login clear the count: four wrong, one right, four wrong is still open", async () => {
    const { authService } = service([
      "wrong",
      "wrong",
      "wrong",
      "wrong",
      "ok",
      "wrong",
      "wrong",
      "wrong",
      "wrong",
    ]);
    const controller = new AuthController(
      authService,
      process.env,
      new LoginThrottle(),
    );
    for (let i = 0; i < 4; i += 1)
      await assert.rejects(attempt(controller), UnauthorizedException);
    await attempt(controller);
    for (let i = 0; i < 4; i += 1)
      await assert.rejects(attempt(controller), UnauthorizedException);
    await assert.rejects(attempt(controller), UnauthorizedException);
  });

  it("does not count a failure that is not the caller's guess (database down)", async () => {
    const { authService } = service([
      "down",
      "down",
      "down",
      "down",
      "down",
      "down",
      "down",
    ]);
    const controller = new AuthController(
      authService,
      process.env,
      new LoginThrottle(),
    );
    for (let i = 0; i < 7; i += 1)
      await assert.rejects(attempt(controller), ServiceUnavailableException);
  });

  it("shares one count between the web and the mobile login of the same e-mail", async () => {
    const { authService } = service([]);
    const controller = new AuthController(
      authService,
      process.env,
      new LoginThrottle(),
    );
    for (let i = 0; i < 3; i += 1)
      await assert.rejects(attempt(controller), UnauthorizedException);
    for (let i = 0; i < 2; i += 1)
      await assert.rejects(
        controller.loginMobileWithPassword(
          { email: "kolléga@acropora.hu", password: "x" },
          request("6.6.6.6"),
        ),
        UnauthorizedException,
      );
    const { response, headers } = webResponse();
    await assert.rejects(
      controller.loginMobileWithPassword(
        { email: "kolléga@acropora.hu", password: "x" },
        request("7.7.7.7"),
        response,
      ),
      (error: unknown) =>
        error instanceof HttpException && error.getStatus() === 429,
    );
    assert.equal(headers["Retry-After"], "900");
  });

  it("admits at most five of twenty wrong passwords sent AT ONCE; the rest get 429 before the password check", async () => {
    // a password check that stays open until the test lets it go
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const state = { calls: 0 };
    const authService = {
      loginWithPassword: async () => {
        state.calls += 1;
        await gate;
        throw new UnauthorizedException("rossz");
      },
    } as unknown as AuthService;
    const throttle = new LoginThrottle();
    const controller = new AuthController(authService, process.env, throttle);

    const wave = Array.from({ length: 20 }, () =>
      attempt(controller).then(
        () => "ok",
        (error: unknown) =>
          error instanceof HttpException ? error.getStatus() : "other",
      ),
    );
    // the refused ones answer at once; the five admitted ones wait on the gate
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.calls, 5, "only five reached the password check");
    open();
    const results = await Promise.all(wave);
    assert.equal(results.filter((r) => r === 429).length, 15);
    assert.equal(results.filter((r) => r === 401).length, 5);
    assert.equal(throttle.pending, 0, "every reservation was handed back");

    // and the five failures counted: the account is now locked for the full wait
    await assert.rejects(
      attempt(controller),
      (error: unknown) =>
        error instanceof HttpException && error.getStatus() === 429,
    );
    assert.equal(state.calls, 5);
  });

  it("hands the reservation back when the password check throws something else", async () => {
    const { authService } = service(["down"]);
    const throttle = new LoginThrottle();
    const controller = new AuthController(authService, process.env, throttle);
    await assert.rejects(attempt(controller), ServiceUnavailableException);
    assert.equal(throttle.pending, 0);
  });

  it("does not lock a second colleague who types from the same address", async () => {
    const { authService } = service([]);
    const controller = new AuthController(
      authService,
      process.env,
      new LoginThrottle(),
    );
    for (let i = 0; i < 5; i += 1)
      await assert.rejects(attempt(controller), UnauthorizedException);
    // the first colleague is locked; another e-mail from the same address is not
    await assert.rejects(
      attempt(controller, "masik@acropora.hu"),
      UnauthorizedException,
    );
  });
});

/**
 * THE CONTAINER, NOT ONLY THE CLASS. Every test above builds the controller by
 * hand with `new`, which skips what Nest does at start-up: resolve each
 * constructor parameter by its type. A parameter that is a class with no
 * provider and no `@Optional()` makes the whole API refuse to boot ("Nest
 * can't resolve dependencies of the AuthController"), which the CI saw as
 * every integration suite that starts the app going red (#3257, 2c08444fd).
 * This builds the real controller through the container with only the
 * service it needs.
 */
describe("AuthController in Nest's container", () => {
  it("is resolved with the login brake defaulted, no provider needed", async () => {
    @Module({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: {} }],
    })
    class BootModule {}
    const context = await NestFactory.createApplicationContext(BootModule, {
      logger: false,
    });
    try {
      assert.ok(context.get(AuthController));
    } finally {
      await context.close();
    }
  });
});
