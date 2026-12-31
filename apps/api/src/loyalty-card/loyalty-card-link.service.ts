import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";

import type {
  LoyaltyCardLinkSource,
  LoyaltyCardRequestResult,
} from "@acropora/types";

import {
  MedusaConfigurationError,
  medusaClientFromEnvironment,
  type MedusaAdminClient,
  type MedusaCustomerRef,
} from "../integrations/medusa/medusa-admin.client.js";
import { hasConfirmedAddress } from "../integrations/medusa/medusa-customer-address.js";
import { MedusaConnectionError } from "../integrations/medusa/medusa-connection.types.js";
import { MedusaCredentialProvider } from "../integrations/medusa/medusa-credential.provider.js";
import { LoyaltyCardTextsService } from "../loyalty-card-texts/loyalty-card-texts.service.js";
import { LoyaltyWalletLinks } from "../loyalty-wallet/loyalty-wallet.service.js";
import {
  LOYALTY_CARD_OFF_MESSAGE,
  loyaltyCardOn,
} from "./loyalty-card.switch.js";
import { posLoyaltyUnasConfig } from "../pos/pos-loyalty-unas.rules.js";
import {
  MAIL_SENDER,
  type MailSender,
} from "../notifications/mail/mail.port.js";
import {
  TICKET_MAIL_ENV,
  TicketMailError,
} from "../notifications/mail/gmail-mail.sender.js";
import {
  loyaltyCardMail,
  loyaltyCardMailFrom,
  loyaltyCardQrPng,
} from "./loyalty-card-mail.js";
import {
  LoyaltyCardRepository,
  type LoyaltyCardCustomer,
} from "./loyalty-card.repository.js";

export interface LoyaltyCardLink {
  medusaCustomerId: string;
  source: LoyaltyCardLinkSource;
}

/** The step of the card mail that failed: the QR image, or building and sending the mail. */
export type LoyaltyCardMailStage = "qr" | "mail";

/** A failure's kind without its text: the mail sender's code (`TICKET_MAIL_...`), or the error's name. */
export function failureKind(error: unknown): string {
  if (error instanceof TicketMailError) return error.code.slice(0, 80);
  if (error instanceof Error) return error.name.slice(0, 80);
  return "unknown";
}

/**
 * AZ OS-VEVŐ WEBSHOP-VEVŐJE A TÖRZSKÁRTYÁHOZ (task t-20261202-torzskartya, kártya e295215d; acrobot 64894, Balázs „közös
 * egyenleg”). A pont a webshop főkönyvében él, a webshop-vevőhöz kötve, tehát a bolti vevőnek is kell egy webshop-vevő:
 *
 *   1. ha az OS-vevő már össze van kötve (`CustomerExternalAccount`, MEDUSA), az;
 *   2. különben a webshop vevője ugyanazzal az e-mail-címmel: a regisztrált (`has_account`), akinek a címét a webshop
 *      megerősítettnek ismeri (`hasConfirmedAddress`), ha pontosan egy van; a meg nem erősített fiók olyan, mintha nem lenne; ha nincs
 *      regisztrált, a vendég-vevő (a legkisebb azonosítójú, hogy két hívás ugyanazt válassza); két regisztrált: nem dönt (409);
 *   3. ha nincs ilyen, az OS létrehozza, fiók és jelszó nélkül, csak az e-mail-címmel (kisbetűvel, ahogy a webshop is tárolja).
 *
 * A Medusa e-mail-szűrője pontos egyezés, ezért az eredeti és a kisbetűs alakkal is keres. Egy később regisztráló vevő a Medusában
 * ÚJ vevő lesz (commerce `credit-order-accrual.ts`), az egyenleg átvezetése külön szelet (acrobot 64904-es kérdés).
 *
 * A már MÁSIK OS-vevőhöz kötött webshop-vevőt soha nem veszi el (409). E-mail-cím nélküli vevőnek nincs kártya (400).
 */
@Injectable()
export class LoyaltyCardLinkService {
  private readonly logger = new Logger(LoyaltyCardLinkService.name);

  constructor(
    private readonly repository: LoyaltyCardRepository,
    private readonly credentials: MedusaCredentialProvider,
    @Inject(MAIL_SENDER) private readonly mail: MailSender,
    @Optional()
    private readonly clientFactory: (
      apiKey: string,
    ) => MedusaAdminClient = medusaClientFromEnvironment,
    @Optional()
    @Inject(TICKET_MAIL_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    // by token, not by type: a `Pick<...> | null` parameter type leaves only `Object` for Nest, and with `@Optional()` that
    // would inject nothing, silently (the wiring spec measures it)
    @Optional()
    @Inject(LoyaltyWalletLinks)
    private readonly wallet: Pick<
      LoyaltyWalletLinks,
      "forCustomer"
    > | null = null,
    // the card's wording (e295215d, acrobot 65168): by token, for the same reason as the wallet
    @Optional()
    @Inject(LoyaltyCardTextsService)
    private readonly cardTexts: Pick<
      LoyaltyCardTextsService,
      "resolved"
    > | null = null,
  ) {}

  /**
   * A vevő kérte a kártyát: előbb a kérés kerül rögzítésre (ki, mikor, melyik címre), csak utána jön létre vagy kötődik a
   * webshop-vevő, és utána megy ki a kártya levele (vevőszám és QR). Ha az összekötés elakad (503, 409), a kérés sora marad,
   * webshop-vevő nélkül: a kérés megtörtént. Ha a levél nem megy ki (502), a kötés megmarad, a sorról a `sentAt` hiányzik, és
   * egy újabb kérés a tárolt kötéssel újraküldi.
   */
  async request(
    customerId: string,
    requestedById: string,
  ): Promise<LoyaltyCardRequestResult> {
    this.ensureOn();
    const customer = await this.customer(customerId);
    const email = this.emailOf(customer);
    const recorded = await this.repository.recordRequest({
      customerId: customer.id,
      email,
      requestedById,
    });
    /*
      UNAS MODE: NO WEBSHOP CUSTOMER (acrobot 65354, before the live release). With `POS_LOYALTY_UNAS` on, the store's points go to
      the UNAS balance, matched by the customer's e-mail address, and the webshop ledger is not used. Production's OS must not search
      or create a real customer in the webshop it points at (the TEST webshop), so the card skips the link and only mails the card:
      the number, the QR and the Wallet buttons need no webshop customer.
    */
    const link = posLoyaltyUnasConfig(this.environment).enabled
      ? null
      : await this.linkFor(customer, email);
    if (link)
      await this.repository.setRequestMedusaCustomer(
        recorded.id,
        link.medusaCustomerId,
      );
    /*
      WHICH STEP FAILED, IN THE ANSWER (acrobot 65189): the test server's log is not readable from the fleet, and the card mail
      failed there twice with the same 502. The answer names the step (`qr`: the QR image, `mail`: building or sending the mail)
      and the failure's kind (the mail sender's code, or the error's name), never its message: a message can carry an address or
      a provider's text. The log keeps the whole message, as before.
    */
    let stage: LoyaltyCardMailStage = "qr";
    try {
      const qrPng = await loyaltyCardQrPng(customer.customerNumber);
      stage = "mail";
      await this.mail.send(
        loyaltyCardMail({
          email,
          customerNumber: customer.customerNumber,
          qrPng,
          from: loyaltyCardMailFrom(this.environment),
          wallet: await this.walletLinks(customer.id),
          ...(this.cardTexts ? { texts: await this.cardTexts.resolved() } : {}),
        }),
      );
    } catch (error) {
      const kind = failureKind(error);
      this.logger.error(
        `Loyalty card mail for customer ${customer.id} (request ${recorded.id}) was not sent at ${stage} (${kind}): ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new BadGatewayException({
        statusCode: 502,
        message:
          "A webshop-vevő kötve, de a kártya levele nem ment ki. Próbáld újra; a kérés rögzítve van.",
        failure: { stage, kind },
      });
    }
    const sentAt = await this.repository.markRequestSent(recorded.id);
    return {
      requestId: recorded.id,
      requestedAt: recorded.requestedAt.toISOString(),
      sentAt: sentAt.toISOString(),
      email,
      customerNumber: customer.customerNumber,
      medusaCustomerId: link?.medusaCustomerId ?? null,
      source: link?.source ?? "unas",
    };
  }

  async medusaCustomerFor(customerId: string): Promise<LoyaltyCardLink> {
    this.ensureOn();
    const customer = await this.customer(customerId);
    return this.linkFor(customer, null);
  }

  /**
   * The Wallet buttons' links (murena #3155; off by default, then null). A Wallet failure does not stop the card: the mail goes
   * without the buttons, and the log says why.
   */
  private async walletLinks(customerId: string) {
    if (!this.wallet) return null;
    try {
      return await this.wallet.forCustomer(customerId);
    } catch (error) {
      this.logger.warn(
        `Wallet links for customer ${customerId} failed, the card goes without them: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** `LOYALTY_CARD` off (production until the release): no card, no webshop customer, nothing written (acrobot 65143). */
  private ensureOn() {
    if (!loyaltyCardOn(this.environment))
      throw new NotFoundException(LOYALTY_CARD_OFF_MESSAGE);
  }

  private async customer(customerId: string): Promise<LoyaltyCardCustomer> {
    const customer = await this.repository.customer(customerId);
    if (!customer) throw new NotFoundException("Nincs ilyen vevő.");
    return customer;
  }

  private emailOf(customer: LoyaltyCardCustomer): string {
    const email = customer.email?.trim();
    if (!email)
      throw new BadRequestException(
        "A vevőnek nincs e-mail-címe: a törzskártyát e-mailben küldjük, és a webshop is e-mail-cím szerint ismeri.",
      );
    return email;
  }

  private async linkFor(
    customer: LoyaltyCardCustomer,
    checkedEmail: string | null,
  ): Promise<LoyaltyCardLink> {
    const linked = await this.repository.linkedMedusaCustomer(customer.id);
    if (linked)
      return {
        medusaCustomerId: await this.followMerge(customer.id, linked),
        source: "linked",
      };
    const email = checkedEmail ?? this.emailOf(customer);

    const client = await this.client();
    const address = email.toLowerCase();
    const found = await client.findCustomersByEmail([
      ...new Set([email, address]),
    ]);
    const sameAddress = found.filter(
      (row) => row.email.trim().toLowerCase() === address,
    );
    const accounts = sameAddress.filter((row) => row.has_account);
    const registered = accounts.filter(hasConfirmedAddress);
    // the card stays on a guest until the address is confirmed: the shop then moves the points over, and `followMerge` the link
    if (accounts.length > registered.length)
      this.logger.log(
        `Webshop account left out of the link for ${customer.id}: address not confirmed (${accounts
          .filter((row) => !registered.includes(row))
          .map((row) => row.id)
          .join(", ")}).`,
      );
    if (registered.length > 1)
      throw new ConflictException(
        "A webshopban két regisztrált vevő is ezzel az e-mail-címmel áll: kézzel kell eldönteni, melyiké a kártya.",
      );
    const guest = [...sameAddress]
      .filter((row) => !row.has_account)
      .sort((a, b) => a.id.localeCompare(b.id))[0];
    const chosen: {
      ref: MedusaCustomerRef;
      source: LoyaltyCardLinkSource;
    } | null = registered[0]
      ? { ref: registered[0], source: "registered" }
      : guest
        ? { ref: guest, source: "guest" }
        : null;

    if (chosen) {
      const owner = await this.repository.customerOfMedusa(chosen.ref.id);
      if (owner && owner !== customer.id)
        throw new ConflictException(
          "Ez a webshop-vevő már egy másik OS-vevőhöz tartozik.",
        );
      await this.link(customer.id, chosen.ref.id);
      return { medusaCustomerId: chosen.ref.id, source: chosen.source };
    }

    // Csak az e-mail-cím és a vevőszám (acrobot 64894): név nem megy át, a webshop a regisztrációkor kéri el.
    const created = await client.createCustomer({
      email: address,
      metadata: { acropora_customer_number: customer.customerNumber },
    });
    await this.link(customer.id, created.id);
    return { medusaCustomerId: created.id, source: "created" };
  }

  private async link(customerId: string, medusaCustomerId: string) {
    const owner = await this.repository.link(customerId, medusaCustomerId);
    if (owner !== customerId)
      throw new ConflictException(
        "Ez a webshop-vevő közben egy másik OS-vevőhöz került.",
      );
  }

  /** A merge-ellenőrzés eredménye (nem összevont) ennyi ideig érvényes egy kötésre: egy POS-eladás ne kérdezzen a webshoptól minden alkalommal. */
  static readonly MERGE_CHECK_TTL_MS = 10 * 60_000;
  /** Az elakadt ütközés (a regisztrált már másik OS-vevőé) ennyi ideig nem kérdez újra: ugyanaz a 409, hívás és naplósor nélkül. */
  static readonly MERGE_TAKEN_TTL_MS = 2 * 60_000;
  /** A kiesett webshop ennyi ideig nem kérdez újra: a kötés marad a régin, és a pénztár nem vár minden keresésnél a hibára. */
  static readonly MERGE_DOWN_TTL_MS = 30_000;
  private readonly mergeLogger = new Logger(LoyaltyCardLinkService.name);
  /** webshop-vevő -> az utolsó ellenőrzés eredménye és meddig érvényes (csak a memóriában: egy újraindítás újra kérdez, ami olcsó). */
  private readonly mergeChecks = new Map<
    string,
    { until: number; kind: "clean" | "taken" | "down" }
  >();

  /**
   * A MEGLÉVŐ KÖTÉS, az összevonást követve, LÉTREHOZÁS NÉLKÜL (a POS vevő-mezőjének egyenlege ezt olvassa): az OS-vevő tárolt
   * webshop-vevője, vagy `null`, ha nincs. Ha a kötés egy vendégre mutat, amelynek a pontjait a regisztráció átvitte (`merged_into`),
   * a kötés a regisztrált vevőre kerül (lásd `followMerge`).
   */
  async existingLink(customerId: string): Promise<string | null> {
    const linked = await this.repository.linkedMedusaCustomer(customerId);
    return linked ? this.followMerge(customerId, linked) : null;
  }

  /**
   * A REGISZTRÁCIÓ ÁTVITTE A VENDÉG PONTJAIT, A KÖTÉS KÖVETI (commerce #925, kártya e295215d; acrobot 65087). A webshop a regisztrációkor a
   * vendég metaadatára `merged_into = <regisztrált vevő>` jelzést ír (és a pontot `transfer:<vendég>` sorral átvezeti), a Medusa-vevő
   * ÚJ azonosítót kap, az OS kötése viszont a régi vendég-azonosítón maradna: a következő jóváírás a vendégre menne, az egyenleg
   * pedig a vendégén látszana (nulla). Itt a kötés a regisztráltra kerül, EGY feltételes frissítéssel (ismétlés: nincs teendő).
   *
   * NEM TÖRHETI EL A HÍVÓT, KIVÉVE A VALÓDI ÜTKÖZÉST: ha a webshop nem érhető el, a kötés marad a régin és a következő feloldás újra
   * megpróbálja (naplóba megy). Ha a regisztrált vevő már MÁSIK OS-vevőhöz kötött, a kötés nem mozdul, és 409 jön (a pont két
   * ügyfél között elakadt, kézzel kell eldönteni). A regisztráltat csak akkor fogadja el, ha létezik, fiókja van, a címe megerősített, és
   * a vendégével egyezik (egy hibás jelzés ne vigyen át idegen vevőre).
   */
  private async followMerge(
    customerId: string,
    linked: string,
  ): Promise<string> {
    const checked = this.mergeChecks.get(linked);
    if (checked && checked.until > Date.now()) {
      if (checked.kind === "taken")
        throw new ConflictException(
          "A regisztrált webshop-vevő már egy másik OS-vevőhöz tartozik: kézzel kell eldönteni, melyiké a kártya.",
        );
      return linked;
    }
    const remember = (
      kind: "clean" | "taken" | "down" = "clean",
      ttl = LoyaltyCardLinkService.MERGE_CHECK_TTL_MS,
    ) => this.mergeChecks.set(linked, { until: Date.now() + ttl, kind });
    try {
      const client = await this.client();
      const current = await client.retrieveCustomer(linked);
      const target = current?.metadata?.merged_into;
      if (
        !current ||
        current.has_account ||
        typeof target !== "string" ||
        !target ||
        target === linked
      ) {
        remember();
        return linked;
      }
      const registered = await client.retrieveCustomer(target);
      if (
        !registered ||
        !registered.has_account ||
        !hasConfirmedAddress(registered) ||
        registered.email.trim().toLowerCase() !==
          current.email.trim().toLowerCase()
      ) {
        this.mergeLogger.warn(
          `Webshop merged_into: a(z) ${linked} vendég jelzése nem érvényes regisztrált vevőre mutat (${target}), a kötés marad.`,
        );
        remember();
        return linked;
      }
      const moved = await this.repository.relinkMedusaCustomer(
        customerId,
        linked,
        target,
      );
      if (moved.status === "taken") {
        this.mergeLogger.error(
          `Webshop merged_into: a(z) ${target} regisztrált vevő már másik OS-vevőhöz tartozik (${moved.owner ?? "?"}), a ${customerId} kötése nem mozdult.`,
        );
        remember("taken", LoyaltyCardLinkService.MERGE_TAKEN_TTL_MS);
        throw new ConflictException(
          "A regisztrált webshop-vevő már egy másik OS-vevőhöz tartozik: kézzel kell eldönteni, melyiké a kártya.",
        );
      }
      if (moved.status === "stale") {
        // közben más átkötötte: az aktuális kötés az igazság
        return (
          (await this.repository.linkedMedusaCustomer(customerId)) ?? linked
        );
      }
      this.mergeLogger.log(
        `Webshop merged_into: a(z) ${customerId} OS-vevő kötése ${linked} -> ${target}.`,
      );
      this.mergeChecks.delete(linked);
      return target;
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      this.mergeLogger.warn(
        `Webshop merged_into: az ellenőrzés nem ment át (${error instanceof Error ? error.name : "hiba"}), a kötés marad a régin.`,
      );
      remember("down", LoyaltyCardLinkService.MERGE_DOWN_TTL_MS);
      return linked;
    }
  }

  private async client(): Promise<MedusaAdminClient> {
    try {
      const resolved = await this.credentials.resolve();
      return this.clientFactory(resolved.apiKey);
    } catch (error) {
      if (
        error instanceof MedusaConnectionError ||
        error instanceof MedusaConfigurationError
      )
        throw new ServiceUnavailableException(
          "A webshop kapcsolata nincs beállítva (Beállítások, Medusa kapcsolat).",
        );
      throw error;
    }
  }
}
