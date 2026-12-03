import { Inject, Injectable, Logger, Optional } from "@nestjs/common";

import { LoyaltyCardChanges } from "../loyalty-card-texts/loyalty-card-changes.js";

import {
  connectApns,
  pushPassUpdates,
  type ApnsConnect,
  type ApplePushCounts,
} from "./apple-push.js";
import { AppleRegistrationsRepository } from "./apple-registrations.repository.js";
import {
  loadWalletConfig,
  type LoyaltyWalletConfig,
} from "./loyalty-wallet.config.js";
import { LOYALTY_WALLET_CONFIG } from "./loyalty-wallet.service.js";
import { pushOutcomeOf, WalletRunsRepository } from "./wallet-runs.js";

/** The APNs connection the pushes open (tests: a fake); by default HTTP/2 to APNs with the pass signer's certificate. */
export const APNS_CONNECT = Symbol("APNS_CONNECT");

/** How long the push waits after the LAST change: a run of saves (seventeen texts, a picture) is one push per device, not seventeen. */
export const APPLE_PUSH_DELAY_MS = 20_000;

export type ApplePushOutcome = ApplePushCounts | { skipped: string };

/**
 * THE APPLE WALLET PUSH AFTER A CARD CHANGE (card ec749b25, step 3; acrobot 65848). It listens to the card's change notifier
 * (`LoyaltyCardChanges`, the same one the Google class refresh follows), and after the quiet time tells every registered device
 * (`pushPassUpdates`). Only with the switch on (`LOYALTY_WALLET=on`), the base set and Apple set up; otherwise nothing is scheduled and no
 * connection is opened. A needless push is harmless (the device finds the pass unchanged), so no "real change" filter.
 */
@Injectable()
export class AppleWalletPushes {
  private readonly logger = new Logger(AppleWalletPushes.name);
  private readonly config: LoyaltyWalletConfig;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: AppleRegistrationsRepository,
    @Optional() @Inject(LOYALTY_WALLET_CONFIG) config?: LoyaltyWalletConfig,
    /** Tells when the card's wording or a picture changed. None, nothing is pushed. */
    @Optional() changes?: LoyaltyCardChanges,
    @Optional()
    @Inject(APNS_CONNECT)
    private readonly open: ApnsConnect = connectApns,
    // the outcome of each push run, for the fleet's health view (task t-20261203-wallet-egeszseg); by token
    @Optional()
    @Inject(WalletRunsRepository)
    private readonly runs: Pick<WalletRunsRepository, "record"> | null = null,
  ) {
    this.config = config ?? loadWalletConfig();
    changes?.onChange(() => this.schedule());
  }

  private get ready(): boolean {
    return (
      this.config.enabled &&
      this.config.webUrl !== "" &&
      this.config.linkSecret.length >= 32 &&
      this.config.apple !== null
    );
  }

  /** One push run now: every registered device once. Never throws. */
  async pushNow(): Promise<ApplePushOutcome> {
    const apple = this.config.apple;
    if (!this.ready || !apple)
      return { skipped: "az Apple Wallet nincs beállítva" };
    const outcome = await pushPassUpdates(apple, this.store, this.open);
    // a run with no registered device pushed nothing: it is not a run to show; the others are kept, never throwing
    if (this.runs && outcome.devices > 0)
      try {
        await this.runs.record({
          kind: "APPLE_PUSH",
          outcome: pushOutcomeOf(outcome),
          code: outcome.failures.join(",") || null,
          devices: outcome.devices,
          sent: outcome.sent,
          removed: outcome.removed,
          failed: outcome.failed,
        });
      } catch {
        this.logger.warn("Apple Wallet push: a kimenet nem tárolódott");
      }
    return outcome;
  }

  private schedule(): void {
    if (!this.ready) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pushNow().then((outcome) => {
        if ("skipped" in outcome) return;
        const line = `Apple Wallet push: ${outcome.devices} eszköz, ${outcome.sent} elküldve, ${outcome.removed} törölt regisztráció, ${outcome.failed} hiba${
          outcome.failures.length ? ` (${outcome.failures.join(", ")})` : ""
        }`;
        if (outcome.failed > 0) this.logger.warn(line);
        else this.logger.log(line);
      });
    }, APPLE_PUSH_DELAY_MS);
    // a pending timer must not keep the process alive on shutdown
    this.timer.unref?.();
  }
}
