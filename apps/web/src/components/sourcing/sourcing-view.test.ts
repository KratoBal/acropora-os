import { SOURCING_ITEM_STATUSES } from "@acropora/types";
import { describe, expect, it } from "vitest";

import { sourcingItem, sourcingSummary } from "./sourcing-fixtures.testing";
import {
  formatDaysAgo,
  looksLikePhone,
  parseForint,
  parseQuantity,
  sourcingCreateInput,
  sourcingDelay,
  sourcingLeadItem,
  sourcingLogText,
  sourcingNextStepText,
  sourcingLineAmount,
  sourcingQuotedTotal,
  SOURCING_STATUS_BADGE,
} from "./sourcing-view";

/*
  THE SOURCING SCREENS' WORDS (beszerzes-s2). WHAT TURNS THIS RED: a status without a badge colour; a closed item that
  does not say why (Balázs 22:24 UTC: "Nem valósult meg" and the reason); an ordered item that hides its expected day; a
  late or still item without its red line; a row that shows a calm item when a late one gives it its turn; a LOST price
  in the total; a phone typed as the customer that does not reach the phone field; a typed price read wrong.
*/
const now = new Date("2026-12-14T12:00:00Z");

describe("the sourcing view", () => {
  it("every status has a badge colour", () => {
    for (const status of SOURCING_ITEM_STATUSES)
      expect(SOURCING_STATUS_BADGE[status]).toBeTruthy();
  });

  it("says what to do next, why it closed, and when ordered goods are due", () => {
    expect(sourcingNextStepText(sourcingItem({ status: "ARRIVED" }))).toBe(
      "Szólj a vevőnek",
    );
    expect(
      sourcingNextStepText(
        sourcingItem({ status: "LOST", lostReason: "BOUGHT_ELSEWHERE" }),
      ),
    ).toBe("Nem valósult meg: máshol vette");
    expect(
      sourcingNextStepText(
        sourcingItem({ status: "ORDERED", expectedArrivalOn: "2026-12-18" }),
      ),
    ).toBe("Várható: dec. 18.");
  });

  it("a late and a still item get their red line from the server's flags", () => {
    expect(
      sourcingDelay(
        sourcingItem({
          status: "ORDERED",
          expectedArrivalOn: "2026-12-12",
          overdue: true,
        }),
        now,
      ),
    ).toEqual({ text: "2 napja késik", action: "Kérdezz rá a szállítónál" });
    expect(
      sourcingDelay(
        sourcingItem({
          status: "PRICE_GIVEN",
          statusChangedAt: "2026-12-11T09:00:00Z",
          stale: true,
        }),
        now,
      ),
    ).toEqual({ text: "3 napja nem mozdult", action: "Kérdezz rá a vevőnél" });
    expect(sourcingDelay(sourcingItem({ status: "ORDERED" }), now)).toBe(null);
  });

  it("days ago by the shop's calendar", () => {
    expect(formatDaysAgo("2026-12-14T06:00:00Z", now)).toBe("ma");
    expect(formatDaysAgo("2026-12-13T23:30:00Z", now)).toBe("ma");
    expect(formatDaysAgo("2026-12-13T10:00:00Z", now)).toBe("tegnap");
    expect(formatDaysAgo("2026-12-10T10:00:00Z", now)).toBe("4 napja");
  });

  it("a row shows the item that gives the request its turn, a late one first", () => {
    const calm = sourcingItem({ id: "calm", status: "NEW" });
    const late = sourcingItem({
      id: "late",
      status: "ORDERED",
      expectedArrivalOn: "2026-12-12",
      overdue: true,
    });
    const transit = sourcingItem({ id: "transit", status: "ACCEPTED" });
    expect(
      sourcingLeadItem(
        sourcingSummary({ turn: "MINE", items: [transit, calm, late] }),
      ).id,
    ).toBe("late");
    expect(
      sourcingLeadItem(
        sourcingSummary({ turn: "MINE", items: [transit, calm] }),
      ).id,
    ).toBe("calm");
    // an arrived item outranks a new one: the customer waits for the news (seen wrong on the stage, 2026-12-15)
    const arrivedItem = sourcingItem({ id: "arrived", status: "ARRIVED" });
    expect(
      sourcingLeadItem(
        sourcingSummary({ turn: "MINE", items: [calm, arrivedItem] }),
      ).id,
    ).toBe("arrived");
  });

  it("the told total leaves out what did not happen", () => {
    expect(
      sourcingQuotedTotal([
        sourcingItem({ quotedPrice: 24000, status: "ARRIVED" }),
        sourcingItem({
          quotedPrice: 9000,
          status: "LOST",
          lostReason: "CHANGED_MIND",
        }),
        sourcingItem({ quotedPrice: null }),
      ]),
    ).toBe(24000);
    expect(sourcingQuotedTotal([sourcingItem()])).toBe(null);
  });

  // Luca, 2026-12-15 ("nem szorozza fel"): a price is per piece; WHAT TURNS THIS RED: a total that adds the prices without the counts
  it("the told total counts each item's pieces: three at 12 000 and one at 5 000 is 41 000", () => {
    expect(
      sourcingQuotedTotal([
        sourcingItem({ quotedPrice: 12000, quantity: 3 }),
        sourcingItem({ quotedPrice: 5000 }),
      ]),
    ).toBe(41000);
    expect(sourcingLineAmount({ quantity: 3 }, 12000)).toBe(36000);
    expect(sourcingLineAmount({ quantity: 3 }, null)).toBe(null);
  });

  it("a status row in the log names the item and both statuses", () => {
    expect(
      sourcingLogText(
        {
          id: "l",
          kind: "STATUS_CHANGED",
          itemId: "item-1",
          fromStatus: "ORDERED",
          toStatus: "ARRIVED",
          channel: null,
          text: "Reef Import hozta.",
          changedFields: null,
          actor: null,
          createdAt: "2026-12-14T09:00:00Z",
        },
        [sourcingItem()],
      ),
    ).toBe("Kitalált só 25 kg: Megrendeltük → Megérkezett. Reef Import hozta.");
  });
});

describe("the quick entry", () => {
  it("a typed phone goes to the phone and stands as the name; a name stays a name", () => {
    const base = {
      customer: null,
      channel: "PHONE" as const,
      items: [
        {
          what: " Acropora tenuis ",
          quantity: 1,
          quotedPrice: null,
          purchasePrice: 14000,
        },
      ],
    };
    expect(sourcingCreateInput({ ...base, who: "+36 30 123 4567" })).toEqual({
      channel: "PHONE",
      contactName: "+36 30 123 4567",
      contactPhone: "+36 30 123 4567",
      items: [
        {
          description: "Acropora tenuis",
          quantity: 1,
          quotedPrice: null,
          purchasePrice: 14000,
        },
      ],
    });
    expect(
      sourcingCreateInput({ ...base, who: "Kitalált Péter" }),
    ).toMatchObject({ contactName: "Kitalált Péter", contactPhone: null });
    expect(looksLikePhone("12345")).toBe(false);
  });

  it("sends every item row in the form's order, each with its own count (beszerzes-kep)", () => {
    expect(
      sourcingCreateInput({
        customer: null,
        who: "Kitalált Péter",
        channel: "IN_STORE",
        items: [
          {
            what: "Zoanthus",
            quantity: 3,
            quotedPrice: null,
            purchasePrice: null,
          },
          {
            what: " Kitalált só 25 kg",
            quantity: 2,
            quotedPrice: 24000,
            purchasePrice: null,
          },
        ],
      }).items,
    ).toEqual([
      {
        description: "Zoanthus",
        quantity: 3,
        quotedPrice: null,
        purchasePrice: null,
      },
      {
        description: "Kitalált só 25 kg",
        quantity: 2,
        quotedPrice: 24000,
        purchasePrice: null,
      },
    ]);
  });

  it("reads a typed count from 1 to 100 000, and nothing else", () => {
    expect(parseQuantity("3")).toBe(3);
    expect(parseQuantity(" 12 ")).toBe(12);
    expect(parseQuantity("100000")).toBe(100000);
    expect(parseQuantity("0")).toBe(undefined);
    expect(parseQuantity("")).toBe(undefined);
    expect(parseQuantity("2,5")).toBe(undefined);
    expect(parseQuantity("100001")).toBe(undefined);
  });

  it("reads a typed forint amount, and refuses a decimal", () => {
    expect(parseForint("24 000")).toBe(24000);
    expect(parseForint("24000 Ft")).toBe(24000);
    expect(parseForint("")).toBe(null);
    expect(parseForint("24,5")).toBe(undefined);
  });
});
