import { Module } from "@nestjs/common";

import { MedusaModule } from "../integrations/medusa/medusa.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { AccountChangeRepository } from "./account-change.repository.js";
import { AccountChangeScheduler } from "./account-change.scheduler.js";
import { AdminNoticeService } from "./admin-notice.service.js";
import { SignInLockScheduler } from "./sign-in-lock.scheduler.js";
import { WebshopAccessScheduler } from "./webshop-access.scheduler.js";

@Module({
  imports: [NotificationsModule, MedusaModule],
  providers: [
    AccountChangeRepository,
    AccountChangeScheduler,
    AdminNoticeService,
    SignInLockScheduler,
    WebshopAccessScheduler,
  ],
})
export class AccountChangesModule {}
