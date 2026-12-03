import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type {
  AuthenticatedUser,
  WebshopStuckMail,
  WebshopStuckMailList,
} from "@acropora/types";

import { MedusaAdminHttpError } from "../../integrations/medusa/medusa-admin.client.js";
import {
  WebshopOrdersService,
  webshopErrorMessage,
} from "./webshop-orders.service.js";

export const WEBSHOP_MAIL_AUDIT = Symbol("WEBSHOP_MAIL_AUDIT");

/** The audit table as the service uses it: the `prisma` client in the module, a fake in the spec. */
export type WebshopMailAudit = {
  auditLog: {
    create(args: {
      data: {
        userId: string;
        action: string;
        entityType: string;
        entityId: string;
        metadata: Record<string, string | number | null>;
      };
    }): Promise<unknown>;
  };
};

/** One page of the stuck list on the Levélsablonok page. */
export const STUCK_MAIL_PAGE = 50;

/**
 * THE WEBSHOP MAILS THAT DID NOT GO OUT, ON THE LEVÉLSABLONOK PAGE.
 *
 * Balazs's decision (2026-10-05 20:11 UTC): no fallback mail. A mail the OS
 * cannot render waits in the webshop's queue, and one stuck for more than an
 * hour is raised here and to acrobot. The queue is the webshop's (commerce
 * W2); this reads it, and puts a mail back once its template is fixed.
 */
@Injectable()
export class WebshopMailOutboxService {
  private readonly logger = new Logger(WebshopMailOutboxService.name);

  constructor(
    private readonly orders: WebshopOrdersService,
    @Inject(WEBSHOP_MAIL_AUDIT) private readonly audit: WebshopMailAudit,
  ) {}

  async stuck(offset = 0): Promise<WebshopStuckMailList> {
    const client = await this.orders.adminClient();
    try {
      return await client.stuckMails({ limit: STUCK_MAIL_PAGE, offset });
    } catch (error) {
      /*
        A 404 HERE IS A MISSING ENDPOINT, NOT A MISSING MAIL: a webshop
        without the queue (before commerce W2 is out) answers the list so.
        Any refusal of the list therefore reads as "not readable now".
      */
      if (error instanceof MedusaAdminHttpError)
        throw new ServiceUnavailableException(
          `A webshop levél-sora most nem érhető el (HTTP ${error.status}).`,
        );
      throw error;
    }
  }

  async retry(id: string): Promise<WebshopStuckMail> {
    const client = await this.orders.adminClient();
    try {
      return await client.retryStuckMail(id);
    } catch (error) {
      throw this.refusal(error);
    }
  }

  /**
   * "ELVETÉS" (card ab9a3cff): a stuck mail is thrown away: it is never sent and no longer listed. Who and when are written in two
   * places: on the webshop's row (the colleague's name and id) and in the OS audit log (the user, the time of the row, the template and
   * the order, never the address). A failed audit write is logged and does not undo the discard: the webshop's row has who and when.
   */
  async discard(
    id: string,
    user: Pick<AuthenticatedUser, "id" | "displayName">,
  ): Promise<WebshopStuckMail> {
    const client = await this.orders.adminClient();
    let discarded: WebshopStuckMail;
    try {
      discarded = await client.discardStuckMail(
        id,
        `${user.displayName} (${user.id})`,
      );
    } catch (error) {
      throw this.refusal(error);
    }
    try {
      await this.audit.auditLog.create({
        data: {
          userId: user.id,
          action: "webshop_mail.discarded",
          entityType: "WebshopMail",
          entityId: id,
          metadata: {
            template: discarded.template,
            orderNumber: discarded.display_id ?? null,
            resourceId: discarded.resource_id,
          },
        },
      });
    } catch (error) {
      this.logger.error(
        `A webshop levél elvetése (${id}) megtörtént, de a naplósor nem íródott: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return discarded;
  }

  /** The webshop's own sentence where it gave one; the status otherwise. */
  private refusal(error: unknown): unknown {
    if (!(error instanceof MedusaAdminHttpError)) return error;
    const message = webshopErrorMessage(error.body);
    if (error.status === 404)
      return new NotFoundException(
        message ?? "Nincs ilyen levél a webshop levél-sorában.",
      );
    if (error.status === 409)
      return new ConflictException(
        message ?? "Ez a levél már kiment, vagy már el lett vetve.",
      );
    return new ServiceUnavailableException(
      `A webshop levél-sora most nem érhető el (HTTP ${error.status}).`,
    );
  }
}
