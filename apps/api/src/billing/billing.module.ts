import { Module } from "@nestjs/common";

import { MedusaModule } from "../integrations/medusa/medusa.module.js";
import { SzamlazzModule } from "../integrations/szamlazz/szamlazz.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { documentStoreProvider } from "../service-assets/document-store/document-store.provider.js";
import { BillingDocumentEmailController } from "./billing-document-email.controller.js";
import { BillingDocumentEmailRepository } from "./billing-document-email.repository.js";
import { BillingDocumentEmailDraftService } from "./billing-document-email-draft.service.js";
import { BillingDocumentLanguageService } from "./billing-document-language.service.js";
import { WebshopOrderCancellationService } from "./webshop-order-cancellation.service.js";
import { WebshopGiftCardSaleService } from "./webshop-gift-card-sale.service.js";
import { BillingDocumentEmailService } from "./billing-document-email.service.js";
import { BillingDocumentAdvanceController } from "./billing-document-advance.controller.js";
import { BillingDocumentFinalController } from "./billing-document-final.controller.js";
import { BillingPosSaleController } from "./billing-pos-sale.controller.js";
import { BillingDocumentCopyController } from "./billing-document-copy.controller.js";
import { BillingDocumentIssueController } from "./billing-document-issue.controller.js";
import { BillingIssueModeController } from "./billing-issue-mode.controller.js";
import { BillingDocumentIssuingResolutionController } from "./billing-document-issuing-resolution.controller.js";
import { BillingDocumentStornoController } from "./billing-document-storno.controller.js";
import { BillingDocumentStornoPdfService } from "./billing-document-storno-pdf.service.js";
import { BillingDocumentStornoService } from "./billing-document-storno.service.js";
import { BillingDocumentIssueRepository } from "./billing-document-issue.repository.js";
import { BillingDocumentIssueService } from "./billing-document-issue.service.js";
import { BillingDocumentPreviewService } from "./billing-document-preview.service.js";
import { BillingIssuingResolutionRepository } from "./billing-issuing-resolution.repository.js";
import { BillingIssuingResolutionService } from "./billing-issuing-resolution.service.js";
import { BillingDocumentListRepository } from "./billing-document-list.repository.js";
import { InvoiceSearchService } from "./invoice-search.service.js";
import { BillingDocumentPdfService } from "./billing-document-pdf.service.js";
import { BillingDocumentReadController } from "./billing-document-read.controller.js";
import { BillingDocumentStockRepository } from "./billing-document-stock.repository.js";
import { WebshopInvoiceStockRepository } from "./webshop-invoice-stock.repository.js";
import { WebshopInvoiceStockScheduler } from "./webshop-invoice-stock.scheduler.js";
import { WebshopInvoiceStockService } from "./webshop-invoice-stock.service.js";
import { BillingEmailDraftController } from "./billing-email-draft.controller.js";
import { BillingDocumentsController } from "./billing-documents.controller.js";
import { BillingDocumentsRepository } from "./billing-documents.repository.js";
import { BillingDocumentsService } from "./billing-documents.service.js";
import { ExternalBillingDocumentsController } from "./external-billing-documents.controller.js";
import { OutgoingPackageController } from "./outgoing-package.controller.js";
import { OutgoingPackageService } from "./outgoing-package.service.js";
import { ExternalInvoiceMailPdfScheduler } from "./external-invoice-mail-pdf.scheduler.js";
import { ExternalInvoicePdfScheduler } from "./external-invoice-pdf.scheduler.js";
import {
  BuyerTaxCheckRepository,
  BuyerTaxCheckScheduler,
} from "./buyer-tax-check.scheduler.js";
import { BankTransferPairingController } from "./bank-transfer-pairing.controller.js";
import {
  BankTransferPairingRepository,
  BankTransferPairingService,
} from "./bank-transfer-pairing.service.js";
import { ManualOutgoingPaymentController } from "./manual-outgoing-payment.controller.js";
import {
  ManualOutgoingPaymentService,
  ManualPaymentAuditRepository,
  PendingPaymentMarkRepository,
} from "./manual-outgoing-payment.service.js";
import { ProformaAutoAdvanceRepository } from "./auto-advance/proforma-auto-advance.repository.js";
import { ProformaAutoAdvanceScheduler } from "./auto-advance/proforma-auto-advance.scheduler.js";
import { ProformaAutoAdvanceService } from "./auto-advance/proforma-auto-advance.service.js";

/**
 * A SZÁMLÁZÁS MODUL: a vázlat (murena), a kiállítás, a lista, a PDF és a kiküldés (nautilus). A
 * `documentStoreProvider` és a `SzamlazzModule` a kiállításhoz kell, ugyanazért,
 * amiért a karbantartási számla moduljában is ott áll: a PDF tárolása és a
 * Számlázz.hu-kulcs feloldása.
 */
@Module({
  imports: [SzamlazzModule, NotificationsModule, MedusaModule],
  controllers: [
    ExternalBillingDocumentsController,
    OutgoingPackageController,
    BillingDocumentsController,
    BillingDocumentIssueController,
    BillingIssueModeController,
    BillingDocumentIssuingResolutionController,
    BillingDocumentStornoController,
    BillingDocumentAdvanceController,
    BillingDocumentCopyController,
    BillingPosSaleController,
    BillingDocumentFinalController,
    BillingDocumentReadController,
    BillingDocumentEmailController,
    BillingEmailDraftController,
    ManualOutgoingPaymentController,
    BankTransferPairingController,
  ],
  providers: [
    BillingDocumentsRepository,
    BillingDocumentsService,
    BillingDocumentIssueRepository,
    BillingDocumentIssueService,
    BillingDocumentPreviewService,
    BillingIssuingResolutionRepository,
    BillingIssuingResolutionService,
    BillingDocumentStornoService,
    BillingDocumentStornoPdfService,
    BillingDocumentStockRepository,
    // a webshop számla készlete és a bolti foglalás elszámolása (kártya 24a40d20)
    WebshopInvoiceStockRepository,
    WebshopInvoiceStockService,
    WebshopInvoiceStockScheduler,
    BillingDocumentListRepository,
    InvoiceSearchService,
    BillingDocumentPdfService,
    BillingDocumentEmailRepository,
    BillingDocumentEmailService,
    BillingDocumentEmailDraftService,
    BillingDocumentLanguageService,
    WebshopOrderCancellationService,
    WebshopGiftCardSaleService,
    OutgoingPackageService,
    ExternalInvoicePdfScheduler,
    ExternalInvoiceMailPdfScheduler,
    BuyerTaxCheckRepository,
    BuyerTaxCheckScheduler,
    ManualOutgoingPaymentService,
    ManualPaymentAuditRepository,
    PendingPaymentMarkRepository,
    BankTransferPairingService,
    BankTransferPairingRepository,
    // a kifizetett díjbekérő automatikus előlegszámlája (kártya ac1ac9b8)
    ProformaAutoAdvanceRepository,
    ProformaAutoAdvanceService,
    ProformaAutoAdvanceScheduler,
    documentStoreProvider,
  ],
  // a webshop rendelés számlája ugyanazon a vázlaton és kiállításon megy
  exports: [
    BillingDocumentsService,
    BillingDocumentIssueService,
    // a webshop díjbekérője ugyanazon az úton megy ki (bb3a6bd5)
    BillingDocumentEmailService,
    BillingDocumentEmailDraftService,
    // a globális keresés számla-csoportja (T2.2)
    InvoiceSearchService,
    // a lemondott rendelés lapja az eladott ajándékkártyáról (b9a62a5c)
    WebshopGiftCardSaleService,
  ],
})
export class BillingModule {}
