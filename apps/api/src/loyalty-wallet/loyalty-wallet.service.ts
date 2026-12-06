import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  Optional,
} from "@nestjs/common";
import { LOYALTY_CARD_TEXT_DEFAULTS } from "@acropora/types";

import { LoyaltyCardChanges } from "../loyalty-card-texts/loyalty-card-changes.js";
import { LoyaltyCardImagesService } from "../loyalty-card-texts/loyalty-card-images.service.js";
import { LoyaltyCardTextsService } from "../loyalty-card-texts/loyalty-card-texts.service.js";

import { createHash } from "node:crypto";

import {
  buildPkpass,
  isLatin1,
  passJson,
  passLogoPng,
  type PassWebService,
} from "./apple-pass.js";
import { applePassAuthToken } from "./apple-pass-auth.js";
import {
  certificateExpiry,
  type AppleCertificateExpiry,
} from "./certificate-expiry.js";
import { WalletRunsRepository } from "./wallet-runs.js";
import {
  GoogleAccessTokens,
  updateLoyaltyClass,
  type ClassUpdateOutcome,
  type WalletFetch,
} from "./google-class-update.js";
import { googleLoyaltyClass, googleSaveUrl } from "./google-pass.js";
import {
  loadWalletConfig,
  type LoyaltyWalletConfig,
} from "./loyalty-wallet.config.js";
import {
  LoyaltyWalletRepository,
  type WalletCustomerRow,
  type WalletLinkCustomerRow,
} from "./loyalty-wallet.repository.js";
import {
  signWalletLink,
  verifyWalletLink,
  type WalletPlatform,
} from "./wallet-link.js";

export const LOYALTY_WALLET_CONFIG = Symbol("LOYALTY_WALLET_CONFIG");
/** A Wallet-hívások hálózata (teszt: hamis); alapból a `fetch`. */
export const LOYALTY_WALLET_FETCH = Symbol("LOYALTY_WALLET_FETCH");

/**
 * Hány másodpercet vár a frissítés az UTOLSÓ változás után: egy mentéssorozat (a kártya tizenhét szövege, egy kép cseréje és törlése) egy
 * frissítést kapjon, ne tizenhetet.
 */
export const GOOGLE_REFRESH_DELAY_MS = 20_000;

/** A frissítés kimenete, naplóhoz és tesztnek: az osztály nincs beállítva (nincs Google), vagy a Google válasza. */
export type GoogleRefreshOutcome =
  ClassUpdateOutcome | { status: "skipped"; reason: string };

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
export class LoyaltyWalletLinks implements OnApplicationBootstrap {
  private readonly logger = new Logger(LoyaltyWalletLinks.name);
  private readonly config: LoyaltyWalletConfig;

  constructor(
    private readonly repository: LoyaltyWalletRepository,
    @Optional() @Inject(LOYALTY_WALLET_CONFIG) config?: LoyaltyWalletConfig,
    /** The card's wording (the staff's override over the text of today); none, the text of today. */
    @Optional() private readonly cardTexts?: LoyaltyCardTextsService,
    /** The card's optional Wallet images (55864e4c); none, the passes look as they did. */
    @Optional() private readonly cardImages?: LoyaltyCardImagesService,
    /** Tells when the card's wording or an image changed: the issued Google cards are then refreshed. None, they are not. */
    @Optional() changes?: LoyaltyCardChanges,
    @Optional()
    @Inject(LOYALTY_WALLET_FETCH)
    private readonly fetchImpl: WalletFetch = (url, init) => fetch(url, init),
    // the outcome of each refresh, for the fleet's health view (task t-20261203-wallet-egeszseg); by token, like the other optional ones
    @Optional()
    @Inject(WalletRunsRepository)
    private readonly runs: Pick<WalletRunsRepository, "record"> | null = null,
  ) {
    this.config = config ?? loadWalletConfig();
    if (this.config.enabled && this.config.problems.length > 0)
      this.logger.warn(`Wallet beállítás: ${this.config.problems.join("; ")}`);
    this.tokens = this.config.google
      ? new GoogleAccessTokens(this.config.google, this.fetchImpl)
      : null;
    changes?.onChange(() => this.scheduleGoogleRefresh());
  }

  private readonly tokens: GoogleAccessTokens | null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * A MÁR KIADOTT GOOGLE KÁRTYÁK FRISSÍTÉSE (kártya ec749b25): az osztály teljes cseréje a mostani szöveggel és képpel (`google-class-update.ts`).
   * Soha nem dob; a kimenetnek neve van. Kapcsoló nélkül, Google-beállítás nélkül vagy hiányos alapnál nem hív semmit (`skipped`).
   */
  async refreshGoogleClass(
    now: Date = new Date(),
  ): Promise<GoogleRefreshOutcome> {
    const outcome = await this.runGoogleRefresh(now);
    // the outcome is kept for the health view; a `skipped` (not set up) is not a run, and a failure to keep it never touches the refresh
    if (outcome.status !== "skipped") await this.keepRun(outcome);
    return outcome;
  }

  /** The outcome's name and short code (a status or a fixed reason, never the provider's text), kept without ever throwing. */
  private async keepRun(
    outcome: Exclude<GoogleRefreshOutcome, { status: "skipped" }>,
  ): Promise<void> {
    if (!this.runs) return;
    try {
      await this.runs.record({
        kind: "GOOGLE_CLASS",
        outcome: outcome.status,
        code:
          outcome.status === "rejected"
            ? `HTTP_${outcome.http}`
            : outcome.status === "failed"
              ? outcome.reason
              : null,
      });
    } catch {
      this.logger.warn("Google osztály-frissítés: a kimenet nem tárolódott");
    }
  }

  /** The switch is on and the base is set (the health view's "walletEnabled"). */
  walletEnabled(): boolean {
    return this.ready;
  }

  /** Google ready: the switch, the base and Google fully configured (the health view's "configured"). */
  googleReady(): boolean {
    return this.ready && this.config.google !== null;
  }

  private async runGoogleRefresh(now: Date): Promise<GoogleRefreshOutcome> {
    const google = this.config.google;
    if (!this.ready || !google || !this.tokens)
      return { status: "skipped", reason: "a Google Wallet nincs beállítva" };
    try {
      const body = googleLoyaltyClass(
        google,
        `${this.config.webUrl}/api/public/loyalty-wallet/logo.png`,
        await this.texts(),
        await this.heroUrl(),
      );
      return await updateLoyaltyClass(this.tokens, this.fetchImpl, body, now);
    } catch {
      return { status: "failed", reason: "az osztály összeállítása elhasalt" };
    }
  }

  /** Egy változás után, késleltetve: az utolsó változás után `GOOGLE_REFRESH_DELAY_MS`-sal fut, a naplóba írja a kimenetet. */
  /**
   * ONE REFRESH AFTER EVERY START (barracuda, #3188; acrobot 65827): the quiet-time timer lives in memory, so a change saved shortly before a
   * restart (a deploy) would never reach the issued cards. With Google set up, the start schedules one refresh the same way a change does
   * (after the quiet time, not in the boot's way); without it, nothing.
   */
  onApplicationBootstrap(): void {
    if (this.ready && this.config.google) this.scheduleGoogleRefresh();
  }

  private scheduleGoogleRefresh(): void {
    if (!this.config.google) return;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshGoogleClass().then((outcome) => {
        const detail =
          outcome.status === "rejected"
            ? ` (HTTP ${outcome.http})`
            : outcome.status === "failed" || outcome.status === "skipped"
              ? ` (${outcome.reason})`
              : "";
        const line = `Google osztály-frissítés: ${outcome.status}${detail}`;
        if (outcome.status === "updated" || outcome.status === "not_found")
          this.logger.log(line);
        else this.logger.warn(line);
      });
    }, GOOGLE_REFRESH_DELAY_MS);
    // a függő időzítő nem tarthatja életben a folyamatot (leálláskor)
    this.refreshTimer.unref?.();
  }

  /** A kapcsoló BE van és az alap (cím, link-titok) rendben: különben semmi nem készül. */
  private get ready(): boolean {
    return (
      this.config.enabled &&
      this.config.webUrl !== "" &&
      this.config.linkSecret.length >= 32
    );
  }

  /**
   * The Apple pass can be issued here: the switch is on, the base is set and Apple is fully configured. The card mail's re-send asks
   * first, because it tells the customer to add the card again through a button that is not there without it (barracuda, #3194).
   */
  appleReady(): boolean {
    return this.ready && this.config.apple !== null;
  }

  /**
   * The Apple certificates' expiry dates for the health view (task wallet-tanusitvany-lejarat): null when Apple is not set up. Read from the
   * PEMs loaded at start, so a renewed file takes effect with the restart, the same as the signing itself.
   */
  appleCertificateExpiry(
    now: Date = new Date(),
  ): AppleCertificateExpiry | null {
    const apple = this.config.apple;
    if (!this.ready || !apple) return null;
    return {
      signer: certificateExpiry(apple.signerCertPem, now),
      wwdr: certificateExpiry(apple.wwdrPem, now),
    };
  }

  private link(
    platform: WalletPlatform,
    customerId: string,
    version: number,
    now: Date,
  ): string {
    const token = signWalletLink(this.config.linkSecret, {
      customerId,
      platform,
      version,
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
          ? this.link("apple", customer.id, customer.walletLinkVersion, now)
          : null,
      google: this.config.google
        ? this.link("google", customer.id, customer.walletLinkVersion, now)
        : null,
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
    const hero = await this.cardImages?.digest("google-hero");
    return hero
      ? `${this.config.webUrl}/api/public/loyalty-wallet/hero.png?v=${hero.slice(0, 16)}`
      : null;
  }

  /** A link tartalma és a vevő, vagy null (hamis, lejárt, más platform, megszűnt vevő): a hívó mindegyikre ugyanazt a 404-et adja. */
  private async resolve(
    token: string,
    platform: WalletPlatform,
    now: Date,
  ): Promise<WalletLinkCustomerRow | null> {
    if (!this.ready) return null;
    const claims = verifyWalletLink(this.config.linkSecret, token, now);
    if (!claims || claims.platform !== platform) return null;
    const customer = await this.repository.customer(claims.customerId);
    // B56: a link csak a vevő MOSTANI verziójával él; egy visszavonás után a régi verziójú link ugyanaz a 404, mint a hamis vagy lejárt
    if (!customer || customer.walletLinkVersion !== claims.version) return null;
    return customer;
  }

  /**
   * A VEVŐ MINDEN KIADOTT WALLET-LETÖLTŐ LINKJÉNEK VISSZAVONÁSA (B56): a link-verzió egyet nő, a régi verziójú linkek 404-et adnak,
   * az utána kiadottak élnek. A telepített pass-okat NEM érinti: az Apple pass a saját frissítő tokenjét (`applePassAuthToken`), a
   * Google a mentett objektumát használja, egyik sem a levélbeli linket. Az új verziót adja, vagy null-t (nincs ilyen vevő).
   */
  revokeLinks(customerId: string, userId: string): Promise<number | null> {
    return this.repository.bumpLinkVersion(customerId, userId);
  }

  /** The pass's update address and token (card ec749b25): the same for the first download and every update, so the token never changes. */
  private appleWebService(customer: WalletCustomerRow): PassWebService {
    return {
      url: `${this.config.webUrl}/api/public/loyalty-wallet/apple-ws`,
      authenticationToken: applePassAuthToken(
        this.config.linkSecret,
        customer.customerNumber,
      ),
    };
  }

  /**
   * THE ONE PLACE THE APPLE PASS IS BUILT: the first download and the update the Wallet fetches later both come from here, so they can
   * never differ (the strip once reached no pass because the build was written twice in spirit). Null: no Apple setup, or a serial the
   * barcode cannot carry.
   */
  async buildApplePass(
    customer: WalletCustomerRow,
    now: Date = new Date(),
  ): Promise<Buffer | null> {
    const config = this.config.apple;
    if (!config || !isLatin1(customer.customerNumber)) return null;
    // THE APPLE STRIP (55864e4c): the image the staff uploaded reaches the pass here; without this line the upload changed nothing on any
    // Apple card (found 2026-12-03 while reading the pass path for the update service: `appleStrip` had no caller)
    const strip = (await this.cardImages?.appleStrip()) ?? null;
    return buildPkpass(
      config,
      customer,
      now,
      await this.texts(),
      strip,
      this.appleWebService(customer),
    );
  }

  /**
   * THE VERSION OF A PASS, DERIVED FROM ITS CONTENT (card ec749b25): a hash of the pass.json the build would produce plus the strip's
   * digest. A timestamp could not see a text or an image that was REMOVED (the row is gone, the newest date does not move); a content
   * hash moves with every change that reaches the pass, and with none that does not (a customer's e-mail address is not in it). Keyed by
   * serial. Texts and the strip are read once for the whole batch.
   */
  async applePassTags(
    customers: WalletCustomerRow[],
  ): Promise<Map<string, string>> {
    const tags = new Map<string, string>();
    const config = this.config.apple;
    if (!config) return tags;
    const texts = await this.texts();
    // the digest only (barracuda, 2026-12-03): the list asking for these tags carries no token, and the strip's bytes are up to 4 MB
    const strip = (await this.cardImages?.digest("apple-strip")) ?? "";
    for (const customer of customers) {
      if (!isLatin1(customer.customerNumber)) continue;
      const content = passJson(
        config,
        customer,
        texts,
        this.appleWebService(customer),
      );
      tags.set(
        customer.customerNumber,
        createHash("sha256")
          .update(content)
          .update("\u0000")
          .update(strip)
          .digest("hex")
          .slice(0, 16),
      );
    }
    return tags;
  }

  async applePass(
    token: string,
    now: Date = new Date(),
  ): Promise<{ bytes: Buffer; fileName: string } | null> {
    if (!this.config.apple) return null;
    const customer = await this.resolve(token, "apple", now);
    if (!customer) return null;
    const bytes = await this.buildApplePass(customer, now);
    return bytes ? { bytes, fileName: "acropora-torzskartya.pkpass" } : null;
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
