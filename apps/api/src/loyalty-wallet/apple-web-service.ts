import { createHash } from "node:crypto";

import { Inject, Injectable, Logger, Optional } from "@nestjs/common";

import { applePassAuthorized } from "./apple-pass-auth.js";
import { AppleRegistrationsRepository } from "./apple-registrations.repository.js";
import type { WalletCustomerRow } from "./loyalty-wallet.repository.js";
import {
  loadWalletConfig,
  type LoyaltyWalletConfig,
} from "./loyalty-wallet.config.js";
import {
  LOYALTY_WALLET_CONFIG,
  LoyaltyWalletLinks,
} from "./loyalty-wallet.service.js";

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

/**
 * THE DEVICES ONE PASS KEEPS (barracuda's outer-surface review, 2026-12-03, point 7): the pass token lets its holder register any number
 * of made-up devices, and every one is a push after each card change. Past this many the OLDEST registration goes, not the new one: a
 * refused registration is silent on the phone (the Wallet does not retry it and the customer is not told), so a full list would lock
 * out the customer's NEW phone, while the oldest row is the likeliest to be a phone they no longer use. Ten covers a family's devices.
 */
export const APPLE_DEVICES_PER_PASS = 10;
const PUSH_TOKEN = /^[A-Za-z0-9+/=_-]{16,256}$/;

@Injectable()
export class AppleWebService {
  private readonly logger = new Logger(AppleWebService.name);
  private readonly config: LoyaltyWalletConfig;

  constructor(
    private readonly store: AppleRegistrationsRepository,
    /** Builds the pass and its version: the update serves exactly what the first download gave. */
    private readonly passes: LoyaltyWalletLinks,
    @Optional() @Inject(LOYALTY_WALLET_CONFIG) config?: LoyaltyWalletConfig,
  ) {
    this.config = config ?? loadWalletConfig();
  }

  /** The common gate: the switch, the Apple setup, the pass type, then the token; returns the customer's id or the refusing outcome. */
  private async gate(
    passTypeId: string,
    serial: string,
    authorization: string | undefined,
  ): Promise<{ customer: WalletCustomerRow } | AppleRegistrationOutcome> {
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
    const customer = await this.store.customerBySerial(serial);
    return customer ? { customer } : "not-found";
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
    const { created, evicted } = await this.store.register(
      gate.customer.id,
      input.deviceLibraryIdentifier,
      input.pushToken,
      APPLE_DEVICES_PER_PASS,
    );
    if (evicted > 0)
      this.logger.warn(
        `Apple Wallet: egy kártyán ${APPLE_DEVICES_PER_PASS} eszköz felett ${evicted} legrégebbi regisztráció törölve`,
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
      gate.customer.id,
      input.deviceLibraryIdentifier,
    );
    return removed ? "removed" : "not-registered";
  }

  /** The common gate of the two calls that carry no pass token (the list): the switch, the setup and the pass type. */
  private open(passTypeId: string): boolean {
    return (
      this.config.enabled &&
      this.config.linkSecret.length >= 32 &&
      this.config.apple !== null &&
      passTypeId === this.config.apple.passTypeId
    );
  }

  /**
   * THE LIST OF UPDATABLE PASSES (`GET .../registrations/{passTypeId}?passesUpdatedSince=`). Per the reference it carries no pass token
   * (only the device and pass type), and answers 200 with `{serialNumbers, lastUpdated}` or 204.
   *
   * THE TAG IS A DIGEST, NOT A TIME: `lastUpdated` is a hash of the versions of every pass this device holds (each version a hash of the
   * pass's content). The device sends it back as `passesUpdatedSince`; when it still equals today's, nothing changed (204), otherwise
   * the device's passes are listed and it fetches them. That over-lists when only one of several passes changed (the device re-fetches
   * the others, harmlessly), and it sees what a timestamp cannot: a text or image that was REMOVED. The reference calls the value
   * "a tag", and does not say it must be a time; a device that treated it as one is NOT measured (no device here).
   */
  async updatedPasses(input: {
    deviceLibraryIdentifier: string;
    passTypeId: string;
    since: string | undefined;
  }): Promise<
    | { serialNumbers: string[]; lastUpdated: string }
    | "none"
    | "not-found"
    | "bad-request"
  > {
    if (!this.open(input.passTypeId)) return "not-found";
    if (!DEVICE_ID.test(input.deviceLibraryIdentifier)) return "bad-request";
    const customers = await this.store.customersOfDevice(
      input.deviceLibraryIdentifier,
    );
    // an unknown device (the call carries no token, the id is the caller's): 204 before anything about the passes is read
    if (customers.length === 0) return "none";
    const tags = await this.passes.applePassTags(customers);
    const serials = [...tags.keys()].sort();
    if (serials.length === 0) return "none";
    const lastUpdated = createHash("sha256")
      .update(
        serials.map((serial) => `${serial}:${tags.get(serial)}`).join("\n"),
      )
      .digest("hex")
      .slice(0, 16);
    if (input.since === lastUpdated) return "none";
    return { serialNumbers: serials, lastUpdated };
  }

  /** THE UPDATED PASS (`GET /v1/passes/{passTypeId}/{serial}`), the same bytes the first download gives; the pass token is the authorization. */
  async updatedPass(input: {
    passTypeId: string;
    serial: string;
    authorization: string | undefined;
  }): Promise<Buffer | "unauthorized" | "not-found"> {
    const gate = await this.gate(
      input.passTypeId,
      input.serial,
      input.authorization,
    );
    if (typeof gate === "string")
      return gate === "unauthorized" ? gate : "not-found";
    return (await this.passes.buildApplePass(gate.customer)) ?? "not-found";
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
