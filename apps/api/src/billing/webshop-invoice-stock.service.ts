import { Injectable, Logger, Optional } from "@nestjs/common";

import {
  medusaClientFromEnvironment,
  type MedusaAdminClient,
} from "../integrations/medusa/medusa-admin.client.js";
import { MedusaCredentialProvider } from "../integrations/medusa/medusa-credential.provider.js";
import { WEBSHOP_STOCK_SHOP_CALL_TIMEOUT_MS } from "../common/webshop-stock-lock.js";
import { BillingDocumentStockRepository } from "./billing-document-stock.repository.js";
import {
  WebshopInvoiceStockRepository,
  type WebshopInvoiceFacts,
  type WebshopInvoiceGoods,
} from "./webshop-invoice-stock.repository.js";
import { webshopStockSettleEnabled } from "./webshop-stock-settle.js";

/** The invoiced goods on the order's own lines, by SKU: what the shop is asked to settle or restore. */
export function shopSettlementLines(
  items: readonly {
    id: string;
    variant_sku: string | null;
    quantity: number;
  }[],
  goods: readonly Pick<WebshopInvoiceGoods, "sku" | "quantity">[],
): { item_id: string; quantity: number }[] {
  const wanted = new Map<string, number>();
  for (const line of goods)
    wanted.set(line.sku, (wanted.get(line.sku) ?? 0) + line.quantity);
  return items.flatMap((item) => {
    const left = item.variant_sku ? (wanted.get(item.variant_sku) ?? 0) : 0;
    const quantity = Math.floor(Math.min(item.quantity, left));
    if (quantity < 1) return [];
    wanted.set(item.variant_sku!, left - quantity);
    return [{ item_id: item.id, quantity }];
  });
}

/** The SKUs of moved goods the order's lines did not take in full (a renamed SKU, a changed or missing order). */
export function unplacedSkus(
  items: readonly { id: string; variant_sku: string | null }[],
  goods: readonly Pick<WebshopInvoiceGoods, "sku" | "quantity">[],
  lines: readonly { item_id: string; quantity: number }[],
): string[] {
  const left = new Map<string, number>();
  for (const line of goods)
    left.set(line.sku, (left.get(line.sku) ?? 0) + line.quantity);
  const skuOf = new Map(items.map((item) => [item.id, item.variant_sku]));
  for (const line of lines) {
    const sku = skuOf.get(line.item_id)!;
    left.set(sku, left.get(sku)! - line.quantity);
  }
  return [...left].filter(([, quantity]) => quantity >= 1).map(([sku]) => sku);
}

/**
 * The locks of several products are taken one after another, and each wait comes out of the lock's own time. Work that
 * starts later than this could outlive it, so it does not start; the sweep asks again.
 */
export const WEBSHOP_STOCK_START_BY_MS = 120_000;

/**
 * A WEBSHOP INVOICE'S STOCK AND THE SHOP'S RESERVATION, TOGETHER (card 24a40d20; plan accepted by barracuda 8865).
 *
 * With `WEBSHOP_STOCK_SETTLE` on, under the product lock: the OS books the sale (committed), then the shop settles the
 * reservation of the moved goods. A storno goes the other way round: the shop restores first, and only then does the OS
 * take the goods back, so a failure on either side leaves the shop offering fewer pieces, never more. A call that failed
 * or timed out leaves no mark and the sweep asks again with the same invoice id. Off (the default), or for any other
 * document, this is the plain stock booking.
 */
@Injectable()
export class WebshopInvoiceStockService {
  private readonly logger = new Logger(WebshopInvoiceStockService.name);

  constructor(
    private readonly stock: BillingDocumentStockRepository,
    private readonly repository: WebshopInvoiceStockRepository,
    private readonly credentials: MedusaCredentialProvider,
    @Optional()
    private readonly clientFactory: (apiKey: string) => MedusaAdminClient = (
      apiKey,
    ) =>
      medusaClientFromEnvironment(
        apiKey,
        process.env,
        undefined,
        WEBSHOP_STOCK_SHOP_CALL_TIMEOUT_MS,
      ),
    @Optional()
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  async postIssuedInvoice(invoiceId: string, actorUserId: string) {
    const facts = webshopStockSettleEnabled(this.environment)
      ? await this.repository.facts(invoiceId)
      : null;
    if (!facts) return this.stock.postIssuedInvoice(invoiceId, actorUserId);
    return this.locked(facts.productIds, async () => {
      // read again inside the lock: a storno meanwhile means nothing leaves, and the storno's side returns nothing
      if ((await this.repository.facts(invoiceId))?.storno) return null;
      const booked = await this.stock.postIssuedInvoice(invoiceId, actorUserId);
      try {
        await this.settle(facts, actorUserId);
      } catch (error) {
        this.logger.error(
          `A(z) ${invoiceId} számla bolti elszámolása elmaradt, a söprő újra megpróbálja: ${message(error)}`,
        );
      }
      return booked;
    });
  }

  async postStornoReturn(
    invoiceId: string,
    stornoId: string,
    stornoNumber: string | null,
    actorUserId: string,
  ) {
    const facts = await this.repository.facts(invoiceId);
    const marks = facts ? await this.repository.marks(invoiceId) : null;
    // a settlement made while the switch was on is restored even after it went off
    if (
      !facts ||
      (!webshopStockSettleEnabled(this.environment) && !marks!.settled)
    )
      return this.stock.postStornoReturn(
        invoiceId,
        stornoId,
        stornoNumber,
        actorUserId,
      );
    return this.locked(facts.productIds, async () => {
      // every mapped line, moved or not: on a handed-over order the shop releases a reservation that never settled
      const { lines } = await this.lines(
        facts,
        await this.repository.goods(invoiceId),
      );
      if (lines.length) {
        const client = await this.client();
        await client.orderStockSettlement(facts.orderId, "restore", {
          invoice_id: invoiceId,
          lines,
        });
      }
      const returned = await this.stock.postStornoReturn(
        invoiceId,
        stornoId,
        stornoNumber,
        actorUserId,
      );
      await this.repository.mark(invoiceId, actorUserId, "restored", {
        orderId: facts.orderId,
        lines,
      });
      await this.repository.touch(facts.productIds);
      return returned;
    });
  }

  private async settle(facts: WebshopInvoiceFacts, actorUserId: string) {
    const moved = (
      await this.repository.goods(facts.id, facts.nothingToMoveLineIds)
    ).filter((line) => line.moved);
    const { lines, unplaced } = await this.lines(facts, moved);
    const status = lines.length
      ? (
          await (
            await this.client()
          ).orderStockSettlement(facts.orderId, "settle", {
            invoice_id: facts.id,
            lines,
          })
        ).status
      : "nothing_to_settle";
    if (unplaced.length) {
      this.logger.warn(
        `A(z) ${facts.id} számla ezen tételei nincsenek meg a webshop rendelésén, a foglalásuk megmaradt: ${unplaced.join(", ")}`,
      );
      await this.repository.mark(facts.id, actorUserId, "unplaced", {
        orderId: facts.orderId,
        skus: unplaced,
      });
    }
    await this.repository.mark(facts.id, actorUserId, "settled", {
      orderId: facts.orderId,
      status,
      lines,
    });
    await this.repository.touch(facts.productIds);
  }

  private async lines(
    facts: WebshopInvoiceFacts,
    goods: readonly WebshopInvoiceGoods[],
  ) {
    if (!goods.length) return { lines: [], unplaced: [] };
    const order = await (await this.client()).order(facts.orderId);
    const items = order?.items ?? [];
    const lines = shopSettlementLines(items, goods);
    return { lines, unplaced: unplacedSkus(items, goods, lines) };
  }

  private locked<T>(
    productIds: readonly string[],
    job: () => Promise<T>,
  ): Promise<T> {
    const asked = Date.now();
    return this.repository.lock(productIds, async () => {
      if (Date.now() - asked > WEBSHOP_STOCK_START_BY_MS)
        throw new Error(
          "A termékzárra túl sokáig kellett várni, a készlet-lépés most nem indul el.",
        );
      return job();
    });
  }

  private async client(): Promise<MedusaAdminClient> {
    return this.clientFactory((await this.credentials.resolve()).apiKey);
  }
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
