import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException } from "@nestjs/common";
import {
  isLoyaltyCardTextKey,
  LOYALTY_CARD_TEXT_CATALOG,
  LOYALTY_CARD_TEXT_DEFAULTS,
} from "@acropora/types";

import {
  LoyaltyCardTextsService,
  type LoyaltyCardTextStore,
} from "./loyalty-card-texts.service.js";

/*
  A TÖRZSKÁRTYA SZÖVEGEI (e295215d; acrobot 65168). MI PIROSÍT: ha egy sor nélküli szöveg nem a mai szöveget adja betűre; ha a
  felülírás nem a kulcsán érvényesül; ha egy hibás sor (ismeretlen kulcs, kitalált {hely}, hiányzó {number}) eljut egy levélig; ha a
  tár hibája leállítja a kártyát az alapértékek helyett; ha az alapértékkel egyező mentés felülírásként marad meg; ha angolul menthető.
*/
function store(initial: Array<[string, string]> = []) {
  const rows = new Map(initial);
  const calls: string[] = [];
  const impl: LoyaltyCardTextStore = {
    all: async () => [...rows].map(([key, hu]) => ({ key, hu })),
    set: async (key, hu, userId) => {
      calls.push(`set:${key}:${userId}`);
      rows.set(key, hu);
    },
    remove: async (key, userId) => {
      calls.push(`remove:${key}:${userId}`);
      rows.delete(key);
    },
  };
  return { rows, calls, impl };
}

describe("a törzskártya szövegei", () => {
  it("a katalógus kulcsai egyediek, nem üresek, és a kulcs-felismerő pontosan ezeket ismeri", () => {
    const keys = LOYALTY_CARD_TEXT_CATALOG.map((e) => e.key);
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(LOYALTY_CARD_TEXT_CATALOG.every((e) => e.hu.trim() !== ""));
    assert.ok(keys.every(isLoyaltyCardTextKey));
    assert.equal(isLoyaltyCardTextKey("cart.add"), false);
    assert.equal(isLoyaltyCardTextKey("toString"), false);
  });

  it("sor nélkül a mai szöveg jön, betűre; a felülírás csak a saját kulcsán érvényesül", async () => {
    const empty = new LoyaltyCardTextsService(store().impl);
    assert.deepEqual(await empty.resolved(), LOYALTY_CARD_TEXT_DEFAULTS);
    const one = new LoyaltyCardTextsService(
      store([["loyaltyCard.mail.greeting", "Üdv!"]]).impl,
    );
    const texts = await one.resolved();
    assert.equal(texts["loyaltyCard.mail.greeting"], "Üdv!");
    for (const entry of LOYALTY_CARD_TEXT_CATALOG)
      if (entry.key !== "loyaltyCard.mail.greeting")
        assert.equal(texts[entry.key], entry.hu, entry.key);
  });

  it("egy hibás sor (ismeretlen kulcs, kitalált hely, hiányzó szám-hely, üres) figyelmen kívül marad, az alapérték áll", async () => {
    const svc = new LoyaltyCardTextsService(
      store([
        ["loyaltyCard.nincs.ilyen", "x"],
        ["loyaltyCard.mail.greeting", "Üdv {name}"],
        ["loyaltyCard.mail.qrAlt", "Kód"],
        ["loyaltyCard.mail.signature", "   "],
      ]).impl,
    );
    assert.deepEqual(await svc.resolved(), LOYALTY_CARD_TEXT_DEFAULTS);
  });

  it("a tár hibája nem állítja meg a kártyát: az alapértékek mennek, a hiba naplózva", async () => {
    const svc = new LoyaltyCardTextsService({
      all: async () => {
        throw new Error("db down");
      },
      set: async () => undefined,
      remove: async () => undefined,
    });
    assert.deepEqual(await svc.resolved(), LOYALTY_CARD_TEXT_DEFAULTS);
  });

  it("a tárgy egy sor: sortöréses tárgy nem menthető, és ha mégis bekerül egy sorba, az alapérték megy (a levél nem áll le)", async () => {
    const s = store([["loyaltyCard.mail.subject", "Első sor\nMásodik sor"]]);
    const svc = new LoyaltyCardTextsService(s.impl);
    assert.equal(
      (await svc.resolved())["loyaltyCard.mail.subject"],
      LOYALTY_CARD_TEXT_DEFAULTS["loyaltyCard.mail.subject"],
    );
    for (const bad of ["Első\nMásodik", "Első\r\nMásodik", "Tab\tkarakter"])
      await assert.rejects(
        svc.save("loyaltyCard.mail.subject", "hu", bad, "u1"),
        BadRequestException,
      );
    assert.deepEqual(s.calls, []);
    // a body text may have several lines: only the subject is a header
    await svc.save("loyaltyCard.mail.intro", "hu", "Egy\nKettő", "u1");
    assert.deepEqual(s.calls, ["set:loyaltyCard.mail.intro:u1"]);
  });

  it("az alapértékkel egyező mentés nem felülírás: a sor kimarad (vagy törlődik)", async () => {
    const s = store([["loyaltyCard.mail.greeting", "Üdv!"]]);
    const svc = new LoyaltyCardTextsService(s.impl);
    const saved = await svc.save(
      "loyaltyCard.mail.greeting",
      "hu",
      " Szia! ",
      "u1",
    );
    assert.equal(saved.overrides.hu, null);
    assert.equal(s.rows.size, 0);
    assert.deepEqual(s.calls, ["remove:loyaltyCard.mail.greeting:u1"]);
  });

  it("angolul és hibás tartalommal nem ír semmit", async () => {
    const s = store();
    const svc = new LoyaltyCardTextsService(s.impl);
    await assert.rejects(
      svc.save("loyaltyCard.mail.greeting", "en", "Hi", "u1"),
      BadRequestException,
    );
    await assert.rejects(
      svc.save("loyaltyCard.mail.qrAlt", "hu", "Kód", "u1"),
      BadRequestException,
    );
    assert.deepEqual(s.calls, []);
  });
});
