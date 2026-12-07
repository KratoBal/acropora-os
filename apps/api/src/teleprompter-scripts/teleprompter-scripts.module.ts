import { Module } from "@nestjs/common";

import { TeleprompterScriptsController } from "./teleprompter-scripts.controller.js";
import { TeleprompterScriptsRepository } from "./teleprompter-scripts.repository.js";
import { TeleprompterScriptsService } from "./teleprompter-scripts.service.js";

@Module({
  controllers: [TeleprompterScriptsController],
  providers: [TeleprompterScriptsRepository, TeleprompterScriptsService],
})
export class TeleprompterScriptsModule {}
