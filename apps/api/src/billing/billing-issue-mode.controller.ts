import { Controller, Get, Header } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { BillingDocumentIssueService } from "./billing-document-issue.service.js";

/**
 * A KIÁLLÍTÁS MÓDJA EZEN A SZERVEREN, AZ ÖSSZEGZŐTŐL FÜGGETLENÜL (barracuda 76010, acrobot 76012): a megerősítő ablak TESZT-jelzése
 * eddig csak a sikeres összegzőből jött, tehát egy elutasított összegzőnél (eltérés, több partner, NAV) a teszt-ablak még mindig azt
 * írta, hogy valódi számla készül a Számlázz.hu-n. Ez az útvonal csak a módot mondja meg, bizonylat nélkül. `billing.issue`, mint az
 * ablak, aminek szól.
 */
@Controller("billing")
export class BillingIssueModeController {
  constructor(private readonly issuing: BillingDocumentIssueService) {}

  @Get("issue-mode")
  @Header("Cache-Control", "private, no-store")
  @RequirePermissions(PERMISSIONS.BILLING_ISSUE)
  issueMode(): { testIssuer: boolean } {
    return { testIssuer: this.issuing.issueMode() === "stub" };
  }
}
