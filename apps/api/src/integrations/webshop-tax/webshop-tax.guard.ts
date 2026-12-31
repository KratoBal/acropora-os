import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";

import { ServiceTokenRepository } from "../../tasks/service-token.repository.js";
import {
  WEBSHOP_TAX_CLOCK,
  WEBSHOP_TAX_ENVIRONMENT,
  webshopTaxTokenId,
} from "./webshop-tax.config.js";

interface WebshopTaxRequest {
  headers: { authorization?: string };
}

/**
 * Authenticates the webshop for the COMPANY-DATA LOOKUP, and nothing else. The same three checks as `WebshopMailGuard`, on its own record: the token exists, is
 * not revoked, and is THE record named in this endpoint's configuration. Any other live token fails exactly like an unknown one.
 *
 * THE RECORD'S DAILY LIMIT HOLDS HERE (barracuda #3566): every call that passes the three checks counts against the record's own `dailyLimit` (the number the
 * record was made with), per UTC day, and the call after the last one allowed is a 429. The shop's backend limits and caches in front of this, but the
 * NAV quota and the technical user are the OS's to protect: if the shop's limits ever slip (a restart, a bug, a loop), this door still shuts. The count is in
 * memory, so a restart starts the day over: that only loosens it.
 */
@Injectable()
export class WebshopTaxGuard implements CanActivate {
  private readonly environment: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly used = new Map<string, { day: string; count: number }>();

  constructor(
    private readonly tokens: ServiceTokenRepository,
    @Optional()
    @Inject(WEBSHOP_TAX_ENVIRONMENT)
    environment?: NodeJS.ProcessEnv,
    @Optional()
    @Inject(WEBSHOP_TAX_CLOCK)
    now?: () => number,
  ) {
    this.environment = environment ?? process.env;
    this.now = now ?? Date.now;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const allowedTokenId = webshopTaxTokenId(this.environment);
    if (!allowedTokenId)
      throw new UnauthorizedException("Szolgáltatás-token szükséges.");

    const request = context.switchToHttp().getRequest<WebshopTaxRequest>();
    const [scheme, rawToken] = request.headers.authorization?.split(" ") ?? [];
    if (scheme !== "Bearer" || !rawToken)
      throw new UnauthorizedException("Szolgáltatás-token szükséges.");

    const token = await this.tokens.findActive(rawToken);
    if (!token || token.id !== allowedTokenId)
      throw new UnauthorizedException("Érvénytelen token.");
    if (!this.countCall(token.id, token.dailyLimit))
      throw new HttpException(
        "A napi hívási keret elfogyott.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    return true;
  }

  /** Counts this call against today's limit; false when the limit is already used up (the call is not counted then). */
  private countCall(tokenId: string, dailyLimit: number): boolean {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const entry = this.used.get(tokenId);
    const count = entry && entry.day === day ? entry.count : 0;
    if (count >= dailyLimit) return false;
    this.used.set(tokenId, { day, count: count + 1 });
    return true;
  }
}
