import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException, NotFoundException } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { TestMailController, maskAddress } from "./test-mail.controller.js";
import type {
  TestMailDetail,
  TestMailSummary,
} from "./test-mail-capture.repository.js";

/*
  THE TEST MAIL COLLECTOR'S READ ENDPOINTS (acrobot 76657, task teszt-levelgyujto-os). WHAT TURNS THIS RED: an answer on production
  (`off`) or on a site without a redirect; a body in the list; an unmasked address in either answer; a limit outside 1..200 or a
  broken `since` accepted; either endpoint without the admin permission.
*/
const ROW: TestMailSummary = {
  id: "tm_1",
  createdAt: new Date("2026-12-18T11:00:00Z"),
  to: ["vevo.valaki@partner.hu"],
  cc: ["cc@partner.hu"],
  bcc: ["b@partner.hu"],
  subject: "Lezárt hibajegy",
  attachmentCount: 1,
};
const DETAIL: TestMailDetail = {
  ...ROW,
  fromAddress: "ticket@acropora.hu",
  text: "A hibajegy lezárult.",
  html: "<p>A hibajegy lezárult.</p>",
  attachments: [
    {
      filename: "jegy.pdf",
      contentType: "application/pdf",
      sizeBytes: 10,
      inline: false,
    },
  ],
};

function controller(env: NodeJS.ProcessEnv) {
  const calls: unknown[] = [];
  const forwarded: string[] = [];
  const c = new TestMailController(
    {
      list: async (input) => (calls.push(input), [ROW]),
      get: async (id) => (id === "tm_1" ? DETAIL : null),
    },
    env,
    {
      forward: async (id) => (forwarded.push(id), { forwarded: true as const }),
    },
  );
  return { c, calls, forwarded };
}

const TEST = { TICKET_MAIL_REDIRECT_TO: "proba@acropora.hu" };

describe("notifications/test-mails", () => {
  it("answers 404 where nothing is collected: production (`off`) and a missing redirect", async () => {
    for (const env of [
      { TICKET_MAIL_REDIRECT_TO: "off" },
      {},
      { TICKET_MAIL_REDIRECT_TO: "off", TICKET_MAIL_SINK: "collect" },
    ]) {
      const { c, calls } = controller(env);
      await assert.rejects(c.list(), NotFoundException);
      await assert.rejects(c.get("tm_1"), NotFoundException);
      await assert.rejects(c.forward("tm_1"), NotFoundException);
      assert.equal(calls.length, 0);
    }
  });

  it("the list carries no body and masks every address", async () => {
    const { c } = controller(TEST);
    const { items } = await c.list();
    assert.equal(items.length, 1);
    const item = items[0] as Record<string, unknown>;
    for (const field of ["text", "html", "attachments", "fromAddress"])
      assert.equal(field in item, false, field);
    assert.deepEqual(item.to, ["v***@partner.hu"]);
    assert.deepEqual(item.cc, ["c***@partner.hu"]);
    assert.deepEqual(item.bcc, ["b***@partner.hu"]);
    assert.doesNotMatch(JSON.stringify(items), /vevo\.valaki/);
  });

  it("one mail carries its body, still with masked addresses; an unknown id is 404", async () => {
    const { c } = controller(TEST);
    const mail = await c.get("tm_1");
    assert.equal(mail.text, DETAIL.text);
    assert.equal(mail.html, DETAIL.html);
    assert.deepEqual(mail.to, ["v***@partner.hu"]);
    await assert.rejects(c.get("nincs"), NotFoundException);
  });

  it("limit 1..200 (default 50), since an ISO time", async () => {
    const { c, calls } = controller(TEST);
    await c.list();
    await c.list("2026-12-18T00:00:00Z", "200");
    assert.deepEqual(calls, [
      { take: 50 },
      { take: 200, since: new Date("2026-12-18T00:00:00Z") },
    ]);
    for (const limit of ["0", "201", "1.5", "x"])
      await assert.rejects(
        c.list(undefined, limit),
        BadRequestException,
        limit,
      );
    await assert.rejects(c.list("tegnap"), BadRequestException);
  });

  it("both endpoints need the admin permission of the mail templates", () => {
    for (const method of ["list", "get", "forward"] as const) {
      const required = Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        TestMailController.prototype[method],
      ) as unknown;
      assert.deepEqual(required, [PERMISSIONS.SETTINGS_MANAGE], method);
    }
  });

  it("forward hands the id to the service, nothing else (the service sends to the redirect address only)", async () => {
    const { c, forwarded } = controller(TEST);
    assert.deepEqual(await c.forward("tm_1"), { forwarded: true });
    assert.deepEqual(forwarded, ["tm_1"]);
  });

  it("the mask keeps the first letter and the domain only", () => {
    assert.equal(maskAddress("anna.kovacs@example.com"), "a***@example.com");
    assert.equal(maskAddress("nem-cim"), "***");
  });
});
