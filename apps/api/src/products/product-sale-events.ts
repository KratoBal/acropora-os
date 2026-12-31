/**
 * THE OWN SALE'S EVENTS, NAMED IN ONE PLACE (K11): the repository writes them when a sale is set or removed
 * (`ProductRepository.setVariantSale`), and the Medusa projection reads them to bring such a product forward
 * (`medusa-projection.scheduler.ts`). Writer and reader share these names, so the two cannot drift apart.
 */
export const PRODUCT_EVENT_AGGREGATE_TYPE = "Product" as const;

export const OWN_SALE_SET_EVENT = "product.variant.sale.set" as const;
export const OWN_SALE_CLEARED_EVENT = "product.variant.sale.cleared" as const;

export const OWN_SALE_EVENT_TYPES = [
  OWN_SALE_SET_EVENT,
  OWN_SALE_CLEARED_EVENT,
] as const;
