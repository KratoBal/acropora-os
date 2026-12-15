import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatDaysAgo,
  formatForint,
  looksLikePhone,
  parseForint,
  parseQuantity,
  readSourcingTabPage,
  SOURCING_LOAD_FAILED_TEXT,
  sourcingCreateInput,
  sourcingDelay,
  sourcingEmptyText,
  sourcingItemSubject,
  sourcingLeadItem,
  sourcingNextStepText,
  sourcingProgressText,
  sourcingPriceText,
  sourcingQuotedTotal,
  sourcingStepNeedsPanel,
  sourcingTabSources,
  type SourcingCreateItemForm,
} from "./presentation";
import type { SourcingRequestItemView, SourcingRequestSummary } from "./types";

function item(
  fields: Partial<SourcingRequestItemView> = {},
): SourcingRequestItemView {
  return {
    id: "i1",
    position: 1,
    product: null,
    description: "Acropora millepora",
    species: null,
    size: null,
    quantity: 1,
    supplier: null,
    supplierName: null,
    purchasePrice: null,
    quotedPrice: null,
    expectedArrivalOn: null,
    status: "NEW",
    statusChangedAt: "2026-12-10T09:00:00Z",
    lostReason: null,
    lostNote: null,
    overdue: false,
    stale: false,
    ...fields,
  };
}

function request(
  items: SourcingRequestItemView[],
  fields: Partial<SourcingRequestSummary> = {},
): SourcingRequestSummary {
  return {
    id: "r1",
    customer: null,
    contactName: "Kiss Anna",
    contactPhone: null,
    contactEmail: null,
    channel: "PHONE",
    receivedAt: "2026-12-10T09:00:00Z",
    owner: null,
    note: null,
    open: true,
    overdue: false,
    turn: "MINE",
    attention: false,
    items,
    updatedAt: "2026-12-10T09:00:00Z",
    ...fields,
  };
}

// 2026-12-15 10:00 in Budapest
const NOW = new Date("2026-12-15T09:00:00Z");

describe("a beszerzési lista telefonos szövegei", () => {
  it("a sor a megérkezett tételt mutatja, nem az újat (a web szabálya, #3499)", () => {
    const fresh = item({ id: "new", status: "NEW" });
    const arrived = item({ id: "arrived", status: "ARRIVED" });
    assert.equal(sourcingLeadItem(request([fresh, arrived])).id, "arrived");
    // a late item comes before an arrived one
    const late = item({
      id: "late",
      status: "ORDERED",
      overdue: true,
      expectedArrivalOn: "2026-12-12",
    });
    assert.equal(sourcingLeadItem(request([fresh, arrived, late])).id, "late");
  });

  it("a késés és a mozdulatlanság piros szövege a szerver jelzőiből jön", () => {
    assert.deepEqual(
      sourcingDelay(
        item({
          status: "ORDERED",
          overdue: true,
          expectedArrivalOn: "2026-12-13",
        }),
        NOW,
      ),
      { text: "2 napja késik", action: "Kérdezz rá a szállítónál" },
    );
    assert.deepEqual(
      sourcingDelay(
        item({
          status: "PRICE_GIVEN",
          stale: true,
          statusChangedAt: "2026-12-12T08:00:00Z",
        }),
        NOW,
      ),
      { text: "3 napja nem mozdult", action: "Kérdezz rá a vevőnél" },
    );
    // no flag, no red line: the phone does not count the dates itself
    assert.equal(
      sourcingDelay(
        item({ status: "ORDERED", expectedArrivalOn: "2026-12-01" }),
        NOW,
      ),
      null,
    );
  });

  it("a következő lépés: a lezárt az okát, a megrendelt a napot mondja", () => {
    assert.equal(
      sourcingNextStepText(
        item({ status: "LOST", lostReason: "BOUGHT_ELSEWHERE" }),
      ),
      "Nem valósult meg: máshol vette",
    );
    assert.equal(
      sourcingNextStepText(
        item({ status: "ORDERED", expectedArrivalOn: "2026-12-18" }),
      ),
      "Várható: dec. 18.",
    );
    assert.equal(
      sourcingNextStepText(item({ status: "ARRIVED" })),
      "Szólj a vevőnek",
    );
  });

  it("a lépéssáv szövege: hányadik a nyolcból, és mi jön", () => {
    assert.equal(
      sourcingProgressText(item({ status: "ARRIVED" })),
      "6 / 8 · Megérkezett. Következő: szólj a vevőnek.",
    );
    assert.equal(
      sourcingProgressText(item({ status: "HANDED_OVER" })),
      "8 / 8 · Átadva.",
    );
  });

  it("a tárgy a terméket, a szöveget vagy a fajt mondja, a mennyiséggel", () => {
    assert.equal(
      sourcingItemSubject(
        item({
          description: null,
          species: "Zebrasoma",
          size: "M",
          quantity: 2,
        }),
      ),
      "Zebrasoma, M (2 db)",
    );
  });

  it("az összeg a nem lezárt tételek mondott ára", () => {
    assert.equal(
      sourcingQuotedTotal([
        item({ quotedPrice: 12000 }),
        item({ quotedPrice: 5000, status: "LOST", lostReason: "OTHER" }),
        item({ quotedPrice: 3000 }),
      ]),
      15000,
    );
    assert.equal(sourcingQuotedTotal([item()]), null);
    assert.equal(formatForint(1234567), "1 234 567 Ft");
    assert.equal(formatForint(2400), "2 400 Ft");
  });

  // Luca, 2026-12-15 ("nem szorozza fel"): a price is per piece; WHAT TURNS THIS RED: a total or a card without the counts
  it("az ár darabár: a három darab 12 000-ért 36 000 az összegben és a kártyán", () => {
    assert.equal(
      sourcingQuotedTotal([
        item({ quotedPrice: 12000, quantity: 3 }),
        item({ quotedPrice: 5000 }),
      ]),
      41000,
    );
    assert.equal(
      sourcingPriceText({ quantity: 3 }, 12000),
      "12 000 Ft/db · 3 db: 36 000 Ft",
    );
    assert.equal(sourcingPriceText({ quantity: 1 }, 12000), "12 000 Ft");
    assert.equal(sourcingPriceText({ quantity: 3 }, null), null);
  });

  it("ma, tegnap, N napja a bolt naptári napjai szerint", () => {
    assert.equal(formatDaysAgo("2026-12-15T06:00:00Z", NOW), "ma");
    // 23:30 UTC on the 13th is the 14th in Budapest
    assert.equal(formatDaysAgo("2026-12-13T23:30:00Z", NOW), "tegnap");
    assert.equal(formatDaysAgo("2026-12-11T10:00:00Z", NOW), "4 napja");
  });
});

describe("a gyors felvétel", () => {
  const row = (what: string, more: Partial<SourcingCreateItemForm> = {}) => ({
    what,
    quantity: 1,
    quotedPrice: null,
    purchasePrice: null,
    ...more,
  });

  it("a beírt telefonszám a telefon mezőbe is megy, a név helyén áll", () => {
    assert.deepEqual(
      sourcingCreateInput({
        customer: null,
        who: " +36 30 123 4567 ",
        channel: "MESSENGER_PRIVATE",
        items: [row(" Euphyllia ", { purchasePrice: 9000 })],
      }),
      {
        channel: "MESSENGER_PRIVATE",
        contactName: "+36 30 123 4567",
        contactPhone: "+36 30 123 4567",
        items: [
          {
            description: "Euphyllia",
            quantity: 1,
            quotedPrice: null,
            purchasePrice: 9000,
          },
        ],
      },
    );
  });

  it("a választott vevő az azonosítójával megy, név nélkül", () => {
    const input = sourcingCreateInput({
      customer: { id: "c1", displayName: "Nagy Béla" },
      who: "nagy",
      channel: "IN_STORE",
      items: [row("Tridacna", { quotedPrice: 24000 })],
    });
    assert.equal(input.customerId, "c1");
    assert.equal("contactName" in input, false);
  });

  it("több tétel az űrlap sorrendjében megy, mindegyik a saját darabszámával (beszerzes-kep)", () => {
    const input = sourcingCreateInput({
      customer: null,
      who: "Kitalált Péter",
      channel: "IN_STORE",
      items: [
        row("Zoanthus", { quantity: 3 }),
        row(" Kitalált só ", { quantity: 2 }),
      ],
    });
    assert.deepEqual(
      input.items.map((item) => [item.description, item.quantity]),
      [
        ["Zoanthus", 3],
        ["Kitalált só", 2],
      ],
    );
  });

  it("a darabszám egész, 1 és 100 000 között; minden más undefined", () => {
    assert.equal(parseQuantity("3"), 3);
    assert.equal(parseQuantity(" 12 "), 12);
    assert.equal(parseQuantity("100000"), 100000);
    assert.equal(parseQuantity("0"), undefined);
    assert.equal(parseQuantity(""), undefined);
    assert.equal(parseQuantity("2,5"), undefined);
    assert.equal(parseQuantity("100001"), undefined);
  });

  it("az ár egész forint; az üres null, a nem szám undefined", () => {
    assert.equal(parseForint("24 000 Ft"), 24000);
    assert.equal(parseForint(""), null);
    assert.equal(parseForint("24,5"), undefined);
    assert.equal(looksLikePhone("06-30/123-4567"), true);
    assert.equal(looksLikePhone("Kiss Anna"), false);
  });
});

describe("a lista lapozása és állapotai", () => {
  it("a Rám vár előbb a későket, aztán a többit olvassa, rés nélkül", async () => {
    const sources = sourcingTabSources("MINE");
    assert.deepEqual(sources, [
      { turn: "MINE", attention: true },
      { turn: "MINE", attention: false },
    ]);
    const pages: Record<
      string,
      { items: string[]; nextCursor: string | null }
    > = {
      "0:": { items: ["late1"], nextCursor: null },
      "1:": { items: ["a", "b"], nextCursor: "c2" },
      "1:c2": { items: ["c"], nextCursor: null },
    };
    const calls: string[] = [];
    const fetchPage = async (source: number, cursor: string | null) => {
      const key = `${source}:${cursor ?? ""}`;
      calls.push(key);
      return pages[key]!;
    };
    const first = await readSourcingTabPage(
      sources,
      { source: 0, cursor: null },
      fetchPage,
    );
    assert.deepEqual(first.items, ["late1", "a", "b"]);
    assert.deepEqual(first.next, { source: 1, cursor: "c2" });
    const second = await readSourcingTabPage(sources, first.next!, fetchPage);
    assert.deepEqual(second, { items: ["c"], next: null });
    assert.deepEqual(calls, ["0:", "1:", "1:c2"]);
    assert.deepEqual(sourcingTabSources("ALL"), [{}]);
  });

  it("az üres lista és a betöltési hiba két külön mondat (Picasso)", () => {
    const empty = sourcingEmptyText("MINE", false);
    assert.equal(empty.title, "Nincs teendőd.");
    assert.notEqual(empty.text, SOURCING_LOAD_FAILED_TEXT);
    assert.match(
      SOURCING_LOAD_FAILED_TEXT,
      /nem azt jelenti, hogy nincs teendőd/,
    );
    assert.equal(sourcingEmptyText("MINE", true).title, "Nincs találat.");
  });

  it("az árat, a napot és az okot kérő lépés panelt nyit, a többi azonnal megy", () => {
    assert.equal(sourcingStepNeedsPanel(item(), "RESEARCHING"), false);
    assert.equal(sourcingStepNeedsPanel(item(), "PRICE_GIVEN"), true);
    assert.equal(sourcingStepNeedsPanel(item(), "ORDERED"), true);
    assert.equal(sourcingStepNeedsPanel(item(), "LOST"), true);
    // a jump past PRICE_GIVEN without a told price asks for it
    assert.equal(sourcingStepNeedsPanel(item(), "ACCEPTED"), true);
    assert.equal(
      sourcingStepNeedsPanel(item({ quotedPrice: 1000 }), "ACCEPTED"),
      false,
    );
  });
});
