import { IsISO8601 } from "class-validator";

/** `POST /billing/documents/:id/final-lines`: the draft as last loaded, so a save meanwhile is not overwritten. */
export class BillingFinalLinesRefreshDto {
  @IsISO8601({ strict: true }) expectedUpdatedAt!: string;
}
