import { Controller, Get, Param } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequireAnyPermission } from "../../auth/decorators/require-permissions.decorator.js";
import { NavTaxpayerService } from "./nav-taxpayer.service.js";

@Controller("integrations/nav")
export class NavTaxpayerController {
  constructor(private readonly service: NavTaxpayerService) {}

  // A company's name and address from its tax number is public company data, and BOTH forms that create a counterparty use it: the customer
  // form (customers.manage) and the partner form (partners.manage; Balázs 2026-12-16: a warehouse worker's partner entry must not fail on a 403).
  @Get("taxpayer/:taxNumber")
  @RequireAnyPermission(
    PERMISSIONS.CUSTOMERS_MANAGE,
    PERMISSIONS.PARTNERS_MANAGE,
  )
  lookup(@Param("taxNumber") taxNumber: string) {
    return this.service.lookup(taxNumber);
  }
}
