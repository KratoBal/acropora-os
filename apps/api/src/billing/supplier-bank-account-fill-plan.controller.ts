import { Controller, Get, Header } from "@nestjs/common";
import { prisma } from "@acropora/database";
import {
  PERMISSIONS,
  type SupplierAccountFillPlanResponse,
} from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { MissingInvoicesService } from "../missing-invoices/missing-invoices.service.js";
import { pdfTextLines } from "../purchasing/supplier-invoice-import/pdf-text-lines.js";
import { fillPlanReport } from "./supplier-bank-account-fill.js";
import { planSupplierFills } from "./supplier-bank-account-fill.loader.js";

/**
 * A SZÁLLÍTÓI BANKSZÁMLASZÁM KITÖLTÉS SZÁRAZ TERVE, CSAK OLVASÁS (acrobot 70877, kártya 4900497b): ugyanaz a terv, amit a `billing:supplier-account-fill` parancs kapcsoló nélkül kiír, JSON-ban, hogy az éles
 * adatbázist ne egy kézi parancs olvassa (a parancs az éles `DATABASE_URL`-t használja, ami írni is tud). SEMMIT nem ír: a terv a `planSupplierFills` (csak `find*`), a párosítás az ÍRÁS NÉLKÜLI
 * számításból jön (`MissingInvoicesService.pairedSupplierDebits`, ami nem tárolja a postafiókos vevő-ítéletet), ezért egy olvasó (asszisztens) GET is hívhatja. A kitöltést ez a végpont SOHA nem írja:
 * az `--apply` külön parancs, és acrobot átnézett tervével megy.
 *
 * NEHÉZ HÍVÁS: a Hiányzó számlák teljes számítása és a szállítók PDF-jeinek szövege egy kérésben; ritka, kézi diagnosztikára való, nem listához.
 * A jog `billing.view` (acrobot kérése): a válasz szállító-nevet, darabszámot és a számlaszám utolsó négy jegyét hordozza, teljes számlaszámot nem.
 *
 * EGYSZERRE EGY FUTÁS (barracuda a #3447-nél, acrobot 70915): a hívás nehéz, ezért egy második kérés, amíg az első fut, NEM indít újat, hanem
 * ugyanazt az eredményt kapja. A zár a folyamaton belüli (egy API-példány); a futás vége, sikerrel vagy hibával, feloldja.
 */
@Controller("billing")
@RequirePermissions(PERMISSIONS.BILLING_VIEW)
export class SupplierAccountFillPlanController {
  constructor(private readonly missing: MissingInvoicesService) {}

  /** the run in flight, if any: a second call gets it instead of starting another; its end, either way, releases it */
  private inFlight: Promise<SupplierAccountFillPlanResponse> | null = null;

  @Get("supplier-account-fill-plan")
  @Header("Cache-Control", "private, no-store")
  plan(): Promise<SupplierAccountFillPlanResponse> {
    // a direct `this.build()` call, not a closure kept in a field: the assistant's side-effect spec follows only direct calls
    this.inFlight ??= this.build().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async build(): Promise<SupplierAccountFillPlanResponse> {
    const rulePaired = await this.missing.pairedSupplierDebits();
    const plan = await planSupplierFills(
      prisma,
      { lines: (content) => pdfTextLines(content) },
      rulePaired,
    );
    return fillPlanReport(plan);
  }
}
