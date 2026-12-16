import { Module } from "@nestjs/common";

import { ServiceTokenRepository } from "../../tasks/service-token.repository.js";
import { NavOnlineInvoiceModule } from "../nav/nav-online-invoice.module.js";
import { WebshopTaxController } from "./webshop-tax.controller.js";
import { WebshopTaxGuard } from "./webshop-tax.guard.js";

/** The webshop's company-data lookup: the guard on its own token record, the NAV taxpayer service the OS's own forms use. */
@Module({
  imports: [NavOnlineInvoiceModule],
  controllers: [WebshopTaxController],
  providers: [WebshopTaxGuard, ServiceTokenRepository],
})
export class WebshopTaxModule {}
