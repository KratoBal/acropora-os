/**
 * The one service-token record the webshop's wallet-link calls may use (card cbbf69e9, acrobot 73885).
 *
 * A separate mechanism, as `AiUserContextGuard` asks of every new caller: a token that renders the shop's mails opens no wallet
 * link, and this one renders no mail. Unset means "accept nothing", never "accept anything". The raw value of the token is the
 * webshop's `ACROPORA_OS_WALLET_TOKEN`.
 */
export const WEBSHOP_WALLET_TOKEN_ID_ENV = "ACROPORA_WEBSHOP_WALLET_TOKEN_ID";

/**
 * Injection token for the environment the guard and the controller read. `NodeJS.ProcessEnv` erases to `Object`, which Nest cannot
 * resolve (see `AI_PRODUCT_SEARCH_ENVIRONMENT`).
 */
export const WEBSHOP_WALLET_ENVIRONMENT = Symbol("WEBSHOP_WALLET_ENVIRONMENT");

export function webshopWalletTokenId(
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const value = environment[WEBSHOP_WALLET_TOKEN_ID_ENV]?.trim();
  return value ? value : null;
}
