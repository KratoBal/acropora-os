import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
  UseGuards,
} from "@nestjs/common";

import { Public } from "../../auth/decorators/public.decorator.js";
import { WebshopCustomerDeletedRepository } from "./webshop-customer-deleted.repository.js";
import { WebshopMailGuard } from "./webshop-mail.guard.js";

/** A Medusa customer id: `cus_` and the ULID letters. */
const MEDUSA_CUSTOMER_ID = /^cus_[0-9A-Za-z]{10,40}$/;

/**
 * THE WEBSHOP TELLS THAT A CUSTOMER DELETED THEIR ACCOUNT (acrobot 76152, decision A; commerce #1153). The webshop's existing service token
 * (`WebshopMailGuard`, the record named for the mail render) is widened to this one call and nothing else: the guard is the same, the
 * route is its own. 204 whether or not the OS knew the customer (an account that never got an invoice has no partner here).
 */
@Controller("integrations/webshop-customers")
@Public()
@UseGuards(WebshopMailGuard)
export class WebshopCustomerDeletedController {
  constructor(private readonly customers: WebshopCustomerDeletedRepository) {}

  @Post("deleted")
  @HttpCode(204)
  async deleted(@Body() body: unknown): Promise<void> {
    const customerId =
      typeof body === "object" && body !== null
        ? (body as { customer_id?: unknown }).customer_id
        : undefined;
    if (typeof customerId !== "string" || !MEDUSA_CUSTOMER_ID.test(customerId))
      throw new BadRequestException(
        "Hibás kérés: a customer_id egy webshop-vevő azonosítója (cus_…).",
      );
    await this.customers.markDeleted(customerId);
  }
}
