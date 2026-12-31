/**
 * THE BRAND'S EVENTS THAT CONCERN ITS PRODUCTS, NAMED IN ONE PLACE (card 5f75af52): the repository writes them, the Medusa projection
 * reads them to send the brand's products again. Writer and reader share the names, so the two cannot drift apart.
 *
 * A brand's texts and pictures live on the brand's own record in the shop, which the save itself carries out
 * (`medusa-brand-pages.ts`); a product holds only its link and its collection. So a product goes again when the brand's name or address
 * changed, when it was archived or restored, or when its collection in the shop has just been paired.
 */
export const BRAND_EVENT_AGGREGATE_TYPE = "Brand" as const;

export const BRAND_UPDATED_EVENT = "brand.updated" as const;
export const BRAND_ARCHIVED_EVENT = "brand.archived" as const;
export const BRAND_RESTORED_EVENT = "brand.restored" as const;
/** The projection's own: the shop's collection of the brand was paired or paired again (`medusa-brand-collections-round.ts`). */
export const BRAND_COLLECTION_PAIRED_EVENT = "brand.collection-paired" as const;

export const BRAND_PRODUCT_EVENT_TYPES = [
  BRAND_UPDATED_EVENT,
  BRAND_ARCHIVED_EVENT,
  BRAND_RESTORED_EVENT,
  BRAND_COLLECTION_PAIRED_EVENT,
] as const;

/**
 * Do the brand's products have to go again after this event? An update counts only when the name or the address moved. The address has no
 * field of its own (it is made of the name at every save), but it can still move while the name stays: an address made by an older rule.
 * An event written before the payload carried the address is judged by the name.
 */
export function brandEventConcernsProducts(event: {
  eventType: string;
  payload: unknown;
}): boolean {
  if (event.eventType !== BRAND_UPDATED_EVENT) return true;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  return (
    payload.previousName !== payload.name ||
    payload.previousSlug !== payload.slug
  );
}
