import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { WebshopOrderSignalSettleDto } from "./dto/webshop-order-signal-settle.dto.js";
import {
  settlementOf,
  signalsOf,
  type SignalSettlementRow,
} from "./webshop-order-signals.rules.js";

/*
  SIGNALS SETTLED BY HAND (card 95d0169f). RED when: a signal is missing or raised for nothing; the basis does not move with the fact it
  stands for (then a new trouble stays silent), or moves without it (then a settled one comes back); another signal's settling counts; a
  settling without a real reason is taken.
*/
describe("the signals that may be settled by hand", () => {
  const none = {
    placementLetterMissing: null,
    unpaid: null,
    invoiceMissing: false,
    lastCancelledInvoiceId: null,
  };

  it("each stands on the fact its settling is about", () => {
    assert.deepEqual(signalsOf(none), []);
    assert.deepEqual(
      signalsOf({ ...none, lastCancelledInvoiceId: "inv_1" }),
      [],
    );
    // whichever way the letter is missing, it is one fact: the buyer has not got it
    for (const placementLetterMissing of [
      "queue",
      "letter",
      "unknown",
    ] as const)
      assert.deepEqual(signalsOf({ ...none, placementLetterMissing }), [
        { signal: "placement_letter", basis: "unsent" },
      ]);
    assert.deepEqual(
      signalsOf({ ...none, unpaid: "transfer", invoiceMissing: true }),
      [
        { signal: "pickup_unpaid", basis: "transfer" },
        { signal: "invoice", basis: "none" },
      ],
    );
    assert.deepEqual(
      signalsOf({
        ...none,
        invoiceMissing: true,
        lastCancelledInvoiceId: "inv_1",
      }),
      [{ signal: "invoice", basis: "inv_1" }],
    );
  });

  it("a settling covers its own signal on its own basis, the newest one first", () => {
    const row = (
      signal: SignalSettlementRow["signal"],
      basis: string,
      reason: string,
    ): SignalSettlementRow => ({
      orderId: "order_1",
      signal,
      basis,
      reason,
      by: "Kis Anna",
      at: "2026-12-30T10:00:00.000Z",
    });
    const rows = [
      row("invoice", "none", "visszahozták"),
      row("pickup_unpaid", "transfer", "pénztárnál fizetett"),
      row("pickup_unpaid", "transfer", "régebbi"),
    ];
    assert.deepEqual(
      settlementOf({ signal: "pickup_unpaid", basis: "transfer" }, rows),
      {
        by: "Kis Anna",
        at: "2026-12-30T10:00:00.000Z",
        reason: "pénztárnál fizetett",
      },
    );
    const covers = (
      signal: SignalSettlementRow["signal"],
      basis: string | null,
    ) => !!settlementOf({ signal, basis }, rows);
    assert.equal(covers("pickup_unpaid", "balance"), false);
    assert.equal(covers("invoice", "inv_1"), false);
    assert.equal(covers("placement_letter", null), false);
    // taken back: an older settling does not come alive under it, a newer one counts
    const back = {
      ...row("pickup_unpaid", "transfer", ""),
      reopened: true as const,
    };
    const at = { signal: "pickup_unpaid", basis: "transfer" } as const;
    assert.equal(settlementOf(at, [back, ...rows]), undefined);
    assert.equal(
      settlementOf({ ...at, basis: null }, [back, ...rows]),
      undefined,
    );
    assert.equal(
      settlementOf(at, [row("pickup_unpaid", "transfer", "mégis"), back])
        ?.reason,
      "mégis",
    );
    // how it stands now is unknown: nothing shows that it changed
    assert.equal(covers("pickup_unpaid", null), true);
  });

  it("a settling needs a known signal and a reason of its own, not blanks", async () => {
    const wrong = async (over: Record<string, unknown>) =>
      (
        await validate(
          plainToInstance(WebshopOrderSignalSettleDto, {
            signal: "pickup_unpaid",
            basis: "transfer",
            reason: "A pénztárnál fizetett",
            ...over,
          }),
        )
      ).map((error) => error.property);
    assert.deepEqual(await wrong({}), []);
    assert.deepEqual(await wrong({ signal: "anything" }), ["signal"]);
    assert.deepEqual(await wrong({ basis: undefined }), ["basis"]);
    for (const reason of ["ok", "   rendben   ", "x".repeat(501), undefined])
      assert.deepEqual(await wrong({ reason }), ["reason"], String(reason));
  });
});
