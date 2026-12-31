import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthenticatedUser, WebshopOrderDetail } from "@acropora/types";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { MedusaAdminHttpError } from "../../integrations/medusa/medusa-admin.client.js";
import type { MedusaAdminClient } from "../../integrations/medusa/medusa-admin.client.js";
import { WebshopSentBackSettleDto } from "./dto/webshop-order-sent-back.dto.js";
import { WebshopOrderEditsService } from "./webshop-order-edits.service.js";
import {
  SENT_BACK_NOTES_KEY,
  sentBackRefundsOf,
} from "./webshop-order-sent-back.rules.js";
import type { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import type { WebshopOrdersService } from "./webshop-orders.service.js";

/*
  A CARD REFUND THE BANK SENT BACK, SETTLED BY A PERSON (card a8daad20). RED when: half a note is shown, or a whole one is not; an earlier settling is lost; a note of an
  older shop release looks settleable; the journal gets a row about a settling the shop refused; the shop is asked about a note the page no
  longer shows as it stands; the WHO comes from the request; an answer nobody gave is taken for one.
*/
const NOTE = {
  refund_id: "ref_1",
  stripe_id: "re_1",
  payment_id: "pay_1",
  amount: 8900,
  shared: false,
  at: "2026-12-29T03:50:00.000Z",
  covered: false,
};
const SETTLED = {
  how: "transferred",
  amount: 8900,
  at: "2026-12-30T10:00:00.000Z",
  by: "Kiss Anna",
  reason: "Átutaltam 12-30-án",
};
const REF = { refundId: "ref_1", stripeId: "re_1", covered: false };

describe("the shop's notes on the order", () => {
  const of = (...notes: unknown[]) =>
    sentBackRefundsOf({ [SENT_BACK_NOTES_KEY]: notes });

  it("reads each whole note, its state and its settling", () => {
    const { covered: _covered, ...old } = NOTE;
    const shown = {
      refundId: "ref_1",
      stripeId: "re_1",
      amount: 8900,
      shared: false,
    };
    assert.deepEqual(of(NOTE, { ...NOTE, shared: true, covered: true }, old), [
      { ...shown, covered: false },
      { ...shown, shared: true, covered: true },
      // an older shop release: no state, so no button either
      shown,
    ]);
    assert.deepEqual(of({ ...NOTE, settled: SETTLED }), [
      { ...shown, covered: false, settled: SETTLED },
    ]);
  });

  it("an earlier settling stays with the note that speaks again, and money that went back twice is told", () => {
    const back = { ...SETTLED, how: "at_stripe" };
    for (const covered of [true, false]) {
      const [one] = of({
        ...NOTE,
        covered,
        settled_before: [SETTLED, null, { ...SETTLED, how: "else" }, back],
        // about a settling that no longer stands
        even_at_stripe: "2026-12-30T11:00:00.000Z",
      });
      assert.equal(one!.settled, undefined);
      assert.deepEqual(one!.settledBefore, [SETTLED, back]);
      assert.equal(one!.evenAtStripe, undefined);
    }
    const [twice] = of({ ...NOTE, settled: SETTLED, even_at_stripe: "x" });
    assert.equal(twice!.evenAtStripe, true);
    assert.equal("settledBefore" in twice!, false);
  });

  it("nothing to read is nothing to show, and half a note is left out", () => {
    for (const metadata of [
      null,
      undefined,
      {},
      { [SENT_BACK_NOTES_KEY]: "x" },
    ])
      assert.deepEqual(sentBackRefundsOf(metadata), []);
    assert.deepEqual(
      of(
        null,
        { ...NOTE, amount: 0 },
        { ...NOTE, refund_id: undefined },
        { ...NOTE, stripe_id: "" },
      ),
      [],
    );
    // an answer this version does not know does not settle anything
    assert.equal(
      of({ ...NOTE, settled: { ...SETTLED, how: "else" } })[0]!.settled,
      undefined,
    );
  });
});

describe("settling it", () => {
  const USER = { id: "user_7", displayName: "Kiss Anna" } as AuthenticatedUser;
  const setup = (
    note: Record<string, unknown>,
    answer: { already: boolean } | Error = { already: false },
  ) => {
    const steps: [string, ...unknown[]][] = [];
    const orders = {
      detail: async () =>
        ({
          sentBackRefunds: sentBackRefundsOf({ [SENT_BACK_NOTES_KEY]: [note] }),
        }) as WebshopOrderDetail,
      adminClient: async () =>
        ({
          changeSentBackRefund: async (...args: unknown[]) => {
            steps.push(["shop", ...args]);
            if (answer instanceof Error) throw answer;
            return answer;
          },
        }) as unknown as MedusaAdminClient,
    } as unknown as WebshopOrdersService;
    const repository = {
      recordOrderEdit: async (input: unknown) =>
        void steps.push(["journal", input]),
    } as unknown as WebshopOrdersRepository;
    return { steps, service: new WebshopOrderEditsService(orders, repository) };
  };
  const input = { ...REF, how: "transferred", reason: SETTLED.reason } as const;
  const shopNote = { refund_id: "ref_1", stripe_id: "re_1", covered: false };

  it("the shop first, with the signed-in user's name, then the journal", async () => {
    const { steps, service } = setup(NOTE);
    await service.settleSentBackRefund(
      "order_1",
      { ...input, by: "Valaki Más" } as never,
      USER,
    );
    const before = { ...REF, amount: 8900, shared: false };
    assert.deepEqual(steps, [
      [
        "shop",
        "order_1",
        {
          ...shopNote,
          action: "settle",
          how: "transferred",
          reason: SETTLED.reason,
          by: "Kiss Anna",
        },
      ],
      [
        "journal",
        {
          userId: "user_7",
          orderId: "order_1",
          action: "sent-back-refund-settled",
          before,
          extra: { how: "transferred", reason: SETTLED.reason },
        },
      ],
    ]);
  });

  it("taken back the same way; what stands already is not asked for again", async () => {
    const settled = setup({ ...NOTE, settled: SETTLED });
    await settled.service.settleSentBackRefund("order_1", input, USER);
    // not `deepEqual(steps, [])`: that would narrow the type to an empty list for the rest
    assert.equal(settled.steps.length, 0);
    await settled.service.reopenSentBackRefund("order_1", REF, USER);
    assert.deepEqual(
      settled.steps.map(([who]) => who),
      ["shop", "journal"],
    );
    assert.deepEqual(settled.steps[0]?.[2], {
      ...shopNote,
      action: "reopen",
    });
    assert.equal(
      (settled.steps[1]?.[1] as { action: string }).action,
      "sent-back-refund-reopened",
    );
    const open = setup(NOTE);
    await open.service.reopenSentBackRefund("order_1", REF, USER);
    assert.deepEqual(open.steps, []);
  });

  it("not as the page showed it: 409, and the shop is not asked", async () => {
    const { covered: _covered, ...old } = NOTE;
    for (const note of [
      { ...NOTE, covered: true },
      { ...NOTE, stripe_id: "re_2" },
      { ...NOTE, refund_id: "ref_2" },
      old,
    ]) {
      const { steps, service } = setup(note);
      await assert.rejects(
        service.settleSentBackRefund("order_1", input, USER),
        { status: 409 },
      );
      assert.deepEqual(steps, []);
    }
  });

  it("the shop refuses, or does not know the call: said, and nothing in the journal; somebody was first: nothing either", async () => {
    for (const [error, status, message] of [
      [
        new MedusaAdminHttpError(
          409,
          JSON.stringify({ message: "Ez a jelzés közben megváltozott." }),
        ),
        409,
        /közben megváltozott/,
      ],
      // the shop was put back on an older release: the note's state stayed, the address is gone
      [
        new MedusaAdminHttpError(404, "Cannot POST /admin/x"),
        409,
        /A rendezés rögzítése nem sikerült/,
      ],
    ] as const) {
      const { steps, service } = setup(NOTE, error);
      await assert.rejects(
        service.settleSentBackRefund("order_1", input, USER),
        (refusal: { status: number; message: string }) => {
          assert.equal(refusal.status, status);
          assert.match(refusal.message, message);
          return true;
        },
      );
      assert.equal(steps.length, 1);
    }
    const second = setup(NOTE, { already: true });
    await second.service.settleSentBackRefund("order_1", input, USER);
    assert.equal(second.steps.length, 1);
  });

  it("the answer, its reason and the note are all asked for", async () => {
    const wrong = async (over: Record<string, unknown>) =>
      (
        await validate(
          plainToInstance(WebshopSentBackSettleDto, { ...input, ...over }),
        )
      ).map((error) => error.property);
    assert.deepEqual(await wrong({}), []);
    for (const how of [undefined, null, "", "else"])
      assert.deepEqual(await wrong({ how }), ["how"], String(how));
    assert.deepEqual(await wrong({ reason: "   rövid   " }), ["reason"]);
    assert.deepEqual(await wrong({ covered: undefined }), ["covered"]);
    assert.deepEqual(await wrong({ refundId: "" }), ["refundId"]);
  });
});
