import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ServiceUnavailableException } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { MedusaAdminHttpError } from "../../integrations/medusa/medusa-admin.client.js";
import { WebshopMailOutboxHealthController } from "./webshop-mail-outbox-health.controller.js";
import { WebshopMailOutboxService } from "./webshop-mail-outbox.service.js";

/*
  THE STUCK MAILS AS ONE NUMBER (acrobot 78759). WHAT TURNS RED: a field besides the count in the answer (an address would leave the
  settings permission); the page's length instead of the full count; an unreadable queue answered as zero; another permission.
*/
const mail = {
  id: "wmail_1",
  template: "order-placed",
  display_id: 12,
  resource_id: "order_1",
  to: "vevo@example.com",
  attempts: 3,
  failure_kind: "permanent" as const,
  last_error: "HTTP 422",
  created_at: "2026-12-23T05:00:00.000Z",
  next_attempt_at: null,
  alerted_at: null,
};

const controllerOver = (stuckMails: () => Promise<unknown>) =>
  new WebshopMailOutboxHealthController(
    new WebshopMailOutboxService(
      { adminClient: async () => ({ stuckMails }) } as never,
      { auditLog: { create: async () => ({}) } },
    ),
  );

describe("GET /health/webshop-mail-outbox", () => {
  it("answers the webshop's full count, and nothing of the mails", async () => {
    // one mail on the page, 73 in the queue
    const status = await controllerOver(async () => ({
      items: [mail],
      count: 73,
    })).status();
    assert.deepEqual(status, { stuck: 73 });
  });

  it("an empty queue is zero", async () => {
    const status = await controllerOver(async () => ({
      items: [],
      count: 0,
    })).status();
    assert.deepEqual(status, { stuck: 0 });
  });

  it("a webshop that refuses the list is a 503, not a zero", async () => {
    await assert.rejects(
      controllerOver(async () => {
        throw new MedusaAdminHttpError(404, "");
      }).status(),
      ServiceUnavailableException,
    );
  });

  for (const [name, answer] of [
    ["no count", { items: [] }],
    ["a count that is not a number", { items: [], count: "0" }],
    ["a negative count", { items: [], count: -1 }],
  ] as const)
    it(`${name} is a 503, not a zero`, async () => {
      await assert.rejects(
        controllerOver(async () => answer).status(),
        ServiceUnavailableException,
      );
    });

  it("asks for the inventory view, as the other webshop health readers do", () => {
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        WebshopMailOutboxHealthController.prototype.status,
      ),
      [PERMISSIONS.INVENTORY_VIEW],
    );
  });
});
