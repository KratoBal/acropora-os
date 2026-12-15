import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";

import { ServiceTokenRepository } from "../../tasks/service-token.repository.js";
import {
  WEBSHOP_UNAS_LOGIN_ENVIRONMENT,
  webshopUnasLoginTokenId,
} from "./webshop-unas-login.config.js";

interface WebshopUnasLoginRequest {
  headers: { authorization?: string };
}

/**
 * Authenticates the webshop for CHECKING AN OLD UNAS PASSWORD, and nothing else.
 *
 * The same three checks as `AiProductSearchGuard`, on its own record: the
 * token exists, is not revoked, and is THE record named in this endpoint's
 * configuration. Any other live token fails exactly like an unknown one.
 */
@Injectable()
export class WebshopUnasLoginGuard implements CanActivate {
  private readonly environment: NodeJS.ProcessEnv;

  constructor(
    private readonly tokens: ServiceTokenRepository,
    @Optional()
    @Inject(WEBSHOP_UNAS_LOGIN_ENVIRONMENT)
    environment?: NodeJS.ProcessEnv,
  ) {
    this.environment = environment ?? process.env;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const allowedTokenId = webshopUnasLoginTokenId(this.environment);
    if (!allowedTokenId)
      throw new UnauthorizedException("Szolgáltatás-token szükséges.");

    const request = context
      .switchToHttp()
      .getRequest<WebshopUnasLoginRequest>();
    const [scheme, rawToken] = request.headers.authorization?.split(" ") ?? [];
    if (scheme !== "Bearer" || !rawToken)
      throw new UnauthorizedException("Szolgáltatás-token szükséges.");

    const token = await this.tokens.findActive(rawToken);
    if (!token || token.id !== allowedTokenId)
      throw new UnauthorizedException("Érvénytelen token.");
    return true;
  }
}
