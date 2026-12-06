import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";

import {
  CONTENT_AGENT_ENVIRONMENT,
  contentMirrorTokenIds,
} from "./content-agent.config.js";

export interface ContentMirrorRequest {
  /** A `ContentAgentGuard` teszi a kérésre, miután a tokent és a fiókot ellenőrizte. */
  contentAgentTokenId?: string;
}

/**
 * A TÜKÖR-VÉGPONTOK MÁSODIK KAPUJA (task tartalom-b-s2). A `ContentAgentGuard` után fut (osztály-szintű őrző előbb), tehát a token érvényes
 * és a fiók aktív; ez azt kérdezi, hogy a token a TÜKÖR-engedélylistán is rajta van-e. Üres lista mindent elutasít, és ugyanazt a hibát adja,
 * mint az első kapu: a hívó nem tudja meg, hogy a token másra érvényes.
 */
@Injectable()
export class ContentMirrorGuard implements CanActivate {
  private readonly environment: NodeJS.ProcessEnv;

  constructor(
    @Optional()
    @Inject(CONTENT_AGENT_ENVIRONMENT)
    environment?: NodeJS.ProcessEnv,
  ) {
    this.environment = environment ?? process.env;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<ContentMirrorRequest>();
    const allowed = contentMirrorTokenIds(this.environment);
    if (
      allowed.length === 0 ||
      !request.contentAgentTokenId ||
      !allowed.includes(request.contentAgentTokenId)
    )
      throw new UnauthorizedException("Érvénytelen token.");
    return true;
  }
}
