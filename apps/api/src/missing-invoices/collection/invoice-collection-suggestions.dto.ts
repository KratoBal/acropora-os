import type { InvoiceCollectionRejectBeforeInput } from "@acropora/types";
import { IsISO8601, Matches } from "class-validator";

export class RejectBeforeDto implements InvoiceCollectionRejectBeforeInput {
  // a calendar day: the suggestions that arrived before it go to the pile
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  before!: string;
}
