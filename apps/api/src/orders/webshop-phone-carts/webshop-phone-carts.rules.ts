import {
  EMPTY_PHONE_CART_ADDRESS,
  type WebshopPhoneCart,
  type WebshopPhoneCartAddress,
  type WebshopPhoneCartCustomer,
  type WebshopPhoneCartLinkState,
  type WebshopVariantOption,
} from "@acropora/types";

import type {
  MedusaPhoneCart,
  MedusaPhoneCartAddress,
  MedusaPhoneCartCustomer,
  MedusaPhoneCartVariant,
} from "./webshop-phone-carts.client.js";

const words = (...parts: (string | null | undefined)[]) =>
  parts
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");

/** The customer may have split the street in two in the checkout: the OS shows, and sends back, one line. */
export const fromMedusaAddress = (
  address: MedusaPhoneCartAddress | null | undefined,
): WebshopPhoneCartAddress =>
  address
    ? {
        lastName: words(address.last_name),
        firstName: words(address.first_name),
        company: words(address.company),
        postalCode: words(address.postal_code),
        city: words(address.city),
        line1: words(address.address_1, address.address_2),
        phone: words(address.phone),
        countryCode: words(address.country_code).toLowerCase() || "hu",
      }
    : { ...EMPTY_PHONE_CART_ADDRESS };

/** An empty field is left out: the shop takes the address as a whole, so what is left out is empty there too. */
export function toMedusaAddress(
  address: WebshopPhoneCartAddress,
): MedusaPhoneCartAddress {
  const all = {
    last_name: address.lastName.trim(),
    first_name: address.firstName.trim(),
    company: address.company.trim(),
    postal_code: address.postalCode.trim(),
    city: address.city.trim(),
    address_1: address.line1.trim(),
    phone: address.phone.trim(),
    country_code: address.countryCode.trim().toLowerCase() || "hu",
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value));
}

const variantName = (
  product: string | null | undefined,
  variant: string | null | undefined,
) => {
  const name = words(product);
  const own = words(variant);
  // a single-variant product's variant is called "Default ...", or the same as the product
  return own && !/^default/i.test(own) && own !== name
    ? [name, own].filter(Boolean).join(" · ")
    : name;
};

function linkState(
  link: NonNullable<MedusaPhoneCart["link"]>,
  now: Date,
): WebshopPhoneCartLinkState {
  if (!link.valid) return "stopped";
  if (link.locked) return "locked";
  return Date.parse(link.expires_at) < now.getTime() ? "expired" : "live";
}

export const toPhoneCart = (
  cart: MedusaPhoneCart,
  names: ReadonlyMap<string, string>,
  now: Date,
): WebshopPhoneCart => ({
  id: cart.id,
  email: cart.email,
  accountBound: cart.account_bound,
  ordered: cart.completed_at !== null,
  paying: cart.has_payment_session,
  lines: cart.items.map((item) => ({
    id: item.id,
    title:
      variantName(item.product_title, item.variant_title) ||
      words(item.title) ||
      "Névtelen tétel",
    quantity: item.quantity,
    unitPrice: item.unit_price,
    total: item.total,
  })),
  itemTotal: cart.item_total,
  address: fromMedusaAddress(cart.shipping_address),
  link: cart.link
    ? {
        state: linkState(cart.link, now),
        sentAt: cart.link.sent_at,
        sentByName: names.get(cart.link.sent_by) ?? null,
        expiresAt: cart.link.expires_at,
      }
    : null,
});

export function toPhoneCartCustomer(
  row: MedusaPhoneCartCustomer,
): WebshopPhoneCartCustomer {
  const addresses = row.addresses ?? [];
  const address =
    addresses.find((one) => one.is_default_shipping) ?? addresses[0];
  return {
    id: row.id,
    email: row.email,
    name:
      words(row.last_name, row.first_name) || words(row.company_name) || null,
    address: address ? fromMedusaAddress(address) : null,
  };
}

/** What the shop would refuse anyway is not offered: a product that is not published there. */
export const toPhoneCartVariants = (
  rows: readonly MedusaPhoneCartVariant[],
): WebshopVariantOption[] =>
  rows
    .filter((row) => row.product?.status === "published")
    .map((row) => ({
      variantId: row.id,
      title: variantName(row.product?.title, row.title) || row.sku || row.id,
      sku: row.sku,
    }));

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const BUSY =
  "A bolt most ugyanezen dolgozik egy másik kérésben. Próbáld újra egy perc múlva.";

const titles = (list: unknown) =>
  (Array.isArray(list) ? list : [])
    .map((one) => (one as { title?: unknown } | null)?.title)
    .filter((title): title is string => typeof title === "string" && !!title);

/** The shop's coded refusals (`cart-hold/policy.ts`): a code, a colon and its JSON. */
function codedSentence(message: string): string | null {
  const [, code, rest] =
    /^(unique_piece_held|unique_piece_busy|cart_hold_limit):(.*)$/s.exec(
      message,
    ) ?? [];
  if (!code) return null;
  const detail = parsed(rest ?? "");
  const pieces = titles(detail);
  const named = pieces.length ? ` Erről van szó: ${pieces.join(", ")}.` : "";
  if (code === "cart_hold_limit") {
    const max = (detail as { max?: unknown } | null)?.max;
    return typeof max === "number"
      ? `Egy kosárban legfeljebb ${max} egyedi darab lehet egyszerre.`
      : "Ebbe a kosárba több egyedi darab már nem fér.";
  }
  if (code === "unique_piece_busy")
    return `Ezt az egyedi darabot épp most teszi kosárba más is.${named} Próbáld újra egy perc múlva.`;
  const until = (Array.isArray(detail) ? detail : [])
    .map((one) => Date.parse((one as { until?: string } | null)?.until ?? ""))
    .filter(Number.isFinite);
  const time = until.length
    ? ` Ha addig nem veszik meg, ekkor szabadul fel: ${new Date(Math.max(...until)).toLocaleTimeString("hu-HU", { timeZone: "Europe/Budapest", hour: "2-digit", minute: "2-digit" })}.`
    : "";
  return `Ez az egyedi darab most egy másik vevő kosarában van.${named}${time}`;
}

const ENGLISH: readonly [RegExp, string][] = [
  [
    /required inventory/i,
    "Ebből a termékből most nincs ennyi a bolt készletén.",
  ],
  [
    /not have a price|no unit price/i,
    "Ennek a terméknek nincs ára az új boltban, ezért nem tehető kosárba.",
  ],
  [
    /not published|do not exist/i,
    "Ez a termék nincs közzétéve az új boltban, ezért nem tehető kosárba.",
  ],
  [
    /not within region/i,
    "Ebbe az országba az új bolt nem szállít: javítsd a címet.",
  ],
  // both are a lock another request holds: the cart's own, and the link's
  [/conflicted with another request|acquiring lock/i, BUSY],
];

/** The colleague's sentence for a refusal. Null: the shop said nothing a person could read. */
export function refusalSentence(body: string): string | null {
  const message = (parsed(body) as { message?: unknown } | null)?.message;
  if (typeof message !== "string" || !message.trim()) return null;
  const coded = codedSentence(message);
  if (coded) return coded;
  const known = ENGLISH.find(([pattern]) => pattern.test(message));
  if (known) return known[1];
  // the shop's own sentences are Hungarian and go on as they are; Medusa's English ones do not
  return /[áéíóöőúüű]/i.test(message) ? message : null;
}
