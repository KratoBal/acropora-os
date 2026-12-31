import { WEBSHOP_MAIL_KEYS } from "./webshop-mail.js";

/**
 * A WEBSHOP VEVŐI LEVELEINEK ESEMÉNYEI ÉS KAPCSOLÓI (kártya cdb171a9; Balázs 2026-12-17: az UNAS "Értesítések" táblája a webshop
 * beállításaiban, soronként esemény, kapcsoló és Szerkeszt gomb, egy lapon). A webshop (commerce) adja az eseményeket és a kapcsolók
 * állapotát (`GET /admin/webshop-mail/events`), az OS csak mutatja, és a kapcsolót a webshop beállításába írja. A Szerkeszt gomb a
 * Levélsablonok szerkesztőjét nyitja: a levél SZÖVEGÉT ott szerkesztjük, itt csak az van, hogy megy-e.
 */
export type WebshopMailEventSource = "setting" | "env" | "default";

/** Egy esemény, ahogy a webshop válaszolja. A `templates` a webshop sablon-nevei (`order-placed`), a kapcsoló a `key` beállítás. */
export type WebshopMailEventFromShop = {
  id: string;
  label: string;
  templates: string[];
  key: string;
  enabled: boolean;
  source: WebshopMailEventSource;
  env_switch: string | null;
};

/** Egy esemény a lapnak: a webshop sablon-nevei mellett az OS sablon-kulcsai (a Szerkeszt gomb azokat nyitja). */
export type WebshopMailEvent = {
  id: string;
  label: string;
  /** az OS sablon-kulcsai (`WEBSHOP_ORDER_PLACED`), a webshop sorrendjében */
  osTemplates: string[];
  enabled: boolean;
  source: WebshopMailEventSource;
  /** a környezeti kapcsoló NEVE (sosem az értéke), ha az esemény levelének van ilyen */
  envSwitch: string | null;
};

export type WebshopMailEvents = { events: WebshopMailEvent[] };

export const WEBSHOP_MAIL_EVENT_SOURCE_LABELS: Record<
  WebshopMailEventSource,
  string
> = {
  setting: "Itt beállítva",
  env: "A környezeti kapcsoló dönt, itt még nincs beállítva",
  default: "Nincs beállítva: a levél megy, mint eddig",
};

function osTemplateKey(template: string): string | null {
  return (WEBSHOP_MAIL_KEYS as Record<string, string>)[template] ?? null;
}

/** A webshop válasza a lap alakjára; egy sablon, amit az OS nem ismer, kimarad (a Szerkeszt gomb nem nyithatna semmit). */
export function toWebshopMailEvents(
  fromShop: readonly WebshopMailEventFromShop[],
): WebshopMailEvents {
  return {
    events: fromShop.map((event) => ({
      id: event.id,
      label: event.label,
      osTemplates: event.templates
        .map(osTemplateKey)
        .filter((key): key is string => key !== null),
      enabled: event.enabled,
      source: event.source,
      envSwitch: event.env_switch,
    })),
  };
}

export type WebshopMailEventInputParse =
  { ok: true; value: { enabled: boolean } } | { ok: false; errors: string[] };

/** A kapcsoló mentésének bemenete: `{ enabled: true|false }`, semmi más. */
export function parseWebshopMailEventInput(
  raw: unknown,
): WebshopMailEventInputParse {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return { ok: false, errors: ["A kérés törzse hiányzik."] };
  const body = raw as Record<string, unknown>;
  const extra = Object.keys(body).filter((key) => key !== "enabled");
  if (extra.length)
    return { ok: false, errors: [`Ismeretlen mező: ${extra.join(", ")}.`] };
  if (typeof body.enabled !== "boolean")
    return { ok: false, errors: ["Az `enabled` értéke igaz vagy hamis."] };
  return { ok: true, value: { enabled: body.enabled } };
}
