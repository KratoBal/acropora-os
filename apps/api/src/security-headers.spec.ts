import "reflect-metadata";

import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import {
  Controller,
  Get,
  Header,
  Module,
  NotFoundException,
  type INestApplication,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";

import { QuotePublicController } from "./quotes/public/quote-public.controller.js";
import { QuotePublicService } from "./quotes/public/quote-public.service.js";
import { applySecurityHeaders } from "./security-headers.js";

/**
 * AZ API BIZTONSAGI FEJLECEI (B22, B56). MI PIROSIT: ha a valasz nem hordozza a HSTS-t, a nosniff-et, a Referrer-Policyt, a
 * `default-src 'none'` CSP-t es a frame-vedelmet; ha az `x-powered-by` visszajon; ha egy ut sajat CSP-je (a szamla-letoltes, a
 * cikkkep) elveszik a globalis alatt; ha a kepeket mas eredetrol toltok nem tudjak betolteni (CORP); ha az ajanlat-link
 * vegpontjai, a HIBAVALASZT IS ideertve, nem kuldenek `X-Robots-Tag: noindex, nofollow`-t. A valodi Express-alkalmazason fut
 * (fetch egy valodi porton), nem a fuggveny hivasait nezi.
 */
@Controller("teszt")
class JsonController {
  @Get("json")
  json() {
    return { ok: true };
  }

  /** egy ut, ami a sajat CSP-jet kuldi (mint a szamla-letoltes) */
  @Get("sajat-csp")
  @Header("Content-Security-Policy", "default-src 'none'; sandbox")
  ownPolicy() {
    return { ok: true };
  }
}

/** a valodi ajanlat-vegpontok, a szolgaltatas nelkul: minden olvasas a megszokott 404-et adja */
const quoteService = {
  view: async () => {
    throw new NotFoundException("Ez az ajánlat-link nem érvényes.");
  },
};

@Module({
  controllers: [JsonController, QuotePublicController],
  providers: [{ provide: QuotePublicService, useValue: quoteService }],
})
class TestModule {}

describe("applySecurityHeaders", () => {
  let app: INestApplication;
  let base: string;

  before(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    applySecurityHeaders(app);
    await app.listen(0, "127.0.0.1");
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  after(async () => {
    await app.close();
  });

  it("every answer carries the headers, and none carries x-powered-by", async () => {
    const answer = await fetch(`${base}/teszt/json`);
    assert.equal(answer.status, 200);
    assert.equal(
      answer.headers.get("strict-transport-security"),
      "max-age=31536000; includeSubDomains",
    );
    assert.equal(answer.headers.get("x-content-type-options"), "nosniff");
    assert.equal(
      answer.headers.get("referrer-policy"),
      "strict-origin-when-cross-origin",
    );
    // helmet joins the directives with ";" and no space: compare the directives, not the spacing
    assert.deepEqual(
      (answer.headers.get("content-security-policy") ?? "")
        .split(";")
        .map((directive) => directive.trim()),
      ["default-src 'none'", "frame-ancestors 'none'"],
    );
    assert.equal(answer.headers.get("x-frame-options"), "DENY");
    assert.equal(answer.headers.get("x-powered-by"), null);
  });

  it("the answer of an unknown route carries them too", async () => {
    const answer = await fetch(`${base}/teszt/nincs-ilyen`);
    assert.equal(answer.status, 404);
    assert.equal(answer.headers.get("x-content-type-options"), "nosniff");
    assert.equal(answer.headers.get("x-powered-by"), null);
  });

  it("images stay loadable from another origin (CORP is cross-origin, not helmet's same-origin)", async () => {
    const answer = await fetch(`${base}/teszt/json`);
    assert.equal(
      answer.headers.get("cross-origin-resource-policy"),
      "cross-origin",
    );
  });

  it("a route that sends its own CSP keeps it", async () => {
    const answer = await fetch(`${base}/teszt/sajat-csp`);
    assert.equal(
      answer.headers.get("content-security-policy"),
      "default-src 'none'; sandbox",
    );
  });

  it("the public quote endpoints say noindex, an error answer included", async () => {
    const token = "A".repeat(43);
    const view = await fetch(`${base}/public/quotes/${token}`);
    assert.equal(view.status, 404);
    assert.equal(view.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(view.headers.get("cache-control"), "private, no-store");
    assert.equal(view.headers.get("x-powered-by"), null);
  });
});

describe("the public quote controller", () => {
  it("sets X-Robots-Tag on all four handlers (read, pdf, total, accept)", () => {
    for (const name of ["view", "pdf", "total", "accept"] as const) {
      const headers = Reflect.getMetadata(
        "__headers__",
        QuotePublicController.prototype[name],
      ) as { name: string; value: string }[] | undefined;
      assert.ok(headers, `${name} has no @Header metadata`);
      assert.equal(
        headers.find((h) => h.name === "X-Robots-Tag")?.value,
        "noindex, nofollow",
        `${name} lacks X-Robots-Tag`,
      );
    }
  });
});
