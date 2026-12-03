import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";

import { LoyaltyCardTextsService } from "../loyalty-card-texts/loyalty-card-texts.service.js";
import { MedusaAdminHttpError } from "../integrations/medusa/medusa-admin.client.js";
import type {
  CustomerTextsClient,
  MedusaCustomerTexts,
} from "./webshop-customer-texts.client.js";
import {
  customerTextsAllowed,
  toCustomerTexts,
  WebshopCustomerTextsService,
} from "./webshop-customer-texts.service.js";

/*
  A WEBSHOP VEVŐI SZÖVEGEI (kártya 7bfca4eb; commerce #888). MI PIROSÍT: kapcsoló nélkül a webshophoz nyúl; a felülírás rossz
  nyelvhez vagy kulcshoz kerül; a katalógus sorrendje felborul; hibás bemenet a webshopig jut; a törlés (null) nem jut el; egy
  régebbi webshop (404) "nincs ilyen" hibának látszik; a webshop elutasítása (egy hiányzó {hely}) nem a webshop szavával jön.
*/
const shop = (): MedusaCustomerTexts => ({
  groups: ["penztar", "fiok"],
  catalog: [
    { key: "cart.add", group: "penztar", hu: "Kosárba", en: "Add to cart" },
    { key: "account.title", group: "fiok", hu: "Fiók", en: "Account" },
  ],
  overrides: [{ key: "account.title", locale: "en", value: "My account" }],
});

function fakeClient(state: {
  shop: MedusaCustomerTexts;
  failSet?: Error;
  failList?: Error;
}) {
  const calls: string[] = [];
  const client: CustomerTextsClient = {
    list: async () => {
      calls.push("list");
      if (state.failList) throw state.failList;
      return state.shop;
    },
    set: async (key, locale, value) => {
      calls.push(`set:${key}:${locale}=${value}`);
      if (state.failSet) throw state.failSet;
      state.shop.overrides = state.shop.overrides.filter(
        (row) => !(row.key === key && row.locale === locale),
      );
      if (value !== null) state.shop.overrides.push({ key, locale, value });
    },
  };
  return { client, calls };
}

/** The card's own store in memory: the OS keeps these texts, not the shop. */
function cardStore() {
  const rows = new Map<string, string>();
  const writes: string[] = [];
  return {
    rows,
    writes,
    store: {
      all: async () => [...rows].map(([key, hu]) => ({ key, hu })),
      set: async (key: string, hu: string, userId: string) => {
        writes.push(`set:${key}:${userId}`);
        rows.set(key, hu);
      },
      remove: async (key: string, userId: string) => {
        writes.push(`remove:${key}:${userId}`);
        rows.delete(key);
      },
    },
  };
}

const service = (
  client: CustomerTextsClient,
  env: Record<string, string | undefined> = {
    MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "true",
  },
  card: ReturnType<typeof cardStore> = cardStore(),
) =>
  new WebshopCustomerTextsService(
    async () => client,
    env,
    new LoyaltyCardTextsService(card.store),
  );

const USER = "user-1";

describe("a webshop vevői szövegei", () => {
  it("a katalógus sorrendjében, az alapértékkel és a felülírással nyelvenként", () => {
    assert.deepEqual(toCustomerTexts(shop()), {
      texts: [
        {
          key: "cart.add",
          group: "penztar",
          defaults: { hu: "Kosárba", en: "Add to cart" },
          overrides: { hu: null, en: null },
        },
        {
          key: "account.title",
          group: "fiok",
          defaults: { hu: "Fiók", en: "Account" },
          overrides: { hu: null, en: "My account" },
        },
      ],
    });
  });

  it("kapcsoló nélkül (vagy nem pontosan true-val) 404, és a webshophoz nem nyúl", async () => {
    for (const env of [{}, { MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "1" }]) {
      assert.equal(customerTextsAllowed(env), false);
      const { client, calls } = fakeClient({ shop: shop() });
      await assert.rejects(service(client, env).get(), NotFoundException);
      await assert.rejects(
        service(client, env).save(
          { key: "cart.add", locale: "hu", value: "x" },
          USER,
        ),
        NotFoundException,
      );
      assert.deepEqual(calls, []);
    }
  });

  it("a mentés egy kulcsot egy nyelven ír, levágva, és a mentett sort adja vissza; a null törli", async () => {
    const state = { shop: shop() };
    const { client, calls } = fakeClient(state);
    const saved = await service(client).save(
      { key: "cart.add", locale: "hu", value: "  Kosárba vele " },
      USER,
    );
    assert.deepEqual(saved.overrides, { hu: "Kosárba vele", en: null });
    const reset = await service(client).save(
      { key: "account.title", locale: "en", value: null },
      USER,
    );
    assert.deepEqual(reset.overrides, { hu: null, en: null });
    assert.deepEqual(calls, [
      "set:cart.add:hu=Kosárba vele",
      "list",
      "set:account.title:en=null",
      "list",
    ]);
  });

  it("hibás bemenet nem jut a webshopig", async () => {
    const { client, calls } = fakeClient({ shop: shop() });
    for (const raw of [
      {},
      { key: "cart.add", locale: "de", value: "x" },
      { key: "cart.add", locale: "hu", value: " " },
    ])
      await assert.rejects(
        service(client).save(raw, USER),
        BadRequestException,
      );
    assert.deepEqual(calls, []);
  });

  it("a webshop elutasítása a saját szavával, a 404 régebbi webshopként, más hiba elérhetetlenként jön vissza", async () => {
    const refusal = new MedusaAdminHttpError(
      400,
      JSON.stringify({
        message:
          "The text must keep the slots of the default ({id}), it has none.",
      }),
    );
    const { client } = fakeClient({ shop: shop(), failSet: refusal });
    await assert.rejects(
      service(client).save({ key: "cart.add", locale: "hu", value: "x" }, USER),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /webshop elutasította: The text must keep the slots/.test(
          error.message,
        ),
    );
    const old = fakeClient({
      shop: shop(),
      failList: new MedusaAdminHttpError(404, ""),
    });
    await assert.rejects(
      service(old.client).get(),
      (error: unknown) =>
        error instanceof ServiceUnavailableException &&
        /régebbi változaton/.test(error.message),
    );
    const down = fakeClient({
      shop: shop(),
      failList: new MedusaAdminHttpError(502, ""),
    });
    await assert.rejects(
      service(down.client).get(),
      (error: unknown) =>
        error instanceof ServiceUnavailableException &&
        /HTTP 502/.test(error.message),
    );
  });
});

describe("a törzskártya szövegei ugyanazon a lapon", () => {
  const card = () => cardStore();

  it("a webshop szövegei után jönnek, a katalógus sorrendjében, az alapértékkel; ahol nincs sor, nincs felülírás", async () => {
    const { client } = fakeClient({ shop: shop() });
    const { texts } = await service(client).get();
    assert.deepEqual(
      texts.slice(0, 2).map((t) => t.key),
      ["cart.add", "account.title"],
    );
    const own = texts.slice(2);
    assert.ok(own.length > 10);
    assert.ok(own.every((t) => t.group === "torzskartya"));
    assert.ok(own.every((t) => t.overrides.hu === null));
    assert.ok(own.every((t) => t.locales?.join() === "hu"));
    assert.equal(
      own.find((t) => t.key === "loyaltyCard.mail.subject")!.defaults.hu,
      "Az Acropora digitális törzskártyád",
    );
  });

  it("a mentés az OS tárába megy, a webshophoz nem nyúl, és a felhasználó azonosítóját viszi; a null a sort törli", async () => {
    const state = { shop: shop() };
    const { client, calls } = fakeClient(state);
    const own = card();
    const saved = await service(client, undefined, own).save(
      {
        key: "loyaltyCard.mail.greeting",
        locale: "hu",
        value: " Üdv! ",
      },
      USER,
    );
    assert.deepEqual(saved.overrides, { hu: "Üdv!", en: null });
    assert.equal(own.rows.get("loyaltyCard.mail.greeting"), "Üdv!");
    const reset = await service(client, undefined, own).save(
      { key: "loyaltyCard.mail.greeting", locale: "hu", value: null },
      USER,
    );
    assert.deepEqual(reset.overrides, { hu: null, en: null });
    assert.equal(own.rows.size, 0);
    assert.deepEqual(own.writes, [
      "set:loyaltyCard.mail.greeting:user-1",
      "remove:loyaltyCard.mail.greeting:user-1",
    ]);
    assert.deepEqual(calls, [], "a webshop nem kapott semmit");
  });

  it("angolul nem menthető, és a hibás szöveg (üres, hely nélkül a helyes szám-hely) elutasítva, sor nélkül", async () => {
    const { client, calls } = fakeClient({ shop: shop() });
    const own = card();
    const svc = service(client, undefined, own);
    await assert.rejects(
      svc.save(
        { key: "loyaltyCard.mail.greeting", locale: "en", value: "Hi!" },
        USER,
      ),
      BadRequestException,
    );
    // the picture's alt text must keep its {number} place, as the default has it
    await assert.rejects(
      svc.save(
        { key: "loyaltyCard.mail.qrAlt", locale: "hu", value: "Kód" },
        USER,
      ),
      BadRequestException,
    );
    await assert.rejects(
      svc.save(
        { key: "loyaltyCard.mail.greeting", locale: "hu", value: "Üdv {name}" },
        USER,
      ),
      BadRequestException,
    );
    assert.equal(own.rows.size, 0);
    assert.deepEqual(own.writes, []);
    assert.deepEqual(calls, []);
  });

  it("kapcsoló nélkül az OS tárához sem nyúl", async () => {
    const { client } = fakeClient({ shop: shop() });
    const own = card();
    await assert.rejects(
      service(client, {}, own).save(
        { key: "loyaltyCard.mail.greeting", locale: "hu", value: "Üdv!" },
        USER,
      ),
      NotFoundException,
    );
    assert.deepEqual(own.writes, []);
  });
});

// t-20261203-torzskartya-szoveg-eles (acrobot 65406): production has the loyalty card on and the webshop texts' switch OFF (they would write
// the test shop). The card's texts must be editable there; the webshop's texts and endpoints stay 404.
describe("a törzskártya szövegei a webshop-szövegek kapcsolója nélkül", () => {
  const LIVE = { LOYALTY_CARD: "on" };

  it("a lap csak a kártya csoportját adja, a webshophoz nem nyúl, és jelzi, hogy a webshop szövegei nincsenek rajta", async () => {
    const { client, calls } = fakeClient({ shop: shop() });
    const { texts, shopTexts } = await service(client, LIVE).get();
    assert.equal(shopTexts, false);
    assert.ok(texts.length > 10);
    assert.ok(texts.every((t) => t.group === "torzskartya"));
    assert.deepEqual(calls, []);
  });

  it("a kártya szövege menthető, a webshop szövege viszont 404, a webshop és a tár érintetlen", async () => {
    const { client, calls } = fakeClient({ shop: shop() });
    const own = cardStore();
    const svc = service(client, LIVE, own);
    const saved = await svc.save(
      { key: "loyaltyCard.mail.greeting", locale: "hu", value: "Üdv!" },
      USER,
    );
    assert.deepEqual(saved.overrides, { hu: "Üdv!", en: null });
    assert.deepEqual(own.writes, ["set:loyaltyCard.mail.greeting:user-1"]);
    await assert.rejects(
      svc.save({ key: "cart.add", locale: "hu", value: "x" }, USER),
      NotFoundException,
    );
    assert.deepEqual(calls, [], "a webshop nem kapott semmit");
    assert.equal(
      own.writes.length,
      1,
      "a webshop-szöveg a tárat sem érintette",
    );
  });

  it("sem a kártya, sem a webshop kapcsolója nélkül minden 404; a webshop kapcsolójával a webshop szövegei is ott vannak, jelzéssel", async () => {
    const { client } = fakeClient({ shop: shop() });
    await assert.rejects(service(client, {}).get(), NotFoundException);
    await assert.rejects(
      service(client, { LOYALTY_CARD: "off" }).save(
        { key: "loyaltyCard.mail.greeting", locale: "hu", value: "x" },
        USER,
      ),
      NotFoundException,
    );
    const test = await service(client).get();
    assert.equal(test.shopTexts, true);
    assert.deepEqual(
      test.texts.slice(0, 2).map((t) => t.key),
      ["cart.add", "account.title"],
    );
  });
});
