import { Equals } from "class-validator";

/**
 * The card goes out only when the customer asked for it (data handling, acrobot 64894): the colleague states it explicitly,
 * and the request is recorded with who and when.
 */
export class LoyaltyCardRequestDto {
  @Equals(true, {
    message: "A törzskártya csak a vevő kérésére megy: jelöld, hogy kérte.",
  })
  customerRequested!: boolean;
}
