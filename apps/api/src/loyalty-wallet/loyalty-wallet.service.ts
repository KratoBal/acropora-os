import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { LOYALTY_CARD_TEXT_DEFAULTS } from "@acropora/types";

import { LoyaltyCardImagesService } from "../loyalty-card-texts/loyalty-card-images.service.js";
import { LoyaltyCardTextsService } from "../loyalty-card-texts/loyalty-card-texts.service.js";

import { buildPkpass, isLatin1, passLogoPng } from "./apple-pass.js";
import { googleSaveUrl } from "./google-pass.js";
import {
  loadWalletConfig,
  type LoyaltyWalletConfig,
} from "./loyalty-wallet.config.js";
import {
  LoyaltyWalletRepository,
  type WalletCustomerRow,
} from "./loyalty-wallet.repository.js";
import {
  signWalletLink,
  verifyWalletLink,
  type WalletPlatform,
} from "./wallet-link.js";

export const LOYALTY_WALLET_CONFIG = Symbol("LOYALTY_WALLET_CONFIG");

/** A két link a vevő levelébe: platformonként `null`, ha az nincs beállítva. */
export interface WalletLinks {
  apple: string | null;
  google: string | null;
}

/**
 * A HŰSÉGKÁRTYA WALLET-JE (e295215d, 5. szelet). A szerződés a levélnek (nautilus 2. szelete): `forCustomer(osCustomerId)` két teljes https
 * linket ad, vagy `null`-t, ha a kapcsoló ki van (alapból ki), a vevő nincs vagy archivált, vagy egyik platform sincs beállítva. A linkek
 * aláírt, lejáró, vevőhöz és platformhoz kötött címek egy nyilvános végpontra; a pass-t ott állítjuk össze, nem a levél küldésekor.
 */
@Injectable()
export class LoyaltyWalletLinks {
  private readonly logger = new Logger(LoyaltyWalletLinks.name);
  private readonly config: LoyaltyWalletConfig;

  constructor(
    private readonly repository: LoyaltyWalletRepository,
    @Optional() @Inject(LOYALTY_WALLET_CONFIG) config?: LoyaltyWalletConfig,
    /** The card's wording (the staff's override over the text of today); none, the text of today. */
    @Optional() private readonly cardTexts?: LoyaltyCardTextsService,
    /** The card's optional Wallet images (55864e4c); none, the passes look as they did. */
    @Optional() private readonly cardImages?: LoyaltyCardImagesService,
  ) {
    this.config = config ?? loadWalletConfig();
    if (this.config.enabled && this.config.problems.length > 0)
      this.logger.warn(`Wallet beállítás: ${this.config.problems.join("; ")}`);
  }

  /** A kapcsoló BE van és az alap (cím, link-titok) rendben: különben semmi nem készül. */
  private get ready(): boolean {
    return (
      this.config.enabled &&
      this.config.webUrl !== "" &&
      this.config.linkSecret.length >= 32
    );
  }

  private link(
    platform: WalletPlatform,
    customerId: string,
    now: Date,
  ): string {
    const token = signWalletLink(this.config.linkSecret, {
      customerId,
      platform,
      expires:
        Math.floor(now.getTime() / 1000) + this.config.linkTtlDays * 86_400,
    });
    return `${this.config.webUrl}/api/public/loyalty-wallet/${platform}/${token}`;
  }

  async forCustomer(
    osCustomerId: string,
    now: Date = new Date(),
  ): Promise<WalletLinks | null> {
    if (!this.ready) return null;
    const customer = await this.repository.customer(osCustomerId);
    if (!customer?.customerNumber) return null;
    const links: WalletLinks = {
      apple:
        this.config.apple && isLatin1(customer.customerNumber)
          ? this.link("apple", customer.id, now)
          : null,
      google: this.config.google ? this.link("google", customer.id, now) : null,
    };
    return links.apple || links.google ? links : null;
  }

  private texts() {
    return (
      this.cardTexts?.resolved() ?? Promise.resolve(LOYALTY_CARD_TEXT_DEFAULTS)
    );
  }

  /** The Google hero image's public address (the content's hash in the query breaks the cache when it is replaced), or null. */
  private async heroUrl(): Promise<string | null> {
    const hero = await this.cardImages?.content("google-hero");
    return hero
      ? `${this.config.webUrl}/api/public/loyalty-wallet/hero.png?v=${hero.sha256.slice(0, 16)}`
      : null;
  }

  /** A link tartalma és a vevő, vagy null (hamis, lejárt, más platform, megszűnt vevő): a hívó mindegyikre ugyanazt a 404-et adja. */
  private async resolve(
    token: string,
    platform: WalletPlatform,
    now: Date,
  ): Promise<WalletCustomerRow | null> {
    if (!this.ready) return null;
    const claims = verifyWalletLink(this.config.linkSecret, token, now);
    if (!claims || claims.platform !== platform) return null;
    return this.repository.customer(claims.customerId);
  }

  async applePass(
    token: string,
    now: Date = new Date(),
  ): Promise<{ bytes: Buffer; fileName: string } | null> {
    const config = this.config.apple;
    if (!config) return null;
    const customer = await this.resolve(token, "apple", now);
    if (!customer || !isLatin1(customer.customerNumber)) return null;
    // THE APPLE STRIP (55864e4c): the image the staff uploaded reaches the pass here; without this line the upload changed nothing on any
    // Apple card (found 2026-12-03 while reading the pass path for the update service: `appleStrip` had no caller)
    const strip = (await this.cardImages?.appleStrip()) ?? null;
    const bytes = await buildPkpass(
      config,
      customer,
      now,
      await this.texts(),
      strip,
    );
    return { bytes, fileName: "acropora-torzskartya.pkpass" };
  }

  /** A Google mentés-link, amire a végpont átirányít, vagy null. */
  async googleUrl(
    token: string,
    now: Date = new Date(),
  ): Promise<string | null> {
    const config = this.config.google;
    if (!config) return null;
    const customer = await this.resolve(token, "google", now);
    if (!customer) return null;
    return googleSaveUrl(config, customer, {
      origin: this.config.webUrl,
      logoUrl: `${this.config.webUrl}/api/public/loyalty-wallet/logo.png`,
      now,
      texts: await this.texts(),
      heroUrl: await this.heroUrl(),
    });
  }

  /** The hero image's PNG (Google fetches it from a public address), or null: no switch, no Google setup or no image. */
  async heroImage(): Promise<Uint8Array | null> {
    if (!this.ready || !this.config.google) return null;
    return (await this.cardImages?.content("google-hero"))?.bytes ?? null;
  }

  /** A logó png-je: a Google a programLogo-t nyilvános címről tölti le. Kapcsoló nélkül nincs. */
  async logo(): Promise<Buffer | null> {
    return this.ready && this.config.google ? passLogoPng() : null;
  }
}
