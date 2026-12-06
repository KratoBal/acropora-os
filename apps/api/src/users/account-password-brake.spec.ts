import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { HttpException, Module, UnauthorizedException } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { AuthenticatedUser } from "@acropora/types";

import { AuthController } from "../auth/auth.controller.js";
import { AuthService } from "../auth/auth.service.js";
import { LoginThrottle, accountKey } from "../auth/login-throttle.js";
import { hashSessionToken } from "../auth/session-token.util.js";
import { AccountSettingsController } from "./account-settings.controller.js";
import {
  AccountSettingsService,
  type PasswordRequestContext,
} from "./account-settings.service.js";
import { hashPassword } from "./password.util.js";
import { UsersRepository } from "./users.repository.js";

// THE SELF-SERVICE PASSWORD CHANGE, BEHIND THE LOGIN BRAKE AND ENDING THE
// OTHER SESSIONS (B31). `POST /account/password` and `/account/signing-code`
// both ask for the CURRENT password, which made them an unlimited guessing
// oracle for anyone holding a stolen session, and a successful change left
// every other session of the account alive.

const CURRENT = "Jelenlegi-jelszo";
const NEXT = "Uj-jelszo-12345";

type Writes = {
  password: Array<[string, string, string | undefined]>;
  signing: Array<[string, string]>;
};

function fakeRepository(hold?: Promise<void>) {
  const writes: Writes = { password: [], signing: [] };
  const state = { hashReads: 0 };
  let hash: string | null = null;
  const repository = {
    passwordHash: async () => {
      state.hashReads += 1;
      if (hold) await hold;
      hash ??= await hashPassword(CURRENT);
      return hash;
    },
    changeOwnPassword: async (id: string, pw: string, keep?: string) => {
      writes.password.push([id, pw, keep]);
    },
    changeOwnSigningCode: async (id: string, code: string) => {
      writes.signing.push([id, code]);
    },
  } as unknown as UsersRepository;
  return { repository, writes, state };
}

const context = (
  email: string,
  address = "5.5.5.5",
  tokenHash?: string,
): PasswordRequestContext => ({ email, address, tokenHash });

async function status(promise: Promise<unknown>): Promise<number | "ok"> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof HttpException ? error.getStatus() : 500;
  }
}

describe("AccountSettingsService: the current password is behind the brake", () => {
  it("a wrong current password is a 401 that counts; the sixth try is a 429 before the password is read", async () => {
    const { repository, writes, state } = fakeRepository();
    const service = new AccountSettingsService(repository, new LoginThrottle());
    const ctx = context("brake-a@example.invalid");
    for (let i = 0; i < 5; i += 1)
      assert.equal(
        await status(
          service.changePassword(
            { currentPassword: "rossz", newPassword: NEXT },
            "user-1",
            ctx,
          ),
        ),
        401,
      );
    assert.equal(
      await status(
        service.changePassword(
          { currentPassword: CURRENT, newPassword: NEXT },
          "user-1",
          ctx,
        ),
      ),
      429,
    );
    assert.equal(state.hashReads, 5, "the locked try never read the password");
    assert.equal(writes.password.length, 0, "nothing was written");
  });

  it("the signing-code change shares the same count", async () => {
    const { repository, writes } = fakeRepository();
    const service = new AccountSettingsService(repository, new LoginThrottle());
    const ctx = context("brake-b@example.invalid");
    for (let i = 0; i < 3; i += 1)
      await status(
        service.changeSigningCode(
          { currentPassword: "rossz", signingCode: "1234" },
          "user-1",
          ctx,
        ),
      );
    for (let i = 0; i < 2; i += 1)
      await status(
        service.changePassword(
          { currentPassword: "rossz", newPassword: NEXT },
          "user-1",
          ctx,
        ),
      );
    assert.equal(
      await status(
        service.changeSigningCode(
          { currentPassword: CURRENT, signingCode: "1234" },
          "user-1",
          ctx,
        ),
      ),
      429,
    );
    assert.equal(writes.signing.length, 0);
  });

  it("a right current password clears the account's count", async () => {
    const { repository } = fakeRepository();
    const service = new AccountSettingsService(repository, new LoginThrottle());
    const ctx = context("brake-c@example.invalid");
    for (let i = 0; i < 4; i += 1)
      await status(
        service.changePassword(
          { currentPassword: "rossz", newPassword: NEXT },
          "user-1",
          ctx,
        ),
      );
    assert.equal(
      await status(
        service.changePassword(
          { currentPassword: CURRENT, newPassword: NEXT },
          "user-1",
          ctx,
        ),
      ),
      "ok",
    );
    for (let i = 0; i < 4; i += 1)
      assert.equal(
        await status(
          service.changePassword(
            { currentPassword: "rossz", newPassword: NEXT },
            "user-1",
            ctx,
          ),
        ),
        401,
      );
  });

  it("20 wrong current passwords at once: at most 5 reach the password check, the rest are 429", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { repository, state } = fakeRepository(gate);
    const throttle = new LoginThrottle();
    const service = new AccountSettingsService(repository, throttle);
    const wave = Array.from({ length: 20 }, () =>
      status(
        service.changePassword(
          { currentPassword: "rossz", newPassword: NEXT },
          "user-1",
          context("brake-d@example.invalid"),
        ),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.hashReads, 5);
    open();
    const results = await Promise.all(wave);
    assert.equal(results.filter((r) => r === 429).length, 15);
    assert.equal(results.filter((r) => r === 401).length, 5);
    assert.equal(throttle.pending, 0);
  });

  it("a guess here and a guess at the login count against the SAME account (one shared brake)", async () => {
    const { repository } = fakeRepository();
    const service = new AccountSettingsService(repository);
    const email = `brake-e-${Date.now()}@example.invalid`;
    for (let i = 0; i < 5; i += 1)
      await status(
        service.changePassword(
          { currentPassword: "rossz", newPassword: NEXT },
          "user-1",
          context(email),
        ),
      );
    let reached = 0;
    const authService = {
      loginWithPassword: async () => {
        reached += 1;
        throw new UnauthorizedException("rossz");
      },
    } as unknown as AuthService;
    const controller = new AuthController(authService);
    const result = await status(
      controller.loginWithPassword(
        { email, password: "x" },
        { cookie() {}, clearCookie() {} },
        { headers: { "x-forwarded-for": "9.9.9.9" } } as never,
      ),
    );
    assert.equal(result, 429);
    assert.equal(reached, 0, "the login did not even check the password");
  });

  it("the account key is the e-mail the logins use", async () => {
    const throttle = new LoginThrottle();
    const { repository } = fakeRepository();
    const service = new AccountSettingsService(repository, throttle);
    for (let i = 0; i < 5; i += 1)
      await status(
        service.changePassword(
          { currentPassword: "rossz", newPassword: NEXT },
          "user-1",
          context("  Brake-F@Example.INVALID "),
        ),
      );
    assert.equal(
      throttle.check("1.2.3.4", accountKey("brake-f@example.invalid")).allowed,
      false,
    );
  });
});

describe("AccountSettingsService: the session that asked stays", () => {
  it("hands the hash of the request's token to the repository, only for the password change", async () => {
    const { repository, writes } = fakeRepository();
    const service = new AccountSettingsService(repository, new LoginThrottle());
    const tokenHash = hashSessionToken("the-requesters-token");
    await service.changePassword(
      { currentPassword: CURRENT, newPassword: NEXT },
      "user-1",
      context("keep-a@example.invalid", "5.5.5.5", tokenHash),
    );
    assert.deepEqual(writes.password, [["user-1", NEXT, tokenHash]]);
    await service.changeSigningCode(
      { currentPassword: CURRENT, signingCode: "1234" },
      "user-1",
      context("keep-a@example.invalid", "5.5.5.5", tokenHash),
    );
    assert.deepEqual(writes.signing, [["user-1", "1234"]]);
  });
});

describe("AccountSettingsController: what it hands the service, and Retry-After", () => {
  const user = {
    id: "user-1",
    email: "ctl@example.invalid",
  } as AuthenticatedUser;

  it("builds the context from the user, the caller's address and the token's hash", async () => {
    const seen: PasswordRequestContext[] = [];
    const service = {
      changePassword: async (
        _input: unknown,
        _id: string,
        ctx: PasswordRequestContext,
      ) => {
        seen.push(ctx);
        return { updated: true };
      },
    } as unknown as AccountSettingsService;
    const controller = new AccountSettingsController(service);
    await controller.changePassword(
      { currentPassword: CURRENT, newPassword: NEXT },
      user,
      {
        headers: { "x-forwarded-for": "7.7.7.7, 10.0.0.1" },
        authToken: "tok-123",
      } as never,
    );
    assert.deepEqual(seen, [
      {
        email: "ctl@example.invalid",
        address: "7.7.7.7",
        tokenHash: hashSessionToken("tok-123"),
      },
    ]);
  });

  it("answers a locked account with 429 and a Retry-After header", async () => {
    const { repository } = fakeRepository();
    const service = new AccountSettingsService(repository, new LoginThrottle());
    const controller = new AccountSettingsController(service);
    const headers: Record<string, string> = {};
    const response = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    };
    const call = () =>
      controller.changePassword(
        { currentPassword: "rossz", newPassword: NEXT },
        user,
        { headers: {}, authToken: "t" } as never,
        response,
      );
    for (let i = 0; i < 5; i += 1) await status(call());
    assert.equal(await status(call()), 429);
    assert.equal(headers["Retry-After"], "900");
  });
});

describe("Nest's container builds the account settings controller", () => {
  it("resolves the service with the brake defaulted, no provider needed", async () => {
    @Module({
      controllers: [AccountSettingsController],
      providers: [
        AccountSettingsService,
        { provide: UsersRepository, useValue: {} },
      ],
    })
    class BootModule {}
    const context = await NestFactory.createApplicationContext(BootModule, {
      logger: false,
    });
    try {
      assert.ok(context.get(AccountSettingsController));
    } finally {
      await context.close();
    }
  });
});

describe("users.repository changeOwnPassword", () => {
  const apiRoot = existsSync(join(process.cwd(), "src/users"))
    ? process.cwd()
    : join(process.cwd(), "apps/api");
  const source = readFileSync(
    join(apiRoot, "src/users/users.repository.ts"),
    "utf8",
  )
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const section = (from: string, to: string) => {
    const start = source.indexOf(from);
    return source.slice(start, source.indexOf(to, start));
  };

  it("ends the other sessions in the transaction, only for the password, and keeps the requester's", () => {
    const password = section(
      "async changeOwnPassword(",
      "async changeOwnSigningCode(",
    );
    assert.match(password, /\{ keepTokenHash \}/);
    const signing = section(
      "async changeOwnSigningCode(",
      "private async changeOwnCredential(",
    );
    assert.doesNotMatch(signing, /keepTokenHash|revoke/);
    // the signing code change ends no session: its call has no fifth argument
    assert.match(signing, /\["signatureCode"\],?\s*\)/);
    const credential = section(
      "private async changeOwnCredential(",
      "create(input: CreateUserDto",
    );
    assert.match(credential, /revokeUserSessions\(\s*tx,/);
    assert.match(credential, /revokeOtherSessions\.keepTokenHash/);
  });

  it("puts the counts and whether the requester's session was kept into the audit row", () => {
    const credential = section(
      "private async changeOwnCredential(",
      "create(input: CreateUserDto",
    );
    assert.match(credential, /revokedSessions: revoked\.user/);
    assert.match(credential, /revokedAssistantSessions: revoked\.assistant/);
    assert.match(credential, /keptCurrentSession/);
  });
});
