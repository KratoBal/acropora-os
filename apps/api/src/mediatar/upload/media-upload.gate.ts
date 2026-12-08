import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { LIBRARY } from "../media-link-access.js";
import { MediaUploadService } from "./media-upload.service.js";

/**
 * THE GATE BEFORE THE FIRST BYTE IS READ: who may upload, whether the upload is on, and the rate. A guard runs before the file
 * interceptor, so a refused request writes nothing to the disk.
 */
@Injectable()
export class MediaUploadGate implements CanActivate {
  constructor(private readonly uploads: MediaUploadService) {}

  canActivate(context: ExecutionContext): boolean {
    const user = context
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser }>().user;
    if (!user) throw new UnauthorizedException();
    requireInternalWriter(user, LIBRARY);
    this.uploads.admit(user.id);
    return true;
  }
}
