import { BadRequestException } from "@nestjs/common";
import {
  BILLING_EMAIL_MODES,
  type BillingEmailMode,
  type WebshopProformaAdvance,
} from "@acropora/types";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateIf,
} from "class-validator";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The order's invoice issue (card 7ba97e0d, S2): what the confirmation window showed and the person confirmed, the
 * three dates and the digest of the shown values (`POST :id/invoice/summary` gives them), and "Elküldöm e-mailben".
 * The dates' own rule (`checkBillingIssueDates`) runs in the shared issuer, where the payment method is known.
 */
export class WebshopOrderInvoiceIssueDto {
  @Matches(DAY)
  issueDate!: string;

  @Matches(DAY)
  fulfillmentDate!: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(DAY)
  dueDate?: string | null;

  @IsString()
  @Length(64, 64)
  fingerprint!: string;

  @IsBoolean()
  send!: boolean;

  /** A pay-at-store order's chosen payment method (`invoicePaymentMethodChoices`); the service refuses any other. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Length(1, 40)
  paymentMethod?: string | null;
}

/** The order invoice's summary: the payment method the window shows, when the order offers a choice. */
export class WebshopOrderInvoiceSummaryDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Length(1, 40)
  paymentMethod?: string | null;
}

/**
 * AN ADVANCE PROFORMA (card d31a66a3, 2a): a percentage of the order's total OR an amount in forints, one of the two; neither is
 * the whole-order proforma, as before. The window's summary and the first send carry the same one. The text's own rule (a number,
 * under the total) is the rules' (`advanceAmountOf`), so the person reads the reason in Hungarian.
 */
export class WebshopProformaAdvanceDto {
  @IsOptional()
  @IsString()
  @Length(1, 12)
  advancePercent?: string;

  @IsOptional()
  @IsString()
  @Length(1, 16)
  advanceAmount?: string;
}

/** The advance the request names, if any; both at once is no request a page makes. */
export function proformaAdvanceOf(
  input: WebshopProformaAdvanceDto | undefined,
): WebshopProformaAdvance | undefined {
  const percent = input?.advancePercent;
  const amount = input?.advanceAmount;
  if (percent !== undefined && amount !== undefined)
    throw new BadRequestException(
      "Az előleget vagy százalékban, vagy összegben add meg, a kettőt együtt nem.",
    );
  if (percent !== undefined) return { percent };
  if (amount !== undefined) return { amount };
  return undefined;
}

/**
 * The proforma's send (card 7ba97e0d follow-up): the first send issues it, so it carries what the window showed (the
 * three dates and the digest, `POST :id/proforma/summary`); a resend makes no new document and sends none. The send is
 * the point of the button, so there is no `send` flag. The dates' own rule runs in the shared issuer.
 */
export class WebshopProformaSendDto extends WebshopProformaAdvanceDto {
  /**
   * The amount the window showed (`WebshopProformaSummary.grossAmount`): every first send carries it and is checked against the
   * proforma it issues, since the window's digest covers the buyer and the dates, not the amount (barracuda on #2837).
   */
  @IsOptional()
  @Matches(/^\d{1,12}(\.\d{1,4})?$/)
  grossAmount?: string;

  @IsOptional()
  @Matches(DAY)
  issueDate?: string;

  @IsOptional()
  @Matches(DAY)
  fulfillmentDate?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Matches(DAY)
  dueDate?: string | null;

  @IsOptional()
  @IsString()
  @Length(64, 64)
  fingerprint?: string;

  /*
    WHICH SEND THE PAGE MEANS (card 67fea282), as the document page's `POST :id/email` names it: the key of this press (a press after a
    lost answer repeats it) and the mode the page's state shows. Optional: a page loaded before the release sends neither.
  */
  @IsOptional()
  @IsUUID()
  requestId?: string;

  @IsOptional()
  @IsIn(BILLING_EMAIL_MODES)
  mode?: BillingEmailMode;
}
