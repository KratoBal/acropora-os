import "reflect-metadata";

import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  ForbiddenException,
  type INestApplication,
  Module,
  Post,
  Put,
  UnauthorizedException,
} from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";

import { configureApp } from "../app.configuration.js";
import {
  LEGAL_BODY_LIMIT,
  LEGAL_TOO_LONG,
} from "./webshop-legal-body.interceptor.js";
import {
  LEGAL_TEXT_MAX,
  SaveWebshopLegalTextDto,
  WebshopLegalController,
} from "./webshop-legal.controller.js";
import { WebshopLegalRepository } from "./webshop-legal.repository.js";

/**
 * A TEXT THE DTO ALLOWS HAS TO REACH THE STORE, AND NOBODY WITHOUT A RIGHT MAY HAVE IT READ (card eeb2e07f): the real controller, the real `configureApp` and the
 * real pipe behind a real server; only the store and the person are fakes. A second route shows that the rest of the API still has the default limit.
 */
const saved: { blockId: string; text: string | null }[] = [];
const seenByGuard: unknown[] = [];

const repository = {
  rows: async () => [],
  versionRows: async () => [
    {
      id: "elo-v1",
      label: "Élő",
      active: true,
      firstUsedAt: null,
      createdAt: new Date(),
    },
  ],
  saveText: async (input: { blockId: string; text: string | null }) => {
    saved.push({ blockId: input.blockId, text: input.text });
    return "ok" as const;
  },
  activate: async () => "ok" as const,
};

class TestGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string>;
      body?: unknown;
      user?: unknown;
    }>();
    seenByGuard.push(request.body);
    const who = request.headers["x-test-user"];
    if (!who) throw new UnauthorizedException();
    if (who !== "admin") throw new ForbiddenException();
    request.user = { id: "u-admin" };
    return true;
  }
}

@Controller("elsewhere")
class ElsewhereController {
  @Post()
  other(@Body() dto: SaveWebshopLegalTextDto) {
    return { length: dto.text.length };
  }

  @Put()
  save(@Body() dto: SaveWebshopLegalTextDto) {
    return { length: dto.text.length };
  }
}

@Module({
  controllers: [WebshopLegalController, ElsewhereController],
  providers: [
    { provide: WebshopLegalRepository, useValue: repository },
    { provide: APP_GUARD, useClass: TestGuard },
  ],
})
class ProbeModule {}

const WIDEST = "„";
const LEGAL = "/settings/webshop-legal/elo-v1/aszf";

describe("the legal texts' request body, through a real server", () => {
  let app: INestApplication;
  let port = 0;
  const send = (
    method: string,
    path: string,
    body: string,
    user: string | null = "admin",
  ) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(user && { "x-test-user": user }),
      },
      body,
    });
  const text = (length: number, of = WIDEST) =>
    JSON.stringify({ text: of.repeat(length) });
  const messageOf = async (response: Response) =>
    String(((await response.json()) as { message: unknown }).message);

  before(async () => {
    app = await NestFactory.create(ProbeModule, { logger: false });
    configureApp(app);
    await app.listen(0, "127.0.0.1");
    port = (app.getHttpServer().address() as AddressInfo).port;
  });
  beforeEach(() => {
    saved.length = 0;
    seenByGuard.length = 0;
  });
  after(async () => app.close());

  it("the longest text the DTO allows is saved whole, in the widest characters", async () => {
    const response = await send("PUT", LEGAL, text(LEGAL_TEXT_MAX));
    assert.equal(response.status, 200);
    assert.deepEqual(saved, [
      { blockId: "aszf", text: WIDEST.repeat(LEGAL_TEXT_MAX) },
    ]);
  });

  it("longer than that is refused in Hungarian, by the DTO and by the parser alike, and nothing is saved", async () => {
    const byDto = await send("PUT", LEGAL, text(LEGAL_TEXT_MAX + 1));
    assert.equal(byDto.status, 400);
    assert.equal(await messageOf(byDto), LEGAL_TOO_LONG);
    const byParser = await send("PUT", LEGAL, text(400_000));
    assert.equal(byParser.status, 413);
    assert.equal(await messageOf(byParser), LEGAL_TOO_LONG);
    assert.deepEqual(saved, []);
    assert.match(LEGAL_TOO_LONG, /200 000 karakter/);
    assert.equal(LEGAL_TEXT_MAX, 200_000);
  });

  it("the guards see an unread body: without a sign-in or a right nothing is parsed", async () => {
    assert.equal(
      (await send("PUT", LEGAL, text(LEGAL_TEXT_MAX), null)).status,
      401,
    );
    assert.equal(
      (await send("PUT", LEGAL, text(LEGAL_TEXT_MAX), "seller")).status,
      403,
    );
    // the broken JSON is never looked at either: a parser before the guards would answer 400
    assert.equal((await send("PUT", LEGAL, '{"text":', null)).status, 401);
    assert.deepEqual(seenByGuard, [undefined, undefined, undefined]);
    assert.deepEqual(saved, []);
  });

  it("a refusal does not wait for the rest of the body", async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(
        {
          port,
          host: "127.0.0.1",
          path: LEGAL,
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "content-length": "600000",
          },
        },
        (response) => {
          resolve(response.statusCode);
          request.destroy();
        },
      );
      request.on("error", reject);
      // destroyed too: a server closes only when its last connection is gone
      request.setTimeout(5000, () => {
        reject(new Error("no answer"));
        request.destroy();
      });
      request.write('{"text":"');
    });
    assert.equal(status, 401);
  });

  it("broken JSON is a 400, and the other save on the path still gets its body", async () => {
    assert.equal((await send("PUT", LEGAL, '{"text":')).status, 400);
    const active = await send(
      "PUT",
      "/settings/webshop-legal/active",
      JSON.stringify({ version: "elo-v1" }),
    );
    // read and judged: the version is known, but its texts are missing
    assert.equal(active.status, 409);
  });

  it("the rest of the API keeps the default limit", async () => {
    const short = await send("POST", "/elsewhere", text(10));
    assert.equal(short.status, 201);
    assert.deepEqual(await short.json(), { length: 10 });
    const save = await send("PUT", "/elsewhere", text(10));
    assert.equal(save.status, 200);
    assert.deepEqual(await save.json(), { length: 10 });
    assert.equal((await send("POST", "/elsewhere", text(40_000))).status, 413);
    assert.equal(LEGAL_BODY_LIMIT, "1mb");
  });

  it("the answer carries the API's own headers and none of the parser's", async () => {
    const response = await send("PUT", LEGAL, text(10));
    assert.equal(response.headers.get("x-powered-by"), null);
    assert.ok(response.headers.get("content-security-policy"));
    assert.ok(response.headers.get("access-control-allow-origin"));
  });
});
