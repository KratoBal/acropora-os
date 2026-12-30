import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  isWebshopCustomerId,
  parseWebshopAccountDeletionInput,
  WEBSHOP_DELETION_MAILS,
  type WebshopAccountDeletion,
  type WebshopAccountToDelete,
  type WebshopCustomerHit,
  type WebshopDeletionMail,
} from "@acropora/types";

import { MedusaAdminHttpError } from "../integrations/medusa/medusa-admin.client.js";
import { MedusaConnectionError } from "../integrations/medusa/medusa-connection.types.js";
import { describeCredentialFailure } from "../integrations/medusa/medusa-projection.credentials.js";
import {
  customerName,
  toCustomerHit,
} from "../webshop-customer-discounts/webshop-customer-discounts.rules.js";
import {
  LIVE_ACCOUNT_LOOKUP_MS,
  type MedusaAccountDeletionClient,
} from "./webshop-account-deletion.client.js";

export const ACCOUNT_DELETION_CLIENT = Symbol("ACCOUNT_DELETION_CLIENT");
export const ACCOUNT_DELETION_AUDIT = Symbol("ACCOUNT_DELETION_AUDIT");
export const ACCOUNT_DELETION_ENVIRONMENT = Symbol(
  "ACCOUNT_DELETION_ENVIRONMENT",
);
export type AccountDeletionClientFactory =
  () => Promise<MedusaAccountDeletionClient>;
export type AccountDeletionAudit = {
  auditLog: {
    create(args: {
      data: {
        userId: string;
        action: string;
        entityType: string;
        entityId: string;
        metadata: Record<string, string | number | boolean>;
      };
    }): Promise<unknown>;
  };
};

/** There is a webshop to delete from; no switch of its own (the live shop needs it first of all). */
export const accountDeletionAvailable = (
  env: Record<string, string | undefined>,
): boolean => Boolean(env.MEDUSA_ADMIN_URL?.trim());

/** The shop's machine-readable code in an error body, or null: a body that is not JSON is not the endpoint's own answer. */
const answerOf = (body: string): { type?: string; code?: string } | null => {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
};

export const UNCERTAIN_CODE = "deletion_uncertain";

/**
 * WEBSHOP-FIÓK TÖRLÉSE A VEVŐ KÉRÉSÉRE (kártya 73bc282f). A törlés a bolté; itt a kérdés és a nyom van. A nyom a hívás ELŐTT íródik, így
 * akkor is tudni, ki indította, ha a válasz elvész; cím és név nincs benne, mert a naplósor megmarad.
 *
 * HA A BOLT NEM FELEL, nem tudni, megtörtént-e: ezt külön kód mondja ki (`deletion_uncertain`), és az újabb megnyomás biztonságos, mert a
 * bolt a félbemaradt törlést befejezi, a kész törlésnél pedig nem ír semmit.
 */
@Injectable()
export class WebshopAccountDeletionService {
  private readonly logger = new Logger(WebshopAccountDeletionService.name);

  constructor(
    @Inject(ACCOUNT_DELETION_CLIENT)
    private readonly client: AccountDeletionClientFactory,
    @Inject(ACCOUNT_DELETION_AUDIT)
    private readonly audit: AccountDeletionAudit,
    @Inject(ACCOUNT_DELETION_ENVIRONMENT)
    private readonly environment: Record<string, string | undefined>,
  ) {}

  private async connect(): Promise<MedusaAccountDeletionClient> {
    if (!accountDeletionAvailable(this.environment))
      throw new NotFoundException();
    try {
      return await this.client();
    } catch (error) {
      if (error instanceof MedusaConnectionError)
        throw new ServiceUnavailableException(describeCredentialFailure(error));
      throw error;
    }
  }

  private async read<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof MedusaAdminHttpError && error.status === 404)
        throw new NotFoundException("Nincs ilyen vevő a webshopban.");
      throw new ServiceUnavailableException("A webshop most nem érhető el.");
    }
  }

  async search(q: string): Promise<WebshopCustomerHit[]> {
    const client = await this.connect();
    const query = (q ?? "").trim();
    if (query.length < 3)
      throw new BadRequestException("Legalább 3 karakter kell a kereséshez.");
    return this.read(async () =>
      (await client.searchCustomers(query)).map(toCustomerHit),
    );
  }

  async get(id: string): Promise<WebshopAccountToDelete> {
    const client = await this.connect();
    if (!isWebshopCustomerId(id))
      throw new NotFoundException("Nincs ilyen vevő a webshopban.");
    const row = await this.read(() => client.getCustomer(id));
    // the points only inform: a shop without the ledger does not stop the deletion
    const points = await client.loyaltyBalance(id).catch(() => null);
    return {
      id: row.id,
      email: row.email,
      name: customerName(row),
      hasAccount: row.has_account === true,
      blocked: row.metadata?.unas_blocked === true,
      points,
    };
  }

  async delete(
    id: string,
    body: unknown,
    userId: string,
  ): Promise<WebshopAccountDeletion> {
    const client = await this.connect();
    if (!isWebshopCustomerId(id))
      throw new NotFoundException("Nincs ilyen vevő a webshopban.");
    const parsed = parseWebshopAccountDeletionInput(body);
    if (!parsed.ok)
      throw new BadRequestException({
        message: Object.values(parsed.errors).join(" "),
        errors: parsed.errors,
      });
    await this.record(userId, id, "webshop_account.deletion_started", {
      askedByOwner: true,
    });
    let answer;
    try {
      answer = await client.deleteAccount(id, {
        email: parsed.value.email,
        actor: userId,
      });
    } catch (error) {
      const failure = this.failureOf(error);
      await this.recordAfter(userId, id, "webshop_account.deletion_failed", {
        status: failure.getStatus(),
      });
      throw failure;
    }
    const result: WebshopAccountDeletion = {
      repeated: answer.repeated === true,
      pointsForfeited: answer.loyalty_forfeited ?? 0,
      newsletterLeft: answer.newsletter_left === true,
      mail: await this.mailOf(client, id, parsed.value.email, answer.mail),
    };
    await this.recordAfter(userId, id, "webshop_account.deleted", {
      ...result,
      mail: answer.mail ?? "unknown",
    });
    return result;
  }

  /**
   * A repeated deletion answers `address_gone`: the first answer, lost, may have been `live_account`. Whether a live account has the typed
   * address is asked here, so nobody writes to a customer whose account is alive that it was deleted.
   */
  private async mailOf(
    client: MedusaAccountDeletionClient,
    id: string,
    email: string,
    mail: string | undefined,
  ): Promise<WebshopDeletionMail> {
    if (mail === "address_gone") {
      const rows = await client
        .searchCustomers(email, LIVE_ACCOUNT_LOOKUP_MS)
        .catch(() => []);
      const alive = rows.some(
        (row) =>
          row.id !== id &&
          row.has_account === true &&
          row.email.toLowerCase() === email.toLowerCase(),
      );
      if (alive) return "live_account";
    }
    return WEBSHOP_DELETION_MAILS.find((known) => known === mail) ?? "other";
  }

  private failureOf(error: unknown): HttpException {
    if (error instanceof MedusaAdminHttpError) {
      const answer = answerOf(error.body);
      if (error.status === 409 && answer?.code === "email_mismatch")
        return new ConflictException(
          "Ez nem a fiók e-mail-címe, ezért semmi nem törlődött.",
        );
      if (error.status === 409)
        return new ConflictException(
          "A fiók közben változott, például pont került rá, ezért most nem törlődött. Próbáld újra.",
        );
      if (error.status === 400 && answer?.code === "no_account")
        return new BadRequestException(
          "Ez egy vendég rendelés adata, nem fiók: a rendeléshez tartozik, itt nem törölhető.",
        );
      if (error.status === 404)
        return new NotFoundException(
          answer?.type === "not_found"
            ? "Nincs ilyen vevő a webshopban."
            : "A webshop ezt még nem tudja: előbb a bolt frissítése kell hozzá.",
        );
      if (error.status < 500)
        return new BadRequestException(
          "A webshop visszautasította a törlést, semmi nem törlődött.",
        );
    }
    return new ServiceUnavailableException({
      code: UNCERTAIN_CODE,
      message:
        "A webshop nem válaszolt, ezért nem tudni, megtörtént-e a törlés. Indítsd újra: ha félbemaradt, befejezi, ha kész, nem változtat semmin.",
    });
  }

  private record(
    userId: string,
    id: string,
    action: string,
    metadata: Record<string, string | number | boolean>,
  ): Promise<unknown> {
    return this.audit.auditLog.create({
      data: {
        userId,
        action,
        entityType: "WebshopCustomer",
        entityId: id,
        metadata,
      },
    });
  }

  /** After the shop's answer a missing audit row must not turn a deletion into an error: the row before the call names who started it. */
  private async recordAfter(
    ...args: Parameters<WebshopAccountDeletionService["record"]>
  ): Promise<void> {
    try {
      await this.record(...args);
    } catch {
      this.logger.error(
        `${args[2]} of ${args[1]} by user ${args[0]}: the audit row was not written`,
      );
    }
  }
}
