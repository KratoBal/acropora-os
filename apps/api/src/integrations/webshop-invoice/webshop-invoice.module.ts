import { Module } from "@nestjs/common";

import { BillingModule } from "../../billing/billing.module.js";
import { documentStoreProvider } from "../../service-assets/document-store/document-store.provider.js";
import { MedusaModule } from "../medusa/medusa.module.js";
import { WebshopInvoiceMailRepository } from "./webshop-invoice-mail.repository.js";
import { WebshopInvoiceMailService } from "./webshop-invoice-mail.service.js";
import { WebshopInvoiceController } from "./webshop-invoice.controller.js";
import { WebshopInvoiceRepository } from "./webshop-invoice.repository.js";
import { WebshopInvoiceService } from "./webshop-invoice.service.js";

/** A vendég számla-letöltése: a számlák, az egyszer használatos tokenek és a tárolt PDF. */
@Module({
  imports: [BillingModule, MedusaModule],
  controllers: [WebshopInvoiceController],
  providers: [
    WebshopInvoiceRepository,
    WebshopInvoiceService,
    WebshopInvoiceMailRepository,
    WebshopInvoiceMailService,
    documentStoreProvider,
  ],
})
export class WebshopInvoiceModule {}
