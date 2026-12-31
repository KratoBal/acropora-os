import {
  isSourcingItemOverdue,
  isSourcingItemStale,
  SOURCING_PRICE_GIVEN_STALE_DAYS,
  type SourcingItemStatus,
} from "@acropora/types";

/**
 * THE REMINDERS OF THE SOURCING REQUESTS (beszerzes-s4, card 7fdeb4bb, plan "Signals"): the rules, without the database
 * and without the phone. The two signals are the list's own (`isSourcingItemOverdue`, `isSourcingItemStale`): what the
 * list puts first under "Rám vár" is exactly what the owner is reminded of.
 *
 * ONCE PER CYCLE: an overdue item is told once for its expected day, a stale one once for the moment it became
 * PRICE_GIVEN. A new expected day, or a price given again, is a new cycle and is told again.
 */
export type SourcingReminderKind = "OVERDUE" | "STALE";

/** One open item of a request with an owner, as the sweep reads it. */
export interface SourcingReminderCandidate {
  itemId: string;
  requestId: string;
  ownerId: string;
  contactName: string;
  /** what was asked, in one line (`sourcingReminderSubject`) */
  subject: string;
  status: SourcingItemStatus;
  /** `YYYY-MM-DD` */
  expectedArrivalOn: string | null;
  statusChangedAt: Date;
}

export interface SourcingReminderDue {
  itemId: string;
  requestId: string;
  ownerId: string;
  contactName: string;
  subject: string;
  kind: SourcingReminderKind;
  /** OVERDUE: the expected day; STALE: the moment the status became PRICE_GIVEN (ISO) */
  cycle: string;
}

/** At most this many pushes to one owner in one run; the rest stay due and go in the next run. */
export const SOURCING_REMINDER_MAX_PUSHES_PER_OWNER = 3;

/** What the customer asked for, in one line: the product, or the text, or the species with its size (as the phone shows it). */
export function sourcingReminderSubject(item: {
  productName: string | null;
  description: string | null;
  species: string | null;
  size: string | null;
  quantity: number;
}): string {
  const name = item.productName ?? item.description ?? item.species ?? "";
  const text = [name, item.size].filter(Boolean).join(", ");
  return item.quantity > 1 ? `${text} (${item.quantity} db)` : text;
}

/** The reminders due now; an item can be both (PRICE_GIVEN with its expected day passed), and then it is two. */
export function dueSourcingReminders(
  candidates: readonly SourcingReminderCandidate[],
  today: string,
  now: Date,
): SourcingReminderDue[] {
  const due: SourcingReminderDue[] = [];
  for (const candidate of candidates) {
    const base = {
      itemId: candidate.itemId,
      requestId: candidate.requestId,
      ownerId: candidate.ownerId,
      contactName: candidate.contactName,
      subject: candidate.subject,
    };
    if (isSourcingItemOverdue(candidate, today))
      due.push({
        ...base,
        kind: "OVERDUE",
        cycle: candidate.expectedArrivalOn!,
      });
    if (isSourcingItemStale(candidate, now))
      due.push({
        ...base,
        kind: "STALE",
        cycle: candidate.statusChangedAt.toISOString(),
      });
  }
  return due;
}

/** The key one reminder is told once for. */
export const sourcingReminderKey = (reminder: {
  itemId: string;
  kind: SourcingReminderKind;
  cycle: string;
}) => `${reminder.itemId}|${reminder.kind}|${reminder.cycle}`;

export interface SourcingReminderPush {
  ownerId: string;
  requestId: string;
  title: string;
  body: string;
  reminders: SourcingReminderDue[];
}

const ONE_TITLE: Readonly<Record<SourcingReminderKind, string>> = {
  OVERDUE: "Beszerzés: lejárt a várható érkezés",
  STALE: `Beszerzés: ${SOURCING_PRICE_GIVEN_STALE_DAYS} napja nincs válasz az árra`,
};

/**
 * ONE PUSH PER REQUEST, the oldest first, at most `SOURCING_REMINDER_MAX_PUSHES_PER_OWNER` per owner: a tap opens the
 * request, and a long backlog (an import, a first run) does not empty itself onto the lock screen at once. One reminder
 * says which signal it is; several on one request say how many. The body names the customer and what was asked.
 */
export function sourcingReminderPushes(due: readonly SourcingReminderDue[]): {
  pushes: SourcingReminderPush[];
  deferred: number;
} {
  const requests = new Map<string, SourcingReminderDue[]>();
  for (const reminder of due) {
    const group = requests.get(reminder.requestId);
    if (group) group.push(reminder);
    else requests.set(reminder.requestId, [reminder]);
  }
  const oldest = (group: readonly SourcingReminderDue[]) =>
    group.reduce(
      (min, reminder) => (reminder.cycle < min ? reminder.cycle : min),
      group[0]!.cycle,
    );
  const ordered = [...requests.values()].sort((a, b) => {
    const byCycle = oldest(a).localeCompare(oldest(b));
    return byCycle !== 0
      ? byCycle
      : a[0]!.requestId.localeCompare(b[0]!.requestId);
  });

  const perOwner = new Map<string, number>();
  const pushes: SourcingReminderPush[] = [];
  let deferred = 0;
  for (const group of ordered) {
    const first = group[0]!;
    const count = perOwner.get(first.ownerId) ?? 0;
    if (count >= SOURCING_REMINDER_MAX_PUSHES_PER_OWNER) {
      deferred += group.length;
      continue;
    }
    perOwner.set(first.ownerId, count + 1);
    const subjects = [...new Set(group.map((reminder) => reminder.subject))]
      .filter(Boolean)
      .join("; ");
    pushes.push({
      ownerId: first.ownerId,
      requestId: first.requestId,
      title:
        group.length === 1
          ? ONE_TITLE[first.kind]
          : `Beszerzés: ${group.length} jelzés vár rád`,
      body: subjects ? `${first.contactName}: ${subjects}` : first.contactName,
      reminders: group,
    });
  }
  return { pushes, deferred };
}
