import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertReefClubEnvironment,
  forbiddenEnvironmentNames,
  forbiddenReason,
} from "./reefclub-environment.js";

/**
 * Every environment name the INTERNAL code reads (from the sources, not from a
 * hand-kept list) and every name in `.env.example`. Read at test time, so a
 * new internal variable is in the set the moment it is written.
 */
function internalEnvironmentNames(): Set<string> {
  const names = new Set<string>();
  const pattern = /(?:process\.env|environment|env)\.([A-Z][A-Z0-9_]+)/g;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== "reefclub") walk(path);
      } else if (path.endsWith(".ts") && !entry.startsWith("main-reefclub")) {
        for (const match of readFileSync(path, "utf8").matchAll(pattern))
          names.add(match[1]!);
      }
    }
  };
  walk("src");
  for (const line of readFileSync("../../.env.example", "utf8").split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=/.exec(line);
    if (match) names.add(match[1]!);
  }
  return names;
}

/**
 * THE INTERNAL NAMES THE REEFCLUB PROCESS MAY STILL CARRY, AS AN EXPLICIT
 * LIST: none of them is a secret (addresses, switches, intervals, release
 * metadata), and a refusal on them would only make the deploy configuration
 * longer. `NEV` and `PELDA_*` are not variables at all: they come from code
 * comments the source scan reads.
 *
 * A NEW INTERNAL NAME THAT THE RULE DOES NOT REFUSE TURNS THE TEST BELOW RED,
 * and the fix is a decision: either the rule refuses it (a secret, an
 * integration), or it is added here with the reason it is harmless.
 */
const NOT_SECRET_INTERNAL_NAMES = new Set([
  // the accounts of machines that get no access notice: e-mail addresses of our own, not a secret
  "ACCESS_NOTICE_SKIP_EMAILS",
  // the AI projection's link stripping (card 9d060f5c, R3): exactly "true" turns it on, a boolean, not a secret
  "AI_PRODUCT_SEARCH_STRIP_LINKS",
  "API_KEEP_ALIVE_TIMEOUT_MS",
  "API_URL",
  "APP_URL",
  // the brand page template's image address (card 15b5ad54): the webshop's public image prefix, an address, not a secret
  "BRAND_IMAGE_URL_PREFIX",
  // the AquaWiz hourly import (card af1c6852): a switch (exactly "true" turns it on) and a minute count, not secrets (the password is
  // stored encrypted in the database; its AQUAWIZ_CREDENTIAL_* key variables are refused by the rule's shape)
  "AQUAWIZ_SYNC_ENABLED",
  "AQUAWIZ_SYNC_INTERVAL_MINUTES",
  "AQUARIUM_MEASUREMENT_MAIL_FROM",
  "AQUARIUM_MEASUREMENT_MAIL_FROM_NAME",
  // the article images' public address base (2026-10-26): an origin, not a secret
  "ARTICLE_IMAGE_PUBLIC_BASE_URL",
  "ASSET_QR_BASE_URL",
  // the switch of the AI service's glossary editor (card 7a5ea203, part C): exactly "true" turns it on, a boolean, not a secret
  "AI_GLOSSARY_EDITOR",
  // the OCR of a scanned asset document (card 126f9b92): exactly "true" turns it on, a boolean, not a secret
  "ASSET_DOCUMENT_OCR",
  "BILLING_ISSUE_ENABLED",
  // the Live Studio's draw routes (task os-sorsolas-studio-kulcs-20261222): exactly "true" opens them, a boolean, not a secret; the
  // keys live hashed in the database, not in the environment
  "GAME_STUDIO_DRAW_ENABLED",
  // the paid proforma's automatic advance (card ac1ac9b8): off, observe or on, a switch, not a secret
  "BILLING_AUTO_ADVANCE",
  // the final invoice's own issue switch (2026-12-16): exactly "true" turns it on, a boolean, not a secret
  "BILLING_FINAL_INVOICE_ISSUE_ENABLED",
  // the loyalty point line's shape on the webshop invoice (card e62a1a64): `discount` or `payment`, a switch, not a secret
  "WEBSHOP_LOYALTY_INVOICE_SHAPE",
  // the webshop invoice takes its lines from stock (card 24a40d20): a switch, not a secret
  "WEBSHOP_STOCK_SETTLE",
  "WEBSHOP_STOCK_SETTLE_SINCE",
  // the daily buyer tax-number check of the issued invoices (card aaf4f09d): a switch, not a secret
  "BUYER_TAX_CHECK_ENABLED",
  // the instant from which a closed stock count stays out of the old shop (card faac4e7e): a date, not a secret
  "STOCK_COUNT_NEW_SHOP_ONLY_FROM",
  // the one-partner-register duplicate measurement (step 1): a switch, not a secret
  "PARTNER_DUPLICATE_REPORT_ENABLED",
  // the test-only switch for the Brands page catalog buttons: a boolean, not a secret
  "CATALOG_ADMIN_ACTIONS_ENABLED",
  // the catalog buttons' allowed Medusa host names (second guard): host names, not a secret
  "CATALOG_ACTION_MEDUSA_HOSTS",
  // the stage-only permission to load the demo rows (`stage` or empty): a switch, not a secret
  // the shop-text switch of the customer candidates (V3.4 S2c): exactly "true" turns it on, a boolean, not a secret
  "CUSTOMER_CANDIDATES_ALLOW_SHOP_TEXT",
  "DEMO_DATA_ALLOWED",
  // the document retention cleanup's apply permission (t-20261205-dokumodell-torlo): exactly "1", with --apply, a switch, not a secret
  "DOCUMENT_RETENTION_APPLY",
  // the daily PDF catch-up switches (booleans, #1819 and the cmfx letter fill)
  "EXTERNAL_INVOICE_MAIL_PDF_SCHEDULE",
  "EXTERNAL_INVOICE_PDF_SCHEDULE",
  "HANDOVER_MAIL_MAX_ATTACHMENT_BYTES",
  // the TEST storefront's origin for the home page admin's preview (2b-1): an address, not a secret
  "HOMEPAGE_PREVIEW_ALLOWED",
  "HOMEPAGE_STOREFRONT_URL",
  // the Mediatar's connection settings (task os-mediatar-menu): the mode switch (`stub` or `live`), the library's address on the private
  // network, a time limit and the smart search switch: none is a secret. The KEY (IMMICH_API_KEY) is refused by the name's shape.
  "IMMICH_API_MODE",
  "IMMICH_BASE_URL",
  "IMMICH_SHARE_BASE_URL",
  "IMMICH_SMART_SEARCH",
  "IMMICH_TIMEOUT_MS",
  // the upload's target album (56d7a410): an album id, not a secret; its key (IMMICH_UPLOAD_API_KEY) is refused by the name's shape
  "IMMICH_UPLOAD_ALBUM_ID",
  "INCOMING_FOREIGN_READ_ENABLED",
  "INCOMING_FOREIGN_READ_INTERVAL_MINUTES",
  "INCOMING_FOREIGN_READ_SINCE",
  // the known-supplier rules' switch and its two settings (acrobot 57884): a switch, a switch and a domain list, none a secret
  "INVOICE_SUPPLIER_RULES",
  "INVOICE_SUPPLIER_RULES_AMOUNTLESS",
  "INVOICE_SUPPLIER_RULE_TRUSTED_DOMAINS",
  // the research source discovery's switch (S2): on | off, not a secret
  "KNOWLEDGE_DISCOVERY",
  // the loyalty card's switch (acrobot 65143): `on` or anything else, not a secret
  "LOYALTY_CARD",
  // the loyalty card mail's From: address and display name (card e295215d): an address, not a secret
  "LOYALTY_CARD_MAIL_FROM",
  "LOYALTY_CARD_MAIL_FROM_NAME",
  "MAINTENANCE_INVOICE_ISSUE_ENABLED",
  // the Mediatar's scheduled tagging (mediatar-ai-cimkezes): an on switch, a daily picture count and the one album it may take
  // pictures from (an Immich album id), none a secret
  "MEDIA_TAGGING_ALBUM_ID",
  "MEDIA_TAGGING_DAILY_IMAGES",
  "MEDIA_TAGGING_ENABLED",
  // the erasure answer's two sentences (os-mediatar-eltunt-kepek PR 3c): text for a person, not secrets
  "MEDIATAR_ERASURE_AI_NOTE",
  "MEDIATAR_ERASURE_BACKUP_NOTE",
  // the chunked video upload (3c51d89f): an on switch and the temp folder's absolute path, neither a secret
  "MEDIATAR_VIDEO_TEMP_DIR",
  "MEDIATAR_VIDEO_UPLOAD_ENABLED",
  // the video cleaner starts ffmpeg with an environment of only PATH and LANG (the program finds ffmpeg and ffprobe by it); the spec of the cleaner reads
  // REQUIRE_FFMPEG (the CI sets it, so a missing program is a red test, not a skip). Neither is a secret.
  "PATH",
  "REQUIRE_FFMPEG",
  // the video projects' NAS root (mediatar-projektek-s1): an smb:// address with no credentials (refused there), shown to staff, not a secret
  "MEDIATAR_PROJECTS_ROOT",
  // the project folder writer (card ac6f3a34): a switch, the NAS's address, port and user, and the share's path; none a secret (the
  // password and the host key fingerprint are refused by the rule as secret-shaped names)
  "MEDIATAR_NAS_FOLDERS_ENABLED",
  "MEDIATAR_NAS_SFTP_HOST",
  "MEDIATAR_NAS_SFTP_PORT",
  "MEDIATAR_NAS_SFTP_ROOT",
  "MEDIATAR_NAS_SFTP_USER",
  "MISSING_INVOICES_DRIVE_FOLDER_URL",
  // the payment intermediaries of the missing-invoices matching (acrobot 58103): a list of name patterns, not a secret
  "MISSING_INVOICES_PAYMENT_INTERMEDIARIES",
  // the Lejáró számlák weekly mail (acrobot 58274): the default sender address and name and the scheduler's kill-switch, none a secret
  "DUE_INVOICES_MAIL_FROM",
  "DUE_INVOICES_MAIL_FROM_NAME",
  // the account-keeping bank's tax base for the due list's bank-deduction reason (barracuda 58920): company data, not a secret
  "DUE_INVOICES_ACCOUNT_BANK_TAX_BASES",
  "DUE_INVOICES_MAIL_SCHEDULER",
  // the billing document mail's sender (acrobot 75812): an address and two display names, none a secret
  "BILLING_DOCUMENT_MAIL_FROM",
  "BILLING_DOCUMENT_MAIL_FROM_NAME",
  "BILLING_DOCUMENT_WEBSHOP_MAIL_FROM_NAME",
  // the CI runner's own marker (set to "true" by GitHub Actions): the wallet tests read it to make a missing openssl a FAILURE in CI
  // instead of a silent skip; a boolean, not a secret
  "CI",
  "MNB_API_URL",
  "NEV",
  "NEXT_PROXY_TIMEOUT_MS",
  "NODE_ENV",
  "OWN_IMAGE_REFERENCE_HOSTS",
  // the one-time feed backfill's pause between two Agent queries (6fd8c574): an interval, not a secret
  "FEED_BACKFILL_DELAY_MS",
  // the giveaway page's public address, the base of its confirmation link (card 31445d0f): an origin, not a secret
  "JATEK_PUBLIC_URL",
  // the giveaway's daily mail cap (acrobot, 2026-11-05): a number, not a secret
  "JATEK_MAIL_DAILY_CAP",
  // the switch of the giveaway's scheduled mail queue drain (card 31445d0f): a switch, not a secret
  "JATEK_MAIL_QUEUE_AUTO",
  // the switch of the giveaway's weekly notice (card 31445d0f): a switch, not a secret
  "JATEK_WEEK_NOTICE_AUTO",
  // the giveaway's sender and Reply-To addresses (acrobot 44556): addresses, not secrets (its SMTP login and key are under
  // JATEK_SMTP_, which the ReefClub rule refuses as an internal integration)
  "JATEK_MAIL_FROM",
  "JATEK_MAIL_REPLY_TO",
  // the stage-only switch for a confirmation link without the mail: a switch, not a secret
  "JATEK_TEST_LINKS",
  // the giveaway's data erasure (card bc0ca668): days after the grand prize draw, and its dry-run switch, not secrets
  "JATEK_ERASE_AFTER_DAYS",
  "JATEK_ERASE_DRY_RUN",
  "JATEK_ERASE_DEADLINE",
  // the switch for removing the sent mails from the sender's mailbox (card jatek-level-torles): a switch, not a secret
  "JATEK_ERASE_MAIL",
  "PAID_MARKS_AUTO_DAYS",
  "PAID_MARKS_AUTO_HOUR",
  // the parcel status sync's thank-you mail on closing (card ef84489d): exactly "true" turns it on, a boolean, not a secret
  "PARCEL_STATUS_SYNC_NOTIFY_CUSTOMER",
  // the carrier status observer's schedule (task t-20261130-futar-megfigyelo-utemezett): an interval and a start-up delay in minutes, numbers, not secrets
  "PARCEL_STATUS_OBSERVE_INTERVAL_MINUTES",
  "PARCEL_STATUS_OBSERVE_STARTUP_DELAY_MINUTES",
  "PARTNER_URL",
  "PELDA_KOMMENT",
  "PELDA_KOZVETLEN",
  // the till's loyalty redemption switch (card e295215d, 4th slice): exactly "on" turns it on, off by default, a boolean, not a secret
  "POS_LOYALTY_REDEMPTION",
  // the store points on the UNAS balance (c6607f50): switches, the approval reference and a percent; the redemption from it (e295215d): its
  // switch and its rule's numbers (minimum order, minimum points, percent), not secrets
  "POS_LOYALTY_UNAS",
  "POS_LOYALTY_UNAS_APPROVAL",
  "POS_LOYALTY_UNAS_PERCENT",
  "POS_LOYALTY_UNAS_REDEEM",
  "POS_LOYALTY_UNAS_REDEEM_MAX_PERCENT",
  "POS_LOYALTY_UNAS_REDEEM_MIN_ORDER_HUF",
  "POS_LOYALTY_UNAS_REDEEM_MIN_POINTS",
  "POS_LOYALTY_UNAS_WRITE",
  "PORT",
  "PUSH_REDIRECT_TO_USER_IDS",
  "QUOTES_ENABLED",
  "QUOTES_PILOT_USER_IDS",
  // the internal API's switch for issuing ReefClub codes (#1778): a boolean, and the ReefClub's own
  // web address, which the ReefClub process reads anyway (`REEFCLUB_WEB_URL`); neither is a secret
  "REEFCLUB_LINKING_ENABLED",
  // the run-out reminder's draft-text permission (V3.2): exactly "true" on the test site only, a boolean, not a secret
  "REEFCLUB_RUNOUT_ALLOW_DRAFT_TEXT",
  // the run-out reminder's switch (V3.2): exactly "true" turns it on, a boolean, not a secret
  "REEFCLUB_RUNOUT_ENABLED",
  // the "mi lóg ki" switch (V3.4 S3): exactly "true" turns it on, a boolean, not a secret
  "REEFCLUB_WATER_HINTS_ENABLED",
  "REEFCLUB_WEB_URL",
  "RELEASE_COMMIT_SHA",
  "RELEASE_EVIDENCE_EXPECTED_REPOSITORY",
  "RELEASE_IMAGE_COMMIT_SHA",
  // the full-profile rich text's image host allowlist (#1877, #1878): host names, not a secret
  "RICH_TEXT_IMAGE_HOSTS",
  "RUN_BRAND_INTEGRATION",
  "RUN_DB_INTEGRATION",
  // the global search's time limit for an external group, in milliseconds: a number, not a secret
  "SEARCH_EXTERNAL_GROUP_TIMEOUT_MS",
  // the Stripe settlement pull (A9): a switch and a minute count, not secrets (the OS holds no Stripe key)
  "STRIPE_SETTLEMENT_SYNC_ENABLED",
  "STRIPE_SETTLEMENT_SYNC_INTERVAL_MINUTES",
  "VIES_API_URL",
  // the webshop problem report pull (V1.2): a switch, two minute counts and a user id: not secrets
  "WEBSHOP_COMPLAINT_ASSIGNEE_ID",
  "WEBSHOP_COMPLAINT_PULL_ENABLED",
  "WEBSHOP_COMPLAINT_PULL_INTERVAL_MINUTES",
  "WEBSHOP_COMPLAINT_PULL_STARTUP_DELAY_MINUTES",
  // the test OS's stub tracking-number notice switch (card cdb171a9, nautilus B6): exactly "true" lets a stub parcel number send the mail, a boolean, not a secret
  "WEBSHOP_PARCEL_NOTICE_STUB",
  // the webshop withdrawal pull (V0.3): the same four kinds of name: a switch, two minute counts and a user id
  "WEBSHOP_WITHDRAWAL_ASSIGNEE_ID",
  "WEBSHOP_WITHDRAWAL_PULL_ENABLED",
  "WEBSHOP_WITHDRAWAL_PULL_INTERVAL_MINUTES",
  "WEBSHOP_WITHDRAWAL_PULL_STARTUP_DELAY_MINUTES",
  // the webshop transfers' live bank pairing (card d31a66a3, S5): a three-way switch (off | observe | write), not a secret
  "WEBSHOP_TRANSFER_PAIRING_MODE",
  // the guest invoice download's public API address (V1.1): an origin, not a secret (its SECRET twin is refused by the rule)
  "WEBSHOP_INVOICE_PUBLIC_BASE_URL",
  // the switch of the guest invoice by e-mail (card 485f2191): "on" or nothing, not a secret
  "WEBSHOP_INVOICE_MAIL",
  "WEB_URL",
]);

describe("ReefClub környezet-lista (terv v6.1, 2.1)", () => {
  it("a terv négy megnevezett belső titka megállítja az indulást", () => {
    for (const name of [
      "ACROPORA_AI_ACCESS_TOKEN",
      "GMAIL_TICKET_REFRESH_TOKEN",
      "SESSION_SECRET",
      "DATABASE_URL",
    ])
      assert.ok(forbiddenReason(name), `${name} át kellene, hogy essen? nem`);
  });

  it("a forrás minden belső változóját vagy tiltja, vagy kifejezetten nem-titoknak sorolja", () => {
    const names = internalEnvironmentNames();
    // The control on the scan: an empty or truncated set would pass anything.
    assert.ok(names.size > 200, `csak ${names.size} nevet talált a keresés`);
    assert.ok(names.has("GMAIL_TICKET_REFRESH_TOKEN"));

    const unclassified = [...names].filter(
      (name) => !forbiddenReason(name) && !NOT_SECRET_INTERNAL_NAMES.has(name),
    );
    assert.deepEqual(
      unclassified.sort(),
      [],
      "új belső változó, amit a ReefClub-szabály nem tilt és a lista nem sorol be",
    );
  });

  it("a nem-titok lista minden eleme létező belső név, és egyiket sem tiltja a szabály", () => {
    const names = internalEnvironmentNames();
    for (const name of NOT_SECRET_INTERNAL_NAMES) {
      assert.ok(names.has(name), `${name}: már nem olvassa a belső kód`);
      assert.equal(forbiddenReason(name), null, name);
    }
  });

  it("egy új, ismeretlen szolgáltató titka a név alakja miatt megáll", () => {
    for (const name of [
      "NEWVENDOR_API_KEY",
      "NEWVENDOR_ACCESS_TOKEN",
      "WEBHOOK_SIGNING_SECRET",
      "X_PASSWORD",
      "FOO_PRIVATE_PEM",
      "BAR_SERVICE_ACCOUNT_JSON",
      "MASTER_KEY_V2",
    ])
      assert.ok(forbiddenReason(name), name);
  });

  // WHAT TURNS THIS RED (acrobot 44556): the game's SMTP login and key (JATEK_SMTP_USER, JATEK_SMTP_PASS: "PASS" is not in the
  // secret shape) reaching the public process without being refused; the game's two addresses being refused for no reason.
  it("a játék SMTP-belépése és kulcsa tiltott a ReefClub-folyamatban, a két címe nem titok", () => {
    for (const name of [
      "JATEK_SMTP_HOST",
      "JATEK_SMTP_PORT",
      "JATEK_SMTP_USER",
      "JATEK_SMTP_PASS",
    ])
      assert.match(forbiddenReason(name) ?? "", /JATEK_SMTP_/, name);
    for (const name of ["JATEK_MAIL_FROM", "JATEK_MAIL_REPLY_TO"])
      assert.equal(forbiddenReason(name), null, name);
  });

  it("a REEFCLUB_ előtag alatti titok megengedett, az az övé", () => {
    for (const name of [
      "REEFCLUB_DATABASE_URL",
      "REEFCLUB_MAIL_CLIENT_SECRET",
      "REEFCLUB_MAIL_REFRESH_TOKEN",
    ])
      assert.equal(forbiddenReason(name), null, name);
  });

  it("a konténer ReefClub-kapcsolója (REEFCLUB_PROCESS) átmegy, egy ACROPORA_ alakú nem (6. szelet)", () => {
    // docker-entrypoint.sh starts the ReefClub process on this name; with an
    // ACROPORA_ name the process would stop here before serving anything.
    assert.equal(forbiddenReason("REEFCLUB_PROCESS"), null);
    assert.ok(forbiddenReason("ACROPORA_PROCESS"));
  });

  it("minden tiltott nevet egyszerre felsorol, értéket egyet sem", () => {
    const environment = {
      REEFCLUB_DATABASE_URL: "postgresql://rc",
      DATABASE_URL: "postgresql://titkos-belso",
      UNAS_API_KEY: "titkos-unas",
      PATH: "/usr/bin",
    };
    assert.deepEqual(forbiddenEnvironmentNames(environment), [
      "DATABASE_URL (titok alakú név)",
      "UNAS_API_KEY (titok alakú név)",
    ]);
    assert.throws(
      () => assertReefClubEnvironment(environment),
      (error: Error) =>
        error.message.includes("DATABASE_URL") &&
        error.message.includes("UNAS_API_KEY") &&
        !error.message.includes("titkos"),
    );
  });

  it("az üres értékű tiltott név is megállít: a belső .env betöltése maga a jel", () => {
    assert.throws(() => assertReefClubEnvironment({ SESSION_SECRET: "" }));
  });

  it("productionben a saját adatbázis-cím és a webcím nélkül sem indul", () => {
    assert.throws(
      () => assertReefClubEnvironment({ NODE_ENV: "production" }),
      /REEFCLUB_DATABASE_URL, REEFCLUB_WEB_URL/,
    );
    assert.doesNotThrow(() =>
      assertReefClubEnvironment({
        NODE_ENV: "production",
        REEFCLUB_DATABASE_URL: "postgresql://rc",
        REEFCLUB_WEB_URL: "https://reefclub.example",
        PATH: "/usr/bin",
        HOSTNAME: "x",
      }),
    );
  });
});
