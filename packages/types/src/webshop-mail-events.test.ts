import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  parseWebshopMailEventInput,
  toWebshopMailEvents,
  WEBSHOP_MAIL_EVENT_SOURCE_LABELS,
} from "./webshop-mail-events.js";
import { WEBSHOP_MAIL_KEYS } from "./webshop-mail.js";

/*
  A WEBSHOP VEVŐI LEVELEINEK ESEMÉNYEI (kártya cdb171a9). MI PIROSÍT: egy webshop sablon-név nem az OS kulcsára fordul (a Szerkeszt
  gomb rossz sablont nyitna); egy ismeretlen sablon a listában marad; a bemenet nem pontosan egy logikai értéket enged; egy forrásnak
  nincs magyar szövege.
*/
describe("a webshop levél-eseményei", () => {
  it("minden webshop sablon-név az OS saját kulcsára fordul, a webshop sorrendjében; az ismeretlen kimarad", () => {
    const names = Object.keys(WEBSHOP_MAIL_KEYS);
    const { events } = toWebshopMailEvents([
      {
        id: "x",
        label: "X",
        templates: [...names, "nincs-ilyen"],
        key: "mail_event_x",
        enabled: true,
        source: "default",
        env_switch: null,
      },
    ]);
    assert.deepEqual(
      events[0]!.osTemplates,
      names.map((name) => (WEBSHOP_MAIL_KEYS as Record<string, string>)[name]),
    );
  });

  it("az állapot, a forrás és a környezeti kapcsoló NEVE átjön", () => {
    const { events } = toWebshopMailEvents([
      {
        id: "password_reset",
        label: "Új jelszó",
        templates: ["password-reset"],
        key: "mail_event_password_reset",
        enabled: false,
        source: "env",
        env_switch: "ACROPORA_PASSWORD_RESET_MAIL",
      },
    ]);
    assert.deepEqual(events[0], {
      id: "password_reset",
      label: "Új jelszó",
      osTemplates: ["WEBSHOP_PASSWORD_RESET"],
      enabled: false,
      source: "env",
      envSwitch: "ACROPORA_PASSWORD_RESET_MAIL",
    });
  });

  it("a bemenet pontosan egy logikai `enabled`", () => {
    assert.deepEqual(parseWebshopMailEventInput({ enabled: true }), {
      ok: true,
      value: { enabled: true },
    });
    assert.deepEqual(parseWebshopMailEventInput({ enabled: false }), {
      ok: true,
      value: { enabled: false },
    });
    for (const bad of [
      undefined,
      null,
      [],
      {},
      { enabled: 1 },
      { enabled: "true" },
      { enabled: true, key: "x" },
    ])
      assert.equal(parseWebshopMailEventInput(bad).ok, false);
  });

  it("minden forrásnak van magyar szövege", () => {
    for (const source of ["setting", "env", "default"] as const)
      assert.ok(WEBSHOP_MAIL_EVENT_SOURCE_LABELS[source].length > 0);
  });
});
