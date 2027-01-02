import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { PosWebshopOrders } from "@acropora/types";

import type {
  MedusaAdminClient,
  MedusaVariantLookupResult,
} from "../integrations/medusa/medusa-admin.client.js";
import { MedusaProductLinkRepository } from "../integrations/medusa/medusa-product-link.repository.js";
import { WebshopOrdersService } from "../orders/webshop-orders/webshop-orders.service.js";

/** The till waits this long for the shop; after it the answer is "unknown", and the page says so. */
export const POS_WEBSHOP_ORDERS_TIMEOUT_MS = 2_000;

export const POS_WEBSHOP_ORDERS_PORTS = Symbol("POS_WEBSHOP_ORDERS_PORTS");

export interface PosWebshopOrdersPorts {
  variant(
    variantId: string,
  ): Promise<{ sku: string; productId: string } | null>;
  /** The shop's product of an OS product, `null` when it is not in the shop. */
  shopProductId(productId: string): Promise<string | null>;
  client(): Promise<Pick<MedusaAdminClient, "listProductVariants">>;
  timeoutMs?: number;
}

/**
 * How many pieces of one SKU the shop keeps for its orders; `null` when the answer does not tell: no live variant
 * with this SKU (renamed on one side, or deleted while its order lives), or a part of the stock chain missing. A missing
 * list is not an empty one. A deleted variant may carry the same SKU, and its reservations are not this product's.
 */
export function orderedInShop(
  found: MedusaVariantLookupResult,
  sku: string,
): number | null {
  const live = found.rows.filter((row) => row.sku === sku && !row.deleted_at);
  if (!live.length) return null;
  let ordered = 0;
  for (const row of live) {
    if (!row.inventory_items) return null;
    for (const item of row.inventory_items) {
      if (!item.inventory?.location_levels) return null;
      for (const level of item.inventory.location_levels) {
        if (typeof level.reserved_quantity !== "number") return null;
        ordered += level.reserved_quantity;
      }
    }
  }
  return ordered;
}

/**
 * WHAT THE WEBSHOP HAS ALREADY SOLD OF A PRODUCT IN THE TILL'S CART (measured 2027-01-02 on the test systems): a web
 * order reserves its piece in the shop only, the OS stock stays as it was until the invoice, so the till sold the same
 * single piece again without a word. This only tells; it never refuses a sale, and no trouble of the shop's reaches
 * the till as an error.
 */
@Injectable()
export class PosWebshopOrdersService {
  private readonly log = new Logger(PosWebshopOrdersService.name);
  private readonly ports: PosWebshopOrdersPorts;

  constructor(
    orders: WebshopOrdersService,
    @Optional()
    @Inject(POS_WEBSHOP_ORDERS_PORTS)
    ports?: PosWebshopOrdersPorts,
  ) {
    const links = new MedusaProductLinkRepository();
    this.ports = ports ?? {
      variant: (id) =>
        prisma.productVariant.findUnique({
          where: { id },
          select: { sku: true, productId: true },
        }),
      shopProductId: async (id) =>
        (await links.findByProductId(id))?.medusaProductId ?? null,
      client: () => orders.adminClient(),
    };
  }

  async ordered(variantId: string): Promise<PosWebshopOrders> {
    const attempt = this.ask(variantId).catch((error: unknown) => {
      this.log.warn(
        `The shop could not be asked about ${variantId}: ${error instanceof Error ? error.name : "error"}`,
      );
      return null;
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(
        () => resolve(null),
        this.ports.timeoutMs ?? POS_WEBSHOP_ORDERS_TIMEOUT_MS,
      );
    });
    try {
      const ordered = await Promise.race([attempt, late]);
      return ordered === null
        ? { state: "UNKNOWN", ordered: null }
        : { state: "READ", ordered };
    } finally {
      clearTimeout(timer);
    }
  }

  private async ask(variantId: string): Promise<number | null> {
    const variant = await this.ports.variant(variantId);
    if (!variant) return null;
    const shopProductId = await this.ports.shopProductId(variant.productId);
    if (!shopProductId) return 0;
    const client = await this.ports.client();
    return orderedInShop(
      await client.listProductVariants(shopProductId),
      variant.sku,
    );
  }
}
