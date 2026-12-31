import { IsBoolean, IsISO8601, IsOptional } from "class-validator";
import type { ClosePurchaseInvoiceReceivingInput } from "@acropora/types";

/** Required over HTTP: closing the receiving without saying which state was seen cannot be protected. */
export class CloseReceivingDto implements ClosePurchaseInvoiceReceivingInput {
  @IsISO8601({ strict: true }) expectedUpdatedAt!: string;
  /** The answer to the count's question (`arrival-after-count.ts`). */
  @IsOptional() @IsBoolean() arrivedAfterCount?: boolean;
}
