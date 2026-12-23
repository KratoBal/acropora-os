import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";

import { WebshopInvoiceStockRepository } from "./webshop-invoice-stock.repository.js";
import { WebshopInvoiceStockService } from "./webshop-invoice-stock.service.js";
import {
  webshopStockSettleEnabled,
  webshopStockSettleSince,
} from "./webshop-stock-settle.js";

export const WEBSHOP_STOCK_SWEEP_INTERVAL_MS = 5 * 60_000;
/** The sweep keeps trying this long; the attention list shows what is left after it, without a limit. */
export const WEBSHOP_STOCK_SWEEP_DAYS = 30;
/** A younger invoice may still be on its own issue path. */
const YOUNGEST_MS = 2 * 60_000;

/**
 * THE SWEEP (card 24a40d20): what an issue or a storno could not finish (the booking or the shop call failed or timed
 * out) is done again with the same invoice id, so it cannot happen twice. A storno'd invoice is never booked or settled,
 * only restored.
 */
@Injectable()
export class WebshopInvoiceStockScheduler
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(WebshopInvoiceStockScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly repository: WebshopInvoiceStockRepository,
    private readonly stock: WebshopInvoiceStockService,
  ) {}

  onModuleInit(): void {
    if (!webshopStockSettleEnabled()) return;
    if (!webshopStockSettleSince()) {
      this.logger.warn(
        "WEBSHOP_STOCK_SETTLE is on without a readable WEBSHOP_STOCK_SETTLE_SINCE: the stock sweep does not run",
      );
      return;
    }
    this.schedule();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  async runOnce(
    now: Date = new Date(),
    since: Date | null = webshopStockSettleSince(),
  ): Promise<void> {
    if (!since) return;
    const due = await this.repository.pending({
      since,
      after: new Date(now.getTime() - WEBSHOP_STOCK_SWEEP_DAYS * 86_400_000),
      limit: 50,
    });
    for (const invoice of due) {
      if (now.getTime() - invoice.createdAt.getTime() < YOUNGEST_MS) continue;
      try {
        const facts = await this.repository.facts(invoice.id);
        if (!facts?.userId) continue;
        if (facts.storno)
          await this.stock.postStornoReturn(
            facts.id,
            facts.storno.id,
            facts.storno.invoiceNumber,
            facts.userId,
          );
        else await this.stock.postIssuedInvoice(facts.id, facts.userId);
      } catch (error) {
        this.logger.warn(
          `A(z) ${invoice.invoiceNumber ?? invoice.id} számla készletének pótlása nem sikerült: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.runOnce()
        .catch((error: unknown) =>
          this.logger.error(
            `webshop stock sweep failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
        )
        .finally(() => this.schedule());
    }, WEBSHOP_STOCK_SWEEP_INTERVAL_MS);
    this.timer.unref?.();
  }
}
