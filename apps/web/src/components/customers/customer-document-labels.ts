import type { PartnerDocumentRole } from "@acropora/types";

/** The partner's document roles (t-20261204-dokumodell-tar, step 2): a `Record`, so a new role without a label does not compile. */
export const PARTNER_DOCUMENT_ROLE_LABEL: Record<PartnerDocumentRole, string> =
  {
    CONTRACT: "Szerződés",
    OTHER: "Egyéb",
  };
