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
  // Balázs 2026-12-14 22:24 UTC: the screens say this; the code keeps LOST
  LOST: "Nem valósult meg",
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
  "BOUGHT_ELSEWHERE",
] as const;
export type SourcingLostReason = (typeof SOURCING_LOST_REASONS)[number];

export const SOURCING_LOST_REASON_LABELS: Readonly<
  Record<SourcingLostReason, string>
> = {
  TOO_EXPENSIVE: "Túl drága",
  UNAVAILABLE: "Nem beszerezhető",
  CHANGED_MIND: "Vevő elállt",
  NO_ANSWER: "Nem válaszolt",
  OTHER: "Egyéb",
  BOUGHT_ELSEWHERE: "Máshol vette",
};

/**
 * THE REASONS A CLOSING MAY CHOOSE (Balázs 2026-12-14 22:24 UTC, S2): the customer withdrew, it cannot be sourced, they
 * bought it elsewhere; anything more goes as free text to the log. The other values stay readable for an older row.
 */
export const SOURCING_LOST_REASON_CHOICES = [
  "CHANGED_MIND",
  "UNAVAILABLE",
  "BOUGHT_ELSEWHERE",
] as const satisfies readonly SourcingLostReason[];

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
    return "A meg nem valósult tételhez meg kell adni az okát.";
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

/** A price given to the customer and no answer for this many days: the shop should ask again (plan "Signals"). */
export const SOURCING_PRICE_GIVEN_STALE_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** STALE: PRICE_GIVEN and its status has not moved for `SOURCING_PRICE_GIVEN_STALE_DAYS` whole days. */
export function isSourcingItemStale(
  item: { status: SourcingItemStatus; statusChangedAt: string | Date },
  now: Date,
): boolean {
  return (
    item.status === "PRICE_GIVEN" &&
    now.getTime() - new Date(item.statusChangedAt).getTime() >=
      SOURCING_PRICE_GIVEN_STALE_DAYS * DAY_MS
  );
}

// ---------------------------------------------------------------------------
// WHOSE TURN IT IS (S2 design, Picasso 2026-12-14, exchange/beszerzestamogatas/design-s2/TERV.md): the list is not
// sorted by the eight statuses but by who has to act. The web and the phone filter by it, and the server counts it.

/** In urgency order: a request shows under its most urgent item's turn. */
export const SOURCING_TURNS = [
  "MINE",
  "CUSTOMER",
  "IN_TRANSIT",
  "CLOSED",
] as const;
export type SourcingTurn = (typeof SOURCING_TURNS)[number];

export const SOURCING_TURN_LABELS: Readonly<Record<SourcingTurn, string>> = {
  MINE: "Rám vár",
  CUSTOMER: "Vevőre vár",
  IN_TRANSIT: "Úton",
  CLOSED: "Lezárt",
};

/**
 * THE TURN OF ONE STATUS, before the signals. CUSTOMER_NOTIFIED is the customer's turn, not closed: the item is still
 * open until it is handed over (the design drew it under "Lezárt"; the list would then hide goods waiting on the shelf).
 */
export const SOURCING_STATUS_TURNS: Readonly<
  Record<SourcingItemStatus, SourcingTurn>
> = {
  NEW: "MINE",
  RESEARCHING: "MINE",
  PRICE_GIVEN: "CUSTOMER",
  ACCEPTED: "IN_TRANSIT",
  ORDERED: "IN_TRANSIT",
  ARRIVED: "MINE",
  CUSTOMER_NOTIFIED: "CUSTOMER",
  HANDED_OVER: "CLOSED",
  LOST: "CLOSED",
};

/** The statuses whose turn is `turn` by the table above. */
export function sourcingStatusesOfTurn(
  turn: SourcingTurn,
): SourcingItemStatus[] {
  return SOURCING_ITEM_STATUSES.filter(
    (status) => SOURCING_STATUS_TURNS[status] === turn,
  );
}

/** An overdue or a stale item is the shop's turn whatever its status says: those are the reminders made visible. */
export function sourcingItemTurn(item: {
  status: SourcingItemStatus;
  overdue: boolean;
  stale: boolean;
}): SourcingTurn {
  if (item.overdue || item.stale) return "MINE";
  return SOURCING_STATUS_TURNS[item.status];
}

/** The most urgent of the items' turns; a request without items (none can be stored) is closed. */
export function sourcingRequestTurn(
  items: readonly SourcingTurn[],
): SourcingTurn {
  return (
    SOURCING_TURNS.find((turn) => items.includes(turn)) ?? ("CLOSED" as const)
  );
}

/**
 * THE MAIN BUTTON OF AN ITEM: the next step on the way, or from LOST back to NEW; `null` when the item is handed over.
 * Jumping elsewhere is a secondary menu fed by `sourcingItemNextStatuses`.
 */
export function sourcingItemNextStep(
  from: SourcingItemStatus,
): SourcingItemStatus | null {
  if (from === "LOST") return "NEW";
  return WAY[WAY.indexOf(from) + 1] ?? null;
}

/** The main button's text, by the status it steps to. */
export const SOURCING_STEP_ACTION_LABELS: Readonly<
  Record<SourcingItemStatus, string>
> = {
  NEW: "Újranyitás",
  RESEARCHING: "Utánajárok",
  PRICE_GIVEN: "Árat adtam…",
  ACCEPTED: "Elfogadta",
  ORDERED: "Megrendeltem",
  ARRIVED: "Megérkezett",
  CUSTOMER_NOTIFIED: "Szóltam a vevőnek",
  HANDED_OVER: "Átadtam",
  LOST: "Nem valósult meg",
};

/** What to do now, under the status badge. ORDERED with an expected day shows the day instead (the screen formats it). */
export const SOURCING_NEXT_STEP_HINTS: Readonly<
  Record<SourcingItemStatus, string>
> = {
  NEW: "Nézz utána, ki szállítja",
  RESEARCHING: "Adj árat a vevőnek",
  PRICE_GIVEN: "A vevő válaszára vár",
  ACCEPTED: "Rendeld meg",
  ORDERED: "Megérkezésre vár",
  ARRIVED: "Szólj a vevőnek",
  CUSTOMER_NOTIFIED: "Átvételre vár",
  HANDED_OVER: "Kész",
  LOST: "Nem valósult meg",
};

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
  /** PRICE_GIVEN with no move for `SOURCING_PRICE_GIVEN_STALE_DAYS` days, counted on the server */
  stale: boolean;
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
  /** whose turn it is: the most urgent item's (`sourcingRequestTurn`), counted on the server */
  turn: SourcingTurn;
  /** an item is overdue or stale: the list puts these first under "Rám vár" */
  attention: boolean;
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

/** The list's filter buttons: how many requests each turn holds, and all of them (same channel, owner and text). */
export type SourcingTurnCounts = Record<SourcingTurn, number> & {
  ALL: number;
  /** requests with an overdue or a stale item (all of them are under MINE) */
  ATTENTION: number;
};

/** The list's query; every field optional. */
export interface SourcingRequestListQuery {
  turn?: SourcingTurn;
  /** `true`: only requests with an overdue or a stale item; `false`: only those without */
  attention?: boolean;
  open?: boolean;
  status?: SourcingItemStatus;
  channel?: SourcingRequestChannel;
  ownerId?: string;
  overdue?: boolean;
  q?: string;
  cursor?: string;
}

/** One item to write. On an edit an absent field stays and `null` clears it. */
export interface SourcingItemInput {
  productId?: string | null;
  description?: string | null;
  species?: string | null;
  size?: string | null;
  quantity?: number;
  supplierId?: string | null;
  supplierName?: string | null;
  purchasePrice?: number | null;
  quotedPrice?: number | null;
  /** `YYYY-MM-DD` */
  expectedArrivalOn?: string | null;
}

/** The customer and the channel. On an edit every field is optional and `null` clears. */
export interface SourcingHeaderInput {
  customerId?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  channel?: SourcingRequestChannel;
  /** ISO time; the entry's time when absent */
  receivedAt?: string;
  ownerId?: string | null;
  note?: string | null;
}

export interface CreateSourcingRequestInput extends SourcingHeaderInput {
  channel: SourcingRequestChannel;
  items: SourcingItemInput[];
}

export interface SourcingStatusInput {
  status: SourcingItemStatus;
  /** the status the screen showed; a 409 answers if it moved meanwhile */
  fromStatus: SourcingItemStatus;
  lostReason?: SourcingLostReason;
  lostNote?: string;
  quotedPrice?: number;
  text?: string;
}

export interface SourcingNoteInput {
  text: string;
  channel?: SourcingRequestChannel;
}
