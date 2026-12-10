import { IsISO8601 } from "class-validator";
import type { ClosePurchaseInvoiceReceivingInput } from "@acropora/types";

/** Required over HTTP: closing the receiving without saying which state was seen cannot be protected. */
export class CloseReceivingDto implements ClosePurchaseInvoiceReceivingInput {
  @IsISO8601({ strict: true }) expectedUpdatedAt!: string;
}
