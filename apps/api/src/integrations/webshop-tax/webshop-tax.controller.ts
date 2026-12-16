import {
  BadRequestException,
  Controller,
  Get,
  Param,
  UseGuards,
} from "@nestjs/common";

import { Public } from "../../auth/decorators/public.decorator.js";
import { NavTaxpayerService } from "../nav/nav-taxpayer.service.js";
import { wellFormedTaxCore } from "./webshop-tax-number.js";
import { WebshopTaxGuard } from "./webshop-tax.guard.js";

/**
 * THE WEBSHOP ASKS A COMPANY'S DATA FROM ITS TAX NUMBER (acrobot 75504, Balázs 2026-12-16 19:18): the buyer types the tax number on the shop's company-invoice
 * form, and the name and address fill in from NAV. The customer's browser never reaches this: the shop's BACKEND calls it with the service token, so the
 * OS's address and NAV's credentials stay out of the browser; the backend holds the limits (per visitor, per account, a cache).
 *
 * WHAT COMES BACK is the public company data only (`NavTaxpayerLookupResult`: validity, name, full tax number, the seat's address), nothing of the NAV
 * technical user or the raw NAV answer. A tax number that is not well formed (shape or check digit) is a 400 BEFORE any NAV query. Read-only.
 */
@Controller("integrations/webshop-tax")
@Public()
@UseGuards(WebshopTaxGuard)
export class WebshopTaxController {
  constructor(private readonly taxpayers: NavTaxpayerService) {}

  @Get("taxpayer/:taxNumber")
  async lookup(@Param("taxNumber") taxNumber: string) {
    const core = wellFormedTaxCore(taxNumber);
    if (!core) throw new BadRequestException("Az adószám formája nem helyes.");
    return this.taxpayers.lookup(core);
  }
}
