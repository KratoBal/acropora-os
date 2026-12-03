import { Controller, HttpCode, Post } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";

/**
 * THE GOOGLE CLASS, REFRESHED BY HAND (barracuda, #3188; acrobot 65827): a refresh that failed, was rejected or never ran (a restart within
 * the quiet time) is retried only by the next change; this runs it now and answers with Google's outcome by name (`updated`, `not_found`,
 * `rejected` with the status, `failed` or `skipped` with the reason; never a secret or Google's text). The card's settings belong to the
 * settings' managers, like the card's texts.
 */
@Controller("loyalty-wallet")
export class LoyaltyWalletAdminController {
  constructor(private readonly wallet: LoyaltyWalletLinks) {}

  @Post("google-class/refresh")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  refreshGoogleClass() {
    return this.wallet.refreshGoogleClass();
  }
}
