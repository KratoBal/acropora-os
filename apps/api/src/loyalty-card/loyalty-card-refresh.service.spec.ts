import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";

import type { MailSender } from "../notifications/mail/mail.port.js";
import type { LoyaltyCardRepository } from "./loyalty-card.repository.js";
import {
  LoyaltyCardRefreshService,
  WALLET_REFRESH_CLAIM_MINUTES,
  WALLET_REFRESH_CONFIRMATION,
  WALLET_REFRESH_LIMIT,
} from "./loyalty-card-refresh.service.js";

/**
 * THE RE-SEND OF THE CARD MAIL (card ec749b25). WHAT TURNS RED: a send without the typed words, or with a count other than the list's
 * (a list that changed is not sent); a send that reaches a customer who has a registered device, who got a card mail at or after the
 * boundary, who was already re-sent, or who is outside the window; the same customer twice in one send; a mail that goes to the
 * customer's CURRENT address instead of the one the request recorded; the re-sent mail without its extra line; one failed mail
 * stopping the rest or leaving the customer marked as sent; a switched-off card answering instead of a 404; a count above the limit.
 */
const BEFORE = "2026-12-03T10:00:00.000Z";
const FROM = "2026-12-03T08:26:00.000Z";
const at = (hhmm: string) => new Date(`2026-12-03T${hhmm}:00.000Z`);

type Row = {
  customerId: string;
  email: string;
  sentAt: Date;
  customerNumber: string;
  displayName: string;
  kind: "REQUEST" | "WALLET_REFRESH";
};

class FakeRepository {
  rows: Row[] = [];
  registered = new Set<string>();
  /** The re-send rows, one per customer at most (the partial unique index): the reservation. */
  recorded: {
    id: string;
    customerId: string;
    email: string;
    requestedById: string;
    sentAt: Date | null;
    requestedAt: Date;
  }[] = [];

  add(id: string, time: string, email = `${id}@a.test`) {
    this.rows.push({
      customerId: id,
      email,
      sentAt: at(time),
      customerNumber: `VEVO-${id}`,
      displayName: `Vevő ${id}`,
      kind: "REQUEST",
    });
  }
  async cardMailsSent(from: Date | null, before: Date) {
    return this.rows
      .filter(
        (r) =>
          r.kind === "REQUEST" &&
          (!from || r.sentAt >= from) &&
          r.sentAt < before,
      )
      .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
  }
  async customersWithRegisteredDevice(ids: readonly string[]) {
    return new Set(ids.filter((id) => this.registered.has(id)));
  }
  async customersMailedAtOrAfter(
    ids: readonly string[],
    when: Date,
    kind: string,
  ) {
    const all = [
      ...this.rows,
      ...this.recorded
        .filter((r) => r.sentAt)
        .map((r) => ({
          customerId: r.customerId,
          sentAt: r.sentAt!,
          kind: "WALLET_REFRESH",
        })),
    ];
    return new Set(
      all
        .filter(
          (r) =>
            ids.includes(r.customerId) && r.kind === kind && r.sentAt >= when,
        )
        .map((r) => r.customerId),
    );
  }
  async customersRefreshed(ids: readonly string[]) {
    return new Set(
      this.recorded
        .filter((r) => r.sentAt && ids.includes(r.customerId))
        .map((r) => r.customerId),
    );
  }
  /** The same contract as the real one, and as atomic: the check and the write happen in one synchronous step. */
  async claimRefresh(input: {
    customerId: string;
    email: string;
    requestedById: string;
    staleBefore: Date;
  }) {
    const existing = this.recorded.find(
      (r) => r.customerId === input.customerId,
    );
    if (!existing) {
      const row = {
        id: `rf-${this.recorded.length + 1}`,
        customerId: input.customerId,
        email: input.email,
        requestedById: input.requestedById,
        sentAt: null as Date | null,
        requestedAt: new Date(),
      };
      this.recorded.push(row);
      return { id: row.id };
    }
    if (existing.sentAt || existing.requestedAt >= input.staleBefore)
      return null;
    Object.assign(existing, {
      requestedAt: new Date(),
      requestedById: input.requestedById,
      email: input.email,
    });
    return { id: existing.id };
  }
  async markRequestSent(id: string) {
    this.recorded.find((r) => r.id === id)!.sentAt = new Date();
    return new Date();
  }
}

let repo: FakeRepository;
let sent: { to: string[]; html?: string; text?: string }[];
let failFor: Set<string>;
const mail: MailSender = {
  send: async (m: { to: string[]; html?: string; text?: string }) => {
    // a mail takes time: two sends at once interleave here
    await new Promise((resolve) => setImmediate(resolve));
    if (m.to.some((a) => failFor.has(a)))
      throw new Error("secret detail that must not travel");
    sent.push(m);
  },
} as unknown as MailSender;
let appleReady = true;
const wallet = {
  forCustomer: async () => null,
  appleReady: () => appleReady,
};
const service = (env: NodeJS.ProcessEnv = { LOYALTY_CARD: "on" }) =>
  new LoyaltyCardRefreshService(
    repo as unknown as LoyaltyCardRepository,
    mail,
    env,
    wallet,
    null,
  );
const ok = { from: FROM, before: BEFORE, confirm: WALLET_REFRESH_CONFIRMATION };

beforeEach(() => {
  repo = new FakeRepository();
  sent = [];
  failFor = new Set();
  appleReady = true;
  repo.add("c1", "08:30");
  repo.add("c2", "09:00");
  repo.add("c3", "09:45");
});

describe("the preview: who is counted, and why the others are not", () => {
  it("counts the customers whose first card mail went out in the window, and lists them by number and name only", async () => {
    repo.add("early", "07:00");
    repo.add("late", "10:30");
    const p = await service().preview(FROM, BEFORE);
    assert.equal(p.mailsInWindow, 3);
    assert.equal(p.customersInWindow, 3);
    assert.equal(p.candidates, 3);
    assert.deepEqual(
      p.list.map((l) => l.customerNumber),
      ["VEVO-c1", "VEVO-c2", "VEVO-c3"],
    );
    assert.ok(
      !JSON.stringify(p).includes("@a.test"),
      "no address in the preview",
    );
    assert.equal(p.limit, WALLET_REFRESH_LIMIT);
  });

  it("leaves out a customer with a registered device, one mailed at or after the boundary, and one already re-sent, and says how many", async () => {
    repo.registered.add("c1");
    repo.add("c2", "10:30"); // a new request after the boundary
    repo.recorded.push({
      id: "old",
      customerId: "c3",
      email: "c3@a.test",
      requestedById: "u",
      sentAt: at("11:00"),
      requestedAt: at("10:59"),
    });
    const p = await service().preview(FROM, BEFORE);
    assert.deepEqual(
      [
        p.customersInWindow,
        p.withRegisteredDevice,
        p.mailedAfter,
        p.alreadyResent,
        p.candidates,
      ],
      [3, 1, 1, 1, 0],
    );
  });

  it("counts a customer once even with two mails in the window", async () => {
    repo.add("c1", "09:10");
    const p = await service().preview(FROM, BEFORE);
    assert.equal(p.mailsInWindow, 4);
    assert.equal(p.customersInWindow, 3);
  });

  it("refuses an unreadable time or a window that ends before it begins, and answers 404 with the card off", async () => {
    await assert.rejects(
      service().preview(undefined, "nem idő"),
      BadRequestException,
    );
    await assert.rejects(service().preview(BEFORE, FROM), BadRequestException);
    await assert.rejects(service({}).preview(FROM, BEFORE), NotFoundException);
  });
});

describe("the send: only with the words, the count that was seen, and within the limit", () => {
  it("sends to each customer once, at the address of the request, with the extra line, and records who pressed", async () => {
    repo.add("c2", "09:10", "other@a.test"); // a later request of c2 with another address: that one counts
    const r = await service().send({ ...ok, expectedCount: 3 }, "user-1");
    assert.deepEqual([r.requested, r.sent, r.failed], [3, 3, []]);
    assert.deepEqual(sent.map((m) => m.to[0]).sort(), [
      "c1@a.test",
      "c3@a.test",
      "other@a.test",
    ]);
    for (const m of sent) {
      assert.match(m.html ?? "", /A kártya frissült/);
      assert.match(m.text ?? "", /A kártya frissült/);
    }
    assert.equal(repo.recorded.length, 3);
    assert.ok(
      repo.recorded.every(
        (row) => row.requestedById === "user-1" && row.sentAt,
      ),
      "recorded with the user, marked sent",
    );
  });

  it("refuses without the typed words, and sends and records nothing", async () => {
    for (const confirm of ["", "igen", "ujrakuldes", "true"])
      await assert.rejects(
        service().send({ ...ok, confirm, expectedCount: 3 }, "u"),
        BadRequestException,
        confirm,
      );
    assert.deepEqual([sent.length, repo.recorded.length], [0, 0]);
  });

  it("refuses a count other than the current list's (409), and sends nothing", async () => {
    await assert.rejects(
      service().send({ ...ok, expectedCount: 2 }, "u"),
      ConflictException,
    );
    await assert.rejects(
      service().send({ ...ok, expectedCount: 4 }, "u"),
      ConflictException,
    );
    assert.deepEqual([sent.length, repo.recorded.length], [0, 0]);
  });

  it("refuses a list above the limit (422) even when the count is right, and sends nothing", async () => {
    for (let i = 0; i < WALLET_REFRESH_LIMIT; i += 1)
      repo.add(`m${i}`, "09:30");
    await assert.rejects(
      service().send({ ...ok, expectedCount: WALLET_REFRESH_LIMIT + 3 }, "u"),
      UnprocessableEntityException,
    );
    assert.equal(sent.length, 0);
  });

  it("does not reach a customer with a registered device, one mailed after the boundary, or outside the window", async () => {
    repo.registered.add("c1");
    repo.add("c2", "10:30");
    repo.add("early", "07:00");
    const r = await service().send({ ...ok, expectedCount: 1 }, "u");
    assert.deepEqual(
      sent.map((m) => m.to[0]),
      ["c3@a.test"],
    );
    assert.equal(r.sent, 1);
  });

  it("a second send reaches nobody again: the re-sent customers are out of the list", async () => {
    await service().send({ ...ok, expectedCount: 3 }, "u");
    assert.equal((await service().preview(FROM, BEFORE)).candidates, 0);
    await assert.rejects(
      service().send({ ...ok, expectedCount: 3 }, "u"),
      ConflictException,
    );
    assert.equal(sent.length, 3);
  });

  it("one failed mail does not stop the rest, is named by customer number and kind without the error's text, and stays out of 'sent'", async () => {
    failFor.add("c2@a.test");
    const r = await service().send({ ...ok, expectedCount: 3 }, "u");
    assert.deepEqual([r.requested, r.sent], [3, 2]);
    assert.deepEqual(r.failed, [{ customerNumber: "VEVO-c2", kind: "Error" }]);
    assert.ok(!JSON.stringify(r).includes("secret detail"));
    // the failed customer has a row without a sent time, so the next run tries it again
    assert.equal(
      repo.recorded.find((row) => row.customerId === "c2")!.sentAt,
      null,
    );
    failFor.clear();
    const p = await service().preview(FROM, BEFORE);
    assert.deepEqual(
      p.list.map((l) => l.customerNumber),
      ["VEVO-c2"],
    );
  });

  it("answers 404 with the card off, and sends nothing", async () => {
    await assert.rejects(
      service({}).send({ ...ok, expectedCount: 3 }, "u"),
      NotFoundException,
    );
    assert.equal(sent.length, 0);
  });
});

describe("two sends at once, a retry after a time-out, and a failed mail's retry: every customer gets exactly one mail", () => {
  it("two sends at the same time on the same window mail each customer once (the loser leaves the customer to the winner)", async () => {
    const results = await Promise.all([
      service().send({ ...ok, expectedCount: 3 }, "u1"),
      service().send({ ...ok, expectedCount: 3 }, "u2"),
    ]);
    const recipients = sent.map((m) => m.to[0]).sort();
    assert.deepEqual(
      recipients,
      ["c1@a.test", "c2@a.test", "c3@a.test"],
      "one mail per customer, none twice",
    );
    assert.equal(results[0].sent + results[1].sent, 3);
    assert.equal(
      results[0].skipped + results[1].skipped,
      3,
      "what one did not take, the other did",
    );
    assert.equal(repo.recorded.length, 3, "one reservation row per customer");
  });

  it("a send repeated after a time-out, while the first still runs, does not send again what the first holds", async () => {
    const first = service().send({ ...ok, expectedCount: 3 }, "u1");
    // the client gave up and asked again at once: the list now is the same, so the count is right
    const retry = service().send({ ...ok, expectedCount: 3 }, "u1");
    await Promise.all([first, retry]);
    assert.equal(sent.length, 3);
  });

  it("a customer whose mail failed is held for a while (an immediate retry skips it), and taken over once the claim expired", async () => {
    failFor.add("c2@a.test");
    await service().send({ ...ok, expectedCount: 3 }, "u");
    failFor.clear();
    const row = repo.recorded.find((r) => r.customerId === "c2")!;
    assert.equal(row.sentAt, null);
    const immediate = await service().send({ ...ok, expectedCount: 1 }, "u");
    assert.deepEqual([immediate.sent, immediate.skipped], [0, 1]);
    // the claim ages past the expiry: the next send takes it over and mails the customer
    row.requestedAt = new Date(
      Date.now() - (WALLET_REFRESH_CLAIM_MINUTES + 1) * 60_000,
    );
    const later = await service().send({ ...ok, expectedCount: 1 }, "u");
    assert.deepEqual([later.sent, later.skipped], [1, 0]);
    assert.equal(sent.filter((m) => m.to[0] === "c2@a.test").length, 1);
    assert.ok(row.sentAt, "marked sent now");
  });
});

describe("without the Wallet there is no button: the count and the send are not offered", () => {
  it("answers 409 by name for both, and sends nothing, when the Wallet is off or Apple is not set up", async () => {
    appleReady = false;
    await assert.rejects(service().preview(FROM, BEFORE), ConflictException);
    await assert.rejects(
      service().send({ ...ok, expectedCount: 3 }, "u"),
      ConflictException,
    );
    assert.deepEqual([sent.length, repo.recorded.length], [0, 0]);
    await assert.rejects(
      service().preview(FROM, BEFORE),
      /Wallet ki van kapcsolva/,
    );
  });
});
