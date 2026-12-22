import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { Public } from "../auth/decorators/public.decorator.js";
import { GameDrawDto } from "./game-admin.dto.js";
import { lastHopAddress } from "./game-public.controller.js";
import {
  GameStudioEnabledGuard,
  GameStudioKeyGuard,
} from "./game-studio.guards.js";
import {
  GameStudioService,
  type StudioKeyHolder,
} from "./game-studio.service.js";

type StudioRequest = Parameters<typeof lastHopAddress>[0] & {
  studioKey: StudioKeyHolder;
};

/**
 * THE LIVE STUDIO'S THREE OPERATIONS. `@Public()` only steps the session guard aside: the guards below are the whole door,
 * in this order (off: 404; then the key and its brake). No other route accepts the key.
 */
@Public()
@UseGuards(GameStudioEnabledGuard, GameStudioKeyGuard)
@Controller("game/studio")
export class GameStudioController {
  constructor(private readonly studio: GameStudioService) {}

  @Get("draws")
  @Header("Cache-Control", "no-store")
  draws() {
    return this.studio.draws();
  }

  @Get("draw")
  @Header("Cache-Control", "no-store")
  draw(@Query() query: GameDrawDto) {
    return this.studio.draw(query);
  }

  @Post("draw")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  start(@Body() input: GameDrawDto, @Req() request: StudioRequest) {
    return this.studio.start(input, request.studioKey, lastHopAddress(request));
  }
}
