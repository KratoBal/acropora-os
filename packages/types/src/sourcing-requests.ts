/**
 * BESZERZÉSTÁMOGATÁS: THE SHARED SHAPES AND RULES (task beszerzes-s1, card 7fdeb4bb; Balázs 2026-12-14, plan
 * exchange/beszerzestamogatas/terv-2026-12-14.md).
 *
 * A light tracker for what a customer asked for and we do not have now: Luca finds a source, tells the customer a price,
 * the customer accepts, she orders, and tells the customer when it arrived. No quote document, no order, no deposit
 * (Balázs, 18:02 UTC): the price is a field and the acceptance is a status step.
 *
 * WHY THE RULES LIVE HERE AND NOT ONLY IN THE API: the web (S2) and the phone (S3) show the status buttons from the same
 * function the API checks with, so a button the server would refuse is never offered.
 */

export const SOURCING_REQUEST_CHANNELS = [
  "EMAIL",
  "MESSENGER_COMPANY",
  "MESSENGER_PRIVATE",
  "IN_STORE",
  "PHONE",
  "OTHER",
] as const;
export type SourcingRequestChannel = (typeof SOURCING_REQUEST_CHANNELS)[number];

export const SOURCING_REQUEST_CHANNEL_LABELS: Readonly<
  Record<SourcingRequestChannel, string>
> = {
  EMAIL: "E-mail",
  MESSENGER_COMPANY: "Messenger (céges)",
  MESSENGER_PRIVATE: "Messenger (privát)",
  IN_STORE: "Személyesen az üzletben",
  PHONE: "Telefon",
  OTHER: "Egyéb",
};

/** The way of one item, in order. LOST stands apart: it can be reached from any open status. */
export const SOURCING_ITEM_STATUSES = [
  "NEW",
  "RESEARCHING",
  "PRICE_GIVEN",
  "ACCEPTED",
  "ORDERED",
  "ARRIVED",
  "CUSTOMER_NOTIFIED",
  "HANDED_OVER",
  "LOST",
] as const;
export type SourcingItemStatus = (typeof SOURCING_ITEM_STATUSES)[number];

export const SOURCING_ITEM_STATUS_LABELS: Readonly<
  Record<SourcingItemStatus, string>
> = {
  NEW: "Új",
  RESEARCHING: "Forrást keresünk",
  PRICE_GIVEN: "Árat adtunk",
  ACCEPTED: "Elfogadta",
  ORDERED: "Megrendeltük",
  ARRIVED: "Megérkezett",
  CUSTOMER_NOTIFIED: "Értesítettük",
  HANDED_OVER: "Átadva",
  LOST: "Elveszett",
};

/** An item in one of these is done; a request is open while any of its items is not. */
export const SOURCING_ITEM_CLOSED_STATUSES = [
  "HANDED_OVER",
  "LOST",
] as const satisfies readonly SourcingItemStatus[];

/** The way without LOST: the order the forward and the one-step-back rules read. */
const WAY: readonly SourcingItemStatus[] = SOURCING_ITEM_STATUSES.filter(
  (status) => status !== "LOST",
);

/** From PRICE_GIVEN on, the item carries the price the customer was told (it is what they accept). */
const NEEDS_QUOTED_PRICE: readonly SourcingItemStatus[] = WAY.slice(
  WAY.indexOf("PRICE_GIVEN"),
);

/** Not yet arrived: an item in one of these with its expected date passed is overdue (the reminder of S4). */
export const SOURCING_ITEM_WAITING_STATUSES = WAY.slice(
  0,
  WAY.indexOf("ARRIVED"),
) as readonly SourcingItemStatus[];

export const SOURCING_LOST_REASONS = [
  "TOO_EXPENSIVE",
  "UNAVAILABLE",
  "CHANGED_MIND",
  "NO_ANSWER",
  "OTHER",
] as const;
export type SourcingLostReason = (typeof SOURCING_LOST_REASONS)[number];

export const SOURCING_LOST_REASON_LABELS: Readonly<
  Record<SourcingLostReason, string>
> = {
  TOO_EXPENSIVE: "Túl drága",
  UNAVAILABLE: "Nem beszerezhető",
  CHANGED_MIND: "Meggondolta magát",
  NO_ANSWER: "Nem válaszolt",
  OTHER: "Egyéb",
};

export const SOURCING_REQUEST_LOG_KINDS = [
  "CREATED",
  "ITEM_ADDED",
  "ITEM_UPDATED",
  "STATUS_CHANGED",
  "NOTE",
] as const;
export type SourcingRequestLogKind =
  (typeof SOURCING_REQUEST_LOG_KINDS)[number];

/** An item in this status carries the price told to the customer: it cannot be cleared there. */
export function sourcingStatusNeedsQuotedPrice(
  status: SourcingItemStatus,
): boolean {
  return NEEDS_QUOTED_PRICE.includes(status);
}

export function isSourcingItemClosed(status: SourcingItemStatus): boolean {
  return (SOURCING_ITEM_CLOSED_STATUSES as readonly string[]).includes(status);
}

/**
 * WHERE AN ITEM MAY GO FROM `from`, in the order the buttons stand:
 *   - forward to any later step (a step may be skipped: the customer may accept at once, the goods may come before
 *     anyone wrote down the order);
 *   - back exactly one step, to correct a wrong click (the log keeps both rows);
 *   - LOST from any open status;
 *   - from LOST only back to NEW (the customer came back: the item starts over, the reason is cleared).
 */
export function sourcingItemNextStatuses(
  from: SourcingItemStatus,
): readonly SourcingItemStatus[] {
  if (from === "LOST") return ["NEW"];
  const at = WAY.indexOf(from);
  const back = at > 0 ? [WAY[at - 1]!] : [];
  const forward = WAY.slice(at + 1);
  const lost: SourcingItemStatus[] = isSourcingItemClosed(from) ? [] : ["LOST"];
  return [...forward, ...back, ...lost];
}

/**
 * WHY A STATUS CHANGE CANNOT HAPPEN, in Hungarian, or `null` when it can. The API refuses with this sentence, the screens
 * show it before they send.
 */
export function sourcingTransitionProblem(
  from: SourcingItemStatus,
  to: SourcingItemStatus,
  item: {
    quotedPrice: number | null;
    lostReason: SourcingLostReason | null;
  },
): string | null {
  if (from === to) return "A tétel már ebben az állapotban van.";
  if (!sourcingItemNextStatuses(from).includes(to))
    return `A tétel nem léphet „${SOURCING_ITEM_STATUS_LABELS[from]}” állapotból „${SOURCING_ITEM_STATUS_LABELS[to]}” állapotba.`;
  if (to === "LOST" && item.lostReason === null)
    return "Az elveszett tételhez meg kell adni az okát.";
  if (sourcingStatusNeedsQuotedPrice(to) && item.quotedPrice === null)
    return "Ehhez az állapothoz meg kell adni a vevőnek mondott árat.";
  return null;
}

/** A request is open while any item is open; a request without items (none can be stored) counts as closed. */
export function isSourcingRequestOpen(
  items: readonly { status: SourcingItemStatus }[],
): boolean {
  return items.some((item) => !isSourcingItemClosed(item.status));
}

/**
 * OVERDUE: the expected arrival day has passed (`today` is the shop's calendar day, `YYYY-MM-DD`) and the item has not
 * arrived. The day itself is not overdue yet.
 */
export function isSourcingItemOverdue(
  item: { status: SourcingItemStatus; expectedArrivalOn: string | null },
  today: string,
): boolean {
  return (
    item.expectedArrivalOn !== null &&
    item.expectedArrivalOn < today &&
    SOURCING_ITEM_WAITING_STATUSES.includes(item.status)
  );
}

// ---------------------------------------------------------------------------
// The API's answers. Dates are ISO strings, calendar days `YYYY-MM-DD`, prices whole gross forints.

export interface SourcingPerson {
  id: string;
  name: string;
}

export interface SourcingRequestItemView {
  id: string;
  position: number;
  product: { id: string; name: string } | null;
  description: string | null;
  species: string | null;
  size: string | null;
  quantity: number;
  supplier: { id: string; name: string } | null;
  supplierName: string | null;
  purchasePrice: number | null;
  quotedPrice: number | null;
  expectedArrivalOn: string | null;
  status: SourcingItemStatus;
  statusChangedAt: string;
  lostReason: SourcingLostReason | null;
  lostNote: string | null;
  overdue: boolean;
}

export interface SourcingRequestLogEntry {
  id: string;
  kind: SourcingRequestLogKind;
  itemId: string | null;
  fromStatus: SourcingItemStatus | null;
  toStatus: SourcingItemStatus | null;
  channel: SourcingRequestChannel | null;
  text: string | null;
  /** ITEM_UPDATED: the changed fields' names */
  changedFields: string[] | null;
  actor: SourcingPerson | null;
  createdAt: string;
}

export interface SourcingRequestSummary {
  id: string;
  customer: { id: string; name: string } | null;
  contactName: string;
  contactPhone: string | null;
  contactEmail: string | null;
  channel: SourcingRequestChannel;
  receivedAt: string;
  owner: SourcingPerson | null;
  note: string | null;
  open: boolean;
  overdue: boolean;
  items: SourcingRequestItemView[];
  updatedAt: string;
}

export interface SourcingRequestDetail extends SourcingRequestSummary {
  createdBy: SourcingPerson | null;
  createdAt: string;
  log: SourcingRequestLogEntry[];
}

export interface SourcingRequestPage {
  items: SourcingRequestSummary[];
  /** the next page's cursor, `null` on the last page */
  nextCursor: string | null;
}
