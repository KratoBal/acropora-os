import { Body, Controller, Param, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import { MediaCollectionShareDto } from "./media-collection.dto.js";
import { MediaCollectionShareService } from "./media-collection-share.service.js";
import { LIBRARY } from "./media-link-access.js";

/**
 * A LINK FROM A COLLECTION (card 93949ded). The right is the share links': `mediatar.view` AND `mediatar.share` (OWNER and ADMIN), because
 * the address in the answer is the secret that opens the pictures; a partner account is refused whatever it carries. The link is a
 * snapshot of the collection's pictures now (see `MediaCollectionShareService`).
 */
@Controller("mediatar/collections")
export class MediaCollectionShareController {
  constructor(private readonly shares: MediaCollectionShareService) {}

  @Post(":id/shares")
  @RequirePermissions(PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_SHARE)
  share(
    @Param("id") id: string,
    @Body() input: MediaCollectionShareDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, LIBRARY);
    return this.shares.share(id, input, user.id);
  }
}
