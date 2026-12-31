import { Module } from "@nestjs/common";

import { BillingModule } from "../../billing/billing.module.js";
import { CustomersModule } from "../../customers/customers.module.js";
import { CarriersModule } from "../../integrations/carriers/carriers.module.js";
import { MedusaModule } from "../../integrations/medusa/medusa.module.js";
import { NavOnlineInvoiceModule } from "../../integrations/nav/nav-online-invoice.module.js";
import { NotificationsModule } from "../../notifications/notifications.module.js";
import { WebshopOrderTransferService } from "./webshop-order-transfer.service.js";
import { WebshopOrderInvoiceService } from "./webshop-order-invoice.service.js";
import { WebshopOrderTaxCheckService } from "./webshop-order-tax-check.service.js";
import { WebshopOrderLinesService } from "./webshop-order-lines.service.js";
import { WebshopOrderPaymentService } from "./webshop-order-payment.service.js";
import { WebshopOrderEditsService } from "./webshop-order-edits.service.js";
import { WebshopOrderLoyaltyService } from "./webshop-order-loyalty.service.js";
import { WebshopOrderParcelService } from "./webshop-order-parcel.service.js";
import { MplDayClosesController } from "./mpl-day-closes.controller.js";
import { MplDayClosesRepository } from "./mpl-day-closes.repository.js";
import { MplDayClosesService } from "./mpl-day-closes.service.js";
import { documentStoreProvider } from "../../service-assets/document-store/document-store.provider.js";
import { WebshopOrderSplitService } from "./webshop-order-split.service.js";
import { WebshopOrderShortagesController } from "./webshop-order-shortages.controller.js";
import { PrismaWebshopShortageStore } from "./webshop-order-shortages.repository.js";
import {
  WEBSHOP_SHORTAGE_STORE,
  WebshopOrderShortagesService,
} from "./webshop-order-shortages.service.js";
import { prisma } from "@acropora/database";
import { WebshopOrderShippingMethodService } from "./webshop-order-shipping-method.service.js";
import { WebshopOrdersController } from "./webshop-orders.controller.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";
import { WebshopParcelStatusHealthController } from "./webshop-parcel-status-health.controller.js";
import { ParcelStatusCodesController } from "./parcel-status-codes.controller.js";
import { ParcelStatusCodesService } from "./parcel-status-codes.service.js";
import { ParcelStatusObserveScheduler } from "./parcel-status-observe.scheduler.js";
import { WebshopParcelStatusScheduler } from "./webshop-parcel-status.scheduler.js";
import { WebshopParcelStatusService } from "./webshop-parcel-status.service.js";
import { WebshopProblemReportPullScheduler } from "./webshop-problem-report-pull.scheduler.js";
import { WebshopProblemReportPullService } from "./webshop-problem-report-pull.service.js";
import { WebshopWithdrawalPullScheduler } from "./webshop-withdrawal-pull.scheduler.js";
import { WebshopTransferPairingScheduler } from "./webshop-transfer-pairing.scheduler.js";
import { WebshopTransferPairingService } from "./webshop-transfer-pairing.service.js";
import { WebshopWithdrawalPullService } from "./webshop-withdrawal-pull.service.js";

import { WebshopMoneyHealthController } from "./webshop-money-health.controller.js";
import { WebshopMailOutboxHealthController } from "./webshop-mail-outbox-health.controller.js";
import { WebshopMailOutboxController } from "./webshop-mail-outbox.controller.js";
import {
  WEBSHOP_MAIL_AUDIT,
  WebshopMailOutboxService,
} from "./webshop-mail-outbox.service.js";
// the sold gift cards behind a redemption's deduction (card fc2b3d19, S5): the same per-call client as the gift card page
import { giftCardClientFactory } from "../../webshop-gift-cards/webshop-gift-cards.module.js";
import { GIFT_CARD_CLIENT } from "../../webshop-gift-cards/webshop-gift-cards.service.js";
@Module({
  imports: [
    MedusaModule,
    NavOnlineInvoiceModule,
    BillingModule,
    CustomersModule,
    CarriersModule,
    NotificationsModule,
  ],
  controllers: [
    WebshopOrdersController,
    MplDayClosesController,
    WebshopOrderShortagesController,
    WebshopMailOutboxController,
    WebshopMailOutboxHealthController,
    WebshopMoneyHealthController,
    WebshopParcelStatusHealthController,
    ParcelStatusCodesController,
  ],
  providers: [
    WebshopOrdersService,
    WebshopParcelStatusService,
    WebshopParcelStatusScheduler,
    ParcelStatusCodesService,
    ParcelStatusObserveScheduler,
    WebshopProblemReportPullService,
    WebshopProblemReportPullScheduler,
    WebshopWithdrawalPullService,
    WebshopWithdrawalPullScheduler,
    WebshopOrdersRepository,
    WebshopOrderInvoiceService,
    WebshopOrderTaxCheckService,
    WebshopOrderParcelService,
    MplDayClosesService,
    MplDayClosesRepository,
    documentStoreProvider,
    WebshopOrderLinesService,
    WebshopOrderPaymentService,
    WebshopMailOutboxService,
    { provide: WEBSHOP_MAIL_AUDIT, useValue: prisma },
    { provide: GIFT_CARD_CLIENT, useValue: giftCardClientFactory },
    WebshopOrderEditsService,
    WebshopOrderLoyaltyService,
    WebshopOrderSplitService,
    WebshopOrderShortagesService,
    {
      provide: WEBSHOP_SHORTAGE_STORE,
      useFactory: () => new PrismaWebshopShortageStore(prisma),
    },
    WebshopOrderShippingMethodService,
    WebshopOrderTransferService,
    WebshopTransferPairingService,
    WebshopTransferPairingScheduler,
  ],
  // the dashboard's order queue card reads the list's own counters
  exports: [WebshopOrdersService],
})
export class WebshopOrdersModule {}
