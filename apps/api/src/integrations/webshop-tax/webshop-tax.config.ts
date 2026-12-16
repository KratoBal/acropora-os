/**
 * The one service-token record the webshop's company-data lookup may use (acrobot 75504, Balázs 2026-12-16 19:18: the webshop fills a company's name and
 * address from its tax number). A separate mechanism, as `AiUserContextGuard` asks of every new caller: a token that looks up a taxpayer opens no other door, and
 * no other token (the mail renderer's, the AI search's) opens this one. Unset means "accept nothing", never "accept anything".
 */
export const WEBSHOP_TAX_TOKEN_ID_ENV = "ACROPORA_WEBSHOP_TAX_TOKEN_ID";

/** Injection token for the environment the guard reads (`NodeJS.ProcessEnv` erases to `Object`, which Nest cannot resolve). */
export const WEBSHOP_TAX_ENVIRONMENT = Symbol("WEBSHOP_TAX_ENVIRONMENT");

/** Injection token for the clock the daily count reads (a test sets its own day). */
export const WEBSHOP_TAX_CLOCK = Symbol("WEBSHOP_TAX_CLOCK");

export function webshopTaxTokenId(
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const value = environment[WEBSHOP_TAX_TOKEN_ID_ENV]?.trim();
  return value ? value : null;
}
