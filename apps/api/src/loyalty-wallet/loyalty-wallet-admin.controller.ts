import {
  Controller,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";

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

  /**
   * A VEVŐ WALLET-LETÖLTŐ LINKJEINEK VISSZAVONÁSA (B56, task b56-wallet-visszavonas; acrobot 67121): a vevő link-verziója egyet nő, minden
   * eddig kiadott link (a levélben lévők is) 404-et ad, az ezután kiadottak élnek. A telepített Apple és Google pass-okat nem érinti. Az
   * új link kiadása NEM növel (`forCustomer` olvasó hívás maradt): egy újraküldés nem öli meg a még meg nem nyitott korábbi levelet.
   * A vevők kezelői hívhatják; a művelet naplóba kerül.
   */
  @Post("customers/:customerId/revoke-links")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  async revokeLinks(
    @Param("customerId") customerId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const version = await this.wallet.revokeLinks(customerId, user.id);
    if (version === null) throw new NotFoundException("Nincs ilyen vevő.");
    return { revoked: true, walletLinkVersion: version };
  }
}
