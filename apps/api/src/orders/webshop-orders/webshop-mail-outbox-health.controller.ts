import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { WebshopMailOutboxService } from "./webshop-mail-outbox.service.js";

export interface WebshopMailOutboxHealth {
  /** Every webshop mail that is stuck now, as the webshop counts them. */
  stuck: number;
}

/**
 * HOW MANY WEBSHOP MAILS ARE STUCK, AS ONE NUMBER (acrobot 78759, 78764). The first-24-hours check after the shop opens has to
 * know it, but the list (`GET /webshop-mail-outbox`) carries addresses and sits behind SETTINGS_MANAGE, which the fleet's account
 * does not have. So this answers the count and nothing else: no address, no order, no error text. Behind the same permission as the
 * other webshop health readers (`health/parcel-status-sync`), not public, and it changes nothing.
 *
 * AN UNREADABLE QUEUE IS NOT ZERO: the service turns the webshop's refusal into a 503, and an answer without a count is a 503 too,
 * because a "0" here is read as "every mail went out".
 */
@Controller("health/webshop-mail-outbox")
export class WebshopMailOutboxHealthController {
  constructor(private readonly outbox: WebshopMailOutboxService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.INVENTORY_VIEW)
  async status(): Promise<WebshopMailOutboxHealth> {
    const { count } = await this.outbox.stuck();
    if (!Number.isInteger(count) || count < 0)
      throw new ServiceUnavailableException(
        "A webshop levél-sora nem mondta meg, hány levél akadt el.",
      );
    return { stuck: count };
  }
}
