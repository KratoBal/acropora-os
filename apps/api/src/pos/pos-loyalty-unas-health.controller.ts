import { Controller, Get, Inject, Optional } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { LOYALTY_CARD_ENV } from "../loyalty-card/loyalty-card.switch.js";
import {
  PosLoyaltyUnasHealthRepository,
  summarizeLedger,
  summarizeRedemptions,
  summarizeReturnCredits,
  type UnasPointsHealth,
} from "./pos-loyalty-unas-health.js";
import { posLoyaltyUnasConfig } from "./pos-loyalty-unas.rules.js";

/**
 * A BOLTI PONT UNAS-ÍRÁSÁNAK ÁLLAPOTA, CSAK OLVASVA (kártya e184b859; acrobot 65438). A bolti pont 2026-12-03 09:26 óta élesen ír a
 * UNAS-ba, abszolút értékkel; egy ELTÉRÉS vagy egy beragadt PENDING sor eddig csak az alkalmazás naplójában látszott, azt pedig a
 * flotta nem olvassa. Itt darabszámok, idők és az eladás azonosítója: vevő e-mail-címe, neve és UNAS-azonosítója nincs a válaszban,
 * a jóváhagyás szövege sem (csak az, hogy meg van-e adva). Nem ír, nem indít semmit. A flotta szkriptje (acroveliq) ebből ad egy
 * OK vagy RIASZT sort.
 */
@Controller("health/pos-loyalty-unas")
export class PosLoyaltyUnasHealthController {
  constructor(
    private readonly rows: PosLoyaltyUnasHealthRepository,
    @Optional()
    @Inject(LOYALTY_CARD_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  async status(): Promise<UnasPointsHealth> {
    const now = new Date();
    const config = posLoyaltyUnasConfig(this.environment);
    const [accruals, reversals, redemptions, returnCredits] = await Promise.all(
      [
        this.rows.accruals(now),
        this.rows.reversals(now),
        this.rows.redemptions(),
        this.rows.returnCredits(),
      ],
    );
    return {
      generatedAt: now.toISOString(),
      switches: {
        enabled: config.enabled,
        write: config.write,
        approvalSet: config.approval !== null,
        percent: config.percent,
        redeem: config.redeem,
      },
      accruals: summarizeLedger(accruals, now),
      reversals: summarizeLedger(reversals, now),
      redemptions: summarizeRedemptions(redemptions, now),
      returnCredits: summarizeReturnCredits(returnCredits, now),
    };
  }
}
