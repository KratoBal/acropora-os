import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  autoAdvanceDecision,
  autoAdvanceLineText,
  autoAdvanceMode,
  autoAdvanceRoundText,
  autoAdvanceStartText,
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

/*
  A NAPLÓ, AMIBŐL AZ OBSERVE ELLENŐRIZHETŐ (acrobot 75343). MI PIROSÍT: az indulás nem mondja a módot, vagy egy elírt kapcsoló-értéket
  csendben kikapcsoltnak vesz; a kihagyott díjbekérő sora hiányzik vagy nem mondja az okát; az összesítő nem adja a jelöltek számát
  és a kihagyások okait.
*/
describe("a napló", () => {
  it("the start names the mode, an unknown value, and says nothing for an empty switch", () => {
    assert.equal(
      autoAdvanceStartText(
        { BILLING_AUTO_ADVANCE: "observe" },
        180_000,
        300_000,
      ),
      "auto-advance scheduler started, mode=observe, first round in 3 min, then every 5 min",
    );
    assert.equal(
      autoAdvanceStartText(
        { BILLING_AUTO_ADVANCE: "obsreve" },
        180_000,
        300_000,
      ),
      'auto-advance off: BILLING_AUTO_ADVANCE="obsreve" is not off, observe or on',
    );
    assert.equal(autoAdvanceStartText({}, 180_000, 300_000), null);
  });

  it("a line per proforma, the skipped one with its reason, and the round's summary", () => {
    const lines = [
      { proformaId: "p1", outcome: "SKIPPED", reason: "NOT_PAID" },
      { proformaId: "p2", outcome: "SKIPPED", reason: "NO_FEED" },
      { proformaId: "p3", outcome: "SKIPPED", reason: "NOT_PAID" },
      { proformaId: "p4", outcome: "WOULD_ISSUE", paidOn: "2026-12-16" },
    ];
    assert.equal(
      autoAdvanceLineText("observe", lines[0]!),
      "auto-advance observe p1 SKIPPED NOT_PAID",
    );
    assert.equal(
      autoAdvanceLineText("observe", lines[3]!),
      "auto-advance observe p4 WOULD_ISSUE paidOn=2026-12-16",
    );
    assert.equal(
      autoAdvanceLineText("on", {
        proformaId: "p5",
        outcome: "FAILED",
        error: "A Számlázz.hu-ban már van számla",
      }),
      "auto-advance on p5 FAILED: A Számlázz.hu-ban már van számla",
    );
    assert.equal(
      autoAdvanceRoundText("observe", lines),
      "auto-advance observe round: 4 candidates; WOULD_ISSUE 1; skipped: NO_FEED 1, NOT_PAID 2",
    );
    assert.equal(
      autoAdvanceRoundText("on", []),
      "auto-advance on round: 0 candidates",
    );
  });
});
