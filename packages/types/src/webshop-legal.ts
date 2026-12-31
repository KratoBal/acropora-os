/**
 * THE LEGAL PART OF THE ORDER CONFIRMATION (commerce-audit-2026-10-27, P0 #2;
 * acrobot 36693, option A).
 *
 * === WHY THE OS HOLDS IT ===
 *
 * The customer must receive the terms (ASZF), the withdrawal information, the
 * model withdrawal form and the company's data on a durable medium, that is in
 * the confirmation itself; the webshop's page does not do that. The Fogyasztóbarát
 * API gives its documents only to a registered domain's browser (a server
 * request gets error 1002, and faking the Referer is forbidden), and the OS
 * renders this mail anyway. So the texts live here, in versioned blocks, and
 * the shop only says WHICH version the customer accepted at checkout (the cart's
 * `aszf_elfogadas.verzio`, carried in the facts as `legal_version`).
 *
 * === THE TEXTS ARE EDITED IN THE OS, AND A GAP HOLDS THE MAIL (2026-12-22, acrobot 77757) ===
 *
 * The four blocks no longer have to be loaded as code: the OS settings page "Webshop jogi szövegek" stores a text per version and block (`WebshopLegalText`),
 * and every function below takes those stored texts (`WebshopLegalTexts`) as a parameter. A block with no stored text is still a marked placeholder, and
 * `webshopLegalSendRefusal` still holds a live confirmation while ANY block of its version is empty or a placeholder. So the cut-over day is a save, not a release.
 *
 * (The part below is the original reasoning, kept because it is why a gap holds the mail.)
 *
 * === THE TEXTS ARE PLACEHOLDERS ON PURPOSE ===
 *
 * Acrobot, 36693: do not copy the Fogyasztóbarát texts now; the blocks carry a
 * marked placeholder, and Balázs loads the real texts at the cut-over (card
 * f6cb0a51). Every placeholder block says so in the mail itself
 * (`WEBSHOP_LEGAL_PLACEHOLDER_MARK`), so a test mail cannot pass for a finished
 * one, and `webshopLegalIsComplete` tells a go-live check whether any is left.
 * The company's data comes from `ACROPORA_COMPANY` (one source for every
 * outgoing document); its tax number is only the eight-digit base there and the
 * company registration number is missing, so the two lines are placeholders too.
 *
 * === A VERSION THE OS DOES NOT KNOW IS REFUSED, NOT GUESSED ===
 *
 * The render answers 422 and the shop holds the mail: a confirmation carrying
 * other terms than the customer accepted would be a wrong mail, and a wrong
 * mail cannot be taken back (the same rule the rest of the renderer follows).
 * A missing version (`null`: a cart with no acceptance record) gets no legal
 * part at all, as before this change: the gap is the shop's to close, not
 * something to paper over with a guessed text.
 */
import { ACROPORA_COMPANY } from "./company.js";
import { SHOP_CONTACT } from "./webshop-mail.js";

export const WEBSHOP_LEGAL_BLOCK_IDS = [
  "aszf",
  "elallasi-tajekoztato",
  "elallasi-nyilatkozat",
  "adatkezeles",
] as const;
export type WebshopLegalBlockId = (typeof WEBSHOP_LEGAL_BLOCK_IDS)[number];

export interface WebshopLegalBlock {
  readonly id: WebshopLegalBlockId;
  readonly title: string;
  /** The paragraphs of the text; empty while the block is a placeholder. */
  readonly paragraphs: readonly string[];
  readonly placeholder: boolean;
}

export const WEBSHOP_LEGAL_PLACEHOLDER_MARK = "[HELYŐRZŐ]";

const placeholderBlock = (
  id: WebshopLegalBlockId,
  title: string,
): WebshopLegalBlock => ({ id, title, paragraphs: [], placeholder: true });

const blocksOfVersion = (): readonly WebshopLegalBlock[] => [
  placeholderBlock("aszf", "Általános szerződési feltételek"),
  placeholderBlock("elallasi-tajekoztato", "Tájékoztató az elállási jogról"),
  placeholderBlock("elallasi-nyilatkozat", "Elállási nyilatkozat (minta)"),
  placeholderBlock("adatkezeles", "Adatkezelési tájékoztató"),
];

export interface WebshopLegalVersion {
  readonly label: string;
  readonly blocks: readonly WebshopLegalBlock[];
}

/**
 * The versions the shop can name. `unas-shop-2026-09-29` is what the checkout
 * records while the Fogyasztóbarát switch is off (the old shop's terms);
 * `fogyasztobarat-JPNFMVH0` is what it records once the switch is on (commerce
 * `ASZF_VERZIO`: `fogyasztobarat-<shop id>`); `teszt-mod` is what the TEST shop records
 * in test mode. A new version is a new entry,
 * never an edit of an old one: an order keeps the version it was placed under.
 */
export const WEBSHOP_LEGAL_VERSIONS: Readonly<
  Record<string, WebshopLegalVersion>
> = {
  "unas-shop-2026-09-29": {
    label: "a mai bolt feltételei (2026-09-29)",
    blocks: blocksOfVersion(),
  },
  "fogyasztobarat-JPNFMVH0": {
    label: "a Fogyasztóbarát dokumentumai",
    blocks: blocksOfVersion(),
  },
  // The TEST shop's mode (commerce `LEGAL_GATE_MODE=test`, Balázs 2026-11-02):
  // Fogyasztóbarát answers only shop.acropora.hu, so the test shop takes orders
  // without its documents and the record names this version. The blocks are the
  // same marked placeholders, so a test mail cannot pass for a finished one; the
  // live shop never records it (the checkout refuses test mode there).
  "teszt-mod": {
    label:
      "teszt kirakat: a jogi dokumentumok az átálláskor a Fogyasztóbarátból jönnek",
    blocks: blocksOfVersion(),
  },
};

/**
 * THE VERSIONS THE OS STORES BESIDE THE CODE'S THREE (acrobot 77794 / 77796, 2026-12-22): a legal text a confirmation has gone out with is LOCKED, and a change is a NEW
 * version, which the OS creates (a stored id and label) and the checkout then records. The functions below take those stored ids as a last parameter (`versions`);
 * without it only the three of `WEBSHOP_LEGAL_VERSIONS` are known, as before. A stored version has the same four blocks as any other, empty until saved.
 */
export type WebshopLegalVersions = Readonly<
  Record<string, { readonly label: string }>
>;

/** A version the OS knows: one of the code's three, or one it stores. Own properties only (`__proto__` is no version). */
const knownVersion = (
  key: string,
  versions: WebshopLegalVersions = {},
): WebshopLegalVersion | undefined => {
  if (Object.prototype.hasOwnProperty.call(WEBSHOP_LEGAL_VERSIONS, key))
    return WEBSHOP_LEGAL_VERSIONS[key];
  if (Object.prototype.hasOwnProperty.call(versions, key))
    return { label: versions[key]!.label, blocks: blocksOfVersion() };
  return undefined;
};

/** Whether the OS knows this version (code or stored). */
export const webshopLegalVersionKnown = (
  key: string,
  versions: WebshopLegalVersions = {},
): boolean => knownVersion(key, versions) !== undefined;

/**
 * THE TEXTS THE OS SETTINGS HOLD: version, then block id, then the text (paragraphs separated by a blank line). Plain text: the mail
 * escapes it and makes the paragraphs, so a saved text cannot carry markup into a customer's mail.
 */
export type WebshopLegalTexts = Readonly<
  Record<string, Partial<Record<WebshopLegalBlockId, string>>>
>;

/** A stored text as paragraphs: split on blank lines, line breaks inside a paragraph kept as spaces, empty ones dropped. */
export function webshopLegalParagraphs(
  text: string | null | undefined,
): string[] {
  return (text ?? "")
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((paragraph) =>
      paragraph
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join(" "),
    )
    .filter(Boolean);
}

/**
 * A SAVED TEXT THAT STILL CARRIES AN OPEN MARK IS NO TEXT (barracuda 77792): a draft with `[KITÖLTENDŐ: ...]` (or `[HELYŐRZŐ`, `[TO BE FILLED IN`) in it is exactly
 * what the send gate exists to keep from the customer, and the draft of a legal text is made with that very mark (the shop's dictionary uses it too). The mark is
 * the bracket and the capitals, so a prose "kitöltendő" or a lower-case "helyőrző" is not one.
 */
export const webshopLegalHasOpenMark = (
  text: string | null | undefined,
): boolean => /\[\s*(?:KITÖLTENDŐ|HELYŐRZŐ|TO BE FILLED IN)/.test(text ?? "");

/**
 * THE BLOCKS OF A KNOWN VERSION AS THEY STAND: the stored text where there is one, the code's marked placeholder where there is not
 * (a block whose stored text has no paragraph, or still has an open mark, is a gap, not a text).
 */
export function webshopLegalBlocks(
  version: string,
  stored: WebshopLegalTexts = {},
  versions: WebshopLegalVersions = {},
): readonly WebshopLegalBlock[] {
  const known = knownVersion(version, versions);
  if (!known) return [];
  const own = Object.prototype.hasOwnProperty.call(stored, version)
    ? stored[version]
    : undefined;
  return known.blocks.map((block) => {
    const saved = own?.[block.id];
    const paragraphs = webshopLegalParagraphs(saved);
    return paragraphs.length > 0 && !webshopLegalHasOpenMark(saved)
      ? { id: block.id, title: block.title, paragraphs, placeholder: false }
      : block;
  });
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The company's lines: what the OS knows, and a marked gap for what it does not (an empty constant is a gap too). */
function companyLines(): readonly string[] {
  const value = (v: string) => (v.trim() ? v : WEBSHOP_LEGAL_PLACEHOLDER_MARK);
  return [
    `Név: ${ACROPORA_COMPANY.name}`,
    `Székhely: ${ACROPORA_COMPANY.address}`,
    `Adószám: ${value(ACROPORA_COMPANY.taxNumber)}`,
    `Cégjegyzékszám: ${value(ACROPORA_COMPANY.companyRegistrationNumber)}`,
    // THE CUSTOMER'S CONTACT ADDRESS IS THE SHOP'S, webshop@ (Balázs, 2026-12-22, #14): not the office's info@ that the quote and service documents carry
    `E-mail: ${SHOP_CONTACT}`,
    `Telefon: ${ACROPORA_COMPANY.phone}`,
    `Web: ${ACROPORA_COMPANY.web}`,
  ];
}

export type WebshopLegalPart =
  | { readonly ok: true; readonly html: string; readonly text: string }
  | { readonly ok: false; readonly reason: string };

/**
 * The legal part of one confirmation, for the version the customer accepted.
 * `null` (or an empty string) is no part: see the header. An unknown version is
 * a refusal with a one-sentence reason the OS shows next to the held mail.
 * `stored` is what the settings page holds; without it every block is the code's placeholder.
 */
export function webshopLegalPart(
  version: string | null | undefined,
  stored: WebshopLegalTexts = {},
  versions: WebshopLegalVersions = {},
): WebshopLegalPart | null {
  const key = version?.trim();
  if (!key) return null;
  const known = knownVersion(key, versions);
  if (!known)
    return {
      ok: false,
      reason: `A rendelés jogi tájékoztatójának verziója (${key}) ismeretlen, ezért a visszaigazoló nem küldhető el: a vevő más szöveget kapna, mint amit elfogadott.`,
    };
  const blocks = webshopLegalBlocks(key, stored, versions);

  const blockHtml = blocks.map((block) => {
    const body = block.placeholder
      ? `<p><em>${escapeHtml(
          `${WEBSHOP_LEGAL_PLACEHOLDER_MARK} Ide kerül a(z) „${block.title}” szövege.`,
        )}</em></p>`
      : block.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
    return `<h3 style="margin:20px 0 6px;font-size:14px;">${escapeHtml(block.title)}</h3>${body}`;
  });
  const company = companyLines();
  const html = [
    '<hr style="margin:28px 0 0;border:0;border-top:1px solid #d1d5db;">',
    '<h2 style="margin:16px 0 4px;font-size:16px;">Jogi tájékoztatók</h2>',
    `<p>A rendeléskor elfogadott feltételek szerint: ${escapeHtml(known.label)}.</p>`,
    ...blockHtml,
    '<h3 style="margin:20px 0 6px;font-size:14px;">Az eladó adatai</h3>',
    `<p>${company.map(escapeHtml).join("<br>")}</p>`,
  ].join("");

  const text = [
    "JOGI TÁJÉKOZTATÓK",
    `A rendeléskor elfogadott feltételek szerint: ${known.label}.`,
    ...blocks.map((block) =>
      [
        "",
        block.title.toUpperCase(),
        block.placeholder
          ? `${WEBSHOP_LEGAL_PLACEHOLDER_MARK} Ide kerül a(z) „${block.title}” szövege.`
          : block.paragraphs.join("\n\n"),
      ].join("\n"),
    ),
    "",
    "AZ ELADÓ ADATAI",
    ...company,
  ].join("\n");

  return { ok: true, html, text };
}

/** The blocks of a version that still carry no text, by title. */
const missingBlocks = (
  blocks: readonly WebshopLegalBlock[],
): readonly string[] =>
  blocks
    .filter((b) => b.placeholder || b.paragraphs.length === 0)
    .map((b) => b.title);

/** The company lines that still carry the mark, by their label ("Adószám"). */
const missingCompanyLines = (): readonly string[] =>
  companyLines()
    .filter((line) => line.includes(WEBSHOP_LEGAL_PLACEHOLDER_MARK))
    .map((line) => line.split(":")[0]!);

/** What a version still lacks, by name: its empty blocks, then the company lines that are gaps. Empty when nothing. */
export function webshopLegalMissing(
  version: string,
  stored: WebshopLegalTexts = {},
  versions: WebshopLegalVersions = {},
): readonly string[] {
  if (!knownVersion(version, versions)) return [];
  return [
    ...missingBlocks(webshopLegalBlocks(version, stored, versions)),
    ...missingCompanyLines(),
  ];
}

/**
 * Whether a version carries real texts in every block, and its company lines
 * carry no gap: the go-live check (card f6cb0a51). A version the OS does not know is never complete.
 */
export function webshopLegalIsComplete(
  version: string,
  stored: WebshopLegalTexts = {},
  versions: WebshopLegalVersions = {},
): boolean {
  if (!knownVersion(version, versions)) return false;
  return webshopLegalMissing(version, stored, versions).length === 0;
}

/** The version the TEST shop records (commerce `LEGAL_TEST_MODE_VERSION`). */
export const WEBSHOP_LEGAL_TEST_VERSION = "teszt-mod";

/**
 * WHY AN ORDER CONFIRMATION MUST NOT BE SENT YET, or null when it may (card
 * d3ccef2e, barracuda's re-measurement 2026-11-11, finding 1).
 *
 * The placeholder mark keeps a test mail from passing for a finished one, but
 * nothing stopped a LIVE confirmation from going out with it: the customer
 * would get "[HELYŐRZŐ]" where the terms, the withdrawal information and form,
 * the privacy notice and the company's tax and registration numbers belong.
 * So the render endpoint (the one path a sent mail takes) refuses it, and the
 * shop holds the mail as a permanent failure: it is raised at once on the
 * Levélsablonok page and to acrobot, and it can be put back in the queue once
 * the texts are saved in the settings. The editor's preview does not ask this:
 * it shows the placeholders.
 *
 * KEYED ON THE VERSION, NOT ON THE ENVIRONMENT: `teszt-mod` is recorded only
 * on the test shop (the commerce grants test mode on its host allowlist alone)
 * and its mail already says it is the test shop's, so it keeps sending with the
 * marked placeholders. Every other version is a live one, on any OS.
 *
 * `stored` is what the settings page holds (see `WebshopLegalTexts`): a block
 * with a saved text is no longer a gap, and the mail goes as soon as every block
 * of the version has one. A missing version (`null`) and an unknown one are not
 * this function's: the first gets no legal part, the second the renderer
 * refuses with its own reason. `isComplete` is a seam for the test of the
 * passing branch.
 */
export function webshopLegalSendRefusal(
  version: string | null | undefined,
  stored: WebshopLegalTexts = {},
  isComplete: (version: string) => boolean = (v) =>
    webshopLegalIsComplete(v, stored, versions),
  versions: WebshopLegalVersions = {},
): string | null {
  const key = version?.trim();
  if (!key || key === WEBSHOP_LEGAL_TEST_VERSION) return null;
  const known = knownVersion(key, versions);
  if (!known || isComplete(key)) return null;
  const missing = webshopLegalMissing(key, stored, versions);
  return `A rendelés jogi tájékoztatójában (${key}) még helyőrző áll, ezért a visszaigazoló nem küldhető el. Hiányzik: ${missing.join(", ")}. A Beállítások / Webshop jogi szövegek lapon a szövegek mentése után a levél újra sorba tehető.`;
}

/** What the settings page shows of one document of a version (the API answers it, the page reads it). */
export interface WebshopLegalBlockView {
  readonly id: WebshopLegalBlockId;
  readonly title: string;
  /** The saved text as typed (paragraphs separated by a blank line); empty while the block is a gap. */
  readonly text: string;
  /** True when the block has a text with no open mark: false is the marked placeholder in the mail. */
  readonly filled: boolean;
  /** The saved text still carries a `[KITÖLTENDŐ...]` mark: it is saved, but it counts as a gap until the mark is gone. */
  readonly open: boolean;
  readonly updatedAt: string | null;
}

export interface WebshopLegalVersionView {
  readonly version: string;
  readonly label: string;
  /** The version the live checkout records now (the OS holds it; the commerce reads it). At most one; never the test shop's. */
  readonly active: boolean;
  /** A confirmation has gone out with this version: its texts cannot change, a change is a new version. */
  readonly locked: boolean;
  /** When the first live confirmation was rendered with it (ISO), or null while it is free to edit. */
  readonly firstUsedAt: string | null;
  /** One of the code's three (never deleted, its label fixed) as against one an editor created. */
  readonly builtIn: boolean;
  /** The test shop's version: its mail keeps going with the marked placeholders, so a gap here holds nothing. */
  readonly testShop: boolean;
  /** Every block has a text and the company lines have no gap: a live confirmation of this version goes out. */
  readonly complete: boolean;
  /** What still lacks, by name (the documents, then any company gap). */
  readonly missing: readonly string[];
  readonly blocks: readonly WebshopLegalBlockView[];
}

export interface WebshopLegalOverview {
  readonly versions: readonly WebshopLegalVersionView[];
  /** The seller's data the mail carries under "Az eladó adatai" (from the company constants, not editable here). */
  readonly company: readonly {
    readonly label: string;
    readonly value: string;
  }[];
}
