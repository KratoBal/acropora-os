import { Controller, Param, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { ConclusionArticleDraftService } from "./conclusion-article-draft.service.js";

/**
 * CIKKVÁZLAT EGY JÓVÁHAGYOTT KÖVETKEZTETÉSBŐL (kártya 77f91576, R2). Két jog kell hozzá, és mindkettő ok miatt: a tudástár
 * szerkesztése (`knowledge.manage`), mert a következtetés tartalmát viszi tovább, és a Tartalom kezelése (`content.manage`), mert
 * tartalom-tételt hoz létre. A vázlat a Tartalom mai jóváhagyási útján megy tovább; publikálni innen nem lehet.
 */
@Controller("knowledge-base/conclusions")
export class ConclusionArticleDraftController {
  constructor(private readonly drafts: ConclusionArticleDraftService) {}

  @Post(":id/article-draft")
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_MANAGE, PERMISSIONS.CONTENT_MANAGE)
  create(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.drafts.create(id, user);
  }
}
