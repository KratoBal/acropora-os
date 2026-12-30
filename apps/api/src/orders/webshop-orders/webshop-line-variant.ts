import {
  isOnlyDefaultOption,
  type ShopOption,
} from "../../integrations/medusa/medusa-default-variant.js";

/**
 * The variant's name, when it says something the product's does not. Medusa's
 * "Default" and a copy of the product's name are not a variant; imported names
 * differ in spacing and case only (measured on the test shop, 2026-12-28: a
 * double space put the name twice on the line), so those do not count either.
 * The same rule as the storefront's `valtozatNev` and the shop's order mail.
 */
export function variantNameOf(item: {
  variant_title?: string | null;
  product_title?: string | null;
  variant?: { product?: { options?: ShopOption[] | null } | null } | null;
}): string | null {
  const plain = (text: string) =>
    text.trim().replace(/\s+/g, " ").toLowerCase();
  const variant = item.variant_title;
  if (!variant || /^default/i.test(variant)) return null;
  // a product with nothing to choose: its variant's name is the product's old one, whatever it says
  if (isOnlyDefaultOption(item.variant?.product?.options)) return null;
  if (item.product_title && plain(variant) === plain(item.product_title))
    return null;
  return variant;
}
