import { Controller, Get, Param } from "@nestjs/common";
import { PERMISSIONS, type BillingPosSale } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { BillingDocumentsService } from "./billing-documents.service.js";

/**
 * A TILL SALE AS THE START OF AN INVOICE (card 159ffef1): the sale's lines at the paid price, and whether it can still be invoiced.
 * The sale's page and the new invoice form both read it, so the button and the form cannot disagree. Read only.
 */
@Controller("billing/documents")
export class BillingPosSaleController {
  constructor(private readonly documents: BillingDocumentsService) {}

  @Get("pos-sale/:saleId")
  @RequirePermissions(PERMISSIONS.BILLING_VIEW)
  posSale(@Param("saleId") saleId: string): Promise<BillingPosSale> {
    return this.documents.posSale(saleId);
  }
}
