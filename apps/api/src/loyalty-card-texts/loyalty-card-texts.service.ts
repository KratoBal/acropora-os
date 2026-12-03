import { LoyaltyCardChanges } from "./loyalty-card-changes.js";
import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import {
  customerTextProblem,
  isLoyaltyCardTextKey,
  LOYALTY_CARD_TEXT_CATALOG,
  LOYALTY_CARD_TEXT_DEFAULTS,
  LOYALTY_CARD_TEXT_GROUP,
  type LoyaltyCardTextKey,
  type LoyaltyCardTexts,
  type WebshopCustomerText,
  type WebshopCustomerTextLocale,
} from "@acropora/types";

import { LoyaltyCardTextsRepository } from "./loyalty-card-texts.repository.js";

/** What the service needs from the store: the module's repository, or a double in a test. */
export type LoyaltyCardTextStore = Pick<
  LoyaltyCardTextsRepository,
  "all" | "set" | "remove"
>;

/**
 * WHY A TEXT IS REFUSED, OR NULL: the shop's rule (`customerTextProblem`: not empty, not too long, the default's `{places}`), and for
 * the mail SUBJECT also a single line: a line break in a header is refused by the mail builder (header injection guard), and that
 * would turn EVERY card mail into a 502 until someone fixed the text (barracuda #3161). The page's field is a multi-line box, so the
 * rule lives here, in the save and in the read.
 */
export function loyaltyCardTextProblem(
  key: LoyaltyCardTextKey,
  value: string,
): string | null {
  const problem = customerTextProblem(LOYALTY_CARD_TEXT_DEFAULTS[key], value);
  if (problem) return problem;
  if (
    key === "loyaltyCard.mail.subject" &&
    /[\u0000-\u001f\u007f\u2028\u2029]/.test(value.trim())
  )
    return "A tárgy egy sor lehet, sortörés nélkül.";
  return null;
}

/**
 * THE LOYALTY CARD'S WORDING (card e295215d; acrobot 65168): every customer-facing text of the card mail and the phone card, the
 * staff's override over the text that stood in the code. NO ROW MEANS THE TEXT OF TODAY, to the letter: the defaults are
 * `LOYALTY_CARD_TEXT_DEFAULTS`, and a stored value that cannot be valid (a key the catalog no longer has, a `{place}` the default
 * does not have) is ignored, so a hand-edited row cannot break a mail.
 */
@Injectable()
export class LoyaltyCardTextsService {
  private readonly logger = new Logger(LoyaltyCardTextsService.name);

  constructor(
    private readonly store: LoyaltyCardTextStore,
    /** Whoever must know the card's wording changed (the Wallet refresh); none, nobody is told. */
    private readonly changes?: LoyaltyCardChanges,
  ) {}

  /**
   * Every text, the override over the default. A failed read does not stop the card: the defaults go out (a card with today's
   * wording is a right card), and the failure is logged.
   */
  async resolved(): Promise<LoyaltyCardTexts> {
    let rows: Array<{ key: string; hu: string }>;
    try {
      rows = await this.store.all();
    } catch (error) {
      this.logger.warn(
        `Loyalty card texts could not be read, the defaults go out: ${error instanceof Error ? error.message : String(error)}`,
      );
      return LOYALTY_CARD_TEXT_DEFAULTS;
    }
    const texts: Record<string, string> = { ...LOYALTY_CARD_TEXT_DEFAULTS };
    for (const row of rows) {
      if (!isLoyaltyCardTextKey(row.key)) continue;
      if (loyaltyCardTextProblem(row.key, row.hu)) continue;
      texts[row.key] = row.hu.trim();
    }
    return texts as LoyaltyCardTexts;
  }

  private row(
    key: LoyaltyCardTextKey,
    override: string | undefined,
  ): WebshopCustomerText {
    const hu = LOYALTY_CARD_TEXT_DEFAULTS[key];
    return {
      key,
      group: LOYALTY_CARD_TEXT_GROUP,
      // Hungarian only: the `en` row repeats the default, and `locales` tells the page not to offer it
      defaults: { hu, en: hu },
      overrides: { hu: override ?? null, en: null },
      locales: ["hu"],
    };
  }

  /** The page's rows: the catalog order, each with its override (`null`: the default stands). */
  async rows(): Promise<WebshopCustomerText[]> {
    const stored = new Map((await this.store.all()).map((r) => [r.key, r.hu]));
    return LOYALTY_CARD_TEXT_CATALOG.map((entry) =>
      this.row(entry.key, stored.get(entry.key)),
    );
  }

  /** One text in Hungarian; `null` removes the override. The answer is the row as it stands after the save. */
  async save(
    key: LoyaltyCardTextKey,
    locale: WebshopCustomerTextLocale,
    value: string | null,
    userId: string,
  ): Promise<WebshopCustomerText> {
    if (locale !== "hu")
      throw new BadRequestException(
        "A törzskártya szövegei csak magyarul szerkeszthetők.",
      );
    if (value === null) {
      await this.store.remove(key, userId);
      this.changes?.emit("texts");
      return this.row(key, undefined);
    }
    const problem = loyaltyCardTextProblem(key, value);
    if (problem) throw new BadRequestException(problem);
    const trimmed = value.trim();
    // a text equal to the default is no override: the row stays out, and "Átírva" does not light up for nothing
    if (trimmed === LOYALTY_CARD_TEXT_DEFAULTS[key])
      await this.store.remove(key, userId);
    else await this.store.set(key, trimmed, userId);
    this.changes?.emit("texts");
    return this.row(
      key,
      trimmed === LOYALTY_CARD_TEXT_DEFAULTS[key] ? undefined : trimmed,
    );
  }
}
