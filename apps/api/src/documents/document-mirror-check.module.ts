import { Module } from "@nestjs/common";

import { DocumentMirrorCheckController } from "./document-mirror-check.controller.js";

/** The read only mirror check endpoint (task t-20261205-mirror-check-vegpont). No provider: the reading is a plain function over the database client. */
@Module({ controllers: [DocumentMirrorCheckController] })
export class DocumentMirrorCheckModule {}
