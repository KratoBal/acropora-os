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

  // the card's wording (e295215d, acrobot 65168): the same two silent failure modes, for the texts
  it("the card's texts reach the mail, the passes and the Customer texts page: modules import it, services ask by token", () => {
    for (const path of [
      "src/loyalty-card/loyalty-card.module.ts",
      "src/loyalty-wallet/loyalty-wallet.module.ts",
      "src/webshop-customer-texts/webshop-customer-texts.module.ts",
    ])
      assert.match(
        code(path),
        /imports:\s*\[[^\]]*\bLoyaltyCardTextsModule\b[^\]]*\]/,
        path,
      );
    assert.match(
      code("src/loyalty-card-texts/loyalty-card-texts.module.ts"),
      /exports:\s*\[[^\]]*\bLoyaltyCardTextsService\b[^\]]*\]/,
    );
    assert.match(
      code("src/loyalty-card/loyalty-card-link.service.ts"),
      /@Optional\(\)\s*@Inject\(LoyaltyCardTextsService\)\s*private readonly cardTexts\b/,
    );
    assert.match(
      code("src/webshop-customer-texts/webshop-customer-texts.service.ts"),
      /@Inject\(LoyaltyCardTextsService\)\s*private readonly cardTexts\b/,
    );
  });

  // the Wallet images (55864e4c): the wallet asks for the images service by class, the module exports it, the controller is registered
  it("the card's images reach the Wallet and the page: the module exports the service, the wallet asks for it, the controller is registered", () => {
    assert.match(
      code("src/loyalty-card-texts/loyalty-card-texts.module.ts"),
      /exports:\s*\[[^\]]*\bLoyaltyCardImagesService\b[^\]]*\]/,
    );
    assert.match(
      code("src/loyalty-wallet/loyalty-wallet.service.ts"),
      /@Optional\(\)\s*private readonly cardImages\?: LoyaltyCardImagesService/,
    );
    assert.match(
      code("src/webshop-customer-texts/webshop-customer-texts.module.ts"),
      /controllers:\s*\[[^\]]*\bLoyaltyCardImagesController\b[^\]]*\]/,
    );
  });

  // the card mail's re-send (ec749b25): the same silent failure modes, for the new service and its controller
  it("the re-send asks for the sender, the links and the texts by token, and its controller and service are registered", () => {
    const service = code("src/loyalty-card/loyalty-card-refresh.service.ts");
    assert.match(service, /@Inject\(MAIL_SENDER\)\s*private readonly mail\b/);
    assert.match(
      service,
      /@Optional\(\)\s*@Inject\(LoyaltyWalletLinks\)\s*private readonly wallet\b/,
    );
    assert.match(
      service,
      /@Optional\(\)\s*@Inject\(LoyaltyCardTextsService\)\s*private readonly cardTexts\b/,
    );
    assert.match(
      service,
      /@Optional\(\)\s*@Inject\(TICKET_MAIL_ENV\)\s*private readonly environment\b/,
    );
    const module = code("src/loyalty-card/loyalty-card.module.ts");
    assert.match(
      module,
      /controllers:\s*\[[^\]]*\bLoyaltyCardRefreshController\b[^\]]*\]/,
    );
    assert.match(
      module,
      /providers:\s*\[[^\]]*\bLoyaltyCardRefreshService\b[^\]]*\]/,
    );
  });

  // the Wallet health view (task t-20261203-wallet-egeszseg): the recorders are asked for by token (`@Optional()` would inject nothing silently
  // by type), the repository is exported to the card module, and the endpoint is registered
  it("the health view: both services ask for the run recorder by token, the Wallet module exports it, the endpoint is registered", () => {
    assert.match(
      code("src/loyalty-wallet/loyalty-wallet.service.ts"),
      /@Optional\(\)\s*@Inject\(WalletRunsRepository\)\s*private readonly runs\b/,
    );
    assert.match(
      code("src/loyalty-wallet/apple-wallet-push.service.ts"),
      /@Optional\(\)\s*@Inject\(WalletRunsRepository\)\s*private readonly runs\b/,
    );
    const wallet = code("src/loyalty-wallet/loyalty-wallet.module.ts");
    assert.match(
      wallet,
      /providers:\s*\[[^\]]*\bWalletRunsRepository\b[^\]]*\]/,
    );
    assert.match(wallet, /exports:\s*\[[^\]]*\bWalletRunsRepository\b[^\]]*\]/);
    assert.match(
      code("src/loyalty-card/loyalty-card.module.ts"),
      /controllers:\s*\[[^\]]*\bLoyaltyCardWalletHealthController\b[^\]]*\]/,
    );
    assert.match(
      code("src/loyalty-card/loyalty-card-wallet-health.controller.ts"),
      /@Optional\(\)\s*@Inject\(LoyaltyWalletLinks\)\s*private readonly wallet\b/,
    );
  });
});
