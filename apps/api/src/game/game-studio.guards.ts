import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  NotFoundException,
} from "@nestjs/common";

import { IpRateLimiter } from "../common/ip-rate-limit.js";
import { lastHopAddress } from "./game-public.controller.js";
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

type StudioRequest = Parameters<typeof lastHopAddress>[0] & {
  method?: string;
  studioKey?: StudioKeyHolder;
};

/** What `createKey` hands out: anything else is refused without asking the database. */
const KEY_SHAPE = /^stk_[A-Za-z0-9_-]{43}$/;

const tooMany = () =>
  gameError(
    HttpStatus.TOO_MANY_REQUESTS,
    "TOO_MANY",
    "Túl sok kérés. Próbáld újra egy perc múlva.",
  );

/**
 * The studio's own credential and nothing else: no session, no cookie, no other token opens these routes.
 *
 * TWO SEPARATE BRAKES (barracuda, #3643): a valid key is counted on the KEY (60 reads, 6 starts a minute), a refused call on
 * its address and a shared ceiling. So a stranger flooding the routes during the live show cannot spend the studio's
 * allowance. The address is the LAST forwarded hop, the one our proxy wrote.
 */
@Injectable()
export class GameStudioKeyGuard implements CanActivate {
  static reads = new IpRateLimiter(60, 600);
  static starts = new IpRateLimiter(6, 30);
  static refusedReads = new IpRateLimiter(60, 600);
  static refusedStarts = new IpRateLimiter(6, 30);

  constructor(private readonly studio: GameStudioService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<StudioRequest>();
    const reading = request.method === "GET";
    const header = request.headers[STUDIO_KEY_HEADER];
    const holder =
      typeof header === "string" && KEY_SHAPE.test(header)
        ? await this.studio.authenticate(header)
        : null;
    if (!holder) {
      const refused = reading
        ? GameStudioKeyGuard.refusedReads
        : GameStudioKeyGuard.refusedStarts;
      if (!refused.hit(lastHopAddress(request))) throw tooMany();
      throw gameError(
        HttpStatus.UNAUTHORIZED,
        "STUDIO_KEY",
        "Érvénytelen stúdió-kulcs.",
      );
    }
    const allowance = reading
      ? GameStudioKeyGuard.reads
      : GameStudioKeyGuard.starts;
    if (!allowance.hit(holder.keyId)) throw tooMany();
    request.studioKey = holder;
    return true;
  }
}
