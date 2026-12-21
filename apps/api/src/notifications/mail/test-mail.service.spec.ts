import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NotFoundException } from "@nestjs/common";

import type { OutgoingMail } from "./mail.port.js";
import { TestMailRetentionScheduler } from "./test-mail-retention.scheduler.js";
import {
  TEST_MAIL_RETENTION_DAYS,
  TestMailService,
} from "./test-mail.service.js";
import type { TestMailDetail } from "./test-mail-capture.repository.js";

/*
  THE COLLECTOR'S FORWARD AND RETENTION (acrobot 76657, task teszt-levelgyujto-os, second PR). WHAT TURNS THIS RED: a forward that
  reaches a real recipient (to, cc or bcc) or any address but the redirect one; a forward on production (`off`) or without a redirect;
  a forward that drops the original recipients from the marking; the missing attachments not named; a purge on production, or with a
  cutoff other than 30 days; a purge failure thrown out of the scheduler.
*/
const ROW: TestMailDetail = {
  id: "tm_1",
  createdAt: new Date("2026-12-18T11:00:00Z"),
  fromAddress: "ticket@acropora.hu",
  to: ["vevo@partner.hu"],
  cc: ["cc@partner.hu"],
  bcc: ["bcc@partner.hu"],
  subject: "Lezárt hibajegy",
  text: "A hibajegy lezárult.",
  html: "<p>A hibajegy lezárult.</p>",
  attachments: [
    {
      filename: "jegy.pdf",
      contentType: "application/pdf",
      sizeBytes: 10,
      inline: false,
    },
    {
      filename: "logo.png",
      contentType: "image/png",
      sizeBytes: 5,
      inline: true,
    },
  ],
  attachmentCount: 2,
};

function service(env: NodeJS.ProcessEnv) {
  const sent: OutgoingMail[] = [];
  const cutoffs: Date[] = [];
  const s = new TestMailService(
    {
      get: async (id) => (id === "tm_1" ? ROW : null),
      deleteOlderThan: async (cutoff) => (cutoffs.push(cutoff), 3),
    },
    { send: async (mail) => void sent.push(mail) },
    env,
  );
  return { s, sent, cutoffs };
}

const TEST = { TICKET_MAIL_REDIRECT_TO: "proba@acropora.hu" };

describe("TestMailService.forward", () => {
  it("goes to the redirect address ONLY, marked with every real recipient, naming the attachments it does not carry", async () => {
    const { s, sent } = service(TEST);
    assert.deepEqual(await s.forward("tm_1"), { forwarded: true });
    assert.equal(sent.length, 1);
    const mail = sent[0]!;
    assert.deepEqual(mail.to, ["proba@acropora.hu"]);
    assert.deepEqual(mail.cc, []);
    assert.deepEqual(mail.bcc, []);
    assert.match(
      mail.subject,
      /^\[eredeti: vevo@partner\.hu, cc: cc@partner\.hu, bcc: bcc@partner\.hu\] Lezárt hibajegy$/,
    );
    assert.match(mail.text, /ÁTIRÁNYÍTOTT PRÓBALEVÉL/);
    assert.match(mail.text, /kimaradtak: jegy\.pdf\]$/);
    assert.doesNotMatch(mail.text, /logo\.png/);
    // the note is in the HTML body too (barracuda on #3607), escaped, after the original body; the inline image is not named
    assert.match(
      mail.html ?? "",
      /<p>A hibajegy lezárult\.<\/p><hr><p>\[A gyűjtő a mellékleteket nem őrzi, ezek kimaradtak: jegy\.pdf\]<\/p>$/,
    );
    assert.doesNotMatch(mail.html ?? "", /logo\.png/);
  });

  it("the old redirect sink forwards the same way (the redirect address is set)", async () => {
    const { s, sent } = service({ ...TEST, TICKET_MAIL_SINK: "redirect" });
    await s.forward("tm_1");
    assert.deepEqual(sent[0]?.to, ["proba@acropora.hu"]);
  });

  it("404 on production (`off`), without a redirect, or for an unknown id; nothing is sent", async () => {
    for (const env of [{ TICKET_MAIL_REDIRECT_TO: "off" }, {}]) {
      const { s, sent } = service(env);
      await assert.rejects(s.forward("tm_1"), NotFoundException);
      assert.equal(sent.length, 0);
    }
    const { s, sent } = service(TEST);
    await assert.rejects(s.forward("nincs"), NotFoundException);
    assert.equal(sent.length, 0);
  });
});

describe("the 30-day retention", () => {
  it("deletes what is older than 30 days where mails are collected, nothing on production", async () => {
    const now = new Date("2026-12-31T00:00:00Z");
    const test = service(TEST);
    assert.equal(await test.s.purge(now), 3);
    assert.equal(TEST_MAIL_RETENTION_DAYS, 30);
    assert.deepEqual(test.cutoffs, [new Date("2026-12-01T00:00:00Z")]);
    for (const env of [{ TICKET_MAIL_REDIRECT_TO: "off" }, {}]) {
      const live = service(env);
      assert.equal(await live.s.purge(now), 0);
      assert.equal(live.cutoffs.length, 0);
    }
  });

  it("the scheduler logs a failure instead of throwing, and does not start where nothing is collected", async () => {
    const failing = new TestMailRetentionScheduler({
      purge: async () => {
        throw new Error("db down");
      },
      collecting: () => true,
    } as unknown as TestMailService);
    assert.equal(await failing.runOnce(), "FAILED");
    let started = false;
    const live = new TestMailRetentionScheduler({
      collecting: () => false,
      purge: async () => ((started = true), 0),
    } as unknown as TestMailService);
    live.onModuleInit();
    live.onModuleDestroy();
    assert.equal(started, false);
  });
});

describe("TestMailService.forward, the attachment note", () => {
  it("without missing attachments the bodies are unchanged; a file name is escaped in the HTML", async () => {
    const plain = { ...ROW, attachments: [] };
    const odd = {
      ...ROW,
      attachments: [
        {
          filename: "<b>x</b>.pdf",
          contentType: "application/pdf",
          sizeBytes: 1,
          inline: false,
        },
      ],
    };
    for (const [row, expectHtml] of [
      [plain, /<p>A hibajegy lezárult\.<\/p>$/],
      [odd, /&lt;b&gt;x&lt;\/b&gt;\.pdf\]<\/p>$/],
    ] as const) {
      const sent: OutgoingMail[] = [];
      await new TestMailService(
        { get: async () => row, deleteOlderThan: async () => 0 },
        { send: async (mail) => void sent.push(mail) },
        TEST,
      ).forward("tm_1");
      assert.match(sent[0]?.html ?? "", expectHtml);
      if (row === plain)
        assert.match(sent[0]?.text ?? "", /A hibajegy lezárult\.$/);
    }
  });
});
