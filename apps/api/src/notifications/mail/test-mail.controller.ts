import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  HttpCode,
  Optional,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { TICKET_MAIL_ENV } from "./gmail-mail.sender.js";
import { TestMailCaptureRepository } from "./test-mail-capture.repository.js";
import { TestMailService } from "./test-mail.service.js";
import { mailDestination } from "./ticket-mail.rules.js";

/**
 * THE TEST MAIL COLLECTOR, READ BY AN ADMIN (acrobot 76650, 76657; task teszt-levelgyujto-os).
 *
 *   GET notifications/test-mails?since=<ISO>&limit=<1..200>   newest first, WITHOUT the body
 *   GET notifications/test-mails/:id                         one mail, with its body
 *   POST notifications/test-mails/:id/forward                to the redirect address ONLY (`TestMailService.forward`)
 *
 * The body may carry customer data copied from production, so both need the same admin permission as the mail templates, and the
 * list never carries a body. The addresses are masked in both. ONLY ON A COLLECTING SITE: where the redirect is not an address
 * (production: `off`), both answer 404, as if they did not exist.
 */
export const maskAddress = (address: string): string => {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${address[0]}***${address.slice(at)}`;
};

const masked = <T extends { to: string[]; cc: string[]; bcc: string[] }>(
  row: T,
): T => ({
  ...row,
  to: row.to.map(maskAddress),
  cc: row.cc.map(maskAddress),
  bcc: row.bcc.map(maskAddress),
});

@Controller("notifications/test-mails")
export class TestMailController {
  constructor(
    @Inject(TestMailCaptureRepository)
    private readonly repository: Pick<
      TestMailCaptureRepository,
      "list" | "get"
    >,
    @Optional()
    @Inject(TICKET_MAIL_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    @Optional()
    @Inject(TestMailService)
    private readonly actions: Pick<TestMailService, "forward"> | null = null,
  ) {}

  private onlyOnATestSite(): void {
    if (mailDestination(this.environment).kind !== "on")
      throw new NotFoundException();
  }

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async list(
    @Query("since") sinceRaw?: string,
    @Query("limit") limitRaw?: string,
  ) {
    this.onlyOnATestSite();
    const since =
      sinceRaw === undefined || sinceRaw === ""
        ? undefined
        : new Date(sinceRaw);
    if (since && Number.isNaN(since.getTime()))
      throw new BadRequestException("A since nem érvényes időpont.");
    const take =
      limitRaw === undefined || limitRaw === "" ? 50 : Number(limitRaw);
    if (!Number.isInteger(take) || take < 1 || take > 200)
      throw new BadRequestException("A limit 1 és 200 közötti egész szám.");
    const rows = await this.repository.list({
      take,
      ...(since ? { since } : {}),
    });
    return { items: rows.map(masked) };
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async get(@Param("id") id: string) {
    this.onlyOnATestSite();
    const row = await this.repository.get(id);
    if (!row) throw new NotFoundException();
    return masked(row);
  }

  /** One collected mail to the redirect address only; nobody else can be named (no body). */
  @Post(":id/forward")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async forward(@Param("id") id: string) {
    this.onlyOnATestSite();
    if (!this.actions) throw new NotFoundException();
    return this.actions.forward(id);
  }
}
