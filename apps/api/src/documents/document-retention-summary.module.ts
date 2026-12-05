import { Module } from "@nestjs/common";

import { DocumentRetentionSummaryController } from "./document-retention-summary.controller.js";

/** The read-only retention summary (`document-retention-summary.controller.ts`). */
@Module({ controllers: [DocumentRetentionSummaryController] })
export class DocumentRetentionSummaryModule {}
