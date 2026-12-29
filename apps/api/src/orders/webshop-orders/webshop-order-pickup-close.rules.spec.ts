import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { pickupCloseDecision } from "./webshop-order-pickup-close.rules.js";

/*
  A BOLTI ÁTVÉTEL LEZÁRÁSA (acrobot 85698). MI PIROSÍT: ha számla nélkül kérdés nélkül lezár; ha tilt a kimondott választás ellenére; ha számla
  mellett, más lépésnél vagy kiszállított rendelésnél is kérdez, vagy ott nyomot hagy.
*/
const asked = {
  to: "closed" as const,
  storePickup: true,
  invoiceNumber: null,
  withoutInvoice: false,
};

describe("closing a store pickup", () => {
  it("asks when there is no invoice, and says both ways out", () => {
    const decision = pickupCloseDecision(asked);
    assert.equal(decision.kind, "ask");
    assert.match(
      (decision as { sentence: string }).sentence,
      /^Ehhez a rendeléshez nincs számla\. Állítsd ki a számlát, vagy jelöld, hogy a vevő nyugtát kapott/,
    );
  });

  it("goes with the operator's choice, the receipt's number trimmed or left out", () => {
    for (const [given, kept] of [
      [" 2876/00003 ", "2876/00003"],
      ["  ", null],
      [undefined, null],
    ] as const)
      assert.deepEqual(
        pickupCloseDecision({
          ...asked,
          withoutInvoice: true,
          receiptNumber: given,
        }),
        { kind: "without", receiptNumber: kept },
      );
  });

  it("neither asks nor leaves a trace with an invoice, on another step, or for a shipped order", () => {
    for (const other of [
      { invoiceNumber: "ACRW-1" },
      { to: "closed_unsuccessfully" as const },
      { to: "ready_for_pickup" as const },
      { storePickup: false },
    ])
      for (const withoutInvoice of [false, true])
        assert.deepEqual(
          pickupCloseDecision({ ...asked, ...other, withoutInvoice }),
          { kind: "go" },
        );
  });
});
