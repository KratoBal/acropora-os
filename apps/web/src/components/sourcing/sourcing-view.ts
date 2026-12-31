import {
  budapestDayKey,
  SOURCING_ITEM_STATUS_LABELS,
  SOURCING_ITEM_STATUSES,
  SOURCING_LOST_REASON_LABELS,
  SOURCING_NEXT_STEP_HINTS,
  SOURCING_REQUEST_CHANNEL_LABELS,
  sourcingItemTurn,
  type CreateSourcingRequestInput,
  type CustomerSummary,
  type SourcingItemStatus,
  type SourcingMergeFacts,
  type SourcingRequestItemView,
  type SourcingRequestLogEntry,
  type SourcingRequestChannel,
  type SourcingRequestSummary,
} from "@acropora/types";

import type { PilotBadgeVariant } from "@/components/pilot/pilot-ui";

/**
 * BESZERZÉSTÁMOGATÁS ON THE WEB (beszerzes-s2): what the list and the detail page show, as plain functions. The rules
 * (whose turn, overdue, stale, the next step) come from `@acropora/types` and the server's flags; here only the words
 * and the colours (Picasso's S2 plan, exchange/beszerzestamogatas/design-s2/TERV.md).
 */

/** The badge colours by group, not one per status: the badge is always text too (Picasso: "színcsoport, nem 8 szín"). */
export const SOURCING_STATUS_BADGE: Readonly<
  Record<SourcingItemStatus, PilotBadgeVariant>
> = {
  NEW: "blue",
  RESEARCHING: "blue",
  PRICE_GIVEN: "grey",
  ACCEPTED: "teal",
  ORDERED: "teal",
  // the customer waits for the news: the urgent one (the design's orange; the pilot set has amber for it)
  ARRIVED: "amber",
  CUSTOMER_NOTIFIED: "success",
  HANDED_OVER: "success",
  LOST: "default",
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole calendar days from `from` to `to`, both `YYYY-MM-DD` (the shop's days). */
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

/** "ma", "tegnap", "3 napja": how long ago, by the shop's calendar days. */
export function formatDaysAgo(instant: string, now: Date): string {
  const days = daysBetween(budapestDayKey(instant), budapestDayKey(now));
  if (days <= 0) return "ma";
  if (days === 1) return "tegnap";
  return `${days} napja`;
}

/** What the customer asked for, in one line: the product, or the text, or the species with its size. */
export function sourcingItemSubject(item: SourcingRequestItemView): string {
  const name = item.product?.name ?? item.description ?? item.species ?? "";
  const parts = [name, item.size].filter((part): part is string =>
    Boolean(part),
  );
  const text = parts.join(", ");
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

/** The red line of a late or a still item, with what to do; `null` when the item is neither (the server's flags). */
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
 * THE ITEM A ROW SHOWS: the one that gives the request its turn (the server's `turn`), the most urgent of those: a late
 * or still one first, then an arrived one (the customer waits for the news: the plan's urgent orange), then the earliest
 * on the way. Measured on the stage 2026-12-15: by the way's order alone a request with an arrived item and a new one
 * showed the new one. A request always has an item; the first one stands in if none matches (an older answer).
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

/** What the merge rule (`sourcingMergeProblem`) reads of an item on the screen. */
export function sourcingMergeFactsOf(
  item: SourcingRequestItemView,
): SourcingMergeFacts {
  return {
    productId: item.product?.id ?? null,
    description: item.description,
    species: item.species,
    size: item.size,
    status: item.status,
    lostReason: item.lostReason,
    quotedPrice: item.quotedPrice,
    purchasePrice: item.purchasePrice,
    supplierId: item.supplier?.id ?? null,
    supplierName: item.supplierName,
    expectedArrivalOn: item.expectedArrivalOn,
  };
}

/** The price told to the customer, all the items that are still alive, each its count times its price; `null` when none has one. */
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

/** The customer's name on a row: the linked customer's, else the name typed in. */
export function sourcingCustomerName(request: SourcingRequestSummary): string {
  return request.customer?.name ?? request.contactName;
}

/** The item fields an edit names in the log, in Hungarian. */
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

/** One log row in words: what happened, on which item (by its subject), and the remark if any. */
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

/** One item row of the quick entry, as the form holds it after parsing (beszerzes-kep: several items, each with its count). */
export interface SourcingCreateItemForm {
  what: string;
  quantity: number;
  quotedPrice: number | null;
  purchasePrice: number | null;
}

/**
 * What the form sends: a linked customer, or the typed name; a phone number goes to the phone and stands as the name. The items go
 * in the form's order: the server numbers them in that order, so the created request's `items[i]` is the form's row `i` (the
 * photos are uploaded to it after the create).
 */
export function sourcingCreateInput(form: {
  customer: CustomerSummary | null;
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
