import { budapestDayStartIso } from "@/lib/format/date";

/**
 * THE MEASUREMENT HISTORY'S CUSTOM WINDOW IN BUDAPEST DAYS (card d4eb349f; barracuda 70754). The date fields give `ÉÉÉÉ-HH-NN`, and
 * `new Date("2026-12-10")` is that day's UTC midnight: the window ended at the START of its last day, and that day's measurements fell
 * out. Here the window runs from the first moment of the "from" day to the LAST moment of the "to" day, both in Budapest (winter +1,
 * summer +2 hours, each day's own offset). The server takes `to` inclusively, so the end is the next Budapest day's start minus 1 ms.
 * An empty or unreadable field gives no bound.
 */
export function customRangeIso(
  fromDay: string,
  toDay: string,
): { from?: string; to?: string } {
  const from = fromDay
    ? (budapestDayStartIso(fromDay) ?? undefined)
    : undefined;
  let to: string | undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toDay);
  if (m) {
    const next = new Date(
      Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1),
    )
      .toISOString()
      .slice(0, 10);
    const start = budapestDayStartIso(next);
    if (start) to = new Date(Date.parse(start) - 1).toISOString();
  }
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}
