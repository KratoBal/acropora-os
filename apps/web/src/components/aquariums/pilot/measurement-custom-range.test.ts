import { describe, expect, it } from "vitest";

import { customRangeIso } from "./measurement-custom-range";

/*
  THE CUSTOM WINDOW'S "TO" DAY IS A WHOLE BUDAPEST DAY (card d4eb349f). WHAT TURNS IT RED: the end at the start of the "to" day (an
  afternoon measurement on it falls out, as on main before), an end one day late, or the winter/summer offset ignored.
*/
describe("the measurement history's custom window", () => {
  it("runs from the first moment of the from day to the last moment of the to day, in Budapest (winter +1)", () => {
    expect(customRangeIso("2026-12-01", "2026-12-10")).toEqual({
      from: "2026-11-30T23:00:00.000Z",
      to: "2026-12-10T22:59:59.999Z",
    });
  });

  it("keeps an afternoon measurement of the to day, and leaves out the next day's first one", () => {
    const { from, to } = customRangeIso("2026-12-10", "2026-12-10");
    const inside = (iso: string) => iso >= from! && iso <= to!;
    expect(inside("2026-12-10T14:00:00.000Z")).toBe(true); // 15:00 in Budapest, on the to day
    expect(inside("2026-12-10T22:30:00.000Z")).toBe(true); // 23:30 in Budapest, still the to day
    expect(inside("2026-12-10T23:00:00.000Z")).toBe(false); // 00:00 of the next Budapest day
    expect(inside("2026-12-09T22:59:00.000Z")).toBe(false); // 23:59 of the day before
  });

  it("takes each day's own offset (summer +2)", () => {
    expect(customRangeIso("2026-07-10", "2026-07-10")).toEqual({
      from: "2026-07-09T22:00:00.000Z",
      to: "2026-07-10T21:59:59.999Z",
    });
  });

  it("an empty or unreadable field gives no bound", () => {
    expect(customRangeIso("", "")).toEqual({});
    expect(customRangeIso("2026-12-01", "")).toEqual({
      from: "2026-11-30T23:00:00.000Z",
    });
    expect(customRangeIso("tegnap", "2026. 12. 10.")).toEqual({});
  });
});
