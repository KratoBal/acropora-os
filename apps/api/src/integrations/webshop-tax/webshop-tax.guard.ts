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
  WEBSHOP_TAX_ENVIRONMENT,
  webshopTaxTokenId,
} from "./webshop-tax.config.js";

interface WebshopTaxRequest {
  headers: { authorization?: string };
}

/**
 * Authenticates the webshop for the COMPANY-DATA LOOKUP, and nothing else. The same three checks as `WebshopMailGuard`, on its own record: the token exists, is
 * not revoked, and is THE record named in this endpoint's configuration. Any other live token fails exactly like an unknown one.
 */
@Injectable()
export class WebshopTaxGuard implements CanActivate {
  private readonly environment: NodeJS.ProcessEnv;

  constructor(
    private readonly tokens: ServiceTokenRepository,
    @Optional()
    @Inject(WEBSHOP_TAX_ENVIRONMENT)
    environment?: NodeJS.ProcessEnv,
  ) {
    this.environment = environment ?? process.env;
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
    return true;
  }
}
