import type {
  PosSaleLineSyncStatus,
  SalesOrderLineSyncStatus,
} from "@acropora/types";

/**
 * WHAT A TILL LINE'S OLD-SHOP SYNC REALLY STANDS AT (card a73dea0f). The till writes the line PENDING and nothing writes it again: the
 * stock number goes out from the outbox (`UnasStockSyncOutbox`), one row per variant of the sale. So the state is read from those
 * rows, not from the line. A stored OK or FAILED stays: those lines are older than the outbox, which pushed during the sale.
 */

export interface PosOutboxRow {
  id: string;
  variantId: string;
  warehouseId: string;
  sequence: bigint;
  status: "PENDING" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "DEAD_LETTER";
  resolutionNote: string | null;
}

/** The two ways a row is closed because a newer one publishes the stock (`superseded_by:` and `superseded_by_outbox_id:`). */
export const SUPERSEDED_NOTE_PREFIX = "superseded_by";
/** Closed because the old shop counts a package itself; the sync and a migration append where it was closed from. */
export const PACKAGE_PRODUCT_NOTE_PREFIX = "package_product_not_stock_managed";
/** A row a person put back in the queue keeps this note when it is then published. */
export const MANUAL_RETRY_NOTE_PREFIX = "manual_retry";

export function isSuperseded(row: Pick<PosOutboxRow, "resolutionNote">) {
  return row.resolutionNote?.startsWith(SUPERSEDED_NOTE_PREFIX) ?? false;
}

/**
 * `row`: for a superseded row, the first later row of the same variant and warehouse that was not superseded.
 *
 * `SUCCEEDED` IS NOT BY ITSELF "SENT": rows are also closed without a call to the old shop, and say so in their note. Only a row
 * with no note (or a manual retry's) counts as sent; any other closing is unknown, so a new one is never green by itself.
 */
export function outboxRowState(
  row: Pick<PosOutboxRow, "status" | "resolutionNote">,
): PosSaleLineSyncStatus {
  if (row.resolutionNote?.startsWith(PACKAGE_PRODUCT_NOTE_PREFIX))
    return "NOT_APPLICABLE";
  if (row.status === "SUCCEEDED")
    return row.resolutionNote === null ||
      row.resolutionNote.startsWith(MANUAL_RETRY_NOTE_PREFIX)
      ? "OK"
      : "UNKNOWN";
  // FAILED is a row the worker will try again; DEAD_LETTER is the one that waits for a person
  if (row.status === "DEAD_LETTER") return "FAILED";
  return "PENDING";
}

const WORST_FIRST: PosSaleLineSyncStatus[] = [
  "FAILED",
  "PENDING",
  "UNKNOWN",
  "OK",
  "NOT_APPLICABLE",
];

/** The state of several rows or parts together: the one that asks for the most attention. No state at all is nothing to send. */
export function worstSyncState(
  states: PosSaleLineSyncStatus[],
): PosSaleLineSyncStatus {
  return (
    WORST_FIRST.find((state) => states.includes(state)) ?? "NOT_APPLICABLE"
  );
}

export interface PosSyncPart {
  variantId: string;
  /** Whether the old shop still owns the product's stock TODAY. */
  unasMastered: boolean;
}

export interface PosSyncLine {
  id: string;
  variantId: string | null;
  syncStatus: SalesOrderLineSyncStatus;
  unasMastered: boolean;
  /** What the line took off the stock; empty for a stock-less product, and for a sale older than this record. */
  stock: PosSyncPart[];
}

/**
 * `stateByVariant`: the state of the sale's (and its returns') outbox rows per variant.
 *
 * NO ROW IS NOT BY ITSELF "NOTHING TO SEND". It is that only when the sale is not older than the outbox AND the old shop does not
 * own the product. A product it still owns should have a row, so a missing one is unknown; so is any line of a sale from before the
 * outbox. A product taken over since its sale keeps its rows, so this does not change what was sent.
 *
 * A line of an old sale without its own stock record can be a package whose rows are its components': it takes the rows no other
 * line claims.
 */
export function posLineSyncStates(
  lines: PosSyncLine[],
  stateByVariant: ReadonlyMap<string, PosSaleLineSyncStatus>,
  { olderThanOutbox }: { olderThanOutbox: boolean },
): Map<string, PosSaleLineSyncStatus> {
  const parts = (line: PosSyncLine): PosSyncPart[] => {
    if (line.variantId === null) return [];
    if (line.stock.length) return line.stock;
    return [{ variantId: line.variantId, unasMastered: line.unasMastered }];
  };
  const claimed = new Set(
    lines.flatMap((line) => parts(line).map((part) => part.variantId)),
  );
  const unclaimed = [...stateByVariant]
    .filter(([variantId]) => !claimed.has(variantId))
    .map(([, state]) => state);

  const stateOf = (line: PosSyncLine): PosSaleLineSyncStatus => {
    if (line.syncStatus !== "PENDING") return line.syncStatus;
    // a typed-in line is no product: there is no number to send, whenever it was sold
    if (line.variantId === null) return "NOT_APPLICABLE";
    const own = parts(line);
    if (
      !line.stock.length &&
      !stateByVariant.has(line.variantId) &&
      unclaimed.length
    )
      return worstSyncState(unclaimed);
    return worstSyncState(
      own.map(
        (part) =>
          stateByVariant.get(part.variantId) ??
          (olderThanOutbox || part.unasMastered ? "UNKNOWN" : "NOT_APPLICABLE"),
      ),
    );
  };

  return new Map(lines.map((line) => [line.id, stateOf(line)]));
}
