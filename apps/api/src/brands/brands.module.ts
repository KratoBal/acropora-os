import { Module } from "@nestjs/common";
import { BrandShopPages } from "./brand-shop-pages.js";
import { BrandsController } from "./brands.controller.js";
import { BrandsRepository } from "./brands.repository.js";
import { BrandsService } from "./brands.service.js";
import { BrandImportAssistantController } from "./brand-import-assistant.controller.js";
import { BrandImportAssistantService } from "./brand-import-assistant.service.js";
import { ProductModule } from "../products/product.module.js";

@Module({
  imports: [ProductModule],
  controllers: [BrandImportAssistantController, BrandsController],
  providers: [
    BrandImportAssistantService,
    BrandShopPages,
    BrandsRepository,
    BrandsService,
  ],
  exports: [BrandsRepository],
})
export class BrandsModule {}
