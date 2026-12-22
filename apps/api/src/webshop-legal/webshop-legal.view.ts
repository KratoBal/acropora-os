import {
  ACROPORA_COMPANY,
  SHOP_CONTACT,
  WEBSHOP_LEGAL_BLOCK_IDS,
  WEBSHOP_LEGAL_TEST_VERSION,
  WEBSHOP_LEGAL_VERSIONS,
  webshopLegalBlocks,
  webshopLegalHasOpenMark,
  webshopLegalIsComplete,
  webshopLegalMissing,
  webshopLegalParagraphs,
  webshopLegalVersionKnown,
  type WebshopLegalBlockId,
  type WebshopLegalOverview,
  type WebshopLegalTexts,
  type WebshopLegalVersions,
} from "@acropora/types";

import type {
  StoredLegalText,
  StoredLegalVersion,
} from "./webshop-legal.repository.js";

const COMPANY_LINES = [
  { label: "Név", value: ACROPORA_COMPANY.name },
  { label: "Székhely", value: ACROPORA_COMPANY.address },
  { label: "Adószám", value: ACROPORA_COMPANY.taxNumber },
  {
    label: "Cégjegyzékszám",
    value: ACROPORA_COMPANY.companyRegistrationNumber,
  },
  // the address the customer is told to write to: the shop's (Balázs, 2026-12-22, #14), the same as in every webshop mail (`SHOP_CONTACT`)
  { label: "E-mail", value: SHOP_CONTACT },
  { label: "Telefon", value: ACROPORA_COMPANY.phone },
  { label: "Web", value: ACROPORA_COMPANY.web },
];

/** The saved rows as the shared package reads them. */
export const textsOf = (
  rows: readonly StoredLegalText[],
): WebshopLegalTexts => {
  // no prototype: a version named like an object property could otherwise write into `Object` itself
  const out: Record<string, Record<string, string>> = Object.create(null);
  for (const row of rows)
    (out[row.version] ??= Object.create(null) as Record<string, string>)[
      row.blockId
    ] = row.text;
  return out as WebshopLegalTexts;
};

/** The stored versions as the shared package reads them (id to label). */
export const versionsOf = (
  rows: readonly StoredLegalVersion[],
): WebshopLegalVersions => {
  const out: Record<string, { label: string }> = Object.create(null);
  for (const v of rows) out[v.id] = { label: v.label };
  return out;
};

/**
 * THE OVERVIEW: the code's three versions first (a stored row says whether it is active or locked; a missing row is a free, inactive version), then the versions an
 * editor created, oldest first. Completeness is computed against the saved texts of THAT version only.
 */
export function legalOverview(
  rows: readonly StoredLegalText[],
  versionRows: readonly StoredLegalVersion[] = [],
): WebshopLegalOverview {
  const texts = textsOf(rows);
  const stored = versionsOf(versionRows);
  const byId = new Map(versionRows.map((v) => [v.id, v]));
  const updated = new Map(
    rows.map((r) => [`${r.version}\u0000${r.blockId}`, r.updatedAt]),
  );
  const ids = [
    ...Object.keys(WEBSHOP_LEGAL_VERSIONS),
    ...versionRows
      .map((v) => v.id)
      .filter((id) => !(id in WEBSHOP_LEGAL_VERSIONS)),
  ];
  const versions = ids.map((version) => {
    const row = byId.get(version);
    const builtIn = Object.prototype.hasOwnProperty.call(
      WEBSHOP_LEGAL_VERSIONS,
      version,
    );
    const label = builtIn
      ? WEBSHOP_LEGAL_VERSIONS[version]!.label
      : (row?.label ?? version);
    return {
      version,
      label,
      active: row?.active === true,
      locked: Boolean(row?.firstUsedAt),
      firstUsedAt: row?.firstUsedAt ? row.firstUsedAt.toISOString() : null,
      builtIn,
      testShop: version === WEBSHOP_LEGAL_TEST_VERSION,
      complete: webshopLegalIsComplete(version, texts, stored),
      missing: webshopLegalMissing(version, texts, stored),
      blocks: webshopLegalBlocks(version, texts, stored).map((block) => {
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
    };
  });
  return { versions, company: COMPANY_LINES };
}

/** Code or stored: the OS knows this version. */
export const isLegalVersion = (
  version: string,
  stored: WebshopLegalVersions = {},
): boolean => webshopLegalVersionKnown(version, stored);

export const isLegalBlockId = (id: string): id is WebshopLegalBlockId =>
  (WEBSHOP_LEGAL_BLOCK_IDS as readonly string[]).includes(id);

/** A new version's id: lower-case letters, digits and hyphens, 3 to 63 characters, no leading hyphen (it is a value the checkout records and a path segment). */
export const LEGAL_VERSION_ID = /^[a-z0-9][a-z0-9-]{2,62}$/;
