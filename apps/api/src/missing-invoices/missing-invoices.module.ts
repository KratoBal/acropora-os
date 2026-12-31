import { Module } from "@nestjs/common";

import { DueInvoicesController } from "../billing/due-invoices.controller.js";
import { DueInvoicesMailScheduler } from "../billing/due-invoices-mail.scheduler.js";
import { DueInvoicesMailService } from "../billing/due-invoices-mail.service.js";
import { DueInvoicesSettingsController } from "../billing/due-invoices-settings.controller.js";
import { ManualSupplierAccountController } from "../billing/supplier-bank-account-manual.controller.js";
import { SupplierAccountFillPlanController } from "../billing/supplier-bank-account-fill-plan.controller.js";
import { DueInvoicesSettingsRepository } from "../billing/due-invoices-settings.repository.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { IncomingBillingDocumentsController } from "../billing/incoming-billing-documents.controller.js";
import { IncomingForeignReadScheduler } from "../billing/foreign-invoice/incoming-foreign-read.scheduler.js";
import { IncomingReviewService } from "../billing/foreign-invoice/incoming-review.service.js";
import { BankStatementImportRepository } from "./bank-statement-import.repository.js";
import { BankStatementImportService } from "./bank-statement-import.service.js";
import { SupplierInvoiceImportService } from "../purchasing/supplier-invoice-import/supplier-invoice-import.service.js";
import { MissingInvoicesController } from "./missing-invoices.controller.js";
import { SzamlazzBanktranzController } from "./szamlazz-banktranz.controller.js";
import { SzamlazzBanktranzService } from "./szamlazz-banktranz.service.js";
import { SzamlazzFeedsController } from "./szamlazz-feeds.controller.js";
import { SzamlazzFeedsRepository } from "./szamlazz-feeds.repository.js";
import { SzamlazzFeedsService } from "./szamlazz-feeds.service.js";
import { MissingInvoicesRepository } from "./missing-invoices.repository.js";
import { MissingInvoicesService } from "./missing-invoices.service.js";
import { InvoiceCollectionRepository } from "./collection/invoice-collection.repository.js";
import {
  InvoiceCollectionItemsController,
  InvoiceCollectionRunsController,
} from "./collection/invoice-collection-items.controller.js";
import { InvoiceCollectionItemsRepository } from "./collection/invoice-collection-items.repository.js";
import { InvoiceCollectionItemsService } from "./collection/invoice-collection-items.service.js";
import { SupplierRulesController } from "./collection/supplier-rules.controller.js";
import { SupplierRulesRepository } from "./collection/supplier-rules.repository.js";
import { SupplierRulesService } from "./collection/supplier-rules.service.js";
import { InvoiceCollectionSuggestionsController } from "./collection/invoice-collection-suggestions.controller.js";
import { InvoiceCollectionSuggestionsRepository } from "./collection/invoice-collection-suggestions.repository.js";
import { InvoiceCollectionSuggestionsService } from "./collection/invoice-collection-suggestions.service.js";
import { InvoiceCollectionScheduler } from "./collection/invoice-collection.scheduler.js";
import { InvoiceCollectionService } from "./collection/invoice-collection.service.js";
import { LetterClassJevService } from "./collection/letter-class-jev.service.js";
import { MissingInvoiceJevRepository } from "./missing-invoice-jev.repository.js";
import { MissingInvoiceJevService } from "./missing-invoice-jev.service.js";

/** HIÁNYZÓ SZÁMLÁK (Pénzügy): a banki terhelés és a számla egyeztetése. */
@Module({
  // a levélküldő (`MAIL_SENDER`) a Lejáró számlák heti levelének (`DueInvoicesMailService`)
  imports: [NotificationsModule],
  controllers: [
    DueInvoicesController,
    DueInvoicesSettingsController,
    ManualSupplierAccountController,
    SupplierAccountFillPlanController,
    IncomingBillingDocumentsController,
    InvoiceCollectionSuggestionsController,
    SupplierRulesController,
    InvoiceCollectionItemsController,
    InvoiceCollectionRunsController,
    MissingInvoicesController,
    SzamlazzBanktranzController,
    SzamlazzFeedsController,
  ],
  providers: [
    DueInvoicesMailService,
    DueInvoicesMailScheduler,
    DueInvoicesSettingsRepository,
    BankStatementImportRepository,
    BankStatementImportService,
    IncomingForeignReadScheduler,
    IncomingReviewService,
    InvoiceCollectionRepository,
    InvoiceCollectionScheduler,
    InvoiceCollectionService,
    InvoiceCollectionSuggestionsRepository,
    InvoiceCollectionItemsRepository,
    InvoiceCollectionItemsService,
    InvoiceCollectionSuggestionsService,
    SupplierRulesRepository,
    SupplierRulesService,
    LetterClassJevService,
    MissingInvoiceJevRepository,
    MissingInvoiceJevService,
    MissingInvoicesRepository,
    MissingInvoicesService,
    SupplierInvoiceImportService,
    SzamlazzBanktranzService,
    SzamlazzFeedsRepository,
    SzamlazzFeedsService,
  ],
  // the dashboard's "Hiányzó számlák" widget calls `months()`, read only
  exports: [MissingInvoicesService],
})
export class MissingInvoicesModule {}
