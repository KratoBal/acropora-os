import { Module } from "@nestjs/common";

import { NotificationsModule } from "../notifications/notifications.module.js";
import { AccountChangeRepository } from "./account-change.repository.js";
import { AccountChangeScheduler } from "./account-change.scheduler.js";
import { AdminNoticeService } from "./admin-notice.service.js";

@Module({
  imports: [NotificationsModule],
  providers: [
    AccountChangeRepository,
    AccountChangeScheduler,
    AdminNoticeService,
  ],
})
export class AccountChangesModule {}
