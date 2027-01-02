import { QuotesModule } from "./quotes/quotes.module.js";
import { GameModule } from "./game/game.module.js";
import { PartnerDuplicateReportModule } from "./partner-duplicates/partner-duplicate-report.module.js";
import { PartnerMigrationModule } from "./partner-migration/partner-migration.module.js";
import { DocumentMirrorCheckModule } from "./documents/document-mirror-check.module.js";
import { PartnerMergeModule } from "./partner-merge/partner-merge.module.js";
import { PartnerOrdersModule } from "./partner-orders/partner-orders.module.js";
import { CashRegisterModule } from "./cash-registers/cash-register.module.js";
import {
  Module,
  type MiddlewareConsumer,
  type NestModule,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";

import { AssistantModule } from "./assistant/assistant.module.js";
import { AppController } from "./app.controller.js";
import { AssistantReadonlyGuard } from "./auth/guards/assistant-readonly.guard.js";
import { OndemandSessionGuard } from "./auth/guards/ondemand-session.guard.js";
import { AssistantAuditMiddleware } from "./auth/assistant-audit.middleware.js";
import { AppService } from "./app.service.js";
import { AquariumsModule } from "./aquariums/aquariums.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { CatalogActionsModule } from "./catalog-actions/catalog-actions.module.js";
import { BrandsModule } from "./brands/brands.module.js";
import { HomepageContentModule } from "./homepage-content/homepage-content.module.js";
import { WebshopCouponsModule } from "./webshop-coupons/webshop-coupons.module.js";
import { WebshopAccountDeletionModule } from "./webshop-account-deletion/webshop-account-deletion.module.js";
import { WebshopCustomerDiscountsModule } from "./webshop-customer-discounts/webshop-customer-discounts.module.js";
import { WebshopMailEventsModule } from "./webshop-mail-events/webshop-mail-events.module.js";
import { WebshopShippingSettingsModule } from "./webshop-shipping-settings/webshop-shipping-settings.module.js";
import { WebshopPriceRulesModule } from "./webshop-price-rules/webshop-price-rules.module.js";
import { AiGlossaryModule } from "./ai-glossary/ai-glossary.module.js";
import { WebshopCustomerTextsModule } from "./webshop-customer-texts/webshop-customer-texts.module.js";
import { WebshopGiftCardsModule } from "./webshop-gift-cards/webshop-gift-cards.module.js";
import { SeoLandingModule } from "./seo-landing/seo-landing.module.js";
import { AuthGuard } from "./auth/guards/auth.guard.js";
import { PermissionGuard } from "./auth/guards/permission.guard.js";
import { CustomersModule } from "./customers/customers.module.js";
import { LoyaltyCardModule } from "./loyalty-card/loyalty-card.module.js";
import { UnasCustomerSyncModule } from "./customers/unas-customer-sync/unas-customer-sync.module.js";
import { WebshopOrdersModule } from "./orders/webshop-orders/webshop-orders.module.js";
import { WebshopPhoneCartsModule } from "./orders/webshop-phone-carts/webshop-phone-carts.module.js";
import { HealthModule } from "./health/health.module.js";
import { UnasImportModule } from "./imports/unas/unas-import.module.js";
import { AiChatModule } from "./integrations/ai-chat/ai-chat.module.js";
import { AiUserContextModule } from "./integrations/ai/ai-user-context.module.js";
import { AiProductSearchModule } from "./integrations/ai-product-search/ai-product-search.module.js";
import { FavoritesModule } from "./favorites/favorites.module.js";
import { TeleprompterScriptsModule } from "./teleprompter-scripts/teleprompter-scripts.module.js";
import { NavigationCountersModule } from "./navigation/navigation-counters.module.js";
import { AiChatSettingsModule } from "./integrations/ai-chat-settings/ai-chat-settings.module.js";
import { CustomerCandidatesModule } from "./customer-candidates/customer-candidates.module.js";
import { AiContactRequestsModule } from "./integrations/ai-contact-requests/ai-contact-requests.module.js";
import { WebshopMailModule } from "./integrations/webshop-mail/webshop-mail.module.js";
import { WebshopLegalModule } from "./webshop-legal/webshop-legal.module.js";
import { WebshopTaxModule } from "./integrations/webshop-tax/webshop-tax.module.js";
import { WebshopWalletModule } from "./integrations/webshop-wallet/webshop-wallet.module.js";
import { WebshopUnasLoginModule } from "./integrations/webshop-unas-login/webshop-unas-login.module.js";
import { WebshopInvoiceModule } from "./integrations/webshop-invoice/webshop-invoice.module.js";
import { MedusaModule } from "./integrations/medusa/medusa.module.js";
import { AquaWizModule } from "./integrations/aquawiz/aquawiz.module.js";
import { NavOnlineInvoiceModule } from "./integrations/nav/nav-online-invoice.module.js";
import { PostalCodeModule } from "./integrations/postal-code/postal-code.module.js";
import { SzamlazzModule } from "./integrations/szamlazz/szamlazz.module.js";
import { ViesVatModule } from "./integrations/vies/vies-vat.module.js";
import { MediatarModule } from "./mediatar/mediatar.module.js";
import { FoxpostSettlementModule } from "./integrations/foxpost/foxpost-settlement.module.js";
import { GlsSettlementModule } from "./integrations/gls/gls-settlement.module.js";
import { PaidMarksModule } from "./billing/paid-marks/paid-marks.module.js";
import { EbizModule } from "./integrations/ebiz/ebiz.module.js";
import { SimplePaySettlementModule } from "./integrations/simplepay/simplepay-settlement.module.js";
import { StripeSettlementModule } from "./integrations/stripe-settlement/stripe-settlement.module.js";
import { InventoryModule } from "./inventory/inventory.module.js";
import { AssetCategoriesModule } from "./asset-categories/asset-categories.module.js";
import { AssetFunctionsModule } from "./asset-functions/asset-functions.module.js";
import { RentalEquipmentModule } from "./rental-equipment/rental-equipment.module.js";
import { RentalsModule } from "./rentals/rentals.module.js";
import { AttendanceModule } from "./attendance/attendance.module.js";
import { AccountChangesModule } from "./account-changes/account-changes.module.js";
import { SourcingRequestsModule } from "./sourcing-requests/sourcing-requests.module.js";
import { UnitsModule } from "./units/units.module.js";
import { UnasOrderSyncModule } from "./orders/unas-order-sync/unas-order-sync.module.js";
import { CarrierShipmentModule } from "./orders/carrier-shipment/carrier-shipment.module.js";
import { LoyaltyWalletModule } from "./loyalty-wallet/loyalty-wallet.module.js";
import { PosModule } from "./pos/pos.module.js";
import { ProductModule } from "./products/product.module.js";
import { PurchasingModule } from "./purchasing/purchasing.module.js";
import { ContentModule } from "./content/content.module.js";
import { ServiceAssetsModule } from "./service-assets/service-assets.module.js";
import { SuppliersModule } from "./suppliers/suppliers.module.js";
import { TasksModule } from "./tasks/tasks.module.js";
import { UsersModule } from "./users/users.module.js";
import { ServiceJobsModule } from "./service-jobs/service-jobs.module.js";
import { WorksheetsModule } from "./worksheets/worksheets.module.js";
import { MaterialRequestsModule } from "./material-requests/material-requests.module.js";
import { MessagesModule } from "./messages/messages.module.js";
import { ContractsModule } from "./contracts/contracts.module.js";
import { MaintenanceOrdersModule } from "./maintenance-orders/maintenance-orders.module.js";
import { CompletionCertificatesModule } from "./completion-certificates/completion-certificates.module.js";
import { PartnerOverviewModule } from "./partner-overview/partner-overview.module.js";
import { MaintenancePackageModule } from "./maintenance-package/maintenance-package.module.js";
import { BillingModule } from "./billing/billing.module.js";
import { MissingInvoicesModule } from "./missing-invoices/missing-invoices.module.js";
import { MaintenanceInvoiceModule } from "./maintenance-invoice/maintenance-invoice.module.js";
import { DashboardModule } from "./dashboard/dashboard.module.js";
import { SearchModule } from "./search/search.module.js";
import { KnowledgeBaseModule } from "./knowledge-base/knowledge-base.module.js";

import { ServiceDraftsModule } from "./service-drafts/service-drafts.module.js";
import { LivestockArrivalsModule } from "./livestock-arrivals/livestock-arrivals.module.js";
import { MortalityModule } from "./mortality/mortality.module.js";
import { OperationsLogModule } from "./operations-log/operations-log.module.js";
import { DocumentRetentionSummaryModule } from "./documents/document-retention-summary.module.js";

@Module({
  imports: [
    DocumentRetentionSummaryModule,
    AccountChangesModule,
    QuotesModule,
    GameModule,
    PartnerDuplicateReportModule,
    PartnerMigrationModule,
    PartnerMergeModule,
    DocumentMirrorCheckModule,
    PartnerOrdersModule,
    AssistantModule,
    AssetCategoriesModule,
    AssetFunctionsModule,
    RentalEquipmentModule,
    RentalsModule,
    AttendanceModule,
    SourcingRequestsModule,
    UnitsModule,
    AquariumsModule,
    MortalityModule,
    OperationsLogModule,
    LivestockArrivalsModule,
    AuthModule,
    BrandsModule,
    CatalogActionsModule,
    SeoLandingModule,
    HomepageContentModule,
    WebshopCouponsModule,
    WebshopAccountDeletionModule,
    WebshopCustomerDiscountsModule,
    WebshopShippingSettingsModule,
    WebshopMailEventsModule,
    WebshopPriceRulesModule,
    WebshopCustomerTextsModule,
    AiGlossaryModule,
    WebshopGiftCardsModule,
    ProductModule,
    UnasImportModule,
    InventoryModule,
    PosModule,
    LoyaltyWalletModule,
    UnasOrderSyncModule,
    CarrierShipmentModule,
    CustomersModule,
    LoyaltyCardModule,
    UnasCustomerSyncModule,
    WebshopOrdersModule,
    WebshopPhoneCartsModule,
    AiUserContextModule,
    AiProductSearchModule,
    NavigationCountersModule,
    FavoritesModule,
    TeleprompterScriptsModule,
    AiChatSettingsModule,
    AiContactRequestsModule,
    CustomerCandidatesModule,
    WebshopMailModule,
    WebshopLegalModule,
    WebshopTaxModule,
    WebshopWalletModule,
    WebshopUnasLoginModule,
    WebshopInvoiceModule,
    AiChatModule,
    MedusaModule,
    AquaWizModule,
    NavOnlineInvoiceModule,
    SzamlazzModule,
    PostalCodeModule,
    ViesVatModule,
    MediatarModule,
    FoxpostSettlementModule,
    GlsSettlementModule,
    PaidMarksModule,
    EbizModule,
    SimplePaySettlementModule,
    StripeSettlementModule,
    SuppliersModule,
    PurchasingModule,
    ContentModule,
    ServiceAssetsModule,
    ServiceJobsModule,
    ServiceDraftsModule,
    ContractsModule,
    MaintenanceOrdersModule,
    CompletionCertificatesModule,
    PartnerOverviewModule,
    MaintenancePackageModule,
    BillingModule,
    CashRegisterModule,
    MissingInvoicesModule,
    MaintenanceInvoiceModule,
    DashboardModule,
    SearchModule,
    KnowledgeBaseModule,
    WorksheetsModule,
    MaterialRequestsModule,
    MessagesModule,
    TasksModule,
    UsersModule,
    HealthModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: AssistantReadonlyGuard },
    { provide: APP_GUARD, useClass: OndemandSessionGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(AssistantAuditMiddleware).forRoutes("{*path}");
  }
}
