import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from "@nestjs/common";

import type { ServiceTokenRequest } from "./service-token.guard.js";

/**
 * WHO MAY CREATE TASKS THROUGH `POST /tasks/ingest`: the fleet's two senders,
 * by the slug of their service token. A valid token of another purpose is not
 * one of them. Adding a caller is a deliberate change of this list.
 */
export const TASK_INGEST_CALLERS: readonly string[] = ["acrobot", "polip"];

/** Runs after `ServiceTokenGuard`, which has already rejected unknown and revoked tokens. */
@Injectable()
export class TaskIngestCallerGuard implements CanActivate {
  private readonly logger = new Logger(TaskIngestCallerGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<ServiceTokenRequest>();
    const slug = request.serviceToken?.slug;
    if (slug && TASK_INGEST_CALLERS.includes(slug)) return true;
    // the slug names the sender; the token itself never reaches a log
    this.logger.warn(
      `Task ingest refused for service token "${slug ?? "none"}"`,
    );
    throw new ForbiddenException("Ezzel a tokennel feladat nem vehető fel.");
  }
}
