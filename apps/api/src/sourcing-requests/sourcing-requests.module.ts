import { Module } from "@nestjs/common";

import { OwnedDocumentsModule } from "../documents/owned-documents.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { SourcingItemPhotosController } from "./sourcing-item-photos.controller.js";
import { SourcingReminderScheduler } from "./sourcing-reminder.scheduler.js";
import { SourcingRequestsController } from "./sourcing-requests.controller.js";
import { SourcingRequestsRepository } from "./sourcing-requests.repository.js";
import { SourcingRequestsService } from "./sourcing-requests.service.js";

/**
 * Beszerzéstámogatás (beszerzes-s1): the customers' sourcing requests; the owners' reminders (beszerzes-s4); the items' photos, kept in
 * the shared document store (beszerzes-kep).
 */
@Module({
  imports: [NotificationsModule, OwnedDocumentsModule],
  controllers: [SourcingRequestsController, SourcingItemPhotosController],
  providers: [
    SourcingRequestsRepository,
    SourcingRequestsService,
    SourcingReminderScheduler,
  ],
})
export class SourcingRequestsModule {}
