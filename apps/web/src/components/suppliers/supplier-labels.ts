import type { SupplierDocumentRole } from "@acropora/types";

/** The supplier's document roles (t-20261204-dokumodell-tar, step 2): a `Record`, so a new role without a label does not compile. */
export const SUPPLIER_DOCUMENT_ROLE_LABEL: Record<
  SupplierDocumentRole,
  string
> = {
  CONTRACT: "Szerződés",
  PRICE_LIST: "Árlista",
  OTHER: "Egyéb",
};
