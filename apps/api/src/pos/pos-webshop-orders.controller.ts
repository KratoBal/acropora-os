import { Controller, Get, Param } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { PosWebshopOrdersService } from "./pos-webshop-orders.js";

@Controller("pos")
export class PosWebshopOrdersController {
  constructor(private readonly webshopOrders: PosWebshopOrdersService) {}

  /** How many pieces of a product in the cart the webshop has already sold. Always an answer: "unknown" when the shop did not give one in time. */
  @Get("products/:variantId/webshop-orders")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  ordered(@Param("variantId") variantId: string) {
    return this.webshopOrders.ordered(variantId);
  }
}
