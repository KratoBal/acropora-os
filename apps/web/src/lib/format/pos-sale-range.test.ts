import { describe, expect, it } from "vitest";

import {
  budapestDayBounds,
  budapestDayStart,
  isCalendarDay,
  shiftDay,
} from "./pos-sale-range";

/*
  A BUDAPESTI NAP HATARA (az Osszesitovel azonos napok). MI PIROSIT: ha a telet UTC+1 helyett UTC-t hasznal; ha a nyar UTC+2 helyett +1-et;
  ha az atallasi napokon (marcius vege, oktober vege) elcsuszik; ha a zaro nap nem a KOVETKEZO nap hatarig megy (az utolso nap eladasai kiesnek).
*/
describe("a budapesti nap határa", () => {
  it("télen UTC+1, nyáron UTC+2", () => {
    expect(budapestDayStart("2026-12-16")).toBe("2026-12-15T23:00:00.000Z");
    expect(budapestDayStart("2026-07-01")).toBe("2026-06-30T22:00:00.000Z");
  });

  it("az óraátállítás napjain is a helyes éjfél", () => {
    // 2026-03-29: a tél utolsó éjfele UTC+1, a nap után nyár
    expect(budapestDayStart("2026-03-29")).toBe("2026-03-28T23:00:00.000Z");
    expect(budapestDayStart("2026-03-30")).toBe("2026-03-29T22:00:00.000Z");
    // 2026-10-25: az éjfél még nyári
    expect(budapestDayStart("2026-10-25")).toBe("2026-10-24T22:00:00.000Z");
    expect(budapestDayStart("2026-10-26")).toBe("2026-10-25T23:00:00.000Z");
  });

  it("a záró nap a következő nap határáig tart (a záró nap eladásai benne vannak)", () => {
    expect(budapestDayBounds("2026-12-15", "2026-12-16")).toEqual({
      createdFrom: "2026-12-14T23:00:00.000Z",
      createdTo: "2026-12-16T23:00:00.000Z",
    });
    // év vége
    expect(budapestDayBounds("2026-12-31", "2026-12-31").createdTo).toBe(
      "2026-12-31T23:00:00.000Z",
    );
  });

  it("napok: létező nap, eltolás", () => {
    expect(isCalendarDay("2026-12-16")).toBe(true);
    expect(isCalendarDay("2026-02-30")).toBe(false);
    expect(isCalendarDay("2026-12-1")).toBe(false);
    expect(isCalendarDay(null)).toBe(false);
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
  });
});
