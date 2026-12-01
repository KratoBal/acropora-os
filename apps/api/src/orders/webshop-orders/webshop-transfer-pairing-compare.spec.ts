import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseArguments } from "./webshop-transfer-pairing-compare.cli.js";
import {
  compareLine,
  compareObserveWithManual,
  readObserveLog,
  type ManualReceipt,
} from "./webshop-transfer-pairing-compare.js";
import { outcomeLine } from "./webshop-transfer-pairing.scheduler.js";
import type { TransferPairingOutcome } from "./webshop-transfer-pairing.service.js";

/*
  AZ S5 OBSERVE-NAPLÓ ÉS A KÉZI RÖGZÍTÉSEK ÖSSZEVETÉSE (kártya d31a66a3, acrobot 64122). MI PIROSÍT: ha a napló sorát nem a valódi
  `outcomeLine` alakjában olvassa; ha egy újraindított folyamat ismételt sora kétszer számít; ha a write-módú vagy az összesítő sor
  kimenetnek számít; ha egy későbbi párosítás nem írja felül ugyanannak a célnak a korábbi átnézését; ha a kategóriák bármelyike
  rossz oldalra esik (összeg centben, nap egyezése); ha a kimenet a közleményt vagy nevet hordozna.
*/
const outcome = (
  over: Partial<TransferPairingOutcome> = {},
): TransferPairingOutcome => ({
  target: "proforma",
  orderId: "order_1",
  number: "D-ACRW-2026/00012",
  expected: "15000",
  currency: "HUF",
  decision: "paired",
  transactions: [{ id: "bt-1", amount: "15000", bookingDate: "2026-12-02" }],
  reason: null,
  written: null,
  ...over,
});
const manual = (over: Partial<ManualReceipt> = {}): ManualReceipt => ({
  target: "proforma",
  orderId: "order_1",
  receivedOn: "2026-12-02",
  amount: "15000.0000",
  currency: "HUF",
  ...over,
});

describe("readObserveLog", () => {
  it("reads the scheduler's own lines behind any log prefix, once per outcome, and skips write mode and the round summary", () => {
    const one = outcomeLine("observe", outcome());
    const two = outcomeLine(
      "observe",
      outcome({ orderId: "order_2", decision: "review", transactions: [] }),
    );
    const text = [
      `[Nest] 1  - 12/02/2026, 10:00:00 AM     LOG [WebshopTransferPairingScheduler] ${one}`,
      `2026-12-02T09:00:00Z ${two}`,
      "WEBSHOP-PAROSITAS mode=observe kor: celok=2 jovairasok=5 olvashatatlan=0 uj=2",
      // the same process restarted: the same outcome again
      `[Nest] 7  - 12/02/2026, 11:00:00 AM     LOG [WebshopTransferPairingScheduler] ${one}`,
      outcomeLine(
        "write",
        outcome({ orderId: "order_3", written: "recorded" }),
      ),
      "valami más sor",
    ].join("\n");
    const read = readObserveLog(text);
    assert.deepEqual(
      read.outcomes.map((o) => o.orderId),
      ["order_1", "order_2"],
    );
    assert.equal(read.unreadLines, 0);
  });

  it("CONTROL: a cut line or a JSON of another shape is counted as unread, never guessed", () => {
    const text = [
      'WEBSHOP-PAROSITAS mode=observe {"target":"proforma","orderId":"o"',
      'WEBSHOP-PAROSITAS mode=observe {"target":"kosar","orderId":"o","decision":"paired","transactions":[]}',
    ].join("\n");
    assert.deepEqual(readObserveLog(text), { outcomes: [], unreadLines: 2 });
  });
});

describe("compareObserveWithManual", () => {
  it("the same amount on the same day agrees; on another day it is named apart", () => {
    assert.equal(
      compareObserveWithManual([outcome()], [manual()]).rows[0]!.category,
      "EGYEZIK",
    );
    assert.equal(
      compareObserveWithManual(
        [outcome()],
        [manual({ receivedOn: "2026-12-03" })],
      ).rows[0]!.category,
      "MAS_NAP",
    );
  });

  it("CONTROL: a different amount (in cents, not in text) is ELTERO_OSSZEG", () => {
    assert.equal(
      compareObserveWithManual([outcome()], [manual({ amount: "15000.01" })])
        .rows[0]!.category,
      "ELTERO_OSSZEG",
    );
  });

  it("a pairing nobody recorded is CSAK_A_GEP; a recording the pairing left for review is CSAK_KEZI with its reason", () => {
    const result = compareObserveWithManual(
      [
        outcome({ orderId: "gep" }),
        outcome({
          orderId: "kezi",
          decision: "review",
          transactions: [],
          reason: "Az utalás összege 14 000 Ft, a díjbekérőé 15 000 Ft.",
        }),
      ],
      [manual({ orderId: "kezi" }), manual({ orderId: "soha" })],
    );
    assert.deepEqual(
      result.rows.map((r) => [r.orderId, r.category, r.reviewReason]),
      [
        ["gep", "CSAK_A_GEP", null],
        [
          "kezi",
          "CSAK_KEZI",
          "Az utalás összege 14 000 Ft, a díjbekérőé 15 000 Ft.",
        ],
        ["soha", "CSAK_KEZI", null],
      ],
    );
    assert.deepEqual(result.counts, {
      EGYEZIK: 0,
      MAS_NAP: 0,
      ELTERO_OSSZEG: 0,
      CSAK_A_GEP: 1,
      CSAK_KEZI: 2,
    });
  });

  it("the advance and the balance of one order are two targets; a later pairing overrides an earlier review of the same target", () => {
    const result = compareObserveWithManual(
      [
        outcome({ decision: "review", transactions: [], reason: "várakozik" }),
        outcome(),
        outcome({
          target: "balance",
          transactions: [
            { id: "bt-2", amount: "35000", bookingDate: "2026-12-05" },
          ],
        }),
      ],
      [
        manual(),
        manual({
          target: "balance",
          amount: "35000",
          receivedOn: "2026-12-05",
        }),
      ],
    );
    assert.deepEqual(
      result.rows.map((r) => [r.target, r.category]),
      [
        ["balance", "EGYEZIK"],
        ["proforma", "EGYEZIK"],
      ],
    );
  });

  it("CONTROL: a review nobody recorded either is no row (nothing happened on either side)", () => {
    assert.deepEqual(
      compareObserveWithManual(
        [outcome({ decision: "review", transactions: [] })],
        [],
      ).rows,
      [],
    );
  });

  it("the printed line carries ids, numbers, amounts and days only", () => {
    const [row] = compareObserveWithManual([outcome()], [manual()]).rows;
    assert.equal(
      compareLine(row!),
      "PAROSITAS-OSSZEVETES EGYEZIK cel=proforma rendeles=order_1 szam=D-ACRW-2026/00012 gep=15000 gep_nap=2026-12-02 kezi=15000.0000 kezi_nap=2026-12-02 HUF",
    );
  });
});

describe("parseArguments", () => {
  it("needs --since, defaults the log to stdin, and refuses a reversed window or an unknown flag", () => {
    assert.deepEqual(
      parseArguments(["--since", "2026-12-01", "--until", "2026-12-08"]),
      { since: "2026-12-01", until: "2026-12-08", log: "-" },
    );
    assert.throws(() => parseArguments([]), /--since is required/);
    assert.throws(
      () => parseArguments(["--since", "2026-12-09", "--until", "2026-12-08"]),
      /after --until/,
    );
    assert.throws(() => parseArguments(["--since", "12/01"]), /YYYY-MM-DD/);
    assert.throws(
      () => parseArguments(["--since", "2026-12-01", "--write"]),
      /unknown argument/,
    );
  });
});
