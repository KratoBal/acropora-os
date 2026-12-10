import { IsBoolean, IsOptional, IsString, MaxLength } from "class-validator";
import type { CancelPurchaseInvoiceInput } from "@acropora/types";

/** The shape; the conditions (unpaid, nothing consumed, stock still there) are the service's. */
export class CancelPurchaseInvoiceDto implements CancelPurchaseInvoiceInput {
  @IsString() @MaxLength(500) reason!: string;
  /** The person's yes to a cancel that leaves a product's stock below zero (see `CancelPurchaseInvoiceInput`). */
  @IsBoolean() @IsOptional() confirmNegativeStock?: boolean;
}
