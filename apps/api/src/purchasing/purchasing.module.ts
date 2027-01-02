import { Module } from "@nestjs/common";

import { MnbModule } from "../integrations/mnb/mnb.module.js";
import { SuppliersModule } from "../suppliers/suppliers.module.js";
import { ExpectedArrivalController } from "./expected-arrivals/expected-arrival.controller.js";
import { ExpectedArrivalIntakeService } from "./expected-arrivals/expected-arrival-intake.service.js";
import { ExpectedArrivalScheduler } from "./expected-arrivals/expected-arrival.scheduler.js";
import { ExpectedArrivalService } from "./expected-arrivals/expected-arrival.service.js";
import { SupplierInvoiceMailClient } from "./expected-arrivals/supplier-invoice-mail.client.js";
import { NavIncomingInvoiceModule } from "./nav-incoming-invoices/nav-incoming-invoice.module.js";
import { PriceListController } from "./price-lists/price-list.controller.js";
import { PriceListDisplayService } from "./price-lists/price-list-display.service.js";
import { PriceListRepository } from "./price-lists/price-list.repository.js";
import { PriceListService } from "./price-lists/price-list.service.js";
import { PriceListSuggestionRepository } from "./price-lists/price-list-suggestion.repository.js";
import { PriceListSuggestionService } from "./price-lists/price-list-suggestion.service.js";
import { PurchaseInvoicePdfLookup } from "./purchase-invoice-pdf.js";
import { PurchaseInvoiceScanService } from "./purchase-invoice-scan.service.js";
import { PurchaseInvoiceEditService } from "./purchase-invoice-edit.service.js";
import { PurchaseInvoiceCancelService } from "./purchase-invoice-cancel.service.js";
import { PurchaseInvoiceCorrectionService } from "./purchase-invoice-correction.service.js";
import { PurchaseInvoiceCloseService } from "./purchase-invoice-close.service.js";
import { PurchaseInvoiceDraftLinesService } from "./purchase-invoice-draft-lines.service.js";
import { ProjectReservationService } from "./project-reservation.service.js";
import { PurchaseInvoiceRepository } from "./purchase-invoice.repository.js";
import { PurchaseProductSearchRepository } from "./purchase-product-search.repository.js";
import { PurchaseProductSearchService } from "./purchase-product-search.service.js";
import { ProjectRepository } from "./project.repository.js";
import { PurchasingController } from "./purchasing.controller.js";
import { PurchasingService } from "./purchasing.service.js";
import { SupplierInvoiceImportService } from "./supplier-invoice-import/supplier-invoice-import.service.js";
import { SupplierLineSuggestionRepository } from "./line-suggestions/supplier-line-suggestion.repository.js";
import { SupplierLineSuggestionService } from "./line-suggestions/supplier-line-suggestion.service.js";
import { SupplierCodeLearningRepository } from "./supplier-code-learning.repository.js";

// No longer imports UnasImportModule - PurchasingService's synchronous UNAS
// push was removed (stock now goes through the shared postInventoryMovement
// primitive + UnasStockSyncOutbox worker, see purchase-invoice.repository.ts),
// and no other provider in this module ever used
// UnasApiClient/UnasAuthService.
@Module({
  imports: [MnbModule, SuppliersModule, NavIncomingInvoiceModule],
  controllers: [
    PurchasingController,
    ExpectedArrivalController,
    PriceListController,
  ],
  providers: [
    PurchaseInvoiceRepository,
    PurchaseInvoicePdfLookup,
    PurchaseInvoiceScanService,
    PurchaseInvoiceEditService,
    PurchaseInvoiceCancelService,
    PurchaseInvoiceCorrectionService,
    PurchaseInvoiceCloseService,
    PurchaseInvoiceDraftLinesService,
    ProjectReservationService,
    PurchaseProductSearchRepository,
    PurchaseProductSearchService,
    ProjectRepository,
    PurchasingService,
    SupplierInvoiceImportService,
    SupplierLineSuggestionRepository,
    SupplierLineSuggestionService,
    SupplierCodeLearningRepository,
    SupplierInvoiceMailClient,
    ExpectedArrivalIntakeService,
    ExpectedArrivalScheduler,
    ExpectedArrivalService,
    PriceListRepository,
    PriceListService,
    PriceListDisplayService,
    PriceListSuggestionRepository,
    PriceListSuggestionService,
  ],
  // the dashboard's "Várható beérkezések" widget reads the same list
  exports: [ExpectedArrivalService],
})
export class PurchasingModule {}
