import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Optional,
  Query,
} from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { LoyaltyWalletLinks } from "../loyalty-wallet/loyalty-wallet.service.js";
import {
  summarizeWallet,
  type WalletHealth,
} from "../loyalty-wallet/wallet-health.js";
import { WalletRunsRepository } from "../loyalty-wallet/wallet-runs.js";
import { LoyaltyCardWalletHealthQueryDto } from "./loyalty-card-wallet-health.dto.js";
import {
  WALLET_REFRESH_CLAIM_MINUTES,
  LoyaltyCardRefreshService,
} from "./loyalty-card-refresh.service.js";
import { LOYALTY_CARD_ENV, loyaltyCardOn } from "./loyalty-card.switch.js";
import { LoyaltyCardRepository } from "./loyalty-card.repository.js";

/** The window the settings panel opens with (acrobot 65936): from the live card's switch-on to the end of the update release's install. */
export const WALLET_HEALTH_DEFAULT_FROM = "2026-12-03T08:26:00.000Z";
export const WALLET_HEALTH_DEFAULT_BEFORE = "2026-12-03T15:45:18.000Z";

/**
 * THE WALLET CHAIN, READ-ONLY (task t-20261203-wallet-egeszseg, card ec749b25; acrobot 65997): the fleet sees from here, with no real card,
 * whether the live Wallet works: the switches, the Google class's last refresh, the Apple registrations and push runs, the old cards the
 * settings panel counts, and the re-sent card mails by state. Counts, times and outcome names only: no customer data, and no provider
 * text. Writes nothing and calls nobody (the Google class state is the LAST REFRESH's outcome, not a call to Google). The pattern of
 * `GET /health/pos-loyalty-unas`.
 */
@Controller("health/wallet")
export class LoyaltyCardWalletHealthController {
  constructor(
    private readonly runs: WalletRunsRepository,
    private readonly cards: LoyaltyCardRepository,
    private readonly refresh: LoyaltyCardRefreshService,
    @Optional()
    @Inject(LoyaltyWalletLinks)
    private readonly wallet: Pick<
      LoyaltyWalletLinks,
      "appleReady" | "googleReady" | "walletEnabled" | "appleCertificateExpiry"
    > | null = null,
    @Optional()
    @Inject(LOYALTY_CARD_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  async status(
    @Query() query: LoyaltyCardWalletHealthQueryDto,
  ): Promise<WalletHealth> {
    const now = new Date();
    const from = new Date(query.from ?? WALLET_HEALTH_DEFAULT_FROM);
    const before = new Date(query.before ?? WALLET_HEALTH_DEFAULT_BEFORE);
    if (from.getTime() >= before.getTime())
      throw new BadRequestException("A kezdet a határ előtt legyen.");
    const [facts, oldCards, refreshMail] = await Promise.all([
      this.runs.facts(now),
      this.refresh.counts(from, before),
      this.cards.refreshMailStates(
        new Date(now.getTime() - WALLET_REFRESH_CLAIM_MINUTES * 60_000),
      ),
    ]);
    return summarizeWallet({
      now,
      switches: {
        loyaltyCard: loyaltyCardOn(this.environment),
        walletEnabled: this.wallet?.walletEnabled() ?? false,
        appleReady: this.wallet?.appleReady() ?? false,
        googleReady: this.wallet?.googleReady() ?? false,
      },
      facts,
      appleCertificates: this.wallet?.appleCertificateExpiry(now) ?? null,
      oldCards: {
        from: oldCards.from,
        before: oldCards.before,
        candidates: oldCards.candidates,
        customersInWindow: oldCards.customersInWindow,
        withRegisteredDevice: oldCards.withRegisteredDevice,
        mailedAfter: oldCards.mailedAfter,
        alreadyResent: oldCards.alreadyResent,
      },
      refreshMail,
    });
  }
}
