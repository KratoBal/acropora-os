import { Inject, Injectable, Logger, Optional } from "@nestjs/common";

import { applePassAuthorized } from "./apple-pass-auth.js";
import { AppleRegistrationsRepository } from "./apple-registrations.repository.js";
import {
  loadWalletConfig,
  type LoyaltyWalletConfig,
} from "./loyalty-wallet.config.js";
import { LOYALTY_WALLET_CONFIG } from "./loyalty-wallet.service.js";

/**
 * THE APPLE PASS WEB SERVICE, THE REGISTRATION HALF (card ec749b25). Source: Apple's PassKit Web Service reference (Register a Pass for
 * Update Notifications, Unregister a Pass, Log a Message), read from the developer documentation pages.
 *
 * WHAT IT ANSWERS, per the reference: register 201 (new) or 200 (already registered), unregister 200, both 401 for a wrong
 * `ApplePass` token. Everything the reference does not name is chosen here, and said: a switch that is off, no Apple setup, another
 * Pass Type ID or an unknown / archived customer is 404; a malformed device or push token is 400. The token is checked BEFORE the
 * database is read, so a caller without it learns nothing about which serials exist.
 *
 * WHAT IT DOES NOT DO YET: nothing reaches it until the pass carries `webServiceURL` (the next PR), so merging this changes no card.
 * The token shapes are bounded, not Apple's exact format (the reference does not state one; a push token is hex in practice): wide
 * enough not to refuse a real device, narrow enough to be safe in the APNs path the push PR builds from it.
 */
export type AppleRegistrationOutcome =
  | "created"
  | "exists"
  | "removed"
  | "not-registered"
  | "unauthorized"
  | "not-found"
  | "bad-request";

const DEVICE_ID = /^[A-Za-z0-9._:-]{8,128}$/;
const PUSH_TOKEN = /^[A-Za-z0-9+/=_-]{16,256}$/;

@Injectable()
export class AppleWebService {
  private readonly logger = new Logger(AppleWebService.name);
  private readonly config: LoyaltyWalletConfig;

  constructor(
    private readonly store: AppleRegistrationsRepository,
    @Optional() @Inject(LOYALTY_WALLET_CONFIG) config?: LoyaltyWalletConfig,
  ) {
    this.config = config ?? loadWalletConfig();
  }

  /** The common gate: the switch, the Apple setup, the pass type, then the token; returns the customer's id or the refusing outcome. */
  private async gate(
    passTypeId: string,
    serial: string,
    authorization: string | undefined,
  ): Promise<{ customerId: string } | AppleRegistrationOutcome> {
    const apple = this.config.apple;
    if (
      !this.config.enabled ||
      this.config.linkSecret.length < 32 ||
      !apple ||
      passTypeId !== apple.passTypeId
    )
      return "not-found";
    if (!applePassAuthorized(this.config.linkSecret, serial, authorization))
      return "unauthorized";
    const customerId = await this.store.customerIdBySerial(serial);
    return customerId ? { customerId } : "not-found";
  }

  async register(input: {
    deviceLibraryIdentifier: string;
    passTypeId: string;
    serial: string;
    authorization: string | undefined;
    pushToken: unknown;
  }): Promise<AppleRegistrationOutcome> {
    const gate = await this.gate(
      input.passTypeId,
      input.serial,
      input.authorization,
    );
    if (typeof gate === "string") return gate;
    if (
      !DEVICE_ID.test(input.deviceLibraryIdentifier) ||
      typeof input.pushToken !== "string" ||
      !PUSH_TOKEN.test(input.pushToken)
    )
      return "bad-request";
    const created = await this.store.register(
      gate.customerId,
      input.deviceLibraryIdentifier,
      input.pushToken,
    );
    return created ? "created" : "exists";
  }

  async unregister(input: {
    deviceLibraryIdentifier: string;
    passTypeId: string;
    serial: string;
    authorization: string | undefined;
  }): Promise<AppleRegistrationOutcome> {
    const gate = await this.gate(
      input.passTypeId,
      input.serial,
      input.authorization,
    );
    if (typeof gate === "string") return gate;
    if (!DEVICE_ID.test(input.deviceLibraryIdentifier)) return "bad-request";
    const removed = await this.store.unregister(
      gate.customerId,
      input.deviceLibraryIdentifier,
    );
    return removed ? "removed" : "not-registered";
  }

  /**
   * The device's error log (`POST /v1/log`, no authentication in the reference). The text is the device's, so it is bounded and has no
   * control characters before it reaches our log; it is a diagnostic, never an instruction.
   */
  log(body: unknown): number {
    const logs = (body as { logs?: unknown } | null)?.logs;
    if (!Array.isArray(logs)) return 0;
    let written = 0;
    for (const entry of logs.slice(0, 20)) {
      if (typeof entry !== "string") continue;
      // eslint-disable-next-line no-control-regex
      const line = entry.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500);
      this.logger.warn(`Apple Wallet eszköznapló: ${line}`);
      written += 1;
    }
    return written;
  }
}
