import { Controller, Param, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import { ContentPairingService } from "./content-pairing.service.js";

/**
 * A FACEBOOK-POSZT PÁROSÍTÁSÁNAK DÖNTÉSE (S2b; task tartalom-b-s2b): az EMBER útja, a tétel oldaláról. `content.manage`, és csak belső író
 * (mint a gyártói állítás kötése): egy gépi fiók nem erősíthet meg helyette. A gépi, pontos-azonosítós út a gépi bejárat tükör-kapuja mögött áll.
 */
@Controller("content")
export class ContentPairingController {
  constructor(private readonly service: ContentPairingService) {}

  @Post(":id/pairings/:suggestionId/confirm")
  @RequirePermissions(PERMISSIONS.CONTENT_MANAGE)
  confirm(
    @Param("id") id: string,
    @Param("suggestionId") suggestionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, "Facebook-poszt összekötése");
    return this.service.confirm({
      contentId: id,
      suggestionId,
      actorUserId: user.id,
    });
  }

  @Post(":id/pairings/:suggestionId/dismiss")
  @RequirePermissions(PERMISSIONS.CONTENT_MANAGE)
  dismiss(
    @Param("id") id: string,
    @Param("suggestionId") suggestionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    requireInternalWriter(user, "Facebook-poszt elutasítása");
    return this.service.dismiss({
      contentId: id,
      suggestionId,
      actorUserId: user.id,
    });
  }
}
