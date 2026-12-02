import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/*
  THE WALLET REACHES THE CARD MAIL (e295215d, murena #3155). The service asks for `LoyaltyWalletLinks` with `@Optional()`, so a
  missing wiring is no start-up error: the card would simply go without its Wallet buttons, and the service spec, which hands the
  links to the constructor, would stay green. WHAT TURNS THIS RED: the card module no longer importing the Wallet module (which
  exports the links); the parameter asked for by its TYPE instead of the token (a `Pick<...> | null` type leaves only `Object` for
  Nest, and `@Optional()` then injects nothing). Reads the source without its comments; it proves the lines, not a running app.
*/
const code = (path: string): string =>
  readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("the card mail gets the Wallet links", () => {
  it("the card module imports the Wallet module, which exports the links", () => {
    assert.match(
      code("src/loyalty-card/loyalty-card.module.ts"),
      /imports:\s*\[[^\]]*\bLoyaltyWalletModule\b[^\]]*\]/,
    );
    assert.match(
      code("src/loyalty-wallet/loyalty-wallet.module.ts"),
      /exports:\s*\[[^\]]*\bLoyaltyWalletLinks\b[^\]]*\]/,
    );
  });

  it("the service asks for the links by their token", () => {
    assert.match(
      code("src/loyalty-card/loyalty-card-link.service.ts"),
      /@Optional\(\)\s*@Inject\(LoyaltyWalletLinks\)\s*private readonly wallet\b/,
    );
  });
});
