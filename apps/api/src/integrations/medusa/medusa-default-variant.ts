/**
 * THE VARIANT OF A PRODUCT THAT HAS NONE TO CHOOSE FROM. Medusa refuses a product without an option, and every product
 * needs a variant, so the projector gives such a product one, under this one option. Its name is set from the product's name when the product is created; it is
 * not a choice, so it is never worth showing (the shop's storefront and mails read the same marker).
 */
export const DEFAULT_OPTION_TITLE = "Kivitel";
export const DEFAULT_OPTION_VALUE = "Alap";

export type ShopOption = {
  title?: string | null;
  values?: ({ value?: string | null } | null)[] | null;
};

/** One option, "Kivitel", with the one value "Alap": a second value or another option is a real choice. */
export function isOnlyDefaultOption(
  options: (ShopOption | null)[] | null | undefined,
): boolean {
  if (options?.length !== 1) return false;
  const values = options[0]?.values;
  return (
    options[0]?.title === DEFAULT_OPTION_TITLE &&
    values?.length === 1 &&
    values[0]?.value === DEFAULT_OPTION_VALUE
  );
}
