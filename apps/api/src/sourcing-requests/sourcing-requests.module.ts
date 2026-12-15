import { Module } from "@nestjs/common";

import { NotificationsModule } from "../notifications/notifications.module.js";
import { SourcingReminderScheduler } from "./sourcing-reminder.scheduler.js";
import { SourcingRequestsController } from "./sourcing-requests.controller.js";
import { SourcingRequestsRepository } from "./sourcing-requests.repository.js";
import { SourcingRequestsService } from "./sourcing-requests.service.js";

/** Beszerzéstámogatás (beszerzes-s1): the customers' sourcing requests; the owners' reminders (beszerzes-s4). */
@Module({
  imports: [NotificationsModule],
  controllers: [SourcingRequestsController],
  providers: [
    SourcingRequestsRepository,
    SourcingRequestsService,
    SourcingReminderScheduler,
  ],
})
export class SourcingRequestsModule {}
