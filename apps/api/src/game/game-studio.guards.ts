import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  NotFoundException,
} from "@nestjs/common";

import { callerAddress, IpRateLimiter } from "../common/ip-rate-limit.js";
import {
  GameStudioService,
  type StudioKeyHolder,
} from "./game-studio.service.js";
import { gameError } from "./game.service.js";

export const STUDIO_KEY_HEADER = "x-studio-key";

/**
 * THE LIVE STUDIO'S DRAW SWITCH (Balázs 2026-12-22, task os-sorsolas-studio-kulcs-20261222). `GAME_STUDIO_DRAW_ENABLED`,
 * EXACTLY `true`, OFF by default: main goes live by itself, so production receives the routes shut. Off: the three studio
 * routes and the key making answer 404. Read per request. Listing and revoking keys stay open, a key must be revocable.
 */
export const isStudioDrawEnabled = (
  env: NodeJS.ProcessEnv = process.env,
): boolean => env.GAME_STUDIO_DRAW_ENABLED === "true";

@Injectable()
export class GameStudioEnabledGuard implements CanActivate {
  canActivate(): boolean {
    if (!isStudioDrawEnabled()) throw new NotFoundException();
    return true;
  }
}

type StudioRequest = Parameters<typeof callerAddress>[0] & {
  method?: string;
  studioKey?: StudioKeyHolder;
};

/** Before the key is looked at, so a caller without one is braked too: per address 60 reads and 6 starts a minute. */
@Injectable()
export class GameStudioLimitGuard implements CanActivate {
  static reads = new IpRateLimiter(60, 600);
  static starts = new IpRateLimiter(6, 30);

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<StudioRequest>();
    const limiter =
      request.method === "GET"
        ? GameStudioLimitGuard.reads
        : GameStudioLimitGuard.starts;
    if (!limiter.hit(callerAddress(request)))
      throw gameError(
        HttpStatus.TOO_MANY_REQUESTS,
        "TOO_MANY",
        "Túl sok kérés. Próbáld újra egy perc múlva.",
      );
    return true;
  }
}

/** The studio's own credential and nothing else: no session, no cookie, no other token opens these routes. */
@Injectable()
export class GameStudioKeyGuard implements CanActivate {
  constructor(private readonly studio: GameStudioService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<StudioRequest>();
    const header = request.headers[STUDIO_KEY_HEADER];
    const holder =
      typeof header === "string"
        ? await this.studio.authenticate(header)
        : null;
    if (!holder)
      throw gameError(
        HttpStatus.UNAUTHORIZED,
        "STUDIO_KEY",
        "Érvénytelen stúdió-kulcs.",
      );
    request.studioKey = holder;
    return true;
  }
}
