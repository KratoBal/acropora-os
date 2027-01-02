import {
  webshopStockSettleEnabled,
  webshopStockSettleSince,
} from "../../billing/webshop-stock-settle.js";
import {
  cancelledOrderRefusal,
  goodsOf,
  siteStornoStockWarning,
} from "./webshop-order-invoice.rules.js";
import { withStockFlags } from "./webshop-order-stock.rules.js";
import {
  cardPaymentOf,
  unpaidDifferenceRefusal,
} from "./webshop-order-card-payment.rules.js";
import { linePriceText } from "./webshop-order-lines.rules.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { WebshopGiftCardSaleService } from "../../billing/webshop-gift-card-sale.service.js";
import { parcelInputOf } from "./webshop-order-parcel.rules.js";
import {
  manualRefundBesideTransfer,
  shippingOf,
  splitIdsOf,
  unfinishedSplitOf,
} from "./webshop-order-detail.rules.js";
import {
  PERSONAL_DELIVERY_REASON,
  SHIPPING_OVERRIDE_REASON_MAX,
  SHIPPING_OVERRIDE_REASON_MIN,
  WEBSHOP_ORDER_STATUS_LABELS,
  staleHoursOf,
  webshopConfirmsFirst,
  type WebshopOrderStatus,
  type WebshopStaleThreshold,
  type WebshopPickupCloseChoice,
  type WebshopPlacementLetterMissing,
} from "@acropora/types";
import type {
  WebshopOrderAttentionItem,
  WebshopOrderAttentionOwn,
  WebshopOrderAttentionResponse,
  WebshopOrderDetail,
  WebshopOrderListQuery,
  WebshopOrderListResponse,
  WebshopOrderSignal,
  WebshopOrderStatusChangeResult,
  WebshopSignalRef,
  WebshopSignalSettleInput,
  WebshopStatusMailOutcome,
} from "@acropora/types";

import {
  MedusaAdminHttpError,
  MedusaConfigurationError,
  medusaClientFromEnvironment,
  type MedusaAdminClient,
  type MedusaOrderBusinessStatus,
  type MedusaOrderDetailRow,
  type MedusaHandedOverOrders,
  type MedusaOrderOverviewRow,
  ORDER_TRACKING_NUMBER,
  type MedusaShippingNotice,
  type MedusaShippingNoticeResult,
} from "../../integrations/medusa/medusa-admin.client.js";
import { MedusaConnectionError } from "../../integrations/medusa/medusa-connection.types.js";
import { MedusaCredentialProvider } from "../../integrations/medusa/medusa-credential.provider.js";
import { WebshopParcelService } from "../../integrations/carriers/webshop-parcel.service.js";
import {
  applyFilters,
  confirmationLetterOf,
  countersOf,
  distinctSorted,
  factsOf,
  inView,
  needsConfirmationLetter,
  placementLetterUnsent,
  proformaMissingOf,
  queuedLetterOf,
  sortItems,
  type ConfirmationLetter,
  toListItem,
  externalSettlingNumber,
  BANK_TRANSFER_PROVIDER_ID,
} from "./webshop-orders.rules.js";
import { toDetail } from "./webshop-order-detail.rules.js";
import {
  customerKeyOf,
  giftCardSaleOf,
  proformaExpiredOf,
  proformaOf,
} from "./webshop-order-invoice.rules.js";
import { parcelOf } from "./webshop-order-parcel.rules.js";
import {
  pickupCloseDecision,
  pickupMoneyOf,
  pickupUnpaidOf,
  transferArrived,
  type PickupMoney,
} from "./webshop-order-pickup-close.rules.js";
import {
  invoiceSignal,
  settlementOf,
  signalsOf,
} from "./webshop-order-signals.rules.js";
import {
  shippingGateDecision,
  type ShippingGateFacts,
} from "./webshop-order-shipping-gate.rules.js";
import {
  pickupCloseReason,
  WebshopOrdersRepository,
  type ShippingOverrideTrace,
} from "./webshop-orders.repository.js";

/** A webshop hibaüzenete a törzsből (`{type, message}`); ha nem olvasható, `null`. */
export function webshopErrorMessage(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    return typeof parsed.message === "string" && parsed.message
      ? parsed.message
      : null;
  } catch {
    return null;
  }
}

/** The shop's own code of a refusal, where its endpoint sends one. */
export function webshopErrorCode(body: string): string | null {
  try {
    const { code } = JSON.parse(body) as { code?: unknown };
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

/** Egy lap a webshopból; ennyi lapot olvasunk egy körben. */
export const OVERVIEW_PAGE_SIZE = 100;
export const OVERVIEW_MAX_PAGES = 10;

const PENDING_SENTENCE = {
  settle:
    "A számla kész, a készlet könyvelése vagy a bolti elszámolás elmaradt; a rendszer újra megpróbálja.",
  restore:
    "A sztornó kész, a készlet visszaállítása elmaradt; a rendszer újra megpróbálja.",
} as const;

/** How long the attention list carries a settlement that left a reservation in the shop. */
const UNPLACED_ATTENTION_DAYS = 30;

/** The orders handed over, asked from the shop (id and status only), and how many of them one question to the OS's tables carries. */
const HANDED_OVER_PAGE_SIZE = 5000;
const INVOICE_CHUNK = 1000;

const chunksOf = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

/** The shop's own names of the letter that confirms an order and of the one sent at placing, and the most stuck mails it gives at once. */
const CONFIRMATION_MAIL_TEMPLATE = "order-status-confirmed";
const PLACEMENT_MAIL_TEMPLATE = "order-placed";
const STUCK_MAIL_READ = 100;
/** The order page waits this long at most for the gift cards a called-off order sold. */
const SOLD_GIFT_CARD_LIMIT_MS = 5_000;
/** How many closed pickups are read from the shop at once. */
const CLOSED_PICKUP_READS = 5;
/** The attention list waits this long at most for all of them; what has not come by then stands as it was closed. */
const CLOSED_PICKUP_LIMIT_MS = 5_000;

/**
 * A WEBSHOP RENDELÉSLISTÁJA AZ OS-BEN. A rendelés a webshopé: minden kérés
 * onnan olvas (`GET /admin/order-overview`), és itt szűr, rendez és lapoz.
 *
 * MIÉRT AZ OS SZŰR, ÉS NEM A WEBSHOP: a szűrők egy része az OS saját adatán áll
 * (számla, és később a küldemény), a webshop azt nem ismeri. A Nyitott nézet
 * csak a nyitottakat kéri el (`view=current`); az Összes mindet, és ha a
 * körönkénti határba (`OVERVIEW_MAX_PAGES` × `OVERVIEW_PAGE_SIZE`) ütközik,
 * a válasz `truncated` jelzéssel mondja meg.
 */
@Injectable()
export class WebshopOrdersService {
  private readonly logger = new Logger(WebshopOrdersService.name);

  constructor(
    private readonly credentials: MedusaCredentialProvider,
    private readonly repository: WebshopOrdersRepository,
    private readonly parcels: WebshopParcelService,
    private readonly giftCardSale: WebshopGiftCardSaleService,
    @Optional()
    private readonly clientFactory: (
      apiKey: string,
    ) => MedusaAdminClient = medusaClientFromEnvironment,
  ) {}

  /**
   * A FIGYELMET KÉRŐ RENDELÉSEK (commerce-audit-p1, P1/6): a webshop
   * `GET /admin/order-attention` válasza, az OS nevein. Csak jelzés: nem zár,
   * nem módosít. A lista oldala ettől nem törhet el: ha a webshop nem válaszol
   * vagy még nem ismeri a végpontot (a webshop az OS előtt telepíthető, de
   * fordítva is előfordul), `available: false` a válasz, és egy figyelmeztető
   * naplósor — ez NEM azt jelenti, hogy nincs teendő.
   */
  async attention(): Promise<WebshopOrderAttentionResponse> {
    // the OS's own entries: they stand with or without the shop's list, and are read beside it
    const [stock, closed, shop] = await Promise.all([
      this.stockAttention(),
      this.closedPickupAttention(),
      this.client()
        .then((client) => client.orderAttention())
        .then(
          (body) => ({ body }),
          (error: unknown) => ({ error }),
        ),
    ]);
    const own = [...stock.items, ...(closed ?? [])];
    const read: WebshopOrderAttentionOwn = {
      ...stock.read,
      closedPickups: closed ? "read" : "error",
    };
    try {
      if ("error" in shop) throw shop.error;
      const { body } = shop;
      const items: WebshopOrderAttentionItem[] = (body.items ?? []).map(
        (item) => ({
          kind: item.kind,
          orderId: item.order_id ?? null,
          displayId: item.display_id ?? null,
          since: item.since,
          waiting: item.minutes,
          retryStopped: item.retry_stopped ?? null,
          ...(item.parent_canceled ? { calledOff: true as const } : {}),
          ...(item.pickup_order
            ? {
                pickupOrder: {
                  orderId: item.pickup_order.order_id,
                  displayId: item.pickup_order.display_id,
                },
              }
            : {}),
          ...(item.card_unpaid ? { cardUnpaid: true as const } : {}),
          ...(item.card_refund
            ? {
                cardRefund: {
                  amount: item.card_refund.amount,
                  stripeRefundId: item.card_refund.stripe_refund_id,
                  shared: item.card_refund.shared,
                  ...(item.card_refund.covered !== undefined && {
                    covered: item.card_refund.covered,
                  }),
                },
              }
            : {}),
        }),
      );
      return {
        available: true,
        own: read,
        count: items.length + own.length,
        items: [...own, ...items],
      };
    } catch (error) {
      this.logger.warn(
        `A figyelmet kérő rendelések nem olvashatók a webshopból: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {
        available: false,
        // a 404 várt: a webshop éles telepítése befagyasztva áll (acrobot, 2026-10-27)
        reason:
          error instanceof MedusaAdminHttpError && error.status === 404
            ? "not_found"
            : "error",
        own: read,
        count: own.length,
        items: own,
      };
    }
  }

  /**
   * The OS's own entries: an invoice whose stock did not get booked, settled or restored (card 24a40d20), and whether they could be read at
   * all (card d00ed502): none found and a failed read are not the same, and the opening's go or no-go is decided on it.
   */
  private async stockAttention(now = new Date()): Promise<{
    items: WebshopOrderAttentionItem[];
    read: Omit<WebshopOrderAttentionOwn, "closedPickups">;
  }> {
    const since = webshopStockSettleSince();
    if (!since)
      return {
        items: [],
        read: { stock: webshopStockSettleEnabled() ? "no_start" : "off" },
      };
    try {
      const pending = await this.repository.pendingInvoiceStock({
        since,
        limit: 50,
      });
      const recent = new Date(
        now.getTime() - UNPLACED_ATTENTION_DAYS * 86_400_000,
      );
      const unplaced = await this.repository.unplacedInvoiceStock({
        since: recent > since ? recent : since,
      });
      const item = (
        kind: WebshopOrderAttentionItem["kind"],
        orderId: string,
        at: Date,
      ): WebshopOrderAttentionItem => ({
        kind,
        orderId,
        displayId: null,
        since: at.toISOString(),
        waiting: Math.floor((now.getTime() - at.getTime()) / 60_000),
        retryStopped: null,
      });
      const items = [
        ...pending.map((invoice) =>
          item(
            invoice.missing === "settle"
              ? "invoice_stock_missing"
              : "storno_stock_missing",
            invoice.orderId,
            invoice.since,
          ),
        ),
        ...unplaced.map((invoice) =>
          item("invoice_stock_unplaced", invoice.orderId, invoice.at),
        ),
      ];
      return {
        items,
        read: { stock: "read", stockSince: since.toISOString() },
      };
    } catch (error) {
      this.logger.warn(
        `stock attention unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { items: [], read: { stock: "error" } };
    }
  }

  /**
   * THE STORE PICKUPS CLOSED WITHOUT THEIR MONEY OR THEIR INVOICE, AND STILL SO (card 17b5e4ae). Until now only the order's own page said it,
   * and a closed order leaves the open list. Whether it is still so, is decided as the page decides it: the invoice and a transfer are in the
   * OS's own tables, a card is only in the shop. So the shop is asked for the ones the OS cannot settle, order by order; one that cannot be
   * read, is not found, or does not come in time stands as it was closed: only a cancellation or a settling by hand takes it off.
   * `null`: the OS could not read them.
   */
  private async closedPickupAttention(
    now = new Date(),
  ): Promise<WebshopOrderAttentionItem[] | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const closed = await this.repository.pickupsClosedUnsettled();
      if (!closed.length) return [];
      const ids = closed.map((row) => row.orderId);
      const [invoices, externals, receipts, balances] = await Promise.all([
        this.repository.settlingInvoices(ids),
        this.repository.externalInvoices(ids),
        this.repository.transferReceipts(ids),
        this.repository.balanceReceipts(ids),
      ]);
      const open = closed.flatMap((row) => {
        const external = externals.get(row.orderId);
        const transfer = {
          receipt: receipts.get(row.orderId),
          balance: balances.get(row.orderId),
          external,
        };
        const invoiceMissing =
          row.invoice === "later" &&
          !factsOf(invoices.get(row.orderId)).invoiceNumber &&
          !externalSettlingNumber(external);
        const byTransfer =
          row.unpaid === "transfer" || row.unpaid === "balance";
        const unpaid =
          byTransfer && transferArrived(transfer) ? null : row.unpaid;
        return unpaid || invoiceMissing
          ? [{ ...row, transfer, invoiceMissing, unpaid }]
          : [];
      });
      const openIds = open.map((row) => row.orderId);
      const [settlements, cancelled] = await Promise.all([
        this.repository.signalSettlements(openIds),
        this.repository.cancelledInvoices(openIds),
      ]);
      const items: WebshopOrderAttentionItem[] = [];
      let over = false;
      const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          over = true;
          this.logger.warn(
            "the shop is late with the pickups closed without money or invoice: the rest stand as they were closed",
          );
          resolve(undefined);
        }, CLOSED_PICKUP_LIMIT_MS);
      });
      for (const rows of chunksOf(open, CLOSED_PICKUP_READS)) {
        const orders = await Promise.all(
          rows.map((row) =>
            over
              ? undefined
              : Promise.race([this.orderInShop(row.orderId), late]),
          ),
        );
        rows.forEach((row, index) => {
          const order = orders[index];
          // canceled in the shop: nothing is waited for
          if (order?.status === "canceled") return;
          const known = order
            ? pickupUnpaidOf(pickupMoneyOf(order, row.transfer))
            : row.unpaid;
          // settled by hand is not listed; an order that was not read shows no change that would bring the signal back
          const settled = settlements.filter(
            (one) => one.orderId === row.orderId,
          );
          const left = signalsOf({
            placementLetterMissing: null,
            unpaid: known,
            invoiceMissing: row.invoiceMissing,
            lastCancelledInvoiceId: cancelled.get(row.orderId)?.id ?? null,
          }).filter(
            ({ signal, basis }) =>
              !settlementOf(
                {
                  signal,
                  basis: order || signal !== "pickup_unpaid" ? basis : null,
                },
                settled,
              ),
          );
          const unpaid = left.some(({ signal }) => signal === "pickup_unpaid")
            ? known
            : null;
          const invoiceMissing = left.some(
            ({ signal }) => signal === "invoice",
          );
          if (!left.length) return;
          items.push({
            kind: "pickup_closed_unsettled",
            orderId: row.orderId,
            displayId: order?.display_id ?? null,
            since: row.at,
            waiting: Math.floor((now.getTime() - Date.parse(row.at)) / 60_000),
            retryStopped: null,
            closedPickup: {
              ...(unpaid && { unpaid }),
              ...(invoiceMissing && { invoiceMissing: true as const }),
              by: row.by,
            },
          });
        });
      }
      return items;
    } catch (error) {
      this.logger.warn(
        `the pickups closed without money or invoice are unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** `null`: the shop has no such order; `undefined`: it cannot be read now. */
  private async orderInShop(
    id: string,
  ): Promise<MedusaOrderDetailRow | null | undefined> {
    try {
      return await (await this.client()).order(id);
    } catch (error) {
      this.logger.warn(
        `order ${id} is unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  /** Az elavulási küszöbök (Beállítások). */
  staleThresholds(): Promise<WebshopStaleThreshold[]> {
    return this.repository.staleThresholds();
  }

  /** Az elavulási küszöbök mentése; a válasz a mentett állapot. */
  async saveStaleThresholds(
    thresholds: WebshopStaleThreshold[],
    userId: string,
  ): Promise<WebshopStaleThreshold[]> {
    await this.repository.saveStaleThresholds(thresholds, userId);
    return this.repository.staleThresholds();
  }

  /** A webshop admin kliense, a kapcsolat hibáját 503-ként (a tételműveletek ezen mennek). */
  adminClient(): Promise<MedusaAdminClient> {
    return this.client();
  }

  private async client(): Promise<MedusaAdminClient> {
    try {
      const resolved = await this.credentials.resolve();
      return this.clientFactory(resolved.apiKey);
    } catch (error) {
      if (
        error instanceof MedusaConnectionError ||
        error instanceof MedusaConfigurationError
      )
        throw new ServiceUnavailableException(
          "A webshop kapcsolata nincs beállítva (Beállítások, Medusa kapcsolat).",
        );
      throw error;
    }
  }

  /** `current`: only the orders that still need somebody. An older shop refuses that question with 400: there the whole list is read. */
  private async readAll(view?: "current"): Promise<{
    rows: MedusaOrderOverviewRow[];
    truncated: boolean;
  }> {
    const client = await this.client();
    try {
      const first = await this.readRound(client, view);
      return first.moved ? await this.readRound(client, view) : first;
    } catch (error) {
      if (view && error instanceof MedusaAdminHttpError && error.status === 400)
        return this.readAll();
      if (error instanceof MedusaAdminHttpError)
        throw new ServiceUnavailableException(
          `A webshop nem adta ki a rendeléseket (HTTP ${error.status}).`,
        );
      throw error;
    }
  }

  /**
   * One round of the pages. `moved`: the list changed while it was read. The open view gets SHORTER when an order is closed, so everything
   * after it slides one place forward and the first row of the next page is never seen; a new order pushes one back, seen twice
   * (barracuda 85961). Such a round is read once more, and a row counts once.
   */
  private async readRound(
    client: MedusaAdminClient,
    view?: "current",
  ): Promise<{
    rows: MedusaOrderOverviewRow[];
    truncated: boolean;
    moved: boolean;
  }> {
    const rows = new Map<string, MedusaOrderOverviewRow>();
    const counts = new Set<number>();
    let seen = 0;
    let truncated = true;
    for (let index = 0; index < OVERVIEW_MAX_PAGES; index++) {
      const page = await client.orderOverview({
        limit: OVERVIEW_PAGE_SIZE,
        offset: index * OVERVIEW_PAGE_SIZE,
        ...(view && { view }),
      });
      for (const row of page.orders) rows.set(row.id, row);
      counts.add(page.count);
      seen += page.orders.length;
      if (seen >= page.count || page.orders.length === 0) {
        truncated = false;
        break;
      }
    }
    return {
      rows: [...rows.values()],
      truncated,
      moved: counts.size > 1 || rows.size < seen,
    };
  }

  /**
   * THE ORDERS HANDED OVER WITHOUT AN INVOICE, newest first (card 5f3248f4): with the courier or closed, and neither the OS nor the
   * Számlázz.hu issued one. Nothing showed them: only the shipping step asks for the invoice, and a closed order leaves the open view.
   * A store pickup closed on a receipt, in so many words, owes none (one closed to be invoiced later does); a draft is not an invoice.
   *
   * The shop gives the ids, the OS takes the invoiced ones off. `null`: unknown (an older shop answers 404, or it cannot be read now);
   * the list comes without it.
   */
  private async ordersOwedAnInvoice(): Promise<string[] | null> {
    try {
      const client = await this.client();
      const handedOver: MedusaHandedOverOrders["orders"] = [];
      for (let count = 1; handedOver.length < count;) {
        const page = await client.handedOverOrders({
          limit: HANDED_OVER_PAGE_SIZE,
          offset: handedOver.length,
        });
        if (!page.orders.length) break;
        handedOver.push(...page.orders);
        count = page.count;
      }
      const owed: string[] = [];
      for (const orders of chunksOf(handedOver, INVOICE_CHUNK)) {
        const invoices = await this.repository.settlingInvoices(
          orders.map((order) => order.id),
        );
        const uninvoiced = orders.filter(
          (order) => !factsOf(invoices.get(order.id)).invoiceNumber,
        );
        const [receipts, externals] = await Promise.all([
          this.repository.closedOnReceipt(
            uninvoiced.flatMap((order) =>
              order.status === "closed" ? order.id : [],
            ),
          ),
          this.repository.externalInvoices(uninvoiced.map((order) => order.id)),
        ]);
        const missing = uninvoiced.filter(
          ({ id }) =>
            !receipts.has(id) && !externalSettlingNumber(externals.get(id)),
        );
        // a closed one settled by hand gets no invoice any more (card 95d0169f)
        const closed = missing.flatMap((order) =>
          order.status === "closed" ? order.id : [],
        );
        const [settlements, cancelled] = await Promise.all([
          this.repository.signalSettlements(closed),
          this.repository.cancelledInvoices(closed),
        ]);
        const settled = new Set(
          closed.filter((id) =>
            settlementOf(
              invoiceSignal(cancelled.get(id)?.id),
              settlements.filter((row) => row.orderId === id),
            ),
          ),
        );
        owed.push(...missing.flatMap(({ id }) => (settled.has(id) ? [] : id)));
      }
      return owed;
    } catch (error) {
      if (!(error instanceof MedusaAdminHttpError && error.status === 404))
        this.logger.warn(
          `the orders handed over without an invoice are unknown: ${error instanceof Error ? error.message : String(error)}`,
        );
      return null;
    }
  }

  /** The rows of these orders, up to the round's limit. */
  private async rowsOf(ids: string[]): Promise<MedusaOrderOverviewRow[]> {
    const client = await this.client();
    const pages = await this.fromWebshop(() =>
      Promise.all(
        chunksOf(ids, OVERVIEW_PAGE_SIZE)
          .slice(0, OVERVIEW_MAX_PAGES)
          .map((orderIds) =>
            client.orderOverview({
              limit: OVERVIEW_PAGE_SIZE,
              offset: 0,
              orderIds,
            }),
          ),
      ),
    );
    return pages.flatMap((page) => page.orders);
  }

  /**
   * EGY RENDELÉS VEVŐ-JELZÉSEI (kártya 52fe30b1). A webshop az áttekintés
   * minden sorához a vevő ÖSSZES rendeléséből számolja őket, ezért elég ez az
   * egy sor. Eddig a teljes lista jött le érte: ezer rendelésnél minden lap és
   * minden lépés 5 másodperccel tovább tartott (mérve 2026-12-29).
   *
   * A webshop régi kiadása az `order_id` kérdést 400-zal elutasítja: ott
   * marad a teljes lista.
   */
  private async customerSignals(
    client: MedusaAdminClient,
    id: string,
  ): Promise<MedusaOrderOverviewRow["customer_signals"] | null> {
    let rows: MedusaOrderOverviewRow[];
    try {
      rows = (await client.orderOverview({ limit: 1, offset: 0, orderId: id }))
        .orders;
    } catch (error) {
      if (!(error instanceof MedusaAdminHttpError && error.status === 400))
        throw error;
      rows = (await this.readAll()).rows;
    }
    return rows.find((row) => row.id === id)?.customer_signals ?? null;
  }

  /**
   * MI LETT EZEKNEK A RENDELÉSEKNEK A VISSZAIGAZOLÓ LEVELÉVEL (kártya b0720d6d). A naplóból; a webshop elakadt leveleit csak akkor kérdezi,
   * ha valamelyik levél a sorba került. Ha azok nem olvashatók, a sorba került levélről nem állít semmit: a lista enélkül is megjön.
   */
  private async confirmationLetters(
    orderIds: string[],
  ): Promise<Map<string, ConfirmationLetter>> {
    const letters = new Map<string, ConfirmationLetter>();
    if (!orderIds.length) return letters;
    const traces = await this.repository.confirmationTraces(orderIds);
    for (const id of orderIds)
      letters.set(id, confirmationLetterOf(traces.get(id) ?? []));
    const queued = orderIds.filter((id) => letters.get(id) === "queued");
    if (!queued.length) return letters;
    try {
      const [stuck, discarded] = await Promise.all([
        this.stuckLetters(CONFIRMATION_MAIL_TEMPLATE),
        this.repository.discardedMailOrders(CONFIRMATION_MAIL_TEMPLATE),
      ]);
      for (const id of queued)
        letters.set(id, queuedLetterOf(id, stuck, discarded));
    } catch (error) {
      this.logger.warn(
        `the webshop's stuck mails are unreadable, ${queued.length} confirmation letters stay unknown: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return letters;
  }

  /** The orders whose letter of this kind stands stuck in the shop's queue. */
  private async stuckLetters(template: string): Promise<Set<string>> {
    const client = await this.client();
    const orders = new Set<string>();
    for (let offset = 0; ; offset += STUCK_MAIL_READ) {
      const page = await client.stuckMails({ limit: STUCK_MAIL_READ, offset });
      for (const mail of page.items)
        if (mail.template === template) orders.add(mail.resource_id);
      if (!page.items.length || offset + page.items.length >= page.count)
        return orders;
    }
  }

  private async withSettlements(
    id: string,
    signals: WebshopSignalRef[],
  ): Promise<WebshopOrderSignal[]> {
    if (!signals.length) return [];
    const rows = await this.repository.signalSettlements([id]);
    return signals.map((signal) => {
      const settled = settlementOf(signal, rows);
      return { ...signal, ...(settled && { settled }) };
    });
  }

  /**
   * „RENDEZVE” (card 95d0169f). Only for a signal that stands now as the page showed it: one that has gone or changed since is another
   * question, and a settling written for it would silence what nobody has seen. Settled in the meantime: nothing is written twice.
   */
  async settleSignal(
    id: string,
    input: WebshopSignalSettleInput,
    userId: string,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    return this.markSignal(id, input, input.reason, userId, now);
  }

  /** A settling pressed by mistake is taken back: the signal stands again, and the journal keeps both. */
  async reopenSignal(
    id: string,
    input: WebshopSignalRef,
    userId: string,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    return this.markSignal(id, input, null, userId, now);
  }

  private async markSignal(
    id: string,
    { signal, basis }: WebshopSignalRef,
    reason: string | null,
    userId: string,
    now: Date,
  ): Promise<WebshopOrderDetail> {
    const order = await this.detail(id, now);
    const standing = order.signals?.find(
      (one) => one.signal === signal && one.basis === basis,
    );
    if (!standing)
      throw new ConflictException(
        "Ez a jelzés közben megváltozott vagy megszűnt. Töltsd újra a lapot, és nézd meg, kell-e még rendezni.",
      );
    if (!!standing.settled === (reason !== null)) return order;
    await this.repository.recordSignalSettled({
      orderId: id,
      userId,
      signal,
      basis,
      reason,
    });
    return this.detail(id, now);
  }

  /** Where the letter of the placing is, when it has not gone out (card fbc6ccc7). */
  private async placementLetterMissing(
    id: string,
  ): Promise<WebshopPlacementLetterMissing> {
    try {
      const stuck = await this.stuckLetters(PLACEMENT_MAIL_TEMPLATE);
      return stuck.has(id) ? "queue" : "letter";
    } catch (error) {
      this.logger.warn(
        `the webshop's stuck mails are unreadable, the placement letter of ${id} is not out: ${error instanceof Error ? error.message : String(error)}`,
      );
      return "unknown";
    }
  }

  /** A webshop hívásának hibája: 503 egy mondattal, nem 500. */
  private async fromWebshop<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof MedusaAdminHttpError)
        throw new ServiceUnavailableException(
          `A webshop nem adta ki a rendelést (HTTP ${error.status}).`,
        );
      throw error;
    }
  }

  /**
   * EGY RENDELÉS ADATLAPJA: a rendelés, az üzleti státusz a történettel, az
   * „új vásárló” jel (a vásárló rendeléseinek száma) és a vegyes kosár
   * párjának sorszáma. A párt nem kötelező elérni: ha nincs meg, a link a
   * sorszám nélkül marad.
   */
  async detail(id: string, now = new Date()): Promise<WebshopOrderDetail> {
    const client = await this.client();
    const order = await this.fromWebshop(() => client.order(id));
    if (!order)
      throw new NotFoundException("A rendelés nem található a webshopban.");
    const [status, customerOrderCount, related] = await this.fromWebshop(() =>
      Promise.all([
        client.orderBusinessStatus(id),
        order.customer_id
          ? client.countCustomerOrders(order.customer_id)
          : Promise.resolve(null),
        (() => {
          const relatedId =
            order.metadata?.acropora_pickup_order_id ??
            order.metadata?.acropora_parent_order_id;
          return typeof relatedId === "string" && relatedId
            ? client.order(relatedId).catch(() => null)
            : Promise.resolve(null);
        })(),
      ]),
    );
    const customerKey = customerKeyOf(order);
    const splitIds = splitIdsOf(order.metadata ?? null);
    const [
      invoices,
      parcels,
      orderPayment,
      thresholds,
      osCustomer,
      internalNote,
      deliveryNotes,
      splitDisplayIds,
      proformas,
      receipts,
      balances,
      externals,
      advanceInvoices,
      finalInvoices,
      cancelledInvoices,
    ] = await Promise.all([
      this.repository.settlingInvoices([id]),
      this.parcels.activeParcelsFor([id]),
      // csak megjelenítés: ha a webshop ezt nem adja, az adatlap nélküle áll
      client.orderPayment(id).catch((error: unknown) => {
        this.logger.warn(
          `order payment of ${id} unreadable: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }),
      this.repository.staleThresholds(),
      customerKey ? this.repository.osCustomerByKey(customerKey) : null,
      this.repository.internalNote(id),
      this.repository.invoices([id], "DELIVERY_NOTE"),
      // csak a rendelésszámért: ha a webshop nem adja, a kapcsolat szám nélkül áll
      Promise.all(
        [splitIds.from, ...splitIds.into].map((splitId) =>
          splitId
            ? client
                .order(splitId)
                .then((row) => row?.display_id ?? null)
                .catch(() => null)
            : Promise.resolve(null),
        ),
      ),
      this.repository.proformas([id]),
      this.repository.transferReceipts([id]),
      this.repository.balanceReceipts([id]),
      this.repository.externalInvoices([id]),
      this.repository.invoices([id], "ADVANCE_INVOICE"),
      this.repository.invoices([id], "FINAL_INVOICE"),
      this.repository.cancelledInvoices([id]),
    ]);
    const cancelled = cancelledInvoices.get(id) ?? null;
    const parcel = parcelOf(parcels[id]);
    // only an MPL parcel has a day's close (card 0588e52b): after it the page offers no cancelling
    const dayClosedAt =
      parcel?.carrier === "MPL" && parcel.parcelNumber
        ? await this.repository.mplDayClosedAt(parcel.parcelNumber)
        : null;
    /*
      A VEVŐ JELZÉSEI (a lista „korábbi sikertelen” és „másik nyitott”
      jelzése) csak a webshop áttekintésében állnak. Vendégnél és első
      rendelésnél ez 0 és nincs másik rendelés, ezért a lekérés csak akkor
      fut, ha a vevőnek több rendelése van; olvasási hiba nem állítja meg az
      adatlapot. Csak ennek a rendelésnek a sorát kéri (`customerSignals`).
    */
    const signals =
      customerOrderCount !== null && customerOrderCount > 1
        ? await this.customerSignals(client, id).catch(() => null)
        : {
            is_new_customer: customerOrderCount === 1,
            unsuccessful_closed_order_count: 0,
            has_other_open_order: false,
            purchased_without_registration: !order.customer_id,
          };
    const shipping = shippingOf(order.shipping_methods ?? []);
    const plan = shipping.storePickup ? null : parcelInputOf(order);
    const proformaRow = proformas.get(id);
    const transferReceipt = receipts.get(id) ?? null;
    const externalInvoice = externals.get(id) ?? null;
    const paid = transferReceipt !== null || !!externalInvoice?.paid;
    const shown = proformaRow ? proformaOf(proformaRow, now) : null;
    // a kifizetett díjbekérő nem jár le (a lista ugyanígy dönt, `factsOf`)
    const proforma = shown && paid ? { ...shown, expired: false } : shown;
    const letters = await this.confirmationLetters(
      needsConfirmationLetter(status?.status ?? null, order.created_at, now)
        ? [id]
        : [],
    );
    const detail = toDetail({
      letter: letters.get(id),
      signals,
      dispatchPreview: plan
        ? {
            ready: plan.ok,
            reason: plan.ok ? null : plan.message,
            codHuf: plan.ok ? (plan.codHuf ?? null) : null,
          }
        : null,
      osCustomer,
      internalNote,
      deliveryNote: deliveryNotes.get(id) ?? null,
      advanceInvoice: advanceInvoices.get(id) ?? null,
      finalInvoice: finalInvoices.get(id) ?? null,
      cancelledInvoice: cancelled
        ? { id: cancelled.id, number: cancelled.number }
        : null,
      proforma,
      transferReceipt,
      balanceReceipt: balances.get(id) ?? null,
      externalInvoice,
      split: {
        from: splitIds.from
          ? { id: splitIds.from, displayId: splitDisplayIds[0] ?? null }
          : null,
        into: splitIds.into.map((splitId, index) => ({
          id: splitId,
          displayId: splitDisplayIds[index + 1] ?? null,
        })),
        unfinished: unfinishedSplitOf(order.metadata ?? null),
      },
      staleHours: staleHoursOf(thresholds),
      orderPayment,
      order,
      status,
      facts: factsOf(
        invoices.get(id),
        parcel && dayClosedAt
          ? { ...parcel, dayClosedAt: dayClosedAt.toISOString() }
          : parcel,
        proforma?.expired ?? false,
        paid,
        externalSettlingNumber(externalInvoice),
      ),
      customerOrderCount,
      relatedDisplayId: related?.display_id ?? null,
      now,
    });
    // az OS készlete tételenként, számolva (task os-webshop-rendeles-keszlet-jelzo); olvasási hiba nem állítja meg az adatlapot
    const stock = await this.repository
      .stockOnHandBySku(
        detail.lines.flatMap((line) => (line.sku ? [line.sku] : [])),
      )
      .catch((error: unknown) => {
        this.logger.warn(
          `stock of order ${id} unreadable: ${error instanceof Error ? error.message : String(error)}`,
        );
        return new Map<string, number>();
      });
    const stockWarnings = await this.invoiceStockWarnings(
      order,
      [invoices.get(id), finalInvoices.get(id)],
      cancelled,
    );
    const priceTraces = await this.repository.linePriceTraces(id);
    const transferRefund = await this.transferRefundOf(
      client,
      order,
      detail.status.code,
    );
    // a store pickup without an invoice or its money: asked at the closing, and said afterwards who closed it so (acrobot 85698, 85963)
    const livePickup =
      shipping.storePickup &&
      !detail.cancelled &&
      detail.status.code !== "closed_unsuccessfully";
    const withoutInvoice = !(
      detail.invoice?.status === "ISSUED" ||
      externalSettlingNumber(externalInvoice)
    );
    const pickupWithoutInvoice = livePickup && withoutInvoice;
    const pickupMoney = pickupMoneyOf(order, {
      receipt: transferReceipt,
      balance: balances.get(id),
      external: externalInvoice,
    });
    const pickupUnpaid = livePickup ? pickupUnpaidOf(pickupMoney) : null;
    const issuing =
      detail.invoice?.status === "ISSUING" ||
      detail.finalInvoice?.status === "ISSUING";
    const pickupClosed =
      (pickupWithoutInvoice || pickupUnpaid) && detail.status.code === "closed"
        ? await this.repository.pickupClosed(id)
        : null;
    const soldGiftCards = await this.soldGiftCardsOf(order, detail.status.code);
    const placementLetterMissing = placementLetterUnsent(
      {
        code: detail.status.code,
        createdAt: order.created_at,
        cancelled: !!detail.cancelled,
        withoutOwnLetter:
          detail.relatedOrder?.role === "parent" || !!splitIds.from,
        history: status?.history ?? [],
      },
      now,
    )
      ? await this.placementLetterMissing(id)
      : null;
    const isClosed = detail.status.code === "closed";
    const orderSignals = await this.withSettlements(
      id,
      signalsOf({
        placementLetterMissing,
        unpaid: isClosed ? pickupUnpaid : null,
        invoiceMissing:
          isClosed &&
          !detail.cancelled &&
          withoutInvoice &&
          pickupClosed?.invoice !== "receipt",
        lastCancelledInvoiceId: cancelled?.id ?? null,
      }),
    );
    return {
      ...detail,
      ...(soldGiftCards && { soldGiftCards }),
      ...(placementLetterMissing && { placementLetterMissing }),
      ...(orderSignals.length && { signals: orderSignals }),
      ...(pickupWithoutInvoice && {
        pickupInvoiceMissing: {
          stockByInvoice: webshopStockSettleEnabled(),
          ...(issuing && { issuing: true as const }),
        },
      }),
      ...(pickupUnpaid && { pickupUnpaid }),
      ...(pickupClosed && { pickupClosed }),
      manualRefund: manualRefundBesideTransfer(
        detail.manualRefund,
        transferRefund,
      ),
      ...(transferRefund && { transferRefund }),
      // these are history rows too: none is a status change, so the business history does not carry them
      history: [
        ...detail.history,
        ...priceTraces.map((trace) => ({
          at: trace.at,
          text: linePriceText(trace),
          mail: null,
        })),
        ...(transferRefund?.available && transferRefund.sent
          ? [
              {
                at: transferRefund.sent.at,
                text: `Visszautalás rögzítve · ${transferRefund.sent.by}`,
                mail: null,
              },
            ]
          : []),
      ].sort((a, b) => a.at.localeCompare(b.at)),
      // a canceled order ships nothing, so no line warns about stock (card cc4a8ccb)
      lines: withStockFlags(
        detail.lines,
        detail.cancelled ? null : detail.status.code,
        stock,
      ),
      ...(stockWarnings.length ? { stockWarnings } : {}),
    };
  }

  /**
   * THE GIFT CARDS A CALLED-OFF ORDER SOLD (card b9a62a5c), the ones that leave something to do. The shop takes them back at the cancel, and
   * again after it; a card paid with in between, one it could not switch off, or a lost event stood only in the shop's log.
   */
  private async soldGiftCardsOf(
    order: MedusaOrderDetailRow,
    statusCode: string | null,
  ): Promise<WebshopOrderDetail["soldGiftCards"]> {
    if (order.status !== "canceled" && statusCode !== "closed_unsuccessfully")
      return undefined;
    if (giftCardSaleOf(order) === "none") return undefined;
    const sold = await this.giftCardSale.sold(
      order.id,
      SOLD_GIFT_CARD_LIMIT_MS,
    );
    if (sold.state === "unreadable")
      return { cards: [], unknown: "unreadable" };
    const cards = sold.cards
      .filter((card) => card.live || card.spent > 0)
      .map(({ last4, spent, live, balance }) => ({
        last4,
        spent,
        live: live ? balance : 0,
      }));
    if (sold.state === "unlisted") return { cards, unknown: "unlisted" };
    return cards.length ? { cards } : undefined;
  }

  /** What the invoice will not take from stock, or did not take; only with `WEBSHOP_STOCK_SETTLE` on. */
  private async invoiceStockWarnings(
    order: MedusaOrderDetailRow,
    documents: ({ id: string; status: string } | undefined)[],
    cancelled: { number: string | null; feedOnly: boolean } | null,
  ): Promise<string[]> {
    if (!webshopStockSettleEnabled()) return [];
    try {
      const issued = documents.find((row) => row?.status === "ISSUED");
      const goods = goodsOf(order);
      const since = webshopStockSettleSince();
      const site =
        cancelled?.feedOnly === true
          ? [siteStornoStockWarning(cancelled.number)]
          : [];
      const pending = since
        ? await this.repository.pendingInvoiceStock({
            since,
            orderIds: [order.id],
            limit: 10,
          })
        : [];
      const unplaced = since
        ? (
            await this.repository.unplacedInvoiceStock({
              since,
              orderIds: [order.id],
            })
          ).map(
            (invoice) =>
              `A(z) ${invoice.invoiceNumber ?? "kiállított"} számla ezen tételei nincsenek meg a webshop rendelésén, a webshop foglalása megmaradt: ${invoice.skus.join(", ")}. A webshopban kell rendezni.`,
          )
        : [];
      const owed = [
        ...site,
        ...pending.map((invoice) => PENDING_SENTENCE[invoice.missing]),
        ...unplaced,
      ];
      if (!issued)
        return [
          ...owed,
          ...(await this.repository.webshopStockWarnings(goods)),
        ];
      if (!since || pending.length) return owed;
      const unmoved = await this.repository.unmovedInvoiceGoods(
        issued.id,
        since,
      );
      // a goods item without a SKU never reaches a product, and its line carries no "Cikkszám" comment
      const withoutSku = (await this.repository.issuedSince(issued.id, since))
        ? goods.filter((line) => !line.sku).map((line) => line.title)
        : [];
      return [
        ...owed,
        ...[...unmoved, ...withoutSku].map(
          (title) =>
            `„${title}”: ez a tétel a számlával nem került le az OS készletéből.`,
        ),
      ];
    } catch (error) {
      this.logger.warn(
        `stock warnings of order ${order.id} unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  /**
   * A „FELADTUK” LEVÉL KÉRÉSE A WEBSHOPTÓL (commerce #477). A webshop
   * elérhetetlensége itt nem hiba, hanem kimenet: a csomag ekkor már létezik.
   */
  async sendShippingNotice(
    id: string,
    notice: MedusaShippingNotice,
  ): Promise<MedusaShippingNoticeResult> {
    const client = await this.client();
    return client.sendShippingNotice(id, notice);
  }

  /**
   * A cancelled parcel's number off the customer's order page (acrobot 85135), whichever carrier's; another parcel's number stays.
   * The shop's own route does it on a called-off order too (card 16852913). A shop without the route: the order update, which
   * the shop refuses on a called-off order. An order the shop does not know is an error.
   */
  async forgetParcelNumber(id: string, parcelNumber: string): Promise<void> {
    const client = await this.client();
    if (await client.clearShippingTracking(id, parcelNumber)) return;
    const order = await client.order(id);
    // the route's 404 may mean this too: nothing was taken off, so it is not a success (barracuda 85372)
    if (!order) throw new Error(`the shop has no order ${id}`);
    if (order.metadata?.[ORDER_TRACKING_NUMBER] === parcelNumber)
      await client.clearOrderTracking(id);
  }

  /**
   * „Visszautaltuk” (card 30372fb9): the shop's own numbers, asked only for a called-off order whose bank transfer came in:
   * canceled, or closed as unsuccessful, which the shop cannot cancel once the parcel has left (card 33b57a00).
   * A shop without the route is said so; a shop that cannot be asked leaves the block out and the page stands.
   */
  private async transferRefundOf(
    client: MedusaAdminClient,
    order: MedusaOrderDetailRow,
    statusCode: string | null,
  ): Promise<WebshopOrderDetail["transferRefund"]> {
    const transferCameIn = order.payment_collections?.some(
      (collection) =>
        Number(collection.captured_amount ?? 0) > 0 &&
        collection.payments?.some(
          (payment) => payment.provider_id === BANK_TRANSFER_PROVIDER_ID,
        ),
    );
    // the shop's own cancel, or the unsuccessful close that could not cancel
    const calledOff =
      order.status === "canceled" || statusCode === "closed_unsuccessfully";
    if (!transferCameIn || !calledOff) return null;
    try {
      const state = await client.transferRefundState(order.id);
      if (!state) return { available: false };
      const { record } = state;
      if (record)
        return {
          available: true,
          amount: record.amount,
          sent: {
            refundedOn: record.refunded_on,
            by: record.by,
            at: record.at,
          },
        };
      return state.recordable
        ? { available: true, amount: state.amount, sent: null }
        : null;
    } catch (error) {
      this.logger.warn(
        `order ${order.id}: the transfer refund state could not be read (${error instanceof Error ? error.name : "error"})`,
      );
      return null;
    }
  }

  /** A rendelés és az üzleti státusza a webshopból, nyersen (a számla ebből készül). */
  async source(id: string): Promise<{
    order: MedusaOrderDetailRow;
    status: MedusaOrderBusinessStatus | null;
  }> {
    const client = await this.client();
    const order = await this.fromWebshop(() => client.order(id));
    if (!order)
      throw new NotFoundException("A rendelés nem található a webshopban.");
    const status = await this.fromWebshop(() => client.orderBusinessStatus(id));
    return { order, status };
  }

  /**
   * STÁTUSZVÁLTÁS A WEBSHOPBAN (a prompt 9. pontja). Csak a webshop
   * átmenet-táblája szerinti következő státusz kérhető: ezt a friss állapotból
   * itt is megnézzük, hogy egy elavult lapról küldött kérés érthető 409-et
   * kapjon, ne a webshop angol mondatát.
   *
   * A KISZÁLLÍTÁS LEVONÁST INDÍT (a vegyes kosárnál ma, a sima kártyásnál a
   * commerce C2 után). Ha a levonás nem sikerül, a webshop a státuszt NEM
   * váltja, és a hibát 422-ként adjuk tovább a webshop saját mondatával: a
   * kezelőnek konkrét ok kell (a prompt 8. pontja).
   */
  async changeStatus(
    id: string,
    to: WebshopOrderStatus,
    userId: string,
    notifyCustomer = true,
    now = new Date(),
    options: {
      overrideReason?: string;
      canOverride?: boolean;
      personalDelivery?: boolean;
      withoutInvoice?: WebshopPickupCloseChoice;
      closeUnpaid?: boolean;
    } = {},
  ): Promise<WebshopOrderStatusChangeResult> {
    const client = await this.client();
    const current = await this.fromWebshop(() =>
      client.orderBusinessStatus(id),
    );
    if (!current)
      throw new NotFoundException("A rendelésnek nincs státusza a webshopban.");
    // a webshopban lemondott rendelés nem léptethető, akármit mond az üzleti státusza (kártya cc4a8ccb)
    const order = await this.fromWebshop(() => client.order(id));
    if (order?.status === "canceled")
      throw new ConflictException(
        cancelledOrderRefusal("canceled", "a státusz nem léptethető"),
      );
    if (!current.next_statuses.some((next) => next.status === to))
      throw new ConflictException(
        `A rendelés „${current.label}” állapotból nem léptethető „${WEBSHOP_ORDER_STATUS_LABELS[to]}” állapotba. Frissítsd az oldalt.`,
      );
    /*
      A KISZÁLLÍTÁS KAPUJA (kártya 33a0d3c7): számla és csomag nélkül nem lép, mert a kártyás levonás erre az állapotra fut. A
      táblázat-ellenőrzés UTÁN áll, hogy egy elavult lapról küldött kérés előbb a „frissítsd az oldalt” mondatot kapja. Csak a
      Kiszállításnál olvas (nem bolti átvételnél): a többi lépés költsége nem változik.
    */
    let override: ShippingOverrideTrace | null = null;
    if (to === "out_for_delivery") {
      // unreadable is not "nothing due", but the shop's capture guards the same and says so itself
      const unpaid = unpaidDifferenceRefusal(
        cardPaymentOf(
          await client.orderPayment(id).catch(() => null),
          null,
          now,
        ),
      );
      if (unpaid) throw new ConflictException(unpaid);
      const decision = shippingGateDecision({
        to,
        facts: await this.shippingGateFacts(id),
        overrideReason: options.overrideReason,
        canOverride: options.canOverride === true,
        personalDelivery: options.personalDelivery === true,
      });
      /*
        A FELÜLBÍRÁLÁS (kártya 33a0d3c7, acrobot döntése: naplózott): külön jog és kötelező indok; a jog előbb, mint az indok formája.
        A naplósor a webshop-hívás ELŐTT íródik `requested` állapottal (barracuda #2724): ha nem íródik meg, a lépés nem indul, mert a
        megkerült kapu nyoma nem maradhat el egy már lefutott levonás mellől. Egy elutasított váltás után a sor `requested` marad, ami
        igaz: egy kísérlet nyoma. Sikeres váltás után `applied` lesz.
      */
      if (decision.kind === "refuse")
        throw new ConflictException(decision.sentence);
      if (decision.kind === "forbidden")
        throw new ForbiddenException(
          "A kiszállítási kapu felülbírálásához külön jog kell. Kérd egy adminisztrátortól, vagy állítsd ki a számlát és add fel a csomagot.",
        );
      if (decision.kind === "bad-reason")
        throw new BadRequestException(
          `A felülbíráláshoz indoklás kell (${SHIPPING_OVERRIDE_REASON_MIN}-${SHIPPING_OVERRIDE_REASON_MAX} karakter): a napló az indokért van.`,
        );
      if (decision.kind === "override")
        override = {
          userId,
          orderId: id,
          from: current.status,
          to,
          reason: decision.reason,
          missing: decision.missing,
        };
      /*
        A SZEMÉLYES KISZÁLLÍTÁS (Luca, 2026-11-20): saját naplósor (`webshop-order.personal-delivery`: ki, mikor, ok), ugyanazzal a sorrenddel, mint a
        felülbírálásnál: a sor a webshop-hívás ELŐTT íródik `requested` állapottal, és a Stripe-levonás (a Kiszállításra fut) csak utána indul.
      */
      if (decision.kind === "personal")
        override = {
          kind: "personal",
          userId,
          orderId: id,
          from: current.status,
          to,
          reason: PERSONAL_DELIVERY_REASON,
          missing: decision.missing,
        };
    }
    /*
      A BOLTI ÁTVÉTEL LEZÁRÁSA (acrobot 85698, 85963): számla vagy beérkezett pénz nélkül az OS rákérdez, nem tilt. A kezelő választása ugyanúgy a webshop-hívás ELŐTT íródik,
      mint a felülbírálás: ha a nyoma nem marad meg, a lépés nem indul.
    */
    if (
      to === "closed" &&
      order &&
      shippingOf(order.shipping_methods ?? []).storePickup
    ) {
      const decision = pickupCloseDecision({
        to,
        storePickup: true,
        ...(await this.pickupCloseFacts(order)),
        choice: options.withoutInvoice,
        closeUnpaid: options.closeUnpaid === true,
      });
      if (decision.kind === "ask")
        throw new ConflictException(decision.sentence);
      if (decision.kind === "trace") {
        const { invoice, unpaid } = decision;
        const pickup = { invoice, unpaid };
        override = {
          pickup,
          userId,
          orderId: id,
          from: current.status,
          to,
          reason: pickupCloseReason(pickup),
          missing: [
            ...(invoice ? ["kiállított számla"] : []),
            ...(unpaid ? ["beérkezett pénz"] : []),
          ],
        };
      }
    }
    const overrideRowId = override
      ? await this.repository.requestShippingOverride(override)
      : null;
    /*
      ELŐBB A VISSZAIGAZOLÁS (kártya b0720d6d, `webshopConfirmsFirst`): a levele mindig megy, a „Vevő értesítése” a kért lépés levelére szól.
      Feldolgozásra váró rendelés még nem volt visszaigazolva, és oda egy sem lép vissza; ha közben már visszaigazolták, a webshop a lépést
      elutasítja, és itt semmi nem történik tovább. (Zár a webshopban nincs: két, pár ezredmásodpercen belül érkező kérés mindkettő átmehet,
      kártya 7b11a5c8.) Ha a levél nem ment ki, a kért lépés nem indul: az újraküldés az utolsó állapot levelét küldi, tovább léptetve a
      visszaigazolót már nem lehetne.

      KÉT ALAKJA VAN ANNAK, HOGY NEM MENT KI (barracuda 85608). `queued`: az OS által készített leveleknél MINDEN bukás ez, a végleges is
      (rossz sablon, rossz token): a levél a webshop sorában maradt, onnan kell újra elindítani. Itt az „Értesítő újraküldése” egy második
      levelet küldene. `failed`: a sorba sem került be, azt az újraküldés pótolja. A kikapcsolt levél nem bukás, hanem beállítás.
    */
    const from = current.status as WebshopOrderStatus;
    let confirmation: WebshopStatusMailOutcome | undefined;
    const stoppedAfterConfirmation = async (
      stopped: string,
    ): Promise<WebshopOrderStatusChangeResult> => ({
      // the first step stands in the shop: if the fresh page cannot be read, the sentence still has to reach the operator
      order: await this.detail(id, now).catch(() => {
        throw new ServiceUnavailableException(stopped);
      }),
      mail: confirmation!,
      confirmation: confirmation!,
      stopped,
    });
    if (webshopConfirmsFirst(from, to)) {
      confirmation = await this.moveInShop(client, {
        id,
        userId,
        from,
        to: "confirmed",
        notifyCustomer: true,
      });
      await this.recordMove({
        userId,
        orderId: id,
        from,
        to: "confirmed",
        mail: confirmation,
      });
      const letter = confirmation.sent ? null : confirmation.reason;
      const leftOut = `ezért a „${WEBSHOP_ORDER_STATUS_LABELS[to]}” lépés elmaradt.`;
      if (letter === "queued")
        return stoppedAfterConfirmation(
          `A rendelés visszaigazolva lett, de a visszaigazoló levél még nem ment ki, a webshop sorában áll, ${leftOut} Ha elakadt, a Levélsablonok lapon, az „Elakadt webshop levelek” között látod, onnan tedd újra sorba.`,
        );
      if (letter === "failed")
        return stoppedAfterConfirmation(
          `A rendelés visszaigazolva lett, de a visszaigazoló levél nem ment ki, ${leftOut} Küldd újra az értesítőt az előzményeknél, és utána léptesd tovább.`,
        );
    }
    let mail: WebshopStatusMailOutcome;
    try {
      mail = await this.moveInShop(client, {
        id,
        userId,
        from: confirmation ? "confirmed" : current.status,
        to,
        notifyCustomer,
        confirmedNow: !!confirmation,
      });
    } catch (error) {
      if (!confirmation || !(error instanceof HttpException)) throw error;
      return stoppedAfterConfirmation(error.message);
    }
    if (override && overrideRowId)
      try {
        await this.repository.markShippingOverrideApplied(
          overrideRowId,
          override,
        );
      } catch (error) {
        // the shipping already happened: the `requested` row (who, why, what was missing) stays as the trace, and the failure is only logged
        this.logger.error(
          `Order ${id} was moved to ${to} by user ${userId} with an exception (${override.reason}), but audit row ${overrideRowId} was not marked applied: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    await this.recordMove({
      userId,
      orderId: id,
      from: confirmation ? "confirmed" : current.status,
      to,
      ...(to === "confirmed" && { mail }),
    });
    // the move is done: a page that cannot be read again must not look like a move that failed
    const detail = await this.detail(id, now).catch((error: unknown) => {
      this.logger.error(
        `Order ${id} was moved to ${to}, but its page could not be read again: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException(
        "A státusz megváltozott, de a rendelés lapját most nem tudtuk újra beolvasni. Töltsd újra az oldalt.",
      );
    });
    return {
      order: detail,
      mail,
      ...(confirmation && { confirmation }),
      shippingGateOverridden:
        override !== null && !override.kind && !override.pickup,
      personalDelivery: override?.kind === "personal",
    };
  }

  /** Egy állapotlépés a webshopban; az elutasítása a webshop saját mondatával jön, az elveszett válasza külön hibaként. */
  private async moveInShop(
    client: MedusaAdminClient,
    move: {
      id: string;
      userId: string;
      from: string;
      to: WebshopOrderStatus;
      notifyCustomer: boolean;
      /** The order was confirmed just before: "nothing changed" would not be true. */
      confirmedNow?: boolean;
    },
  ): Promise<WebshopStatusMailOutcome> {
    const { id, userId, from, to, notifyCustomer, confirmedNow } = move;
    const label = WEBSHOP_ORDER_STATUS_LABELS[to];
    try {
      return await client.transitionBusinessStatus(id, to, notifyCustomer);
    } catch (error) {
      if (
        error instanceof MedusaAdminHttpError &&
        error.status >= 400 &&
        error.status < 500
      )
        throw new UnprocessableEntityException(
          `${confirmedNow ? `A rendelés visszaigazolva lett, de a „${label}” lépés elmaradt.` : "A státusz nem változott."} A webshop válasza: ${webshopErrorMessage(error.body) ?? `HTTP ${error.status}`}`,
        );
      /*
        NEM TUDJUK, LEFUTOTT-E. Egy 5xx és egy lejárt várakozás a kérés UTÁN is jöhet: a lemondás és a levonás ilyenkor a boltban végigmehetett.
        Korábban a mondat azt állította, hogy a státusz nem változott, a lejárt várakozás pedig nyers 500 volt (kártya 52fe30b1).
      */
      this.logger.error(
        `Order ${id}: no usable answer to the move from ${from} to ${to} asked by user ${userId}, it may have happened: ${error instanceof Error ? error.message : String(error)}`,
      );
      const http =
        error instanceof MedusaAdminHttpError ? ` (HTTP ${error.status})` : "";
      throw new ServiceUnavailableException(
        confirmedNow
          ? `A rendelés visszaigazolva lett. A „${label}” lépésre a webshop nem adott rendes választ${http}, ezért nem tudjuk, hogy az is megtörtént-e. Töltsd újra az oldalt, és nézd meg, mielőtt újra próbálod.`
          : `A webshop nem adott rendes választ${http}, ezért nem tudjuk, hogy a státusz megváltozott-e. Töltsd újra az oldalt, és nézd meg, mielőtt újra próbálod.`,
      );
    }
  }

  /** The audit row of a move that is done in the shop: when it cannot be written, the move stands, and the log line stands in for it. */
  private async recordMove(
    move: Parameters<WebshopOrdersRepository["recordStatusChange"]>[0],
  ): Promise<void> {
    try {
      await this.repository.recordStatusChange(move);
    } catch (error) {
      this.logger.error(
        `Order ${move.orderId} was moved from ${move.from} to ${move.to} by user ${move.userId}, but the audit row was not written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** What the closing of a store pickup asks about: the invoice that settles the order, and where its money is. */
  private async pickupCloseFacts(order: MedusaOrderDetailRow): Promise<{
    invoiceNumber: string | null;
    issuing: boolean;
    money: PickupMoney;
  }> {
    const { id } = order;
    const [invoices, finals, externals, receipts, balances] = await Promise.all(
      [
        this.repository.settlingInvoices([id]),
        this.repository.invoices([id], "FINAL_INVOICE"),
        this.repository.externalInvoices([id]),
        this.repository.transferReceipts([id]),
        this.repository.balanceReceipts([id]),
      ],
    );
    const external = externals.get(id);
    return {
      invoiceNumber: factsOf(
        invoices.get(id),
        null,
        false,
        false,
        externalSettlingNumber(external),
      ).invoiceNumber,
      issuing:
        invoices.get(id)?.status === "ISSUING" ||
        finals.get(id)?.status === "ISSUING",
      money: pickupMoneyOf(order, {
        receipt: receipts.get(id),
        balance: balances.get(id),
        external,
      }),
    };
  }

  /** A kapu tényei egy rendelésről: bolti átvétel-e, a kiállított számla és az aktív, csomagszámos csomag (ugyanaz, mint a lépéssoré). */
  private async shippingGateFacts(id: string): Promise<ShippingGateFacts> {
    const client = await this.client();
    const order = await this.fromWebshop(() => client.order(id));
    if (!order)
      throw new NotFoundException("A rendelés nem található a webshopban.");
    const storePickup = shippingOf(order.shipping_methods ?? []).storePickup;
    if (storePickup)
      return { storePickup, invoiceNumber: null, hasParcel: false };
    const [invoices, parcels, externals] = await Promise.all([
      this.repository.settlingInvoices([id]),
      this.parcels.activeParcelsFor([id]),
      this.repository.externalInvoices([id]),
    ]);
    const facts = factsOf(
      invoices.get(id),
      parcelOf(parcels[id]),
      false,
      false,
      externalSettlingNumber(externals.get(id)),
    );
    return {
      storePickup,
      invoiceNumber: facts.invoiceNumber,
      hasParcel: facts.hasParcel,
    };
  }

  /**
   * A LEGUTÓBBI STÁTUSZLEVÉL ÚJRAKÜLDÉSE (az adatlap „Értesítő újraküldése”,
   * commerce #479). Ki kérte, az auditnaplóba kerül.
   */
  async resendStatusMail(
    id: string,
    userId: string,
    now = new Date(),
  ): Promise<WebshopOrderStatusChangeResult> {
    const client = await this.client();
    // canceled in the shop (card cc4a8ccb): the last status mail would tell the buyer about a state that no longer holds
    const { order, status } = await this.source(id);
    // the unsuccessful close cancels the order itself, and its own status mail may still be sent again
    if (
      order.status === "canceled" &&
      status?.status !== "closed_unsuccessfully"
    )
      throw new ConflictException(
        cancelledOrderRefusal("canceled", "az értesítő nem küldhető"),
      );
    let mail: WebshopStatusMailOutcome;
    try {
      mail = await client.resendStatusNotification(id);
    } catch (error) {
      if (error instanceof MedusaAdminHttpError && error.status === 404)
        throw new NotFoundException(
          "A rendelésnek nincs státusz-előzménye a webshopban.",
        );
      if (error instanceof MedusaAdminHttpError)
        throw new ServiceUnavailableException(
          `A webshop nem küldte újra a levelet (HTTP ${error.status}).`,
        );
      throw error;
    }
    await this.repository.recordStatusMailResent({
      userId,
      orderId: id,
      mail,
      status: status?.status ?? null,
    });
    return { order: await this.detail(id, now), mail };
  }

  async list(
    query: WebshopOrderListQuery,
    now = new Date(),
  ): Promise<WebshopOrderListResponse> {
    const [read, owed] = await Promise.all([
      this.readAll(query.view === "all" ? undefined : "current"),
      this.ordersOwedAnInvoice(),
    ]);
    // the closed ones are not among the open: asked for by themselves, only when they are to be shown
    const have = new Set(read.rows.map((row) => row.id));
    const missing =
      query.invoiceOwed && owed ? owed.filter((id) => !have.has(id)) : [];
    const extra = missing.length ? await this.rowsOf(missing) : [];
    const rows = [...read.rows, ...extra];
    const isOwed = new Set(owed);
    const ids = rows.map((row) => row.id);
    const [
      invoices,
      parcels,
      thresholds,
      proformas,
      receipts,
      externals,
      shortages,
    ] = await Promise.all([
      this.repository.settlingInvoices(ids),
      this.parcels.activeParcelsFor(ids),
      this.repository.staleThresholds(),
      this.repository.proformas(ids),
      this.repository.transferReceipts(ids),
      this.repository.externalInvoices(ids),
      this.repository.activeShortages(ids),
    ]);
    const hours = staleHoursOf(thresholds);
    const letters = await this.confirmationLetters(
      rows
        .filter((row) =>
          needsConfirmationLetter(
            row.business_status.code,
            row.created_at,
            now,
          ),
        )
        .map((row) => row.id),
    );
    const items = rows.map((row) =>
      toListItem(
        row,
        factsOf(
          invoices.get(row.id),
          parcelOf(parcels[row.id]),
          proformaExpiredOf(proformas.get(row.id), now),
          receipts.has(row.id) || !!externals.get(row.id)?.paid,
          externalSettlingNumber(externals.get(row.id)),
          proformaMissingOf({
            // nothing left to pay (a gift card covered it): no pro forma is missing
            providerId:
              Math.round(Number(row.total)) > 0
                ? (row.payment?.provider_id ?? null)
                : null,
            statusCode: row.business_status.code,
            createdAt: row.created_at,
            proformaStatus: proformas.get(row.id)?.status,
            transferReceived:
              receipts.has(row.id) || !!externals.get(row.id)?.paid,
            now,
          }),
          shortages.get(row.id) ?? null,
        ),
        now,
        hours,
        letters.get(row.id),
        isOwed.has(row.id),
      ),
    );
    // the counters are of the view alone, whatever was read beside it
    const viewed = inView(items.slice(0, read.rows.length), query.view);
    const filtered = sortItems(
      // a canceled order is not in the open view: the ones still owing a transfer back are searched among all (card 3aa69811)
      // and so are the ones handed over without an invoice, the closed ones too
      applyFilters(
        query.transferRefund || query.invoiceOwed ? items : viewed,
        query,
      ),
      query.sort,
      query.direction,
    );
    const pageSize = query.pageSize ?? 50;
    const page = query.page ?? 1;
    return {
      items: filtered.slice((page - 1) * pageSize, page * pageSize),
      total: filtered.length,
      page,
      pageSize,
      counters: countersOf(viewed),
      shortageOrders: viewed.filter((item) => item.stockShortage).length,
      transferRefundDue: items.filter((item) => item.transferRefund === "due")
        .length,
      invoiceOwed: owed?.length ?? null,
      shippingMethods: distinctSorted(
        items.map((item) => item.shipping.method),
      ),
      paymentMethods: distinctSorted(items.map((item) => item.payment.method)),
      truncated:
        read.truncated ||
        missing.length > OVERVIEW_MAX_PAGES * OVERVIEW_PAGE_SIZE,
    };
  }
}
