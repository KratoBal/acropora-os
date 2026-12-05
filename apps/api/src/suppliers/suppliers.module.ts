import { Module } from "@nestjs/common";

import { OwnedDocumentsModule } from "../documents/owned-documents.module.js";
import { SupplierDocumentsController } from "./supplier-documents.controller.js";
import { SuppliersController } from "./suppliers.controller.js";
import { SuppliersRepository } from "./suppliers.repository.js";
import { SuppliersService } from "./suppliers.service.js";

@Module({
  // the supplier's documents are the shared store's (t-20261204-dokumodell-tar, step 2)
  imports: [OwnedDocumentsModule],
  controllers: [SuppliersController, SupplierDocumentsController],
  providers: [SuppliersRepository, SuppliersService],
  exports: [SuppliersRepository, SuppliersService],
})
export class SuppliersModule {}
