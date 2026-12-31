import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants.js";

import type { AuthenticatedRequest } from "../auth.types.js";
import { ONDEMAND_ROUTES } from "../ondemand-session.policy.js";

/** After `AuthGuard` (which knows the session's kind), before `PermissionGuard`: the person's own right is asked as well. */
@Injectable()
export class OndemandSessionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.sessionKind !== "ONDEMAND") return true;
    const [controller, handler] = [
      context.getClass(),
      context.getHandler(),
    ].map(
      (target): unknown => Reflect.getMetadata(PATH_METADATA, target) ?? "",
    );
    // one path each: a route declared with a list of paths is not on the list, so it is refused
    const path = [controller, handler]
      .map((part) => String(part).replace(/^\/+|\/+$/g, ""))
      .filter(Boolean)
      .join("/");
    if (!ONDEMAND_ROUTES.has(`${request.method} ${path}`))
      throw new ForbiddenException(
        "Az OnDemand belépője csak a videóprojektekhez használható.",
      );
    return true;
  }
}
