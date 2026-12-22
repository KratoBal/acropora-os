import { Module } from "@nestjs/common";

import { NotificationsModule } from "../notifications/notifications.module.js";
import { GameAdminController } from "./game-admin.controller.js";
import { GameAdminService } from "./game-admin.service.js";
import { GameErasureScheduler } from "./game-erasure.scheduler.js";
import { GameMailQueueScheduler } from "./game-mail-queue.scheduler.js";
import { GameStudioKeyController } from "./game-studio-key.controller.js";
import { GameStudioController } from "./game-studio.controller.js";
import {
  GameStudioEnabledGuard,
  GameStudioKeyGuard,
  GameStudioLimitGuard,
} from "./game-studio.guards.js";
import { GameStudioService } from "./game-studio.service.js";
import { GameWeekNoticeScheduler } from "./game-week-notice.scheduler.js";
import { GameErasureService } from "./game-erasure.service.js";
import { GamePublicController } from "./game-public.controller.js";
import { createGameMailSender } from "./game-smtp-mail.js";
import { GAME_MAIL_SENDER, GameService } from "./game.service.js";

/**
 * The Christmas giveaway (card 31445d0f): the public question, entry and confirmation; the admin and the draws; the
 * players' data erased after the grand prize draw (card bc0ca668).
 */
@Module({
  imports: [NotificationsModule],
  controllers: [
    GamePublicController,
    GameAdminController,
    GameStudioController,
    GameStudioKeyController,
  ],
  providers: [
    // the giveaway's own mail sender (Brevo SMTP from jatek@), not the shared Gmail one; null when it is not configured
    { provide: GAME_MAIL_SENDER, useFactory: () => createGameMailSender() },
    GameService,
    GameAdminService,
    GameStudioService,
    GameStudioEnabledGuard,
    GameStudioLimitGuard,
    GameStudioKeyGuard,
    GameErasureService,
    GameErasureScheduler,
    GameMailQueueScheduler,
    GameWeekNoticeScheduler,
  ],
  exports: [GameService],
})
export class GameModule {}
