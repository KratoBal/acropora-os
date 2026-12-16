import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  autoAdvanceDecision,
  autoAdvanceMode,
  type AutoAdvanceCandidate,
} from "./proforma-auto-advance.rules.js";

/**
 * A KIFIZETETT DÍJBEKÉRŐ AUTOMATIKUS ELŐLEGSZÁMLÁJÁNAK DÖNTÉSE (kártya ac1ac9b8). MI PIROSÍT: a kapcsoló üresen vagy ismeretlen
 * értékkel nem "off"; egy részben fizetett, sztornózott, más pénznemű, más bruttójú vagy feed nélküli díjbekérőből kiállítana; a
 * tűrésen belül fizetettet nem állítaná ki; a 30 napnál régebbi fizetésből kiállítana; a teljesítés nem a fizetés napja.
 */
const TODAY = "2026-12-16";
const candidate = (
  feed: Partial<NonNullable<AutoAdvanceCandidate["feed"]>> | null = {},
): AutoAdvanceCandidate => ({
  proformaId: "p1",
  invoiceNumber: "E-CRPR-2026-1",
  currency: "HUF",
  grossAmount: "1121819.00",
  feed:
    feed === null
      ? null
      : {
          paymentsKnown: true,
          paidAmount: "1121819.00",
          grossAmount: "1121819.00",
          currency: "HUF",
          cancelled: false,
          lastPaymentDate: "2026-12-15",
          ...feed,
        },
});

describe("a kapcsoló", () => {
  it("off unless exactly observe or on", () => {
    assert.equal(autoAdvanceMode({}), "off");
    assert.equal(autoAdvanceMode({ BILLING_AUTO_ADVANCE: "" }), "off");
    assert.equal(autoAdvanceMode({ BILLING_AUTO_ADVANCE: "true" }), "off");
    assert.equal(autoAdvanceMode({ BILLING_AUTO_ADVANCE: " On " }), "on");
    assert.equal(
      autoAdvanceMode({ BILLING_AUTO_ADVANCE: "observe" }),
      "observe",
    );
  });
});

describe("a döntés", () => {
  it("a paid proforma is issued, fulfilled on the payment day", () => {
    assert.deepEqual(autoAdvanceDecision(candidate(), TODAY), {
      kind: "issue",
      paidOn: "2026-12-15",
    });
  });

  it("paid within the forint tolerance is paid", () => {
    assert.equal(
      autoAdvanceDecision(candidate({ paidAmount: "1121818.00" }), TODAY).kind,
      "issue",
    );
  });

  it("each reason to wait", () => {
    for (const [feed, reason] of [
      [null, "NO_FEED"],
      [{ paidAmount: "500000.00" }, "NOT_PAID"],
      [{ paidAmount: "0.00", lastPaymentDate: null }, "NOT_PAID"],
      [{ paymentsKnown: false }, "NOT_PAID"],
      [{ cancelled: true }, "CANCELLED"],
      [{ currency: "EUR" }, "OTHER_CURRENCY"],
      [{ grossAmount: "1121820.00" }, "AMOUNT_DIFFERS"],
      [{ lastPaymentDate: "2026-11-15" }, "TOO_OLD"],
    ] as const)
      assert.deepEqual(
        autoAdvanceDecision(candidate(feed), TODAY),
        { kind: "skip", reason },
        JSON.stringify(feed),
      );
  });

  it("the window's last day still issues", () => {
    assert.equal(
      autoAdvanceDecision(candidate({ lastPaymentDate: "2026-11-16" }), TODAY)
        .kind,
      "issue",
    );
  });
});
