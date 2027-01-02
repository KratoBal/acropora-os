import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadGatewayException,
  ConflictException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  BILLING_MAIL_NOT_SENT,
  BILLING_MAIL_OUTCOME_UNKNOWN,
} from "@acropora/types";

import {
  sendOutcomeOf,
  WebshopInvoiceMailService,
} from "./webshop-invoice-mail.service.js";
import {
  mailRequestDecision,
  type PastMailRequest,
} from "./webshop-invoice.rules.js";
import { signLinkRequest, signMailRequest } from "./webshop-invoice.token.js";

const SECRET = "s".repeat(40);
const NOW = Date.UTC(2027, 0, 2, 12, 0, 0);
const TS = Math.floor(NOW / 1000);
const signed = (action: "available" | "send", order = "order_1") => ({
  order_id: order,
  ts: TS,
  sig: signMailRequest(SECRET, action, order, TS),
});

const invoice = (id: string) => ({
  id,
  direction: "OUTBOUND",
  status: "ISSUED",
  documentType: "INVOICE",
  pdfStorageKey: `k/${id}`,
  invoiceNumber: id,
  issueDate: new Date(NOW),
});

function world(
  over: {
    env?: Record<string, string>;
    invoices?: string[];
    gate?: string | null;
    email?: string | null;
    actor?: boolean;
    claim?: unknown;
    refuse?: Record<string, unknown>;
  } = {},
) {
  const sent: { id: string; to: string[]; userId: string }[] = [];
  const finished: [string, string[]][] = [];
  let claims = 0;
  const service = new WebshopInvoiceMailService(
    {
      candidatesOf: async () => (over.invoices ?? ["i1"]).map(invoice),
      stornoedAmong: async () => new Set<string>(),
    } as never,
    {
      actor: async () =>
        over.actor === false
          ? null
          : { id: "system-guest-invoice", role: "VIEWER" },
      claim: async () => {
        claims += 1;
        return over.claim ?? { kind: "send", id: "r1", alreadySent: [] };
      },
      finish: async (_id: string, state: string, ids: string[]) => {
        finished.push([state, ids]);
      },
      release: async () => {
        finished.push(["RELEASED", []]);
      },
      emailStatusOf: async () => null,
    } as never,
    {
      gateRefusal: () => over.gate ?? null,
      send: async (
        id: string,
        input: { to: string[] },
        user: { id: string },
      ) => {
        if (over.refuse?.[id]) throw over.refuse[id];
        sent.push({ id, to: input.to, userId: user.id });
      },
    } as never,
    { draft: async () => ({ subject: "s", body: "b" }) } as never,
    { resolve: async () => ({ apiKey: "k" }) } as never,
    {
      WEBSHOP_INVOICE_SECRET: SECRET,
      WEBSHOP_INVOICE_MAIL: "on",
      ...over.env,
    },
    () =>
      ({
        order: async () => ({
          email: over.email === undefined ? "vevo@example.com" : over.email,
        }),
      }) as never,
  );
  return { service, sent, finished, claims: () => claims };
}

describe("a guest's invoice by e-mail", () => {
  it("goes to the order's own address, whatever the request says", async () => {
    const { service, sent, finished } = world({ invoices: ["i1", "i2"] });
    const result = await service.send(
      { ...signed("send"), email: "masik@example.com" } as never,
      NOW,
    );
    assert.deepEqual(result, { status: "sent" });
    assert.deepEqual(sent, [
      { id: "i1", to: ["vevo@example.com"], userId: "system-guest-invoice" },
      { id: "i2", to: ["vevo@example.com"], userId: "system-guest-invoice" },
    ]);
    assert.deepEqual(finished, [["SENT", ["i1", "i2"]]]);
  });

  it("is off without the switch or the secret, and refuses a signature of another kind", async () => {
    const switchedOff: Record<string, string>[] = [
      { WEBSHOP_INVOICE_MAIL: "" },
      { WEBSHOP_INVOICE_SECRET: "" },
    ];
    for (const env of switchedOff) {
      const { service, claims } = world({ env });
      assert.equal(await service.send(signed("send"), NOW), null);
      assert.equal(await service.available(signed("available"), NOW), null);
      assert.equal(claims(), 0);
    }
    const { service, claims } = world();
    for (const sig of [
      signMailRequest(SECRET, "available", "order_1", TS),
      signLinkRequest(SECRET, "order_1", TS),
    ])
      assert.equal(
        await service.send({ order_id: "order_1", ts: TS, sig }, NOW),
        null,
      );
    assert.equal(await service.send(signed("send"), NOW + 120_000), null);
    assert.equal(claims(), 0);
  });

  it("answers availability without sending or claiming", async () => {
    const { service, sent, claims } = world();
    assert.deepEqual(await service.available(signed("available"), NOW), {
      available: true,
    });
    assert.deepEqual(
      await world({ invoices: [] }).service.available(signed("available"), NOW),
      { available: false },
    );
    assert.deepEqual([sent.length, claims()], [0, 0]);
  });

  it("claims nothing when it cannot send: gate closed, no address, no system user, no invoice", async () => {
    for (const [over, expected] of [
      [{ gate: "closed" }, "unavailable"],
      [{ email: null }, "unavailable"],
      [{ actor: false }, "unavailable"],
      [{ invoices: [] }, null],
    ] as const) {
      const { service, claims } = world(over as never);
      assert.equal(await service.send(signed("send"), NOW), expected);
      assert.equal(claims(), 0);
    }
  });

  it("a pause or the day's limit sends nothing", async () => {
    for (const kind of ["paused", "daily_limit"] as const) {
      const { service, sent } = world({ claim: { kind } });
      assert.deepEqual(await service.send(signed("send"), NOW), {
        status: kind,
      });
      assert.equal(sent.length, 0);
    }
  });

  it("records what surely went: partly, not at all, or nobody knows", async () => {
    const notSent = new BadGatewayException({ code: BILLING_MAIL_NOT_SENT });
    const unknown = new ServiceUnavailableException({
      code: BILLING_MAIL_OUTCOME_UNKNOWN,
    });
    for (const [refuse, status, ids] of [
      [{ i2: notSent }, "partial", ["i1"]],
      [{ i1: notSent, i2: notSent }, "failed", []],
      [{ i2: unknown }, "uncertain", ["i1"]],
    ] as const) {
      const { service, finished } = world({
        invoices: ["i1", "i2"],
        refuse,
      });
      assert.deepEqual(await service.send(signed("send"), NOW), { status });
      assert.deepEqual(finished, [[status.toUpperCase(), [...ids]]]);
    }
  });

  it("after a partly sent request only the missing one goes", async () => {
    const { service, sent } = world({
      invoices: ["i1", "i2"],
      claim: { kind: "send", id: "r2", alreadySent: ["i1"] },
    });
    await service.send(signed("send"), NOW);
    assert.deepEqual(
      sent.map((letter) => letter.id),
      ["i2"],
    );
  });

  it("a retry in which nothing new went is recorded as failed, though the answer says partly", async () => {
    const { service, finished } = world({
      invoices: ["i1", "i2"],
      claim: { kind: "send", id: "r2", alreadySent: ["i1"] },
      refuse: { i2: new ConflictException("no PDF") },
    });
    assert.deepEqual(await service.send(signed("send"), NOW), {
      status: "partial",
    });
    assert.deepEqual(finished, [["FAILED", ["i1"]]]);
  });

  it("the hourly ceiling releases the claim, so it does not count against the order", async () => {
    const { service, finished } = world();
    for (let i = 0; i < 60; i += 1) await service.send(signed("send"), NOW);
    finished.length = 0;
    assert.equal(await service.send(signed("send"), NOW), "busy");
    assert.deepEqual(finished, [["RELEASED", []]]);
  });

  it("reads a refusal as not sent, and a broken send as unknown", () => {
    assert.equal(sendOutcomeOf(new ConflictException("no PDF")), "failed");
    assert.equal(sendOutcomeOf(new Error("socket")), "uncertain");
  });
});

describe("mailRequestDecision", () => {
  const now = new Date(NOW);
  const ago = (
    minutes: number,
    state: PastMailRequest["state"],
    sentInvoiceIds: string[] = [],
  ): PastMailRequest => ({
    state,
    sentInvoiceIds,
    createdAt: new Date(NOW - minutes * 60_000),
  });
  const kind = (past: PastMailRequest[]) => mailRequestDecision(past, now).kind;

  it("holds 15 minutes after a sent, uncertain or running request, not after a failed one", () => {
    for (const state of ["SENT", "UNCERTAIN", "SENDING"] as const) {
      assert.equal(kind([ago(14, state)]), "paused", state);
      assert.equal(kind([ago(15, state)]), "send", state);
    }
    assert.equal(kind([ago(1, "FAILED")]), "send");
    assert.equal(kind([ago(1, "PARTIAL", ["i1"])]), "send");
  });

  it("stops at three a day, failures not counted", () => {
    const three = [ago(100, "SENT"), ago(60, "SENT"), ago(30, "UNCERTAIN")];
    assert.equal(kind(three), "daily_limit");
    assert.equal(kind([...three.slice(1), ago(20, "FAILED")]), "send");
  });

  it("ten surely failed requests a day are the most", () => {
    const failed = (count: number) =>
      Array.from({ length: count }, (_, i) => ago(i + 1, "FAILED"));
    assert.equal(kind(failed(9)), "send");
    assert.equal(kind(failed(10)), "daily_limit");
  });

  it("carries the sent ones of the latest partly sent request, through a failure", () => {
    assert.deepEqual(
      mailRequestDecision([ago(30, "PARTIAL", ["i1"]), ago(5, "FAILED")], now),
      { kind: "send", alreadySent: ["i1"] },
    );
    assert.deepEqual(
      mailRequestDecision(
        [ago(60, "PARTIAL", ["i1"]), ago(30, "SENT", ["i1", "i2"])],
        now,
      ),
      { kind: "send", alreadySent: [] },
    );
  });
});
