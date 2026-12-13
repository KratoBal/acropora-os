import { Module } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { CatalogOptionsController } from "./catalog-options.controller.js";
import { ProductBarcodeController } from "./product-barcode.controller.js";
import { ProductBarcodeRepository } from "./product-barcode.repository.js";
import { ProductBarcodeService } from "./product-barcode.service.js";
import { ProductExtensionController } from "./product-extension.controller.js";
import { ProductExtensionRepository } from "./product-extension.repository.js";
import { ProductExtensionService } from "./product-extension.service.js";
import { ProductHusbandryController } from "./product-husbandry.controller.js";
import { ProductHusbandryRepository } from "./product-husbandry.repository.js";
import { ProductHusbandryService } from "./product-husbandry.service.js";
import { ProductShippingProfileBulkController } from "./product-shipping-profile-bulk.controller.js";
import { ProductDiscontinuationController } from "./product-discontinuation.controller.js";
import { ProductStoreCategoryController } from "./product-store-category.controller.js";
import { ProductStoreCategoryRepository } from "./product-store-category.repository.js";
import { StoreCategoryAdminController } from "./store-category/store-category-admin.controller.js";
import { StoreCategoryAdminRepository } from "./store-category/store-category-admin.repository.js";
import { StoreCategoryAdminService } from "./store-category/store-category-admin.service.js";
import {
  STORE_CATEGORY_PROJECTION_ENVIRONMENT,
  STORE_CATEGORY_PROJECTOR,
  StoreCategoryProjectionTrigger,
} from "./store-category/store-category-projection.js";
import { storeCategoryProjector } from "./store-category/store-category-projector.js";
import { ProductStoreCategoryService } from "./product-store-category.service.js";
import { ProductDiscontinuationRepository } from "./product-discontinuation.repository.js";
import { ProductDiscontinuationService } from "./product-discontinuation.service.js";
import { ProductShippingProfileController } from "./product-shipping-profile.controller.js";
import { ShippingProfileFillController } from "./shipping-profile-fill.controller.js";
import {
  ShippingProfileFillRepository,
  ShippingProfileFillService,
} from "./shipping-profile-fill.service.js";
import { ProductShippingProfileRepository } from "./product-shipping-profile.repository.js";
import { ProductShippingProfileService } from "./product-shipping-profile.service.js";
import {
  ENRICHMENT_READER,
  PrismaEnrichmentReader,
} from "./enrichment/enrichment-read.repository.js";
import { ProductEnrichmentQueueController } from "./product-enrichment-queue.controller.js";
import { ProductEnrichmentRunsController } from "./product-enrichment-runs.controller.js";
import {
  ENRICHMENT_RUNS_READER,
  PrismaEnrichmentRunsReader,
} from "./enrichment/enrichment-runs.read.js";
import { ProductEnrichmentReviewController } from "./product-enrichment-review.controller.js";
import { ProductEnrichmentReviewService } from "./product-enrichment-review.service.js";
import {
  KNOWLEDGE_STORE,
  PrismaKnowledgeStore,
} from "./knowledge/knowledge.repository.js";
import { ProductKnowledgeController } from "./knowledge/knowledge.controller.js";
import { AttributeController } from "./attributes/attribute.controller.js";
import { AttributeSetAdminService } from "./attributes/attribute-set-admin.service.js";
import { ProductAttributeSetController } from "./attributes/product-attribute-set.controller.js";
import { ProductKnowledgeService } from "./knowledge/knowledge.service.js";
import { ProductController } from "./product.controller.js";
import { ProductRepository } from "./product.repository.js";
import { PRODUCT_ENVIRONMENT, ProductService } from "./product.service.js";
import { documentStoreProvider } from "../service-assets/document-store/document-store.provider.js";

import { CategoryRedirectBackfillController } from "./redirect/category-redirect-backfill.controller.js";
import {
  CATEGORY_BACKFILL_DB,
  CategoryRedirectBackfillService,
} from "./redirect/category-redirect-backfill.service.js";
import { ProductRedirectBackfillController } from "./redirect/product-redirect-backfill.controller.js";
import { RedirectUndoController } from "./redirect/redirect-undo.controller.js";
import {
  REDIRECT_UNDO_DB,
  RedirectUndoService,
} from "./redirect/redirect-undo.service.js";
import {
  PRODUCT_BACKFILL_DB,
  ProductRedirectBackfillService,
} from "./redirect/product-redirect-backfill.service.js";
import { UrlRedirectController } from "./redirect/url-redirect.controller.js";
import {
  REDIRECT_TRANSACTOR,
  UrlRedirectService,
  prismaRedirectTransactor,
} from "./redirect/url-redirect.service.js";
import { WebshopSlugController } from "./slug/webshop-slug.controller.js";
import { WebshopSlugPlanController } from "./slug/webshop-slug-plan.controller.js";
import {
  SLUG_PLAN_DB,
  WebshopSlugPlanService,
} from "./slug/webshop-slug-plan.service.js";
import { PrismaWebshopSlugStore } from "./slug/webshop-slug.repository.js";
import {
  WEBSHOP_SLUG_STORE,
  WebshopSlugService,
} from "./slug/webshop-slug.service.js";
import { DoseEffectsController } from "./dose-effects/dose-effects.controller.js";
import { DoseEffectsService } from "./dose-effects/dose-effects.service.js";
import { ManufacturerClaimsController } from "./manufacturer-claims/manufacturer-claims.controller.js";
import { ManufacturerClaimsService } from "./manufacturer-claims/manufacturer-claims.service.js";
import { DoseProjectionService } from "./dose-effects/dose-projection.service.js";
import { CustomerCandidateSource } from "../aquariums/recommendation/customer-candidate-source.js";
@Module({
  controllers: [
    ProductController,
    DoseEffectsController,
    ManufacturerClaimsController,
    ProductBarcodeController,
    ProductExtensionController,
    ProductShippingProfileController,
    ProductDiscontinuationController,
    ProductStoreCategoryController,
    StoreCategoryAdminController,
    ProductHusbandryController,
    ProductShippingProfileBulkController,
    ShippingProfileFillController,
    CatalogOptionsController,
    ProductEnrichmentReviewController,
    ProductEnrichmentQueueController,
    ProductEnrichmentRunsController,
    ProductKnowledgeController,
    AttributeController,
    ProductAttributeSetController,
    WebshopSlugController,
    WebshopSlugPlanController,
    UrlRedirectController,
    CategoryRedirectBackfillController,
    ProductRedirectBackfillController,
    RedirectUndoController,
  ],
  providers: [
    AttributeSetAdminService,
    DoseEffectsService,
    ManufacturerClaimsService,
    DoseProjectionService,
    // the dose projection also rebuilds the customer candidates (V3.4 S2b); the source has no dependencies of its own
    CustomerCandidateSource,
    ProductRepository,
    ProductService,
    { provide: PRODUCT_ENVIRONMENT, useValue: process.env },
    documentStoreProvider,
    ProductBarcodeRepository,
    ProductBarcodeService,
    ProductExtensionRepository,
    ProductShippingProfileRepository,
    ProductDiscontinuationRepository,
    ProductStoreCategoryRepository,
    StoreCategoryAdminRepository,
    StoreCategoryAdminService,
    StoreCategoryProjectionTrigger,
    { provide: STORE_CATEGORY_PROJECTOR, useValue: storeCategoryProjector },
    {
      provide: STORE_CATEGORY_PROJECTION_ENVIRONMENT,
      useFactory: () => process.env,
    },
    ProductStoreCategoryService,
    ProductDiscontinuationService,
    ProductHusbandryRepository,
    ProductHusbandryService,
    ShippingProfileFillRepository,
    ShippingProfileFillService,
    ProductShippingProfileService,
    ProductExtensionService,
    ProductEnrichmentReviewService,
    { provide: ENRICHMENT_READER, useClass: PrismaEnrichmentReader },
    { provide: ENRICHMENT_RUNS_READER, useClass: PrismaEnrichmentRunsReader },
    ProductKnowledgeService,
    { provide: KNOWLEDGE_STORE, useClass: PrismaKnowledgeStore },
    WebshopSlugService,
    { provide: WEBSHOP_SLUG_STORE, useClass: PrismaWebshopSlugStore },
    UrlRedirectService,
    { provide: REDIRECT_TRANSACTOR, useValue: prismaRedirectTransactor },
    CategoryRedirectBackfillService,
    { provide: CATEGORY_BACKFILL_DB, useValue: prisma },
    ProductRedirectBackfillService,
    { provide: PRODUCT_BACKFILL_DB, useValue: prisma },
    { provide: SLUG_PLAN_DB, useValue: prisma },
    WebshopSlugPlanService,
    RedirectUndoService,
    { provide: REDIRECT_UNDO_DB, useValue: prisma },
  ],
  exports: [
    ProductService,
    ProductExtensionService,
    ProductBarcodeRepository,
    DoseProjectionService,
  ],
})
export class ProductModule {}
