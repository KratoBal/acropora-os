import { Controller, Param, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { UnverifiedArticleService } from "./research-draft-article.service.js";

/**
 * ELLENŐRIZETLEN KUTATÁSI VÁZLATBÓL CIKKVÁZLAT (kártya 77f91576, R3). Két jog, mint a jóváhagyott következtetés vázlatánál:
 * a tudástár szerkesztése és a Tartalom kezelése. A cikk ellenőrizetlen jelöléssel, tudáscikkként születik: jóváhagyni csak
 * tiszta hivatkozás-jelentéssel lehet, publikálni a pilotban nem.
 */
@Controller("knowledge-base/research-drafts")
export class UnverifiedArticleController {
  constructor(private readonly drafts: UnverifiedArticleService) {}

  @Post(":id/article-draft")
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE, PERMISSIONS.CONTENT_MANAGE)
  create(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.drafts.create(id, user);
  }
}
