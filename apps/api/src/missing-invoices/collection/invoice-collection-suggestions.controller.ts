import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  StreamableFile,
} from "@nestjs/common";
import {
  PERMISSIONS,
  type AuthenticatedUser,
  type InvoiceCollectionBeforeBankData,
  type InvoiceCollectionNotInvoiceResponse,
  type InvoiceCollectionRejectBeforeResult,
  type InvoiceCollectionSuggestionsResponse,
} from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { RejectBeforeDto } from "./invoice-collection-suggestions.dto.js";
import { InvoiceCollectionSuggestionsService } from "./invoice-collection-suggestions.service.js";

/**
 * A JEV JAVASLATAI A BEGYŰJTÉSBŐL (levél-válogatás terv, 4. szelet; acrobot
 * 25803). A jogok a Hiányzó számláké: a lista és a PDF `finance.view`, a döntés
 * `finance.manage`.
 */
@Controller("missing-invoices/suggestions")
export class InvoiceCollectionSuggestionsController {
  constructor(
    private readonly suggestions: InvoiceCollectionSuggestionsService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.FINANCE_VIEW)
  list(): Promise<InvoiceCollectionSuggestionsResponse> {
    return this.suggestions.list();
  }

  /** A "Nem számla" kupac, okkal (Balázs 2026-12-02): a lista mellett a fül ezt mutatja. */
  @Get("not-invoice")
  @RequirePermissions(PERMISSIONS.FINANCE_VIEW)
  notInvoice(): Promise<InvoiceCollectionNotInvoiceResponse> {
    return this.suggestions.notInvoice();
  }

  /** A banki adat előtt érkezett javaslatok száma és a dátum, a gombhoz (task os-javaslat-tomeges-elvetes). Csak olvas, számítás nélkül. */
  @Get("before-bank-data")
  @RequirePermissions(PERMISSIONS.FINANCE_VIEW)
  beforeBankData(): Promise<InvoiceCollectionBeforeBankData> {
    return this.suggestions.beforeBankData();
  }

  /** A dátum előtt érkezett javaslatok elvetése egyszerre: a „Nem számla” kupacba, egyenként visszaállítható. */
  @Post("reject-before")
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  rejectBefore(
    @Body() body: RejectBeforeDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvoiceCollectionRejectBeforeResult> {
    return this.suggestions.rejectBefore(body.before, user);
  }

  /** A javasolt PDF, a böngészőben megnyitva (inline): a döntéshez látni kell. */
  @Get(":id/file")
  @Header("Cache-Control", "private, no-store")
  @RequirePermissions(PERMISSIONS.FINANCE_VIEW)
  async file(@Param("id") id: string) {
    const { fileName, content } = await this.suggestions.file(id);
    return new StreamableFile(content, {
      type: "application/pdf",
      length: content.length,
      disposition: `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    });
  }

  @Post(":id/accept")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  accept(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.suggestions.accept(id, user);
  }

  /** Vissza a kupacból a döntésre váró listára (a tartalom nem törlődött). */
  @Post(":id/restore")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  restore(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.suggestions.restore(id, user);
  }

  @Post(":id/reject")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  reject(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.suggestions.reject(id, user);
  }
}
