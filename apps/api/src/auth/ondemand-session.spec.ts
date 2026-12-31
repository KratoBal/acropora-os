import "reflect-metadata";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  Controller,
  Get,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  Post,
  RequestMethod,
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import type { AuthenticatedUser } from "@acropora/types";

import { MediaProjectController } from "../mediatar/media-project.controller.js";
import { MediaProjectService } from "../mediatar/media-project.service.js";
import { AssistantAuditMiddleware } from "./assistant-audit.middleware.js";
import { AssistantAuditRepository } from "./assistant-audit.repository.js";
import { AuthController } from "./auth.controller.js";
import { AuthService, MOBILE_SESSION_TTL_MS } from "./auth.service.js";
import { AuthUserResolver } from "./auth-user-resolver.js";
import { Public } from "./decorators/public.decorator.js";
import { AssistantReadonlyGuard } from "./guards/assistant-readonly.guard.js";
import { AuthGuard } from "./guards/auth.guard.js";
import { OndemandSessionGuard } from "./guards/ondemand-session.guard.js";
import { PermissionGuard } from "./guards/permission.guard.js";
import { ONDEMAND_ROUTES } from "./ondemand-session.policy.js";
import {
  SessionRepository,
  SLIDING_EXTEND_DEBOUNCE_MS,
  type SessionKind,
} from "./session.repository.js";
import { hashSessionToken } from "./session-token.util.js";

/**
 * THE SESSION OF ACROPORA ONDEMAND OVER HTTP (card 3ed19766). Only the database and the project service are fake: the login, the middleware,
 * the four guards and the routing are the real ones. That `AppModule` really uses the guard is `ondemand-session.integration.spec.ts`.
 */
const owner: AuthenticatedUser = {
  id: "owner",
  role: "OWNER",
  email: "owner@example.invalid",
  displayName: "Test",
  customerId: null,
  supplierId: null,
};
/** Without `mediatar.view`. */
const outsider: AuthenticatedUser = {
  ...owner,
  id: "outsider",
  role: "WAREHOUSE",
  email: "outsider@example.invalid",
};
const people = [owner, outsider];

type Row = {
  id: string;
  userId: string;
  tokenHash: string;
  kind: SessionKind;
  expiresAt: Date;
};
let rows: Row[] = [];
const sessions = new SessionRepository();
Object.defineProperty(sessions, "database", {
  value: {
    session: {
      create: async ({ data }: { data: Omit<Row, "id"> }) => {
        const row = { ...data, id: `session-${rows.length + 1}` };
        rows.push(row);
        return row;
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        rows.find((row) => row.tokenHash === where.tokenHash) ?? null,
      update: async (change: { where: { id: string }; data: Partial<Row> }) =>
        Object.assign(
          rows.find((row) => row.id === change.where.id)!,
          change.data,
        ),
      delete: async ({ where }: { where: { id: string } }) => {
        rows = rows.filter((row) => row.id !== where.id);
      },
      deleteMany: async ({ where }: { where: { tokenHash: string } }) => {
        rows = rows.filter((row) => row.tokenHash !== where.tokenHash);
      },
    },
  },
});

let reached: string[] = [];
const says = (name: string) => () => {
  reached.push(name);
  return { name, created: true };
};

@Controller("other")
class OtherController {
  /** No right is asked here: only the session's own rule stands in the way. */
  @Get() read() {
    return says("other.read")();
  }
  @Post("public") @Public() publicWrite() {
    return says("other.public")();
  }
}

@Module({
  controllers: [AuthController, MediaProjectController, OtherController],
  providers: [
    AuthService,
    AssistantAuditMiddleware,
    { provide: SessionRepository, useValue: sessions },
    { provide: AssistantAuditRepository, useValue: {} },
    {
      provide: AuthUserResolver,
      useValue: {
        resolveById: async (id: string) =>
          people.find((person) => person.id === id),
        resolveByEmailAndPassword: async (email: string) =>
          people.find((person) => person.email === email),
      },
    },
    {
      provide: MediaProjectService,
      useValue: Object.fromEntries(
        [
          "list",
          "create",
          "get",
          "update",
          "nasFolder",
          "makeNasFolder",
          "assets",
          "projectOfAsset",
        ].map((name) => [name, says(name)]),
      ),
    },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: AssistantReadonlyGuard },
    { provide: APP_GUARD, useClass: OndemandSessionGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
})
class TestModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(AssistantAuditMiddleware).forRoutes("{*path}");
  }
}

let app: Awaited<ReturnType<typeof NestFactory.create>>;
let base: string;
type Bearer = { token: string; expiresAt: string; user: { id: string } };
async function signIn(
  client: "ondemand" | "mobile",
  person = owner,
): Promise<Bearer> {
  const response = await fetch(`${base}/auth/${client}/login/password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: person.email, password: "x" }),
  });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("set-cookie"), null);
  return (await response.json()) as Bearer;
}
const ask = (
  token: string,
  method: string,
  path: string,
  headers: Record<string, string> = { authorization: `Bearer ${token}` },
) => fetch(`${base}/${path}`, { method, headers });

describe("the OnDemand session", () => {
  before(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  });
  after(async () => {
    await app?.close();
  });
  beforeEach(() => {
    rows = [];
    reached = [];
  });

  it("is given by its own login, for thirty days; the phone's login still gives a full one", async () => {
    const ondemand = await signIn("ondemand");
    const phone = await signIn("mobile");
    assert.deepEqual(
      rows.map((row) => row.kind),
      ["ONDEMAND", "USER"],
    );
    assert.equal(ondemand.user.id, owner.id);
    for (const { expiresAt } of [ondemand, phone])
      assert.ok(
        Math.abs(Date.parse(expiresAt) - Date.now() - MOBILE_SESSION_TTL_MS) <
          5_000,
      );
    assert.equal((await ask(phone.token, "GET", "other")).status, 200);
  });

  it("opens the project list, one project, making and changing one, and who is signed in", async () => {
    const { token } = await signIn("ondemand");
    for (const [method, path, name] of [
      ["GET", "mediatar/projects?archived=false", "list"],
      ["GET", "mediatar/projects/abc", "get"],
      ["POST", "mediatar/projects", "create"],
      ["PATCH", "mediatar/projects/abc", "update"],
    ] as const) {
      const { status } = await ask(token, method, path);
      assert.ok(status === 200 || status === 201, `${method} ${path}`);
      assert.equal(reached.pop(), name);
    }
    const me = await ask(token, "GET", "auth/me");
    assert.equal(((await me.json()) as { id: string }).id, owner.id);
  });

  it("opens nothing else: 403, and nothing behind it runs", async () => {
    const { token } = await signIn("ondemand");
    for (const [method, path] of [
      ["GET", "other"],
      ["HEAD", "mediatar/projects"],
      ["GET", "mediatar/projects/abc/nas-folder"],
      ["POST", "mediatar/projects/abc/nas-folder"],
      ["GET", "mediatar/projects/abc/assets?folder=08_render"],
      ["GET", "mediatar/assets/0c7f1d3e-6a52-4c0e-9d55-0f6f5b0f3a11/project"],
      ["PUT", "auth/me/theme"],
      ["POST", "auth/assistant-sessions"],
      // the public ones too, as with the assistant's
      ["POST", "other/public"],
      ["POST", "auth/mobile/login/password"],
      ["POST", "auth/ondemand/login/password"],
    ] as const)
      assert.equal(
        (await ask(token, method, path)).status,
        403,
        `${method} ${path}`,
      );
    // the same token as a cookie is the same session
    const cookie = { cookie: `acropora_session=${token}` };
    assert.equal((await ask(token, "GET", "other", cookie)).status, 403);
    assert.deepEqual(reached, []);
    // and to somebody without any session the public route is open
    assert.equal((await ask("", "POST", "other/public", {})).status, 201);
  });

  it("does not give more than the person has: without mediatar.view the projects are 403", async () => {
    const { token } = await signIn("ondemand", outsider);
    assert.equal((await ask(token, "GET", "auth/me")).status, 200);
    assert.equal((await ask(token, "GET", "mediatar/projects")).status, 403);
    assert.deepEqual(reached, []);
  });

  it("slides by thirty days while it is used, ends when it runs out, and ends at the sign-out", async () => {
    const { token } = await signIn("ondemand");
    const row = rows[0]!;
    row.expiresAt = new Date(
      Date.now() + MOBILE_SESSION_TTL_MS - SLIDING_EXTEND_DEBOUNCE_MS - 1_000,
    );
    assert.equal((await ask(token, "GET", "mediatar/projects")).status, 200);
    assert.ok(
      row.expiresAt.getTime() > Date.now() + MOBILE_SESSION_TTL_MS - 5_000,
    );
    assert.equal((await ask(token, "POST", "auth/logout")).status, 201);
    assert.equal(rows.length, 0);
    assert.equal((await ask(token, "GET", "auth/me")).status, 401);

    const next = await signIn("ondemand");
    rows[0]!.expiresAt = new Date(Date.now() - 1);
    assert.equal((await ask(next.token, "GET", "auth/me")).status, 401);
    assert.equal(rows.length, 0);
  });

  it("goes by the stored kind, not by the token's prefix", async () => {
    await sessions.create(owner.id, "ondemand_but-a-full-one", 60_000);
    await sessions.create(owner.id, "mobile_but-narrow", 60_000, "ONDEMAND");
    assert.equal(
      (await ask("ondemand_but-a-full-one", "GET", "other")).status,
      200,
    );
    assert.equal((await ask("mobile_but-narrow", "GET", "other")).status, 403);
    assert.ok(
      rows.every((row) => !row.tokenHash.includes("_")) &&
        rows[0]!.tokenHash === hashSessionToken("ondemand_but-a-full-one"),
    );
  });
});

/** A renamed OS route would shut OnDemand out without a word: every route on the list has to be one that exists. */
it("every allowed route is one handler of the two controllers", () => {
  const declared = [AuthController, MediaProjectController].flatMap(
    (controller) => {
      const prefix = Reflect.getMetadata(PATH_METADATA, controller) as string;
      return Object.getOwnPropertyNames(controller.prototype).flatMap(
        (name) => {
          const handler = Object.getOwnPropertyDescriptor(
            controller.prototype,
            name,
          )!.value as object;
          const path = Reflect.getMetadata(PATH_METADATA, handler) as
            string | undefined;
          return path === undefined
            ? []
            : [
                `${RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number]} ${prefix}/${path}`,
              ];
        },
      );
    },
  );
  for (const route of ONDEMAND_ROUTES)
    assert.equal(declared.filter((one) => one === route).length, 1, route);
});
