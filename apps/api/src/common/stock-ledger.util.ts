import { Prisma } from "@acropora/database";

/// Single source of truth for "what does this StockMovementType mean for
/// onHand, in which direction" - shared by the UNAS order-sync delta engine
/// (unas-order-sync.repository.ts's computeBookedOutAndGeneration, which is
/// scoped to SALE/RETURN_IN only) and the new stock-reconciliation module
/// (which has to reason about every movement type). Do NOT duplicate this
/// mapping anywhere else - if a new movement-producing flow is added, this
/// is the one place its sign needs registering.
///
/// IMPORTANT, and the central fact the whole reconciliation design rests on:
/// `StockMovementLine.quantity` is ALWAYS stored as an absolute value -
/// `postInventoryMovement` (inventory-movement-writer.ts) writes
/// `quantity: line.quantityDelta.abs()`. The actual signed effect on
/// `StockItem.onHand` therefore is NOT recoverable from the stored row
/// alone - it must be inferred from `StockMovement.type`, and that only
/// works for a movement type whose real-world sign is FIXED regardless of
/// the specific event (a SALE always removes stock, a PURCHASE_RECEIPT
/// always adds it, ...).
///
/// `ADJUSTMENT` is the one exception in active use: a leltár correction's
/// delta (`countedQty - expectedQty`, see inventory-count.repository.ts) can
/// legitimately be positive OR negative depending on whether the physical
/// count came in over or under the system's expectation, and BOTH cases are
/// stored identically - same `type: "ADJUSTMENT"`, same absolute `quantity`.
/// There is no way to tell them apart after the fact from the ledger alone.
/// This is a genuine, structural limitation of the current schema (not a
/// bug introduced by this checkpoint), and the reconciliation engine must
/// never pretend otherwise: any (variantId, warehouseId) pair with at least
/// one ADJUSTMENT movement is NOT ledger-provable by summation and must be
/// reported as such (see stock-reconciliation.service.ts's
/// INVALID_LEDGER_DATA status), not silently assigned a guessed sign.
///
/// SINCE THE STOCK-TAKE REVIEW'S POINT 17 (migration 20261217010000): the
/// writer also stores the signed delta, `StockMovementLine.signedQuantity`,
/// on every new line, and a line that has it is summed by it, whatever its
/// type. The paragraphs above still hold for every line written before:
/// those keep `signedQuantity` NULL (no backfill), and for them the type
/// (or a known key prefix) decides, an ADJUSTMENT staying ambiguous.
///
/// TRANSFER, RESERVATION, RESERVATION_RELEASE, DAMAGE and OPENING_BALANCE
/// exist in the Prisma enum but - confirmed by a full-repo search - have no
/// producer anywhere in the current codebase. PURCHASE_RECEIPT, SALE,
/// ADJUSTMENT and RETURN_IN are created by purchase-invoice.repository.ts,
/// pos-sale.repository.ts / unas-order-sync.repository.ts,
/// inventory-count.repository.ts, and pos-sale.repository.ts /
/// unas-order-sync.repository.ts respectively; SCRAP (and a RETURN_IN for a
/// correction) by the mortality log since 2026-10-07 (mortality-stock.ts),
/// always with SCRAP = -1, as listed below; INTERNAL_USE by the POS "Belső
/// felhasználás" since 2026-11-20 (pos-internal-use.repository.ts, card
/// ec51e614), always a decrease, INTERNAL_USE = -1; RETURN_IN also by the
/// till return since 2026-12 (pos-return.repository.ts, card 0beddccf),
/// referenced as `PosReturn`, never `SalesOrder`. DAMAGE/OPENING_BALANCE have an
/// intuitively fixed sign and are listed below for forward-compatibility
/// (so wiring up a future producer for them doesn't ALSO require touching
/// the reconciliation engine), but since nothing produces them yet there is
/// no way to verify that assumption against real data -
/// RESERVATION/RESERVATION_RELEASE affect
/// `StockItem.reserved`, never `onHand`, so they are deliberately absent
/// (a movement of either type, if one ever existed, would be a data
/// integrity anomaly for onHand purposes, not a sign question). TRANSFER is
/// omitted entirely: `postInventoryMovement` only ever sets
/// `sourceWarehouseId` (never `targetWarehouseId`), so there is currently no
/// way to express "which warehouse gained the stock" even if a producer
/// existed - a TRANSFER row found in the ledger is unexplainable under the
/// current single-warehouse-per-movement model and must be flagged, not
/// guessed at.
export const LEDGER_PROVABLE_MOVEMENT_SIGN: Readonly<
  Partial<Record<string, 1 | -1>>
> = Object.freeze({
  PURCHASE_RECEIPT: 1,
  SALE: -1,
  RETURN_IN: 1,
  RETURN_OUT: -1,
  DAMAGE: -1,
  SCRAP: -1,
  OPENING_BALANCE: 1,
  INTERNAL_USE: -1,
});

/// Movement types whose sign is NOT recoverable from the ledger alone (see
/// the module doc comment above) - currently just ADJUSTMENT. Kept as an
/// explicit set (rather than "anything not in LEDGER_PROVABLE_MOVEMENT_SIGN")
/// so an unrecognized future `StockMovementType` value is treated the same
/// (unprovable, flagged) without needing this file edited first - see
/// `classifyLedgerMovements` below.
export const SIGN_AMBIGUOUS_MOVEMENT_TYPES: ReadonlySet<string> = new Set([
  "ADJUSTMENT",
]);

/// An ADJUSTMENT whose sign IS known from the code that wrote it, by its idempotency key (task os-beszerzes-sztorno-mozgastipus,
/// murena's finding on card 60c1aa6b). The supplier invoice cancel wrote `ADJUSTMENT` under `PURCHASE_INVOICE_CANCEL:<id>` from its
/// first version (#1620, 2026-10-08) until it was changed to `RETURN_OUT`: always the negated received quantity, so always a
/// decrease. Recognised here so the products of the invoices cancelled before the change stay provable without a data migration.
/// Only a prefix written by one known code path belongs here; a leltár (count) ADJUSTMENT stays ambiguous.
export const KNOWN_SIGN_ADJUSTMENT_KEY_PREFIXES: Readonly<
  Record<string, 1 | -1>
> = Object.freeze({
  "PURCHASE_INVOICE_CANCEL:": -1,
});

export interface LedgerMovementLine {
  variantId: string;
  quantity: Prisma.Decimal;
  /**
   * The signed effect on onHand, written by `postInventoryMovement` since the stock-take review's point 17; `null` or absent on a
   * line written before. When present it IS the delta the writer applied, so the line is provable whatever its movement's type
   * (an ADJUSTMENT included); without it the type decides, as before.
   */
  signedQuantity?: Prisma.Decimal | null;
}

export interface LedgerMovement {
  type: string;
  /** The movement's idempotency key, when the caller has it: an ADJUSTMENT written by a known code path is provable by it. */
  idempotencyKey?: string | null;
  lines: readonly LedgerMovementLine[];
}

/** The sign of a movement when it is provable, else `undefined`: by its type, or for an ADJUSTMENT by a known key prefix. */
function provableSign(movement: LedgerMovement): 1 | -1 | undefined {
  if (SIGN_AMBIGUOUS_MOVEMENT_TYPES.has(movement.type)) {
    const key = movement.idempotencyKey ?? "";
    const prefix = Object.keys(KNOWN_SIGN_ADJUSTMENT_KEY_PREFIXES).find((p) =>
      key.startsWith(p),
    );
    return prefix === undefined
      ? undefined
      : KNOWN_SIGN_ADJUSTMENT_KEY_PREFIXES[prefix];
  }
  return LEDGER_PROVABLE_MOVEMENT_SIGN[movement.type];
}

export interface LedgerClassification {
  /** Net signed quantity per variantId, summed only from movements whose
   * sign is provable (see LEDGER_PROVABLE_MOVEMENT_SIGN). Positive = more
   * on hand, matching StockItem.onHand's own convention - NOT bookedOut's
   * "positive = taken out" convention used by the UNAS order-delta engine,
   * since this function serves general reconciliation, not one order's
   * sales ledger. */
  provableNetByVariant: Map<string, Prisma.Decimal>;
  /** variantIds that had at least one sign-ambiguous (ADJUSTMENT) or
   * otherwise unrecognized-type movement - ledgerExpectedOnHand can never
   * be asserted for these, regardless of what provableNetByVariant says. */
  unprovableVariantIds: Set<string>;
}

/// Classifies a flat list of movements (across however many warehouses the
/// caller already filtered to - callers scope the query by warehouseId
/// themselves, e.g. via StockMovement.sourceWarehouseId) into a provable net
/// signed quantity per variant, plus the set of variants for which that net
/// can never be trusted as the WHOLE story because at least one movement's
/// direction can't be recovered. Pure and side-effect-free - no DB access -
/// so it's usable both by a live Prisma-backed repository and by a plain
/// unit test with hand-built fixtures.
export function classifyLedgerMovements(
  movements: readonly LedgerMovement[],
): LedgerClassification {
  const provableNetByVariant = new Map<string, Prisma.Decimal>();
  const unprovableVariantIds = new Set<string>();

  for (const movement of movements) {
    const sign = provableSign(movement);
    for (const line of movement.lines) {
      if (line.signedQuantity !== null && line.signedQuantity !== undefined) {
        provableNetByVariant.set(
          line.variantId,
          (
            provableNetByVariant.get(line.variantId) ?? new Prisma.Decimal(0)
          ).plus(line.signedQuantity),
        );
        continue;
      }
      if (sign === undefined) {
        unprovableVariantIds.add(line.variantId);
        continue;
      }
      const running =
        provableNetByVariant.get(line.variantId) ?? new Prisma.Decimal(0);
      provableNetByVariant.set(
        line.variantId,
        running.plus(line.quantity.times(sign)),
      );
    }
  }

  return { provableNetByVariant, unprovableVariantIds };
}

/// Shared per-(SalesOrder) booked-quantity summation - identical sign
/// convention to unas-order-sync.repository.ts's own
/// computeBookedOutAndGeneration (SALE = +1 "taken out", RETURN_IN = -1
/// "given back"), factored out here so the UNAS historical-order audit
/// (unas-order-stock-audit.service.ts) computes bookedOut with the EXACT
/// same rule the live delta engine uses, rather than a second,
/// independently-maintained copy of the same two-line switch.
export const ORDER_STOCK_MOVEMENT_SIGN: Readonly<
  Record<"SALE" | "RETURN_IN", 1 | -1>
> = Object.freeze({ SALE: 1, RETURN_IN: -1 });

export function sumOrderBookedOut(
  movements: readonly LedgerMovement[],
): Map<string, Prisma.Decimal> {
  const bookedOut = new Map<string, Prisma.Decimal>();
  for (const movement of movements) {
    const sign =
      ORDER_STOCK_MOVEMENT_SIGN[
        movement.type as keyof typeof ORDER_STOCK_MOVEMENT_SIGN
      ];
    if (sign === undefined) continue; // Defensive: this query is always pre-filtered to SALE/RETURN_IN.
    for (const line of movement.lines) {
      const running = bookedOut.get(line.variantId) ?? new Prisma.Decimal(0);
      bookedOut.set(line.variantId, running.plus(line.quantity.times(sign)));
    }
  }
  return bookedOut;
}
