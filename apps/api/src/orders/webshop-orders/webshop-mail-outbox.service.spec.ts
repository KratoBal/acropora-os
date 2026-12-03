import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";

import {
  HttpMedusaAdminClient,
  MedusaAdminHttpError,
  type MedusaAdminClient,
} from "../../integrations/medusa/medusa-admin.client.js";
import {
  WebshopMailOutboxService,
  type WebshopMailAudit,
} from "./webshop-mail-outbox.service.js";
import type { WebshopOrdersService } from "./webshop-orders.service.js";

const STUCK = {
  id: "wmout_1",
  template: "order-shipped",
  display_id: 38,
  resource_id: "order_38",
  to: "vevo@example.hu",
  attempts: 1,
  failure_kind: "permanent" as const,
  last_error:
    "A(z) WEBSHOP_ORDER_SHIPPED sablonban ismeretlen változó áll: {{x}}.",
  created_at: "2026-10-05T20:00:00.000Z",
  next_attempt_at: null,
  alerted_at: "2026-10-05T20:00:01.000Z",
};

const auditFake = (fail = false) => {
  const rows: Parameters<WebshopMailAudit["auditLog"]["create"]>[0][] = [];
  const audit: WebshopMailAudit = {
    auditLog: {
      create: async (args) => {
        if (fail) throw new Error("db down");
        rows.push(args);
        return {};
      },
    },
  };
  return { rows, audit };
};

const service = (
  client: Partial<MedusaAdminClient>,
  audit: WebshopMailAudit = auditFake().audit,
) =>
  new WebshopMailOutboxService(
    {
      adminClient: async () => client as MedusaAdminClient,
    } as unknown as WebshopOrdersService,
    audit,
  );

describe("the webshop's stuck mails, through the admin client", () => {
  /* the exact request the webshop's W2 endpoint accepts (murena 26562, 26565) */
  it("asks for stuck mails with the page, and posts the retry", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body });
      return new Response(
        JSON.stringify(
          url.includes("retry") ? STUCK : { items: [STUCK], count: 1 },
        ),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }) as typeof fetch;
    const client = new HttpMedusaAdminClient(
      { baseUrl: "https://shop.test", apiKey: "k" },
      fetchImpl,
    );
    assert.deepEqual(await client.stuckMails({ limit: 50, offset: 0 }), {
      items: [STUCK],
      count: 1,
    });
    assert.deepEqual(await client.retryStuckMail("wmout_1"), STUCK);
    assert.deepEqual(calls, [
      {
        url: "https://shop.test/admin/webshop-mail/outbox?stuck=true&limit=50&offset=0",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://shop.test/admin/webshop-mail/outbox/wmout_1/retry",
        method: "POST",
        body: "{}",
      },
    ]);
  });

  /* card ab9a3cff: the request the webshop's discard endpoint accepts (commerce POST /admin/webshop-mail/outbox/:id/discard) */
  it("posts the discard with the colleague's name and id", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body });
      return new Response(JSON.stringify(STUCK), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const client = new HttpMedusaAdminClient(
      { baseUrl: "https://shop.test", apiKey: "k" },
      fetchImpl,
    );
    assert.deepEqual(
      await client.discardStuckMail("wmout_1", "Teszt Elek (user_1)"),
      STUCK,
    );
    assert.deepEqual(calls, [
      {
        url: "https://shop.test/admin/webshop-mail/outbox/wmout_1/discard",
        method: "POST",
        body: '{"discarded_by":"Teszt Elek (user_1)"}',
      },
    ]);
  });

  it("passes the page through", async () => {
    let page: unknown;
    await service({
      stuckMails: async (p) => ((page = p), { items: [], count: 0 }),
    }).stuck(50);
    assert.deepEqual(page, { limit: 50, offset: 50 });
  });

  it("a refused list is 'not readable now', a 404 too (no queue yet)", async () => {
    await assert.rejects(
      service({
        stuckMails: async () => {
          throw new MedusaAdminHttpError(
            404,
            "Cannot GET /admin/webshop-mail/outbox",
          );
        },
      }).stuck(),
      (e: unknown) =>
        e instanceof ServiceUnavailableException &&
        e.message === "A webshop levél-sora most nem érhető el (HTTP 404).",
    );
  });

  it("404 and 409 carry the webshop's own sentence; anything else is a 503", async () => {
    const failing = (status: number, body: string) =>
      service({
        retryStuckMail: async () => {
          throw new MedusaAdminHttpError(status, body);
        },
      }).retry("wmout_1");
    await assert.rejects(
      failing(
        404,
        JSON.stringify({
          message: "Nincs ilyen levél a webshop levél-sorában.",
        }),
      ),
      (e: unknown) =>
        e instanceof NotFoundException &&
        e.message === "Nincs ilyen levél a webshop levél-sorában.",
    );
    await assert.rejects(
      failing(
        409,
        JSON.stringify({
          message: "Ez a levél már kiment, nem kell újra sorba tenni.",
        }),
      ),
      (e: unknown) =>
        e instanceof ConflictException &&
        e.message === "Ez a levél már kiment, nem kell újra sorba tenni.",
    );
    await assert.rejects(
      failing(502, "bad gateway"),
      (e: unknown) =>
        e instanceof ServiceUnavailableException &&
        e.message === "A webshop levél-sora most nem érhető el (HTTP 502).",
    );
  });
});

/*
  THE DISCARD (card ab9a3cff: "Elvetés", after a confirmation). WHAT TURNS RED: the webshop not told who threw the mail away; no audit
  row (who, which mail, which order), or one that carries the customer's address; a refusal of the webshop swallowed; a failed audit
  write undoing a discard the webshop already made.
*/
describe("the discard of a stuck mail", () => {
  const user = { id: "user_1", displayName: "Teszt Elek" };

  it("tells the webshop the colleague's name and id, and writes one audit row without the address", async () => {
    const calls: Array<[string, string]> = [];
    const { rows, audit } = auditFake();
    const out = await service(
      {
        discardStuckMail: async (id, by) => (calls.push([id, by]), STUCK),
      },
      audit,
    ).discard("wmout_1", user);
    assert.deepEqual(out, STUCK);
    assert.deepEqual(calls, [["wmout_1", "Teszt Elek (user_1)"]]);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.data, {
      userId: "user_1",
      action: "webshop_mail.discarded",
      entityType: "WebshopMail",
      entityId: "wmout_1",
      metadata: {
        template: "order-shipped",
        orderNumber: 38,
        resourceId: "order_38",
      },
    });
    assert.ok(!JSON.stringify(rows[0]).includes("vevo@example.hu"));
  });

  it("the webshop's refusal reaches the colleague in its own sentence, and nothing is logged", async () => {
    const { rows, audit } = auditFake();
    const failing = (status: number, message: string) =>
      service(
        {
          discardStuckMail: async () => {
            throw new MedusaAdminHttpError(status, JSON.stringify({ message }));
          },
        },
        audit,
      ).discard("wmout_1", user);
    await assert.rejects(
      failing(409, "Ez a levél már kiment, nem lehet elvetni."),
      (e: unknown) =>
        e instanceof ConflictException &&
        e.message === "Ez a levél már kiment, nem lehet elvetni.",
    );
    await assert.rejects(
      failing(404, "Nincs ilyen levél a webshop levél-sorában."),
      NotFoundException,
    );
    await assert.rejects(
      service({
        discardStuckMail: async () => {
          throw new MedusaAdminHttpError(502, "bad gateway");
        },
      }).discard("wmout_1", user),
      ServiceUnavailableException,
    );
    assert.deepEqual(rows, [], "a refused discard leaves no audit row");
  });

  it("a failed audit write does not undo the discard (the webshop's row has who and when)", async () => {
    const out = await service(
      { discardStuckMail: async () => STUCK },
      auditFake(true).audit,
    ).discard("wmout_1", user);
    assert.deepEqual(out, STUCK);
  });
});
