import { Injectable, Logger, Optional } from "@nestjs/common";

import {
  medusaClientFromEnvironment,
  type MedusaAdminClient,
} from "../integrations/medusa/medusa-admin.client.js";
import { MedusaCredentialProvider } from "../integrations/medusa/medusa-credential.provider.js";
import {
  giftCardClientFromEnvironment,
  type MedusaGiftCardClient,
  type MedusaGiftCardTransactionRow,
} from "../webshop-gift-cards/webshop-gift-cards.client.js";

/** What was paid with one sold card, and its last four characters. */
export type SpentGiftCard = { last4: string; spent: number };

/** One card an order sold, as it stands now. `live`: it can still pay, with its `balance`. */
export type SoldGiftCard = SpentGiftCard & { balance: number; live: boolean };

export type SoldGiftCards =
  /** The ones issued so far; empty when none has been yet. */
  | { state: "listed"; cards: SoldGiftCard[] }
  /**
   * The order is older than the shop's list: the cards seen here may not be all. A cut list alone does not lead here: when a card seen has been paid
   * with, the state is "listed", because the answer is already known (`GiftCardSaleState`).
   */
  | { state: "unlisted"; cards: SoldGiftCard[] }
  | { state: "unreadable" };

export type GiftCardSaleState =
  /** Nothing was paid with a card the order sold; also when no card has been issued for it yet. */
  | { state: "unspent" }
  /** At least one was paid with: these, each with its amount. */
  | { state: "spent"; cards: SpentGiftCard[] }
  /** The shop lists its newest cards only, and this order is older than the list: its cards cannot be seen from here. */
  | { state: "unlisted" }
  | { state: "unreadable" };

/** The ledger kinds that move a card's balance after its issue. */
const PAYMENT_KINDS: ReadonlySet<string> = new Set([
  "redeem",
  "void",
  "refund",
]);

/**
 * WHAT WAS PAID WITH A CARD, FROM ITS LEDGER, NOT FROM ITS BALANCE (acrobot 84146): a card taken back is switched off, and its
 * balance must not read as spent. A payment is negative in the ledger, its void or refund positive.
 */
export const spentOfLedger = (
  transactions: readonly Pick<
    MedusaGiftCardTransactionRow,
    "kind" | "amount"
  >[],
): number => {
  const moved = transactions
    .filter((row) => PAYMENT_KINDS.has(row.kind))
    .reduce((total, row) => total + Number(row.amount), 0);
  return Math.max(0, -moved);
};

/**
 * HOW LONG THE SHOP MAY TAKE TO ANSWER, ALL THE READS TOGETHER. The gift card client has no limit of its own: a shop that hangs kept
 * the request waiting past the browser's patience, and a late answer still cancelled the invoice nobody was watching (barracuda 85368).
 */
export const GIFT_CARD_READ_LIMIT_MS = 15_000;

/**
 * WAS A GIFT CARD THIS ORDER SOLD ALREADY PAID WITH (card 737b26cf)? Asked before the sale's invoice is cancelled: the shop refuses to
 * cancel such an order, but by then the invoice was gone (measured on the test shop, 2026-12-28). The billing module reads the shop
 * directly, as `WebshopOrderCancellationService` does. `MEDUSA_WEBSHOP_GIFT_CARDS` does not matter here: it closes the OS's gift card
 * pages, not this read.
 *
 * A CARD MISSING FROM THE LIST means two things, and they are told apart: not issued yet (a card is made after its order, so a list
 * that reaches back to the order would show it), or older than what the shop lists.
 */
@Injectable()
export class WebshopGiftCardSaleService {
  private readonly logger = new Logger(WebshopGiftCardSaleService.name);

  constructor(
    private readonly credentials: MedusaCredentialProvider,
    @Optional()
    private readonly giftCardClient: (
      apiKey: string,
    ) => MedusaGiftCardClient = giftCardClientFromEnvironment,
    @Optional()
    private readonly orderClient: (
      apiKey: string,
    ) => Pick<MedusaAdminClient, "order"> = medusaClientFromEnvironment,
  ) {}

  async of(orderId: string): Promise<GiftCardSaleState> {
    const sold = await this.sold(orderId);
    if (sold.state === "unreadable") return sold;
    const cards = sold.cards
      .filter((card) => card.spent > 0)
      .map(({ last4, spent }) => ({ last4, spent }));
    if (cards.length) return { state: "spent", cards };
    return { state: sold.state === "unlisted" ? "unlisted" : "unspent" };
  }

  /** Every card the order sold (card b9a62a5c: a cancelled order's page says which of them was paid with, or can still pay). */
  async sold(
    orderId: string,
    limitMs = GIFT_CARD_READ_LIMIT_MS,
  ): Promise<SoldGiftCards> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new DOMException("the shop is late", "TimeoutError")),
        limitMs,
      );
    });
    try {
      return await Promise.race([this.read(orderId), late]);
    } catch (error) {
      this.logger.warn(
        `order ${orderId}: the sold gift card could not be read (${error instanceof Error ? error.name : "error"})`,
      );
      return { state: "unreadable" };
    } finally {
      clearTimeout(timer);
    }
  }

  private async read(orderId: string): Promise<SoldGiftCards> {
    const { apiKey } = await this.credentials.resolve();
    const client = this.giftCardClient(apiKey);
    const { gift_cards: listed, truncated } = await client.list();
    // a shop that does not name a card's order cannot answer: its cards would read as never issued
    if (listed.some((card) => card.order_id === undefined))
      return { state: "unreadable" };

    const cards: SoldGiftCard[] = [];
    for (const card of listed) {
      if (card.order_id !== orderId) continue;
      const balance = Number(card.balance);
      cards.push({
        last4: card.code_last4,
        // an untouched balance needs no ledger
        spent:
          card.balance === card.initial_amount
            ? 0
            : spentOfLedger((await client.get(card.id)).transactions),
        balance,
        live:
          card.status === "active" &&
          balance > 0 &&
          !(card.expires_at && Date.parse(card.expires_at) <= Date.now()),
      });
    }
    // a card paid with is an answer by itself, however far the list reaches
    if (!truncated || cards.some((card) => card.spent > 0))
      return { state: "listed", cards };

    const order = await this.orderClient(apiKey).order(orderId);
    if (!order) return { state: "unreadable" };
    const oldest = Math.min(
      ...listed.map((card) => Date.parse(card.created_at ?? "")),
    );
    // NaN on either side compares false: an unknown time is not a list that reaches back
    return oldest <= Date.parse(order.created_at)
      ? { state: "listed", cards }
      : { state: "unlisted", cards };
  }
}
