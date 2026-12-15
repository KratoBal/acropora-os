/**
 * BESZERZÉSTÁMOGATÁS ON THE PHONE (task beszerzes-s3, card 7fdeb4bb): THE SHARED RULES, COPIED.
 *
 * The web and the API take these from `packages/types/src/sourcing-requests.ts`; the Expo app cannot import the pnpm
 * workspace packages (docs/MOBILE-DEVELOPMENT.md), so it keeps this copy. The copy is not trusted by hand:
 * `rules.spec.ts` runs the shared source itself and compares every table and every function's answer for every status,
 * so a button the server would refuse is never offered here either.
 *
 * Only what the phone uses is copied: the statuses and their words, the way of an item (next step, where it may go,
 * why it may not), and whose turn it is. The overdue and stale signals come from the server's flags.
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
  LOST: "Nem valósult meg",
};

export const SOURCING_ITEM_CLOSED_STATUSES = [
  "HANDED_OVER",
  "LOST",
] as const satisfies readonly SourcingItemStatus[];

/** The way without LOST: the order the forward and the one-step-back rules read. */
export const SOURCING_WAY: readonly SourcingItemStatus[] =
  SOURCING_ITEM_STATUSES.filter((status) => status !== "LOST");

const NEEDS_QUOTED_PRICE: readonly SourcingItemStatus[] = SOURCING_WAY.slice(
  SOURCING_WAY.indexOf("PRICE_GIVEN"),
);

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

/** The three a closing may choose (Balázs 2026-12-14 22:24 UTC); the API refuses the others on a new closing. */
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

export function sourcingStatusNeedsQuotedPrice(
  status: SourcingItemStatus,
): boolean {
  return NEEDS_QUOTED_PRICE.includes(status);
}

export function isSourcingItemClosed(status: SourcingItemStatus): boolean {
  return (SOURCING_ITEM_CLOSED_STATUSES as readonly string[]).includes(status);
}

/** Where an item may go from `from`: forward to any later step, back one, LOST from an open one, from LOST only NEW. */
export function sourcingItemNextStatuses(
  from: SourcingItemStatus,
): readonly SourcingItemStatus[] {
  if (from === "LOST") return ["NEW"];
  const at = SOURCING_WAY.indexOf(from);
  const back = at > 0 ? [SOURCING_WAY[at - 1]!] : [];
  const forward = SOURCING_WAY.slice(at + 1);
  const lost: SourcingItemStatus[] = isSourcingItemClosed(from) ? [] : ["LOST"];
  return [...forward, ...back, ...lost];
}

/** Why a status change cannot happen, in the API's own Hungarian sentence, or `null` when it can. */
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

/** An overdue or a stale item is the shop's turn whatever its status says. */
export function sourcingItemTurn(item: {
  status: SourcingItemStatus;
  overdue: boolean;
  stale: boolean;
}): SourcingTurn {
  if (item.overdue || item.stale) return "MINE";
  return SOURCING_STATUS_TURNS[item.status];
}

/** The main button of an item: the next step on the way, from LOST back to NEW, `null` when handed over. */
export function sourcingItemNextStep(
  from: SourcingItemStatus,
): SourcingItemStatus | null {
  if (from === "LOST") return "NEW";
  return SOURCING_WAY[SOURCING_WAY.indexOf(from) + 1] ?? null;
}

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
