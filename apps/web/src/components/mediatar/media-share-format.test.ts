import { describe, expect, it } from "vitest";

import {
  MEDIA_SHARE_DAY_CHOICES,
  MEDIA_SHARE_STATE_LABELS,
  formatShareTime,
  shareDaysLabel,
  shareErrorMessage,
} from "./media-share-format";

/** A megosztási linkek tiszta függvényei (os-mediatar-menu; acrobot 68170). */
describe("a lejárat választéka", () => {
  it("1 és 30 nap között van, az alapérték 7 benne, és soha nem lépi át a szerver felső határát", () => {
    expect(MEDIA_SHARE_DAY_CHOICES).toContain(7);
    expect(Math.min(...MEDIA_SHARE_DAY_CHOICES)).toBe(1);
    expect(Math.max(...MEDIA_SHARE_DAY_CHOICES)).toBe(30);
    expect([...MEDIA_SHARE_DAY_CHOICES].sort((a, b) => a - b)).toEqual([
      ...MEDIA_SHARE_DAY_CHOICES,
    ]);
    expect(shareDaysLabel(1)).toBe("1 nap");
    expect(shareDaysLabel(7)).toBe("7 nap");
  });
});

describe("az állapotok magyarul", () => {
  it("mind a három állapotnak van neve", () => {
    expect(MEDIA_SHARE_STATE_LABELS).toEqual({
      ACTIVE: "Aktív",
      EXPIRED: "Lejárt",
      REVOKED: "Visszavonva",
    });
  });
});

describe("az idő budapesti idő, az eszköz zónájától függetlenül", () => {
  it("a nyári és a téli idő is jó (a lejárat a küldőnek és a fogadónak ugyanaz a pillanat)", () => {
    expect(formatShareTime("2026-12-14T10:00:00.000Z")).toBe(
      "2026. 12. 14. 11:00",
    );
    expect(formatShareTime("2026-07-14T10:00:00.000Z")).toBe(
      "2026. 07. 14. 12:00",
    );
    // az éjfél 00:xx, nem 24:xx
    expect(formatShareTime("2026-12-14T23:30:00.000Z")).toBe(
      "2026. 12. 15. 00:30",
    );
  });
});

describe("a hibamondatok", () => {
  it("mindegyik más teendőt ad, és a szerver szövege nem jelenik meg", () => {
    const messages = [
      shareErrorMessage(503, "not_configured"),
      shareErrorMessage(400, "acknowledgement_required"),
      shareErrorMessage(403, undefined),
      shareErrorMessage(404, "not_found"),
      shareErrorMessage(400, "invalid_query"),
      shareErrorMessage(502, "upstream_error"),
      shareErrorMessage(500, undefined),
    ];
    expect(new Set(messages).size).toBe(7);
    expect(messages[0]).toMatch(/nyilvános/);
    expect(messages[4]).toMatch(/30 nap/);
    expect(messages[1]).toMatch(/tudomásulvételt/);
  });
});
