import { Module } from "@nestjs/common";

import { LoyaltyCardModule } from "../loyalty-card/loyalty-card.module.js";
import { WebshopOrdersModule } from "../orders/webshop-orders/webshop-orders.module.js";
import { PosController } from "./pos.controller.js";
import { PosInternalUseRepository } from "./pos-internal-use.repository.js";
import { PosInternalUseService } from "./pos-internal-use.service.js";
import { ExistingLinkLoyaltyLinker } from "./pos-loyalty.linker.js";
import { POS_LOYALTY_LINKER, POS_LOYALTY_SHOP } from "./pos-loyalty.ports.js";
import { PosLoyaltyRedemptionService } from "./pos-loyalty-redemption.service.js";
import { PosLoyaltyRepository } from "./pos-loyalty.repository.js";
import { PosLoyaltyScheduler } from "./pos-loyalty.scheduler.js";
import { PosLoyaltyService } from "./pos-loyalty.service.js";
import { MedusaPosLoyaltyShop } from "./pos-loyalty.shop.js";
import { PosProductSearchRepository } from "./pos-product-search.repository.js";
import { PosProductSearchService } from "./pos-product-search.service.js";
import { PosSaleRepository } from "./pos-sale.repository.js";
import { PosSaleService } from "./pos-sale.service.js";

// No longer imports UnasImportModule - PosSaleService's synchronous UNAS
// push was removed (stock now goes through the shared postInventoryMovement
// primitive + UnasStockSyncOutbox worker, see pos-sale.repository.ts), and
// no other provider in this module ever used UnasApiClient/UnasAuthService.
@Module({
  // a webshop admin kliense (a hűségpont főkönyve): a rendelés-modul szolgáltatása
  imports: [WebshopOrdersModule, LoyaltyCardModule],
  controllers: [PosController],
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
    PosInternalUseRepository,
    PosInternalUseService,
    PosProductSearchRepository,
    PosProductSearchService,
    PosSaleRepository,
    PosSaleService,
  ],
})
export class PosModule {}
