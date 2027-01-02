import { Module } from "@nestjs/common";

import { LoyaltyCardModule } from "../loyalty-card/loyalty-card.module.js";
import { UnasImportModule } from "../imports/unas/unas-import.module.js";
import { WebshopOrdersModule } from "../orders/webshop-orders/webshop-orders.module.js";
import { PosController } from "./pos.controller.js";
import { PosInternalUseRepository } from "./pos-internal-use.repository.js";
import { PosInternalUseService } from "./pos-internal-use.service.js";
import { ExistingLinkLoyaltyLinker } from "./pos-loyalty.linker.js";
import { POS_LOYALTY_LINKER, POS_LOYALTY_SHOP } from "./pos-loyalty.ports.js";
import { PosLoyaltyRedemptionService } from "./pos-loyalty-redemption.service.js";
import { PosLoyaltyReversalRepository } from "./pos-loyalty-reversal.repository.js";
import { PosLoyaltyReversalService } from "./pos-loyalty-reversal.service.js";
import { PosLoyaltyUnasHealthController } from "./pos-loyalty-unas-health.controller.js";
import { PosLoyaltyUnasHealthRepository } from "./pos-loyalty-unas-health.js";
import { UNAS_POINTS_PORT } from "./pos-loyalty-unas.ports.js";
import { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";
import { PosLoyaltyUnasService } from "./pos-loyalty-unas.service.js";
import { PosLoyaltyUnasRedemptionService } from "./pos-loyalty-unas-redemption.service.js";
import { UnasPointsAdapter } from "./pos-loyalty-unas.unas.js";
import { PosLoyaltyRepository } from "./pos-loyalty.repository.js";
import { PosLoyaltyScheduler } from "./pos-loyalty.scheduler.js";
import { PosLoyaltyService } from "./pos-loyalty.service.js";
import { MedusaPosLoyaltyShop } from "./pos-loyalty.shop.js";
import { PosProductSearchRepository } from "./pos-product-search.repository.js";
import { PosProductSearchService } from "./pos-product-search.service.js";
import { PosReturnController } from "./pos-return.controller.js";
import { PosReturnLoyaltyRepository } from "./pos-return-loyalty.repository.js";
import { PosReturnLoyaltyService } from "./pos-return-loyalty.service.js";
import { PosReturnRepository } from "./pos-return.repository.js";
import { PosReturnService } from "./pos-return.service.js";
import { PosSaleRepository } from "./pos-sale.repository.js";
import { PosSaleService } from "./pos-sale.service.js";
import { PosWebshopOrdersController } from "./pos-webshop-orders.controller.js";
import { PosWebshopOrdersService } from "./pos-webshop-orders.js";

// UnasImportModule is back, for ONE use: the store points on the UNAS balance (c6607f50, `UnasPointsAdapter`). The stock still
// goes through the shared postInventoryMovement primitive + UnasStockSyncOutbox worker (see pos-sale.repository.ts), not from here.
@Module({
  // a webshop admin kliense (a hűségpont főkönyve): a rendelés-modul szolgáltatása; a UNAS kliens és tokenje: a bolti pont a
  // UNAS-egyenlegen (POS_LOYALTY_UNAS, alapból KI)
  imports: [WebshopOrdersModule, LoyaltyCardModule, UnasImportModule],
  controllers: [
    PosController,
    PosReturnController,
    PosLoyaltyUnasHealthController,
    PosWebshopOrdersController,
  ],
  providers: [
    PosLoyaltyRepository,
    PosLoyaltyService,
    PosLoyaltyRedemptionService,
    PosLoyaltyScheduler,
    MedusaPosLoyaltyShop,
    { provide: POS_LOYALTY_SHOP, useExisting: MedusaPosLoyaltyShop },
    // átmeneti: csak a már meglévő kötést oldja fel; az 1. szelet modulja (nautilus) után az övére mutat
    ExistingLinkLoyaltyLinker,
    { provide: POS_LOYALTY_LINKER, useExisting: ExistingLinkLoyaltyLinker },
    PosLoyaltyUnasRepository,
    PosLoyaltyUnasService,
    PosLoyaltyUnasRedemptionService,
    UnasPointsAdapter,
    { provide: UNAS_POINTS_PORT, useExisting: UnasPointsAdapter },
    PosLoyaltyReversalRepository,
    PosLoyaltyReversalService,
    PosLoyaltyUnasHealthRepository,
    PosInternalUseRepository,
    PosInternalUseService,
    PosProductSearchRepository,
    PosProductSearchService,
    PosReturnLoyaltyRepository,
    PosReturnLoyaltyService,
    PosReturnRepository,
    PosReturnService,
    PosSaleRepository,
    PosSaleService,
    PosWebshopOrdersService,
  ],
})
export class PosModule {}
