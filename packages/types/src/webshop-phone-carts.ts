/**
 * TELEPHONE ORDERS (card 551c792e, part 3). A colleague puts a real cart together for a customer on the phone, and the customer
 * finishes it in the shop's own checkout, from a link that arrives by mail. The cart is the shop's; the OS only asks for changes.
 */

export type WebshopPhoneCartAddress = {
  lastName: string;
  firstName: string;
  company: string;
  postalCode: string;
  city: string;
  /** street, house number and the rest in one line */
  line1: string;
  phone: string;
  countryCode: string;
};

export const EMPTY_PHONE_CART_ADDRESS: WebshopPhoneCartAddress = {
  lastName: "",
  firstName: "",
  company: "",
  postalCode: "",
  city: "",
  line1: "",
  phone: "",
  countryCode: "hu",
};

export type WebshopPhoneCartLine = {
  id: string;
  title: string;
  quantity: number;
  unitPrice: number;
  total: number;
};

/** `stopped`: the contact was corrected after it was sent, a new one has to go out. */
export type WebshopPhoneCartLinkState =
  "live" | "stopped" | "locked" | "expired";

export type WebshopPhoneCartLink = {
  state: WebshopPhoneCartLinkState;
  sentAt: string;
  sentByName: string | null;
  expiresAt: string;
};

export type WebshopPhoneCart = {
  id: string;
  email: string | null;
  /** The cart is a customer's account: its mail goes to the account's own address. */
  accountBound: boolean;
  /** The customer placed the order from it: nothing can change on it any more. */
  ordered: boolean;
  /** The customer is at the payment step. */
  paying: boolean;
  lines: WebshopPhoneCartLine[];
  itemTotal: number;
  address: WebshopPhoneCartAddress;
  link: WebshopPhoneCartLink | null;
};

/** A row of the last telephone carts; `cart` is null when the shop did not give it back. */
export type WebshopPhoneCartRow = {
  id: string;
  createdAt: string;
  createdByName: string | null;
  cart: WebshopPhoneCart | null;
};

export type WebshopPhoneCartItemInput = { variantId: string; quantity: number };

/** EXACTLY ONE of the two: an account is bound only when the colleague picked it, never because an e-mail address matches. */
export type WebshopPhoneCartCreateInput = {
  email: string | null;
  customerId: string | null;
  address: WebshopPhoneCartAddress;
  items: WebshopPhoneCartItemInput[];
};

export type WebshopPhoneCartContactInput = {
  /** null leaves it as it is */
  email: string | null;
  address: WebshopPhoneCartAddress;
};

export type WebshopPhoneCartCustomer = {
  id: string;
  email: string;
  name: string | null;
  /** The address the account ships to, when it has one. */
  address: WebshopPhoneCartAddress | null;
};

/**
 * `ready` false: the shop that runs now has no telephone carts yet, its next release brings them. `unanswered`: no answer came, so
 * it is not known, and the form stays usable.
 */
export type WebshopPhoneCartReady = { ready: boolean; unanswered?: true };

/** `sent` false: the mail did not go out and the earlier link is over too; `message` says so. */
export type WebshopPhoneCartLinkResult = {
  /** null: the link's own answer came, but the cart could not be read after it */
  cart: WebshopPhoneCart | null;
  sent: boolean;
  message: string | null;
};

export const WEBSHOP_PHONE_CART_LIMITS = {
  quantityMax: 999,
  itemsMax: 50,
  textMax: 200,
} as const;

/** As the shop reads a phone number (`isUsablePhone`): nine to fifteen digits, spacing aside. */
export const isUsablePhoneNumber = (value: string): boolean =>
  /^\+?\d{9,15}$/.test(value.replace(/[\s\-/().]/g, ""));

/** What the customer can open the link with: one of the two has to stand on the delivery address. */
export const phoneCartOpens = (
  address: Pick<WebshopPhoneCartAddress, "postalCode" | "phone">,
): boolean =>
  address.postalCode.trim() !== "" || isUsablePhoneNumber(address.phone);

export const isPhoneCartQuantity = (value: number): boolean =>
  Number.isInteger(value) &&
  value >= 1 &&
  value <= WEBSHOP_PHONE_CART_LIMITS.quantityMax;

/** As the shop reads an e-mail address (zod's `email()`, 254 characters): no accented letter, no dot at either end or two in a row. */
const isShopEmail = (value: string): boolean =>
  value.length <= 254 &&
  /^(?!\.)(?!.*\.\.)[a-z0-9_'+\-.]*[a-z0-9_+-]@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i.test(
    value,
  );

/** One rule for the form and the API: what stops the contact from being saved, by field. */
export function phoneCartContactErrors(contact: {
  /** null: an account's own address, or not asked for */
  email: string | null;
  address: WebshopPhoneCartAddress;
}): Partial<Record<"email" | "phone" | "address", string>> {
  const errors: Partial<Record<"email" | "phone" | "address", string>> = {};
  if (contact.email !== null && !isShopEmail(contact.email.trim()))
    errors.email =
      "Írj be egy érvényes e-mail címet (ékezet és szóköz nem lehet benne).";
  if (
    contact.address.phone.trim() &&
    !isUsablePhoneNumber(contact.address.phone)
  )
    errors.phone = "A telefonszám 9–15 számjegy, például +36 30 123 4567.";
  else if (!phoneCartOpens(contact.address))
    errors.address =
      "Az irányítószám vagy a telefonszám kell: ezzel nyitja meg a vevő a linket.";
  return errors;
}
