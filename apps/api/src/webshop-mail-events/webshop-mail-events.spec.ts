import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { WebshopMailEventFromShop } from "@acropora/types";

import { MedusaAdminHttpError } from "../integrations/medusa/medusa-admin.client.js";
import type { MedusaMailEventsClient } from "./webshop-mail-events.client.js";
import {
  mailEventsAllowed,
  WebshopMailEventsService,
} from "./webshop-mail-events.service.js";

/*
  A WEBSHOP VEVŐI LEVELEINEK KAPCSOLÓI (kártya cdb171a9). MI PIROSÍT: kapcsoló nélkül a webshophoz nyúl; egy ismeretlen esemény
  a webshopig jut; a változatlan kapcsoló újraíródik; a hibás bemenet (nem logikai érték, extra mező) a webshopig jut; az OS
  nem ismert sablonja a Szerkeszt gombba kerül; egy régebbi webshop (404) "nincs ilyen" hibának látszik; a környezeti
  kapcsoló értéke (nem a neve) a válaszba kerül.
*/
const shopEvents = (): WebshopMailEventFromShop[] => [
  {
    id: "order_placed",
    label: "Megrendelés",
    templates: ["order-placed"],
    key: "mail_event_order_placed",
    enabled: true,
    source: "default",
    env_switch: null,
  },
  {
    id: "order_status",
    label: "Státusz módosítás",
    templates: [
      "order-status-confirmed",
      "order-shipped",
      "nincs-ilyen-sablon",
    ],
    key: "mail_event_order_status",
    enabled: true,
    source: "setting",
    env_switch: null,
  },
  {
    id: "password_reset",
    label: "Új jelszó beállítás",
    templates: ["password-reset"],
    key: "mail_event_password_reset",
    enabled: false,
    source: "env",
    env_switch: "ACROPORA_PASSWORD_RESET_MAIL",
  },
];

function fakeClient(events = shopEvents(), failList?: MedusaAdminHttpError) {
  const calls: string[] = [];
  const client: MedusaMailEventsClient = {
    listEvents: async () => {
      calls.push("list");
      if (failList) throw failList;
      return events.map((event) => ({ ...event }));
    },
    setSwitch: async (key, enabled) => {
      calls.push(`set:${key}=${enabled ? 1 : 0}`);
      const event = events.find((item) => item.key === key)!;
      event.enabled = enabled;
      event.source = "setting";
    },
  };
  return { client, calls };
}

const service = (
  client: MedusaMailEventsClient,
  env: Record<string, string | undefined> = {
    MEDUSA_WEBSHOP_MAIL_EVENTS: "true",
  },
) => new WebshopMailEventsService(async () => client, env);

describe("a webshop vevői leveleinek kapcsolói", () => {
  it("kapcsoló nélkül a webshophoz sem nyúl: 404", async () => {
    const { client, calls } = fakeClient();
    for (const env of [
      {},
      { MEDUSA_WEBSHOP_MAIL_EVENTS: "false" },
      { MEDUSA_WEBSHOP_MAIL_EVENTS: "TRUE" },
    ]) {
      assert.equal(mailEventsAllowed(env), false);
      await assert.rejects(() => service(client, env).get(), NotFoundException);
      await assert.rejects(
        () =>
          service(client, env).setEnabled("order_placed", { enabled: false }),
        NotFoundException,
      );
    }
    assert.deepEqual(calls, []);
  });

  it("az események a lap alakjában jönnek: az OS sablon-kulcsai (ismeretlen kimarad), állapot, forrás, a környezeti kapcsoló NEVE", async () => {
    const { client } = fakeClient();
    const result = await service(client).get();
    assert.deepEqual(
      result.events.map((event) => event.id),
      ["order_placed", "order_status", "password_reset"],
    );
    assert.deepEqual(result.events[1]!.osTemplates, [
      "WEBSHOP_ORDER_CONFIRMED",
      "WEBSHOP_ORDER_SHIPPED",
    ]);
    assert.equal(result.events[2]!.envSwitch, "ACROPORA_PASSWORD_RESET_MAIL");
    assert.equal(result.events[2]!.source, "env");
    assert.equal(result.events[2]!.enabled, false);
  });

  it("a kapcsoló mentése a webshop beállítás-sorába megy, és a visszaolvasott állapot jön vissza", async () => {
    const { client, calls } = fakeClient();
    const result = await service(client).setEnabled("order_placed", {
      enabled: false,
    });
    assert.deepEqual(calls, ["list", "set:mail_event_order_placed=0", "list"]);
    assert.equal(result.events[0]!.enabled, false);
    assert.equal(result.events[0]!.source, "setting");
  });

  it("a környezeti kapcsolóval induló esemény bekapcsolása sort ír (a sor felülírja a környezetet), a már beállított, változatlan érték nem", async () => {
    const { client, calls } = fakeClient();
    await service(client).setEnabled("password_reset", { enabled: true });
    assert.ok(calls.includes("set:mail_event_password_reset=1"));
    const second = fakeClient();
    await service(second.client).setEnabled("order_status", { enabled: true });
    assert.deepEqual(second.calls, ["list", "list"]);
  });

  it("egy ismeretlen esemény 404, és a webshopba semmi nem íródik", async () => {
    const { client, calls } = fakeClient();
    await assert.rejects(
      () => service(client).setEnabled("nincs_ilyen", { enabled: true }),
      NotFoundException,
    );
    assert.deepEqual(calls, ["list"]);
  });

  it("hibás bemenet a webshopig sem jut el", async () => {
    const { client, calls } = fakeClient();
    for (const body of [
      undefined,
      null,
      {},
      { enabled: "igen" },
      { enabled: 1 },
      { enabled: true, key: "x" },
      [true],
    ])
      await assert.rejects(
        () => service(client).setEnabled("order_placed", body),
        BadRequestException,
      );
    assert.deepEqual(calls, []);
  });

  it("egy régebbi webshop (404) nem 'nincs ilyen', hanem érthető hiba; egy másik hiba a webshop állapotát mondja", async () => {
    await assert.rejects(
      () =>
        service(
          fakeClient(shopEvents(), new MedusaAdminHttpError(404, "")).client,
        ).get(),
      (error: unknown) =>
        error instanceof ServiceUnavailableException &&
        /régebbi változaton/.test(error.message),
    );
    await assert.rejects(
      () =>
        service(
          fakeClient(shopEvents(), new MedusaAdminHttpError(502, "")).client,
        ).get(),
      (error: unknown) =>
        error instanceof ServiceUnavailableException &&
        /HTTP 502/.test(error.message),
    );
  });
});
