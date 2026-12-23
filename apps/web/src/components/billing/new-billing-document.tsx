"use client";

import { useSearchParams } from "next/navigation";

import { BillingDocumentEditor } from "./billing-document-editor";
import { CONTRACT_INVOICE_HANDOFF_PARAM } from "./contract-invoice-handoff";
import { POS_INVOICE_HANDOFF_PARAM } from "./pos-invoice-handoff";
import { POS_SALE_INVOICE_PARAM } from "./pos-sale-invoice";

/**
 * Az Új számla oldal: a pénztárból a kosár, a beszerzési szerződésből a
 * szerződés csomagjának kulcsát, egy rögzített eladásból az eladás
 * azonosítóját is átadja.
 */
export function NewBillingDocument() {
  const params = useSearchParams();
  return (
    <BillingDocumentEditor
      posSaleId={params.get(POS_SALE_INVOICE_PARAM) ?? undefined}
      posHandoffKey={params.get(POS_INVOICE_HANDOFF_PARAM) ?? undefined}
      contractHandoffKey={
        params.get(CONTRACT_INVOICE_HANDOFF_PARAM) ?? undefined
      }
    />
  );
}
