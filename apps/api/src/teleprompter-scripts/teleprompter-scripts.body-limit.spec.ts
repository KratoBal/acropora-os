import "reflect-metadata";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { TELEPROMPTER_SCRIPT_LIMITS } from "@acropora/types";
import { Body, Controller, Module, Post } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";

import { configureApp } from "../app.configuration.js";
import { TeleprompterScriptDto } from "./dto/teleprompter-script.dto.js";

/**
 * THE BODY LIMIT HAS TO FIT UNDER THE JSON PARSER'S (barracuda 68695). The API runs on Nest's default body parser, whose limit is 100 kB;
 * a text the DTO allows but the parser refuses gets a bare 413 before the DTO's Hungarian message can speak. The widest character a
 * Hungarian script really holds is three bytes in UTF-8 (the „ quote, the – dash), so a full title and a full body of „ go through the
 * real parser and the real ValidationPipe here, and must come back 201.
 */
@Controller("body-limit-probe")
class BodyLimitProbeController {
  @Post()
  accept(@Body() dto: TeleprompterScriptDto) {
    return { title: dto.title.length, body: dto.body.length };
  }
}

@Module({ controllers: [BodyLimitProbeController] })
class BodyLimitProbeModule {}

const WIDEST = "„";

async function post(payload: { title: string; body: string }) {
  // the same create call main.ts makes (no body-parser options), and the same configuration
  const app = await NestFactory.create(BodyLimitProbeModule, { logger: false });
  configureApp(app);
  try {
    await app.listen(0, "127.0.0.1");
    const { port } = app.getHttpServer().address() as AddressInfo;
    return await fetch(`http://127.0.0.1:${port}/body-limit-probe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } finally {
    await app.close();
  }
}

describe("Teleprompter script body limit, through the real JSON parser", () => {
  it("main.ts still creates the app without body-parser options (the premise of this spec)", () => {
    const main = readFileSync("src/main.ts", "utf8");
    assert.match(main, /NestFactory\.create\(AppModule\);/);
  });

  it("a full title and a full body of three-byte characters are accepted", async () => {
    const response = await post({
      title: WIDEST.repeat(TELEPROMPTER_SCRIPT_LIMITS.titleMax),
      body: WIDEST.repeat(TELEPROMPTER_SCRIPT_LIMITS.bodyMax),
    });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), {
      title: TELEPROMPTER_SCRIPT_LIMITS.titleMax,
      body: TELEPROMPTER_SCRIPT_LIMITS.bodyMax,
    });
  });

  it("the probe sees the parser's limit: 40 000 such characters are refused with 413", async () => {
    const response = await post({ title: "x", body: WIDEST.repeat(40_000) });
    assert.equal(response.status, 413);
  });
});
