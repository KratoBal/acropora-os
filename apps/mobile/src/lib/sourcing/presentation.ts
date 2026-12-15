import {
  SOURCING_ITEM_STATUSES,
  SOURCING_ITEM_STATUS_LABELS,
  SOURCING_LOST_REASON_LABELS,
  SOURCING_NEXT_STEP_HINTS,
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_WAY,
  sourcingItemNextStep,
  sourcingItemTurn,
  sourcingStatusNeedsQuotedPrice,
  type SourcingItemStatus,
  type SourcingRequestChannel,
} from "./rules";
import type {
  CreateSourcingRequestInput,
  SourcingCustomerMatch,
  SourcingRequestItemView,
  SourcingRequestLogEntry,
  SourcingRequestSummary,
} from "./types";

/**
 * WHAT THE PHONE'S LIST AND DETAIL SHOW (task beszerzes-s3), as plain functions that run under `node --test`. The same
 * words as the web's `apps/web/src/components/sourcing/sourcing-view.ts` (Picasso's S2 plan,
 * exchange/beszerzestamogatas/design-s2/TERV.md); the rules come from `./rules` and the server's flags.
 */

/** The badge colour groups, not one per status (Picasso: "színcsoport, nem 8 szín"); the badge is always text too. */
export type SourcingBadgeTone =
  "info" | "neutral" | "accent" | "warning" | "success" | "muted";

export const SOURCING_STATUS_TONE: Readonly<
  Record<SourcingItemStatus, SourcingBadgeTone>
> = {
  NEW: "info",
  RESEARCHING: "info",
  PRICE_GIVEN: "neutral",
  ACCEPTED: "accent",
  ORDERED: "accent",
  // the customer waits for the news: the urgent one (the design's orange)
  ARRIVED: "warning",
  CUSTOMER_NOTIFIED: "success",
  HANDED_OVER: "success",
  LOST: "muted",
};

const budapestDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The shop's calendar day of an instant, `YYYY-MM-DD`. */
export function budapestDayKey(instant: string | Date): string {
  return budapestDay.format(
    typeof instant === "string" ? new Date(instant) : instant,
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole calendar days from `from` to `to`, both `YYYY-MM-DD`. */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
}

const shortDay = new Intl.DateTimeFormat("hu-HU", {
  month: "short",
  day: "numeric",
  timeZone: "Europe/Budapest",
});
const dayAndTime = new Intl.DateTimeFormat("hu-HU", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Budapest",
});

/** "dec. 18." for a calendar day (`YYYY-MM-DD`) or a moment. */
export function formatShortDay(value: string): string {
  const instant = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T12:00:00Z`)
    : new Date(value);
  return shortDay.format(instant);
}

/** "dec. 13. 10:12" for a log row. */
export function formatLogTime(value: string): string {
  return dayAndTime.format(new Date(value));
}

/** "ma", "tegnap", "3 napja", by the shop's calendar days. */
export function formatDaysAgo(instant: string, now: Date): string {
  const days = daysBetween(budapestDayKey(instant), budapestDayKey(now));
  if (days <= 0) return "ma";
  if (days === 1) return "tegnap";
  return `${days} napja`;
}

/** "24 000 Ft"; `null` stays empty for the caller to decide. */
export function formatForint(value: number | null): string | null {
  if (value === null) return null;
  // grouping by hand: hu-HU leaves a four-digit number ungrouped, and Hermes' Intl differs between builds
  return `${String(value).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} Ft`;
}

/** What the customer asked for, in one line: the product, or the text, or the species with its size. */
export function sourcingItemSubject(item: SourcingRequestItemView): string {
  const name = item.product?.name ?? item.description ?? item.species ?? "";
  const text = [name, item.size].filter(Boolean).join(", ");
  return item.quantity > 1 ? `${text} (${item.quantity} db)` : text;
}

/** The line under the badge: what to do now. LOST says why, ORDERED with a day says the day. */
export function sourcingNextStepText(item: SourcingRequestItemView): string {
  if (item.status === "LOST")
    return item.lostReason
      ? `${SOURCING_NEXT_STEP_HINTS.LOST}: ${SOURCING_LOST_REASON_LABELS[item.lostReason].toLowerCase()}`
      : SOURCING_NEXT_STEP_HINTS.LOST;
  if (item.status === "ORDERED" && item.expectedArrivalOn && !item.overdue)
    return `Várható: ${formatShortDay(item.expectedArrivalOn)}`;
  return SOURCING_NEXT_STEP_HINTS[item.status];
}

/** The red line of a late or a still item, with what to do; `null` when neither (the server's flags). */
export function sourcingDelay(
  item: SourcingRequestItemView,
  now: Date,
): { text: string; action: string } | null {
  const today = budapestDayKey(now);
  if (item.overdue && item.expectedArrivalOn)
    return {
      text: `${daysBetween(item.expectedArrivalOn, today)} napja késik`,
      action: "Kérdezz rá a szállítónál",
    };
  if (item.stale)
    return {
      text: `${daysBetween(budapestDayKey(item.statusChangedAt), today)} napja nem mozdult`,
      action: "Kérdezz rá a vevőnél",
    };
  return null;
}

/**
 * THE ITEM A ROW SHOWS: of the items that give the request its turn, a late or still one first, then an arrived one,
 * then the earliest on the way (the web's rule, #3499).
 */
export function sourcingLeadItem(
  request: SourcingRequestSummary,
): SourcingRequestItemView {
  const ofTurn = request.items.filter(
    (item) => sourcingItemTurn(item) === request.turn,
  );
  const pool = ofTurn.length ? ofTurn : request.items;
  const order = (item: SourcingRequestItemView) =>
    (item.overdue || item.stale ? 0 : item.status === "ARRIVED" ? 100 : 200) +
    SOURCING_ITEM_STATUSES.indexOf(item.status);
  return [...pool].sort((a, b) => order(a) - order(b))[0]!;
}

/** The last time anything moved on the request: a status step or a header edit. */
export function sourcingLastMove(request: SourcingRequestSummary): string {
  return request.items.reduce(
    (latest, item) =>
      item.statusChangedAt > latest ? item.statusChangedAt : latest,
    request.updatedAt,
  );
}

/**
 * A PRICE IS PER PIECE (Luca, 2026-12-15: "ha azonos termékből van több darab, akkor nem szorozza fel"): an item is one product with its
 * count, and the line's amount is the count times its price. `null` when the price is not given.
 */
export function sourcingLineAmount(
  item: Pick<SourcingRequestItemView, "quantity">,
  unitPrice: number | null,
): number | null {
  return unitPrice === null ? null : unitPrice * item.quantity;
}

/** The price told to the customer, all the items still alive, each its count times its price; `null` when none has one. */
export function sourcingQuotedTotal(
  items: readonly SourcingRequestItemView[],
): number | null {
  const priced = items.filter(
    (item) => item.status !== "LOST" && item.quotedPrice !== null,
  );
  return priced.length
    ? priced.reduce(
        (sum, item) => sum + sourcingLineAmount(item, item.quotedPrice)!,
        0,
      )
    : null;
}

/** A price on an item card: the price per piece, and with more than one the line's amount too ("12 000 Ft/db · 3 db: 36 000 Ft"). */
export function sourcingPriceText(
  item: Pick<SourcingRequestItemView, "quantity">,
  unitPrice: number | null,
): string | null {
  const unit = formatForint(unitPrice);
  if (unit === null) return null;
  return item.quantity > 1
    ? `${unit}/db · ${item.quantity} db: ${formatForint(sourcingLineAmount(item, unitPrice))}`
    : unit;
}

export function sourcingCustomerName(request: SourcingRequestSummary): string {
  return request.customer?.name ?? request.contactName;
}

/** "6 / 8 · Megérkezett. Következő: szólj a vevőnek." */
export function sourcingProgressText(item: SourcingRequestItemView): string {
  if (item.status === "LOST") return sourcingNextStepText(item);
  const at = SOURCING_WAY.indexOf(item.status) + 1;
  const label = SOURCING_ITEM_STATUS_LABELS[item.status];
  return sourcingItemNextStep(item.status)
    ? `${at} / ${SOURCING_WAY.length} · ${label}. Következő: ${SOURCING_NEXT_STEP_HINTS[item.status].toLowerCase()}.`
    : `${at} / ${SOURCING_WAY.length} · ${label}.`;
}

/** A step that asks for something first (the price, the arrival day, the reason); the others go at once. */
export function sourcingStepNeedsPanel(
  item: Pick<SourcingRequestItemView, "quotedPrice">,
  to: SourcingItemStatus,
): boolean {
  return (
    to === "PRICE_GIVEN" ||
    to === "ORDERED" ||
    to === "LOST" ||
    (sourcingStatusNeedsQuotedPrice(to) && item.quotedPrice === null)
  );
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
  productId: "termék",
  description: "leírás",
  species: "faj",
  size: "méret",
  quantity: "mennyiség",
  supplierId: "szállító",
  supplierName: "szállító",
  purchasePrice: "beszerzési egységár",
  quotedPrice: "vevőnek mondott egységár",
  expectedArrivalOn: "várható érkezés",
};

/** One log row in words: what happened, on which item, and the remark if any. */
export function sourcingLogText(
  entry: SourcingRequestLogEntry,
  items: readonly SourcingRequestItemView[],
): string {
  const item = items.find((candidate) => candidate.id === entry.itemId);
  const subject = item ? sourcingItemSubject(item) : null;
  const channel = entry.channel
    ? SOURCING_REQUEST_CHANNEL_LABELS[entry.channel]
    : null;
  const remark = entry.text ? ` ${entry.text}` : "";
  switch (entry.kind) {
    case "CREATED":
      return `Új megkeresés${channel ? `, ${channel}` : ""}.${remark}`;
    case "ITEM_ADDED":
      return `Új tétel${subject ? `: ${subject}` : ""}.${remark}`;
    case "ITEM_UPDATED": {
      const fields = [
        ...new Set(
          (entry.changedFields ?? []).map(
            (field) => FIELD_LABELS[field] ?? field,
          ),
        ),
      ];
      return `Módosítva${subject ? ` (${subject})` : ""}${fields.length ? `: ${fields.join(", ")}` : ""}.${remark}`;
    }
    case "STATUS_CHANGED":
      return `${subject ? `${subject}: ` : ""}${entry.fromStatus ? `${SOURCING_ITEM_STATUS_LABELS[entry.fromStatus]} → ` : ""}${entry.toStatus ? SOURCING_ITEM_STATUS_LABELS[entry.toStatus] : ""}.${remark}`;
    case "NOTE":
      return `${channel ? `${channel}: ` : ""}${entry.text ?? ""}`;
  }
}

/** A typed phone number: digits with the usual separators, at least six digits. */
export function looksLikePhone(value: string): boolean {
  return /^[+\d\s()/-]+$/.test(value) && value.replace(/\D/g, "").length >= 6;
}

/** A whole forint amount typed by hand ("24 000", "24000 Ft"); `null` for empty, `undefined` for not a number. */
export function parseForint(value: string): number | null | undefined {
  const digits = value.replace(/[\s.]|Ft/gi, "");
  if (digits === "") return null;
  return /^\d{1,10}$/.test(digits) ? Number(digits) : undefined;
}

/** A typed piece count: a whole number from 1 to 100 000 (the server's bound); `undefined` for anything else, empty included. */
export function parseQuantity(value: string): number | undefined {
  const digits = value.trim();
  if (!/^\d{1,6}$/.test(digits)) return undefined;
  const count = Number(digits);
  return count >= 1 && count <= 100_000 ? count : undefined;
}

/** One item row of the quick entry, after parsing (beszerzes-kep: several items, each with its count). */
export interface SourcingCreateItemForm {
  what: string;
  quantity: number;
  quotedPrice: number | null;
  purchasePrice: number | null;
}

/**
 * What the quick entry sends: a linked customer, or the typed name; a phone number goes to the phone too. The items go in
 * the form's order: the server numbers them in that order, so the created request's item `i` is the form's row `i` (its
 * photos go there after the create).
 */
export function sourcingCreateInput(form: {
  customer: SourcingCustomerMatch | null;
  who: string;
  channel: SourcingRequestChannel;
  items: readonly SourcingCreateItemForm[];
}): CreateSourcingRequestInput {
  const who = form.who.trim();
  const phone = !form.customer && looksLikePhone(who) ? who : null;
  return {
    channel: form.channel,
    ...(form.customer
      ? { customerId: form.customer.id }
      : { contactName: who, contactPhone: phone }),
    items: form.items.map((item) => ({
      description: item.what.trim(),
      quantity: item.quantity,
      quotedPrice: item.quotedPrice,
      purchasePrice: item.purchasePrice,
    })),
  };
}

/**
 * THE LIST'S EMPTY AND FAILED STATES ARE TWO SENTENCES (Picasso, "Állapotok"): a failed load must never read as "nothing
 * to do". This is the empty one; the failed one is `SOURCING_LOAD_FAILED_TEXT`.
 */
export function sourcingEmptyText(
  turn: "MINE" | "CUSTOMER" | "IN_TRANSIT" | "CLOSED" | "ALL",
  searching: boolean,
): { title: string; text: string } {
  if (searching)
    return {
      title: "Nincs találat.",
      text: "Erre a keresésre nincs megkeresés.",
    };
  if (turn === "MINE")
    return {
      title: "Nincs teendőd.",
      text: "Minden megkeresés a vevőre vagy a szállítóra vár. Új megkeresést a + gombbal veszel fel.",
    };
  return {
    title: "Itt nincs megkeresés.",
    text: "Új megkeresést a + gombbal veszel fel.",
  };
}

export const SOURCING_LOAD_FAILED_TEXT =
  "A megkeresések nem töltődtek be. Ez nem azt jelenti, hogy nincs teendőd.";

/** A list tab: a turn, or all of them. */
export type SourcingTab = "MINE" | "CUSTOMER" | "IN_TRANSIT" | "CLOSED" | "ALL";

export const SOURCING_TABS: readonly SourcingTab[] = [
  "MINE",
  "CUSTOMER",
  "IN_TRANSIT",
  "CLOSED",
  "ALL",
];

/** The pages a tab reads, in order: under "Rám vár" first the late and still ones, then the others (the web's rule). */
export function sourcingTabSources(
  tab: SourcingTab,
): { turn?: Exclude<SourcingTab, "ALL">; attention?: boolean }[] {
  if (tab === "MINE")
    return [
      { turn: "MINE", attention: true },
      { turn: "MINE", attention: false },
    ];
  return [tab === "ALL" ? {} : { turn: tab }];
}

/** Where the next page is read from: which source of the tab, and its cursor. */
export interface SourcingPagePosition {
  source: number;
  cursor: string | null;
}

/**
 * ONE PAGE OF A TAB, ACROSS ITS SOURCES: reads from `from` on until a page has a next cursor or the sources end, so the
 * late ones and the rest join without a gap. `next` is `null` after the last source's last page.
 */
export async function readSourcingTabPage<Row>(
  sources: readonly object[],
  from: SourcingPagePosition,
  fetchPage: (
    source: number,
    cursor: string | null,
  ) => Promise<{ items: Row[]; nextCursor: string | null }>,
): Promise<{ items: Row[]; next: SourcingPagePosition | null }> {
  const items: Row[] = [];
  for (let at = from.source; at < sources.length; at += 1) {
    const page = await fetchPage(at, at === from.source ? from.cursor : null);
    items.push(...page.items);
    if (page.nextCursor)
      return { items, next: { source: at, cursor: page.nextCursor } };
  }
  return { items, next: null };
}
