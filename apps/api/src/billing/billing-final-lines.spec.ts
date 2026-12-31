import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  finalDraftLinesOf,
  finalLineOfQuoteItem,
  quoteBasisFrom,
  finalInvoiceNoticeOf,
  finalLinesSource,
  type MilestoneRow,
  type QuoteBasis,
  type QuoteItemRow,
} from "./billing-final-lines.js";
import { finalDraftStale } from "./billing-documents.service.js";

/**
 * A VÉGSZÁMLA TÉTELEI AZ AJÁNLATBÓL (kártya 2650d371). MI PIROSÍT: ha egy mérföldkő nem az ELFOGADOTT verzión is alapot adna; ha egy
 * opcionális tétel, amit az elfogadó NEM kért, a végszámlára kerülne (vagy egy kért kimaradna); ha az ajánlat sorrendje felborulna; ha a
 * 100%-os (teljes ellenértékű) mérföldkő is az ajánlat tételeit használná; ha az ajánlat-sor termékhez vagy variánshoz kötve menne
 * (a kiállításkor készletet mozgatna).
 */
const d = (value: string) => new Prisma.Decimal(value);

const milestone = (over: Partial<MilestoneRow> = {}): MilestoneRow => ({
  percent: d("60"),
  versionId: "v2",
  versionNumber: 2,
  amended: false,
  quote: { quoteNumber: "AJ-2026-0015", acceptedVersionId: "v2" },
  otherProformaMilestones: 0,
  ...over,
});

const item = (
  id: string,
  name: string,
  over: Partial<QuoteItemRow> = {},
): QuoteItemRow => ({
  id,
  name,
  isOptional: false,
  replacesItemId: null,
  quantity: d("1"),
  unit: "db",
  unitNetPrice: d("1000"),
  vatRatePercent: d("27"),
  ...over,
});

describe("quoteBasisFrom", () => {
  it("the accepted version's items in the quote's order, with the optional ones the customer asked for", () => {
    const basis = quoteBasisFrom(
      milestone(),
      ["opt-yes"],
      [
        item("a", "Akvárium"),
        item("opt-no", "Világítás", { isOptional: true }),
        item("opt-yes", "Szűrő", { isOptional: true }),
        item("b", "Szállítás"),
      ],
    );
    assert.ok(basis);
    assert.equal(basis.quoteNumber, "AJ-2026-0015");
    assert.equal(basis.percent.toString(), "60");
    assert.deepEqual(
      basis.items.map((i) => i.name),
      ["Akvárium", "Szűrő", "Szállítás"],
    );
  });

  // KIVÁLTOTT TÉTEL (card 2540d9d4): a végszámla alapja is a kiváltott sor nélkül számol; MI PIROSÍT: ha a kiváltott sor a számlán marad
  it("a chosen optional item that replaces a line takes its place on the invoice basis, in the quote's order", () => {
    const items = [
      item("a", "Akvárium"),
      item("b", "Régi szűrő"),
      item("opt", "Új szűrő", { isOptional: true, replacesItemId: "b" }),
      item("c", "Szállítás"),
    ];
    const chosen = quoteBasisFrom(milestone(), ["opt"], items);
    assert.deepEqual(
      chosen?.items.map((i) => i.name),
      ["Akvárium", "Új szűrő", "Szállítás"],
    );
    const notChosen = quoteBasisFrom(milestone(), [], items);
    assert.deepEqual(
      notChosen?.items.map((i) => i.name),
      ["Akvárium", "Régi szűrő", "Szállítás"],
    );
  });

  it("carries the number of the quote's other proforma milestones", () => {
    const basis = quoteBasisFrom(
      milestone({ otherProformaMilestones: 2 }),
      [],
      [item("a", "Akvárium")],
    );
    assert.equal(basis?.otherProformaMilestones, 2);
  });

  it("a milestone on a version that is not the accepted one gives no basis", () => {
    assert.equal(
      quoteBasisFrom(
        milestone({
          quote: { quoteNumber: "AJ-2026-0015", acceptedVersionId: "v3" },
        }),
        [],
        [item("a", "Akvárium")],
      ),
      null,
    );
    assert.equal(
      quoteBasisFrom(
        milestone({
          quote: { quoteNumber: "AJ-2026-0015", acceptedVersionId: null },
        }),
        [],
        [item("a", "Akvárium")],
      ),
      null,
    );
  });
});

describe("finalLinesSource", () => {
  const items = [
    {
      name: "Akvárium",
      quantity: d("1"),
      unit: "db",
      unitNetPrice: d("1000"),
      vatRatePercent: d("27"),
    },
  ];
  const basis = (
    percent: string,
    over: Partial<QuoteBasis> = {},
  ): QuoteBasis => ({
    quoteNumber: "AJ-2026-0015",
    versionId: "v2",
    versionNumber: 2,
    amended: true,
    percent: d(percent),
    items,
    otherProformaMilestones: 0,
    ...over,
  });

  it("a milestone below 100 percent with no other proforma milestone uses the quote's items", () => {
    for (const percent of ["60", "99.99"]) {
      const source = finalLinesSource(basis(percent));
      assert.equal(source.kind, "QUOTE", percent);
      if (source.kind === "QUOTE") assert.deepEqual(source.items, items);
    }
  });

  // Balázs, 2026-12-15 12:17 UTC: the items added since the proforma go onto the final invoice by themselves. WHAT TURNS THIS RED: a 100%
  // final invoice that drops the added items, or one that changes when nothing changed (the rounding the proforma made, barracuda #2847).
  it("100 percent with the proforma's lines: no change, no extra line; an added item, a difference line on its VAT rate", () => {
    const proformaOf = (lines: Array<[string, string]>) =>
      lines.map(([net, rate]) => ({ net: d(net), vatRatePercent: d(rate) }));
    // the proforma the 100% milestone made from these items: one line per rate, the rate's net
    assert.deepEqual(
      finalLinesSource(basis("100"), proformaOf([["1000", "27"]])),
      { kind: "PROFORMA" },
    );
    const added = [
      ...items,
      {
        name: "Világítás",
        quantity: d("2"),
        unit: "db",
        unitNetPrice: d("2000"),
        vatRatePercent: d("27"),
      },
      {
        name: "Könyv",
        quantity: d("1"),
        unit: "db",
        unitNetPrice: d("3000"),
        vatRatePercent: d("5"),
      },
    ];
    const source = finalLinesSource(
      basis("100", { items: added, versionNumber: 3 }),
      proformaOf([["1000", "27"]]),
    );
    assert.equal(source.kind, "PROFORMA_AND_CHANGES");
    if (source.kind === "PROFORMA_AND_CHANGES")
      assert.deepEqual(
        source.changes.map((l) => [
          l.description,
          l.quantity,
          l.unitNet,
          l.vatRatePercent,
        ]),
        [
          ["Módosítás a díjbekérő óta, AJ-2026-0015 v3", "1", "4000", "27"],
          ["Módosítás a díjbekérő óta, AJ-2026-0015 v3", "1", "3000", "5"],
        ],
      );
    // NOT amended (no AMENDMENT acceptance): a proforma edited by hand differs from the items, but that is no added item, and the
    // 100% final invoice keeps the proforma's lines as before (acrobot, before #3514 went out)
    assert.deepEqual(
      finalLinesSource(
        basis("100", { items: added, amended: false }),
        proformaOf([["1000", "27"]]),
      ),
      { kind: "PROFORMA" },
    );
    // a removed item is a negative difference
    const removed = finalLinesSource(
      basis("100", { items: [] }),
      proformaOf([["1000", "27"]]),
    );
    assert.equal(
      removed.kind === "PROFORMA_AND_CHANGES"
        ? removed.changes[0]?.unitNet
        : null,
      "-1000",
    );
  });

  it("a final draft is stale by its recorded version, or (an older draft without one) by an amendment after it was made", () => {
    const made = new Date("2026-12-15T10:00:00Z");
    const basisOf = (lastAmendedAt: Date | null) => ({
      versionId: "v3",
      lastAmendedAt,
    });
    const row = (linesFromQuoteVersionId: string | null) => ({
      linesFromQuoteVersionId,
      createdAt: made,
    });
    assert.equal(finalDraftStale(row("v3"), basisOf(null)), false);
    assert.equal(finalDraftStale(row("v2"), basisOf(null)), true);
    assert.equal(finalDraftStale(row(null), basisOf(null)), false);
    assert.equal(
      finalDraftStale(row(null), basisOf(new Date("2026-12-15T09:00:00Z"))),
      false,
    );
    assert.equal(
      finalDraftStale(row(null), basisOf(new Date("2026-12-15T11:00:00Z"))),
      true,
    );
  });

  it("100 percent or no tie keeps the proforma's items", () => {
    assert.deepEqual(finalLinesSource(basis("100")), { kind: "PROFORMA" });
    assert.deepEqual(finalLinesSource(null), { kind: "PROFORMA" });
  });

  it("another milestone of the quote that already has a proforma: an empty draft, neither the percentage line nor the full items", () => {
    assert.deepEqual(
      finalLinesSource(basis("30", { otherProformaMilestones: 1 })),
      { kind: "EMPTY", reason: "MULTIPLE_ADVANCES" },
    );
    // the closing part with no proforma yet does not count (counted by the store, here it is 0)
    assert.equal(
      finalLinesSource(basis("30", { otherProformaMilestones: 0 })).kind,
      "QUOTE",
    );
  });

  it("a tied quote with no accepted items is refused, but the multiple-advance case is decided first", () => {
    const source = finalLinesSource(basis("60", { items: [] }));
    assert.equal(source.kind, "REFUSED");
    assert.deepEqual(
      finalLinesSource(basis("60", { items: [], otherProformaMilestones: 2 })),
      { kind: "EMPTY", reason: "MULTIPLE_ADVANCES" },
    );
  });
});

describe("finalInvoiceNoticeOf", () => {
  it("only the multiple-advance case has a notice, and it names the reason and what to put on the invoice", () => {
    const notice = finalInvoiceNoticeOf({
      kind: "EMPTY",
      reason: "MULTIPLE_ADVANCES",
    });
    assert.equal(notice?.code, "MULTIPLE_ADVANCES");
    assert.match(notice!.message, /több előleg-mérföldköve van díjbekérővel/);
    assert.match(notice!.message, /még nem kiszámlázott rész/);
    // a szöveg a tényt és a teendőt mondja, NEM a tételek állapotát: olvasáskor számított, egy teljes tételekkel készült vázlaton is megjelenhet
    assert.doesNotMatch(notice!.message, /üresen|üres/);
    for (const source of [
      { kind: "PROFORMA" as const },
      { kind: "QUOTE" as const, items: [] },
      { kind: "REFUSED" as const, message: "x" },
    ])
      assert.equal(finalInvoiceNoticeOf(source), null, source.kind);
  });
});

describe("finalLineOfQuoteItem", () => {
  it("carries the item's name, quantity, unit, net price and VAT rate, with no product link", () => {
    assert.deepEqual(
      finalLineOfQuoteItem(
        item("a", "Akvárium", {
          quantity: d("2.500000"),
          unitNetPrice: d("1234.5000"),
          vatRatePercent: d("5.00"),
        }),
      ),
      {
        productId: null,
        description: "Akvárium",
        quantity: "2.5",
        unit: "db",
        unitNet: "1234.5",
        vatRatePercent: "5",
        discountPercent: null,
        comment: null,
      },
    );
  });
});

describe("finalDraftLinesOf", () => {
  // barracuda, #3614: a draft of the difference lines alone would bill a wrong total; a broken caller fails loudly instead
  it("the difference branch without a proforma throws, it does not return the difference lines alone", () => {
    assert.throws(
      () =>
        finalDraftLinesOf({ kind: "PROFORMA_AND_CHANGES", changes: [] }, null),
      /díjbekérő nélkül/,
    );
    // control: the other branches without a proforma stay empty
    assert.deepEqual(finalDraftLinesOf({ kind: "PROFORMA" }, null), []);
    assert.deepEqual(
      finalDraftLinesOf({ kind: "EMPTY", reason: "MULTIPLE_ADVANCES" }, null),
      [],
    );
  });
});
