/**
 * The one service-token record the webshop's UNAS password check may use (V1 K6, the lazy password transfer; plan
 * agents/nautilus/tervek/vevo-migracio-terv-2026-12-15.md v3, acrobot 74707: through the OS, no UNAS key in the webshop).
 *
 * Its own record, as every webshop door has one: the mail's or the wallet's token opens nothing here. Unset means "accept nothing",
 * never "accept anything".
 */
export const WEBSHOP_UNAS_LOGIN_TOKEN_ID_ENV =
  "ACROPORA_WEBSHOP_UNAS_LOGIN_TOKEN_ID";

/** Injection token for the environment the guard reads (`NodeJS.ProcessEnv` erases to `Object`). */
export const WEBSHOP_UNAS_LOGIN_ENVIRONMENT = Symbol(
  "WEBSHOP_UNAS_LOGIN_ENVIRONMENT",
);

export function webshopUnasLoginTokenId(
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const value = environment[WEBSHOP_UNAS_LOGIN_TOKEN_ID_ENV]?.trim();
  return value ? value : null;
}
