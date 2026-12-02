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
import { MedusaConnectionError } from "../integrations/medusa/medusa-connection.types.js";
import { MedusaCredentialProvider } from "../integrations/medusa/medusa-credential.provider.js";
import {
  MAIL_SENDER,
  type MailSender,
} from "../notifications/mail/mail.port.js";
import { TICKET_MAIL_ENV } from "../notifications/mail/gmail-mail.sender.js";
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

/**
 * AZ OS-VEVŐ WEBSHOP-VEVŐJE A TÖRZSKÁRTYÁHOZ (task t-20261202-torzskartya, kártya e295215d; acrobot 64894, Balázs „közös
 * egyenleg”). A pont a webshop főkönyvében él, a webshop-vevőhöz kötve, tehát a bolti vevőnek is kell egy webshop-vevő:
 *
 *   1. ha az OS-vevő már össze van kötve (`CustomerExternalAccount`, MEDUSA), az;
 *   2. különben a webshop vevője ugyanazzal az e-mail-címmel: a regisztrált (`has_account`), ha pontosan egy van; ha nincs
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
    const customer = await this.customer(customerId);
    const email = this.emailOf(customer);
    const recorded = await this.repository.recordRequest({
      customerId: customer.id,
      email,
      requestedById,
    });
    const link = await this.linkFor(customer, email);
    await this.repository.setRequestMedusaCustomer(
      recorded.id,
      link.medusaCustomerId,
    );
    try {
      await this.mail.send(
        loyaltyCardMail({
          email,
          customerNumber: customer.customerNumber,
          qrPng: await loyaltyCardQrPng(customer.customerNumber),
          from: loyaltyCardMailFrom(this.environment),
        }),
      );
    } catch (error) {
      this.logger.error(
        `Loyalty card mail for customer ${customer.id} (request ${recorded.id}) was not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new BadGatewayException(
        "A webshop-vevő kötve, de a kártya levele nem ment ki. Próbáld újra; a kérés rögzítve van.",
      );
    }
    const sentAt = await this.repository.markRequestSent(recorded.id);
    return {
      requestId: recorded.id,
      requestedAt: recorded.requestedAt.toISOString(),
      sentAt: sentAt.toISOString(),
      email,
      customerNumber: customer.customerNumber,
      medusaCustomerId: link.medusaCustomerId,
      source: link.source,
    };
  }

  async medusaCustomerFor(customerId: string): Promise<LoyaltyCardLink> {
    const customer = await this.customer(customerId);
    return this.linkFor(customer, null);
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
    if (linked) return { medusaCustomerId: linked, source: "linked" };
    const email = checkedEmail ?? this.emailOf(customer);

    const client = await this.client();
    const address = email.toLowerCase();
    const found = await client.findCustomersByEmail([
      ...new Set([email, address]),
    ]);
    const sameAddress = found.filter(
      (row) => row.email.trim().toLowerCase() === address,
    );
    const registered = sameAddress.filter((row) => row.has_account);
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
