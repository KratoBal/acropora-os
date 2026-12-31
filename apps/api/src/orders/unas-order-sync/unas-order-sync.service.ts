import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import type {
  StockReconciliationReport,
  UnasApiOrder,
  UnasOrderRefreshResult,
  UnasOrderSyncSummary,
} from "@acropora/types";

import {
  UnasApiClient,
  type UnasGetOrderRequest,
} from "../../imports/unas/unas-api.client.js";
import { UnasStockSyncOutboxService } from "../../inventory/unas-stock-sync-outbox.service.js";
import { UnasOrderSyncRepository } from "./unas-order-sync.repository.js";
import { assertUnasImportOn } from "../../imports/unas/unas-import-switch.js";

// Mirrors UnasProductSyncService's overlap window: re-checks a small slice
// before the last successful cursor so an order modified right at the
// boundary of the previous run's windowEnd can't slip through unseen.
const OVERLAP_MS = 120_000;
const DEFAULT_PAGE_SIZE = 500;
// How far back the catch-up looks, in days of placing (see `missedOrders`).
const CATCH_UP_DAYS = 7;

/** A day of the old shop's own calendar as its API wants it, `YYYY.MM.DD`. */
function shopDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: process.env.UNAS_SHOP_TIME_ZONE ?? "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(at)
    .replaceAll("-", ".");
}

@Injectable()
export class UnasOrderSyncService {
  private readonly logger = new Logger(UnasOrderSyncService.name);

  constructor(
    private readonly api: UnasApiClient,
    private readonly repository: UnasOrderSyncRepository,
    private readonly stockPublisher: UnasStockSyncOutboxService,
  ) {}

  async runIncremental(
    token: string,
    windowEnd = new Date(),
    pageSize = DEFAULT_PAGE_SIZE,
    catchUp = false,
  ): Promise<UnasOrderSyncSummary> {
    assertUnasImportOn();
    const cursor = await this.repository.getCursor();
    const windowStart = cursor ? new Date(cursor.getTime() - OVERLAP_MS) : null;
    const runId = await this.repository.createRun({ windowStart, windowEnd });
    try {
      const orders = await this.downloadOrders(
        token,
        windowStart,
        windowEnd,
        pageSize,
      );
      // a first run (no cursor) has asked for every order anyway
      if (catchUp && windowStart)
        orders.push(
          ...(await this.missedOrders(token, orders, windowEnd, pageSize)),
        );
      const summary = await this.repository.apply(
        runId,
        orders,
        windowStart,
        windowEnd,
      );
      // Deliberately outside the order-processing transaction: a pure,
      // read-only comparison against data the product sync job already
      // keeps fresh, so its cost/correctness never affects whether orders
      // were applied successfully.
      const reconciliation = await this.repository.findStockDiscrepancies();
      await this.repository.recordStockMismatchCount(
        runId,
        reconciliation.mismatches.length,
      );
      return {
        ...summary,
        stockMismatchCount: reconciliation.mismatches.length,
      };
    } catch (error) {
      const errorCode =
        error instanceof Error ? error.message : "UNAS_ORDER_SYNC_FAILED";
      await this.repository.markFailed(runId, errorCode);
      throw error;
    }
  }

  checkStockReconciliation(): Promise<StockReconciliationReport> {
    return this.repository.findStockDiscrepancies();
  }

  /// Manual single-order refresh (see the order-detail page's "Rendelés
  /// frissítése" button): fetches exactly one order from UNAS by its own
  /// Key - never a time-window/batch page, and never touches the general
  /// incremental sync's cursor or run bookkeeping (both are only ever
  /// written by runIncremental -> repository.apply()). Reuses
  /// applyExistingOrderUpdate via repository.refreshOrder() so status
  /// transitions, stock reversal, invoice mirroring, and technical-cost-line
  /// correction all behave identically to a batch sighting of the same
  /// order.
  async refreshOrder(
    token: string,
    orderId: string,
  ): Promise<UnasOrderRefreshResult> {
    assertUnasImportOn();
    const key = await this.repository.getUnasKey(orderId);
    if (!key)
      throw new NotFoundException(
        "Ehhez a rendeléshez nem tartozik UNAS-azonosító.",
      );
    const order = await this.api.getOrderByKey(token, key);
    if (!order) {
      // getOrderByKey returns null ONLY for a well-formed UNAS response
      // that genuinely contains no matching order for this exact Key (see
      // that method's own doc comment) - every other outcome (network
      // failure, timeout, 401/403, 429, 5xx, malformed response) throws
      // UnasApiError instead and never reaches this branch. This IS the
      // "targeted, single-order lookup confirms NOT_FOUND" proof business
      // rule 4 requires before anything is allowed to be treated as a
      // physical UNAS deletion - so, unlike before, this no longer ends in
      // a plain 404: it starts the same reconciliation the automatic
      // worker uses (reconcileDeletedOrder), reverses whatever net stock
      // is still booked out, marks the local order accordingly, and
      // returns 200 with its (now-flagged) detail - never a 404 - per
      // business rule 3's explicit UI requirement.
      await this.repository.reconcileDeletedOrder(orderId, key);
      const detail = await this.repository.findById(orderId);
      if (!detail) throw new NotFoundException("A rendelés nem található.");
      const stockPublish = await this.stockPublisher.processForUnasOrder(
        orderId,
        token,
      );
      return { ...detail, stockPublish };
    }
    await this.repository.refreshOrder(orderId, order);
    const detail = await this.repository.findById(orderId);
    if (!detail) throw new NotFoundException("A rendelés nem található.");
    const stockPublish = await this.stockPublisher.processForUnasOrder(
      orderId,
      token,
    );
    return { ...detail, stockPublish };
  }

  /**
   * THE ORDERS THE CHANGED-SINCE LIST NEVER SHOWED (card 0177b19d). A few new orders appear in it only once somebody touches them in the
   * old shop; until then neither their stock was taken off nor did anybody here see them. So the last days are also asked by the day of
   * PLACING, and what we do not have joins the run like any new order. An order we already have is left out: its changes come by the
   * changed-since list as before. A failed download only costs this round, never the ordinary run.
   */
  private async missedOrders(
    token: string,
    seen: readonly UnasApiOrder[],
    windowEnd: Date,
    pageSize: number,
  ): Promise<UnasApiOrder[]> {
    try {
      const seenKeys = new Set(seen.map((order) => order.key));
      const placed = await this.downloadPages(token, pageSize, {
        dateStart: shopDay(
          new Date(windowEnd.getTime() - CATCH_UP_DAYS * 86_400_000),
        ),
      });
      const missed = await this.repository.unknownOrders(
        placed.filter((order) => !seenKeys.has(order.key)),
      );
      if (missed.length)
        this.logger.warn(
          `UNAS order catch-up: ${missed.length} placed order(s) the changed-since list did not show: ${missed
            .map((order) => order.key)
            .join(", ")}`,
        );
      return missed;
    } catch (error) {
      this.logger.error(
        `UNAS order catch-up failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`,
      );
      return [];
    }
  }

  private downloadOrders(
    token: string,
    windowStart: Date | null,
    windowEnd: Date,
    pageSize: number,
  ): Promise<UnasApiOrder[]> {
    return this.downloadPages(token, pageSize, {
      timeModStart: windowStart
        ? Math.floor(windowStart.getTime() / 1000)
        : undefined,
      timeModEnd: Math.floor(windowEnd.getTime() / 1000),
    });
  }

  private async downloadPages(
    token: string,
    pageSize: number,
    filter: Pick<
      UnasGetOrderRequest,
      "timeModStart" | "timeModEnd" | "dateStart"
    >,
  ): Promise<UnasApiOrder[]> {
    const byKey = new Map<string, UnasApiOrder>();
    for (let limitStart = 0; ; limitStart += pageSize) {
      const page = await this.api.getOrderPage(token, {
        ...filter,
        limitStart,
        limitNum: pageSize,
      });
      for (const order of page) byKey.set(order.key, order);
      if (page.length < pageSize) break;
    }
    return [...byKey.values()];
  }
}
