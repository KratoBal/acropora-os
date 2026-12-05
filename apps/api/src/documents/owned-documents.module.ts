import { Module } from "@nestjs/common";

import { documentStoreProvider } from "../service-assets/document-store/document-store.provider.js";
import { OwnedDocumentsRepository } from "./owned-documents.repository.js";
import { OwnedDocumentsService } from "./owned-documents.service.js";

/**
 * THE STORE'S OWN DOCUMENTS (task t-20261204-dokumodell-tar, step 2). No controller here: each owner's module imports this one and
 * declares its own routes, with its own permissions (the route-permission coverage spec reads them there).
 */
@Module({
  providers: [
    OwnedDocumentsRepository,
    OwnedDocumentsService,
    documentStoreProvider,
  ],
  exports: [OwnedDocumentsService],
})
export class OwnedDocumentsModule {}
