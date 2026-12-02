import type { QuoteDetailDto } from "@acropora/types";
import { describe, expect, it } from "vitest";

import { quoteDeleteVerdict } from "./quote-delete-rule";

/**
 * A TÖRLÉS SZABÁLYA AZ OLDALON (Luca 2026-12-02, acrobot 64913): ugyanaz, mint a szerveré. MI PIROSÍT: ha a publikált, de sosem kiküldött
 * ajánlat nem törölhetőnek látszik (a mért eset: AJ-2026-0018, státusz Piszkozat, v1 Publikált), ha ami kiment (levél, link, elfogadás,
 * átadás, bármi más esemény) törölhetőnek látszik, vagy ha a nem törölhető ajánlatnál nincs mondat, miért és mi a teendő.
 */
const quote = (over: Partial<QuoteDetailDto>): QuoteDetailDto =>
  ({
    status: "DRAFT",
    versions: [{ id: "v1", status: "DRAFT" }],
    events: [{ kind: "CREATED" }],
    acceptances: [],
    deliveries: [],
    handoff: null,
    ...over,
  }) as unknown as QuoteDetailDto;

describe("quoteDeleteVerdict", () => {
  it("a never published draft is deletable, with no published version to mention", () => {
    expect(quoteDeleteVerdict(quote({}))).toEqual({
      deletable: true,
      publishedVersions: 0,
    });
  });

  it("a published but never sent quote (status Piszkozat) is deletable, and counts its published versions", () => {
    const published = quote({
      versions: [
        { id: "v1", status: "SUPERSEDED" },
        { id: "v2", status: "PUBLISHED" },
      ] as QuoteDetailDto["versions"],
      events: [
        { kind: "CREATED" },
        { kind: "PUBLISHED" },
        { kind: "VERSION_CREATED" },
        { kind: "PUBLISHED" },
      ] as QuoteDetailDto["events"],
    });
    expect(quoteDeleteVerdict(published)).toEqual({
      deletable: true,
      publishedVersions: 2,
    });
  });

  it("a sent, accepted or any other non-draft status is not deletable, and the reason points to Visszavonás", () => {
    for (const status of [
      "SENT",
      "ACCEPTED",
      "REJECTED",
      "POSTPONED",
    ] as const) {
      const verdict = quoteDeleteVerdict(quote({ status }));
      expect(verdict.deletable, status).toBe(false);
      expect("reason" in verdict && verdict.reason).toMatch(/Visszavonás/);
    }
  });

  it("a cancelled quote that never went out is deletable, with the cancellation event allowed (Luca 2026-12-02, 672b8462)", () => {
    const cancelled = quote({
      status: "CANCELLED",
      events: [
        { kind: "CREATED" },
        { kind: "PUBLISHED" },
        { kind: "CANCELLED" },
      ] as QuoteDetailDto["events"],
    });
    expect(quoteDeleteVerdict(cancelled)).toEqual({
      deletable: true,
      publishedVersions: 0,
    });
  });

  it("a cancelled quote that went out stays: the reason says so and does not point to a cancellation that is already done", () => {
    for (const kind of ["SENT", "LINK_ISSUED", "ACCEPTED"]) {
      const verdict = quoteDeleteVerdict(
        quote({
          status: "CANCELLED",
          events: [
            { kind: "CREATED" },
            { kind },
            { kind: "CANCELLED" },
          ] as QuoteDetailDto["events"],
        }),
      );
      expect(verdict.deletable, kind).toBe(false);
      const reason = "reason" in verdict ? verdict.reason : "";
      expect(reason, kind).toMatch(/nem törölhető/);
      expect(reason, kind).not.toMatch(/Visszavonás/);
    }
    // and the same events on a draft DO point to the cancellation
    const draft = quoteDeleteVerdict(
      quote({ events: [{ kind: "SENT" }] as QuoteDetailDto["events"] }),
    );
    expect("reason" in draft && draft.reason).toMatch(/Visszavonás/);
  });

  it("a draft that went out is not deletable: a mail, an acceptance, a handoff, or any event past creation, a new version and a publish", () => {
    const cases: Partial<QuoteDetailDto>[] = [
      { deliveries: [{ id: "d1" }] as unknown as QuoteDetailDto["deliveries"] },
      {
        acceptances: [{ id: "a1" }] as unknown as QuoteDetailDto["acceptances"],
      },
      { handoff: { id: "h1" } as unknown as QuoteDetailDto["handoff"] },
      ...[
        "SENT",
        "LINK_ISSUED",
        "LINK_OPENED",
        "ACCEPTED",
        "POSTPONED",
        "HANDOFF_EXECUTED",
        "PROFORMA_PREPARED",
      ].map((kind) => ({
        events: [
          { kind: "CREATED" },
          { kind: "PUBLISHED" },
          { kind },
        ] as QuoteDetailDto["events"],
      })),
    ];
    for (const over of cases) {
      const verdict = quoteDeleteVerdict(quote(over));
      expect(verdict.deletable, JSON.stringify(over)).toBe(false);
      expect("reason" in verdict && verdict.reason).toMatch(
        /levél, elfogadási link, elfogadás vagy átadás/,
      );
    }
  });

  it("a missing handoff (undefined, as an older answer) is no handoff", () => {
    expect(
      quoteDeleteVerdict(
        quote({ handoff: undefined } as unknown as Partial<QuoteDetailDto>),
      ).deletable,
    ).toBe(true);
  });
});
