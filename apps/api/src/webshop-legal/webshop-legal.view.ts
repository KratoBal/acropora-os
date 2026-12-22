import {
  ACROPORA_COMPANY,
  WEBSHOP_LEGAL_BLOCK_IDS,
  WEBSHOP_LEGAL_TEST_VERSION,
  WEBSHOP_LEGAL_VERSIONS,
  webshopLegalBlocks,
  webshopLegalHasOpenMark,
  webshopLegalIsComplete,
  webshopLegalMissing,
  webshopLegalParagraphs,
  type WebshopLegalBlockId,
  type WebshopLegalOverview,
  type WebshopLegalTexts,
} from "@acropora/types";

import type { StoredLegalText } from "./webshop-legal.repository.js";

const COMPANY_LINES = [
  { label: "Név", value: ACROPORA_COMPANY.name },
  { label: "Székhely", value: ACROPORA_COMPANY.address },
  { label: "Adószám", value: ACROPORA_COMPANY.taxNumber },
  {
    label: "Cégjegyzékszám",
    value: ACROPORA_COMPANY.companyRegistrationNumber,
  },
  { label: "E-mail", value: ACROPORA_COMPANY.email },
  { label: "Telefon", value: ACROPORA_COMPANY.phone },
  { label: "Web", value: ACROPORA_COMPANY.web },
];

/** The saved rows as the shared package reads them. */
export const textsOf = (
  rows: readonly StoredLegalText[],
): WebshopLegalTexts => {
  const out: Record<string, Record<string, string>> = {};
  for (const row of rows) (out[row.version] ??= {})[row.blockId] = row.text;
  return out as WebshopLegalTexts;
};

export function legalOverview(
  rows: readonly StoredLegalText[],
): WebshopLegalOverview {
  const texts = textsOf(rows);
  const updated = new Map(
    rows.map((r) => [`${r.version}\u0000${r.blockId}`, r.updatedAt]),
  );
  const versions = Object.entries(WEBSHOP_LEGAL_VERSIONS).map(
    ([version, known]) => ({
      version,
      label: known.label,
      testShop: version === WEBSHOP_LEGAL_TEST_VERSION,
      complete: webshopLegalIsComplete(version, texts),
      missing: webshopLegalMissing(version, texts),
      blocks: webshopLegalBlocks(version, texts).map((block) => {
        const saved = texts[version]?.[block.id] ?? "";
        const at = updated.get(`${version}\u0000${block.id}`);
        return {
          id: block.id,
          title: block.title,
          text: webshopLegalParagraphs(saved).length > 0 ? saved : "",
          filled: !block.placeholder,
          open: webshopLegalHasOpenMark(saved),
          updatedAt: at ? at.toISOString() : null,
        };
      }),
    }),
  );
  return { versions, company: COMPANY_LINES };
}

export const isLegalVersion = (version: string): boolean =>
  Object.prototype.hasOwnProperty.call(WEBSHOP_LEGAL_VERSIONS, version);

export const isLegalBlockId = (id: string): id is WebshopLegalBlockId =>
  (WEBSHOP_LEGAL_BLOCK_IDS as readonly string[]).includes(id);
