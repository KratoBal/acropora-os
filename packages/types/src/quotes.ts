import type {
  QuoteHandoffSummaryDto,
  QuoteMilestoneProformaDto,
} from "./quote-handoff.js";
/** #1582 P0: money/quantity are exact decimal strings, never JS number values. */
export type QuoteStatusValue =
  "DRAFT" | "SENT" | "ACCEPTED" | "REJECTED" | "POSTPONED" | "CANCELLED";
export type QuotePriceDisplay = "NET" | "GROSS" | "BOTH";
/** #1582 P4a: how the customer's yes reached us (the public link is P4b). */
export type QuoteAcceptanceSourceValue =
  "PHONE" | "EMAIL" | "IN_PERSON" | "OTHER_MANUAL";
/**
 * Where a recorded acceptance came from: by hand, the public link (P4b), or an
 * amendment of an accepted quote, which carries the acceptance over without a
 * new yes from the customer (2026-12-15).
 */
export type QuoteAcceptanceRecordedSource =
  QuoteAcceptanceSourceValue | "PUBLIC_LINK" | "AMENDMENT";
export type QuoteCloseReasonValue =
  | "PRICE"
  | "COMPETITOR"
  | "PROJECT_CANCELLED"
  | "PROJECT_POSTPONED"
  | "NO_RESPONSE"
  | "SCOPE_CHANGED"
  | "OTHER";
export interface QuoteRichText {
  type:
    | "doc"
    | "paragraph"
    | "text"
    | "bulletList"
    | "orderedList"
    | "listItem"
    | "hardBreak";
  text?: string;
  marks?: Array<{ type: "bold" | "italic" }>;
  content?: QuoteRichText[];
}
export interface QuoteCustomerItem {
  id: string;
  position: number;
  name: string;
  description: QuoteRichText | null;
  quantity: string;
  unit: string;
  unitNetPrice: string;
  vatRatePercent: string;
  isOptional: boolean;
}
export interface QuoteCustomerBlock {
  id: string;
  position: number;
  kind:
    | "TEXT"
    | "SECTION"
    | "OPTIONS"
    | "SUMMARY"
    | "TERMS"
    | "IMAGE"
    | "PAGE_BREAK";
  title: string | null;
  content:
    | QuoteRichText
    | { documentId: string; caption?: string; widthRatio?: number }
    | null;
  keepWithNext: boolean;
  startOnNewPage: boolean;
  items: QuoteCustomerItem[];
}
export interface QuoteMilestoneDto {
  id: string;
  position: number;
  label: string;
  percent: string;
}
export interface QuoteCustomerVersion {
  id: string;
  versionNumber: number;
  status: "DRAFT" | "PUBLISHED" | "SUPERSEDED";
  validUntil: string;
  currency: string;
  priceDisplay: QuotePriceDisplay;
  customerSnapshot: Record<string, string> | null;
  blocks: QuoteCustomerBlock[];
  milestones: QuoteMilestoneDto[];
}
export interface QuoteCustomerDto {
  audience: "customer";
  quoteNumber: string;
  title: string;
  versions: QuoteCustomerVersion[];
}
export interface QuoteEventDto {
  id: string;
  versionId: string | null;
  kind: string;
  actorUserId: string | null;
  /** The actor's display name for the page's Események block; null when the actor is gone or the event is the system's. */
  actorName?: string | null;
  createdAt: string;
  payload: Record<string, string | number | boolean> | null;
}
/**
 * A BOM line WITHOUT cost fields (P1): what a quote writer without
 * `quotes.costs.view` sees. The cost version (`QuoteBomItemDto`) extends it.
 */
export interface QuoteBomLineDto {
  id: string;
  quoteItemId: string;
  position: number;
  kind: "PRODUCT" | "CUSTOM" | "SERVICE";
  variantId: string | null;
  customName: string | null;
  /** "Product · Variant (SKU)" of a linked variant; internal only (P1) */
  variantLabel: string | null;
  quantity: string;
  unit: string;
  createdProductVariantId: string | null;
}
export interface QuoteInternalBlock extends Omit<QuoteCustomerBlock, "items"> {
  sourceSnippetId: string | null;
  items: Array<
    QuoteCustomerItem & {
      source: "STANDALONE" | "PRODUCT" | "BOM";
      variantId: string | null;
      /** "Product · Variant (SKU)" of a linked variant (P1) */
      variantLabel: string | null;
      /** KIVÁLTOTT TÉTEL: az a (nem opcionális) tétel, amelynek a helyére ez az opcionális tétel lép; null: kiegészítés. Csak a szerkesztő látja (a nyilvános oldalra a nautilus utáni PR hozza a megjelenítendő nevet). */
      replacesItemId: string | null;
    }
  >;
}
export interface QuoteInternalVersion extends Omit<
  QuoteCustomerVersion,
  "blocks"
> {
  templateId: string | null;
  createdFromVersionId: string | null;
  publishedAt: string | null;
  /** the offered (non-optional) lines' net total, exact decimal (P1) */
  netTotal: string;
  /**
   * the optional lines' net total, shown apart (P1): what the options ADD when every one is chosen. An option that stands in for a line takes
   * that line's price off (KIVÁLTOTT TÉTEL), so it can be zero or negative.
   */
  optionalNetTotal: string;
  /**
   * the offered and the optional lines' GROSS totals as the PDF counts them (each line's own VAT rate, summed unrounded, rounded once:
   * forint whole, other currencies two places). Optional: an older answer has none (Luca 2026-11-26, card 7337010c, the internal costing).
   */
  grossTotal?: string;
  optionalGrossTotal?: string;
  blocks: QuoteInternalBlock[];
  /** the internal BOM, without cost fields unless `quotes.costs.view` */
  bomItems: QuoteBomLineDto[];
  /** P7: the milestones' proforma drafts, by milestone */
  proformas: QuoteMilestoneProformaDto[];
}
/** #1582 P4a: a recorded acceptance, live or revoked (internal only). */
export interface QuoteAcceptanceDto {
  id: string;
  versionId: string;
  versionNumber: number;
  source: QuoteAcceptanceRecordedSource;
  /** the day the customer said yes, YYYY-MM-DD */
  acceptedAt: string;
  acceptedByName: string | null;
  acceptedByEmail: string | null;
  recordedByName: string | null;
  selectedOptionalItemIds: string[];
  note: string | null;
  createdAt: string;
  revokedAt: string | null;
  revokedByName: string | null;
  revokeReason: string | null;
}
/** #1582 P3: one send attempt of a version (internal only). */
export interface QuoteMailDeliveryDto {
  id: string;
  versionId: string;
  versionNumber: number;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  outcome: "SENT" | "FAILED" | "INDETERMINATE";
  error: string | null;
  isResend: boolean;
  /**
   * the test address it went to instead of the recipients (stage); `QUOTE_SEND_COLLECTED` when the test site kept it in its
   * collector and it went to nobody (task teszt-levelgyujto-os)
   */
  redirectedTo: string | null;
  initiatedByName: string | null;
  createdAt: string;
}
/** #1582 P3: what the send drawer opens with, variables already filled in. */
export interface QuoteSendDraftDto {
  /** `stored`: the Levelezés page's edited text; `default`: the built-in one */
  source: "stored" | "default";
  to: string[];
  subject: string;
  body: string;
  /** the attachment's name, for the drawer */
  fileName: string;
  /** whether this version already went out: then the drawer resends */
  alreadySent: boolean;
}
/** #1582 P3: `POST /quotes/:id/versions/:v/send` and `.../resend` */
export interface QuoteSendInput {
  requestId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  /** plain text; the PDF goes as an attachment */
  body: string;
}
/**
 * A VISSZAVONT AJÁNLAT HELYETTESÍTŐJE (Luca 2026-12-02, acrobot 64908): az ajánlat, ami a visszavont egyik verziójának másolataként
 * jött létre (`copyAsNew` a forrás verziót eltárolja: `createdFromVersionId`). Csak visszavont ajánlatnál töltődik; a legújabb elöl.
 */
export interface QuoteReplacementDto {
  id: string;
  quoteNumber: string;
  status: QuoteStatusValue;
  createdAt: string;
}
/**
 * A MÁSOLAT FORRÁSA (Luca 2026-12-02, 672b8462): melyik ajánlatból készült ez másolatként. A szám a létrehozás eseményéből jön, tehát a
 * forrás törlése után is megmarad; az azonosító csak akkor van, ha a forrás még létezik (kattintható), különben `null`.
 */
export interface QuoteCopySourceDto {
  quoteNumber: string;
  quoteId: string | null;
}
export interface QuoteInternalDto {
  audience: "internal";
  id: string;
  quoteNumber: string;
  title: string;
  status: QuoteStatusValue;
  /** P4a: why it was rejected or cancelled */
  closeReason: QuoteCloseReasonValue | null;
  closeNote: string | null;
  /** P4a: YYYY-MM-DD while POSTPONED */
  postponedUntil: string | null;
  acceptedVersionId: string | null;
  /** P4a: newest first; at most one without `revokedAt` */
  acceptances: QuoteAcceptanceDto[];
  /** P3: every send attempt, newest first */
  deliveries: QuoteMailDeliveryDto[];
  customerId: string | null;
  ownerUserId: string | null;
  createdById: string | null;
  /** display names for the header (P1); null when the link is empty */
  customerName: string | null;
  ownerName: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  versions: QuoteInternalVersion[];
  events: QuoteEventDto[];
  /** P8: open, and the customer's (published) version ran out; computed */
  isExpired: boolean;
  /** P6: the project started from this quote, or null */
  handoff: QuoteHandoffSummaryDto | null;
  /**
   * Why an ACCEPTED quote can no longer be amended (an issued invoice, a partner order), in a sentence; null when it can, and
   * absent on a quote that is not accepted (2026-12-15, `quote-amendment.ts`).
   */
  amendmentBlock?: string | null;
  /** The quotes made as a copy of this one, newest first; filled for a CANCELLED quote only (the page's "Visszavonva, helyette" band). */
  replacedBy?: QuoteReplacementDto[];
  /** The quote this one was copied from, or null when it was made from a template or from scratch. */
  copiedFrom?: QuoteCopySourceDto | null;
}
export interface QuoteBomItemDto extends QuoteBomLineDto {
  unitCost: string | null;
  costCurrency: string | null;
  costOriginal: string | null;
  exchangeRate: string | null;
  costSource: string | null;
  costSourceDate: string | null;
  sourcePurchaseInvoiceLineId: string | null;
  supplierId: string | null;
  supplierSku: string | null;
  internalNote: string | null;
}
export interface QuoteInternalCostsDto extends Omit<
  QuoteInternalDto,
  "audience" | "versions"
> {
  audience: "internal-costs";
  versions: Array<QuoteInternalVersion & { bomItems: QuoteBomItemDto[] }>;
}
export type QuoteDetailDto = QuoteInternalDto | QuoteInternalCostsDto;
/** List rows carry only the header and newest version summary, never the quote tree. */
export interface QuoteListItemDto {
  id: string;
  quoteNumber: string;
  title: string;
  status: QuoteStatusValue;
  /** P8: open, and the customer's (published) version ran out; computed */
  isExpired: boolean;
  customerId: string | null;
  ownerUserId: string | null;
  /** display names for the list (P1) */
  customerName: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  /** The quote this one was copied from, or null (Luca 2026-12-02, 672b8462). */
  copiedFrom?: QuoteCopySourceDto | null;
  latestVersion: {
    id: string;
    versionNumber: number;
    status: "DRAFT" | "PUBLISHED" | "SUPERSEDED";
    validUntil: string;
    currency: string;
    priceDisplay: QuotePriceDisplay;
    publishedAt: string | null;
    /** the offered (non-optional) lines' net total of this version (P1) */
    netTotal: string;
    /**
     * the offered lines' GROSS total as the PDF counts it (each line's own VAT rate, summed unrounded, rounded once: forint whole, other
     * currencies two places). Optional: an older answer has none (Luca 2026-11-26, the list's gross column).
     */
    grossTotal?: string;
  } | null;
}
export interface QuoteListResponse {
  items: QuoteListItemDto[];
  total: number;
  page: number;
  pageSize: number;
}
/** #1582 P4a: `POST /quotes/:id/acceptances` */
export interface RecordQuoteAcceptanceInput {
  versionId: string;
  source: QuoteAcceptanceSourceValue;
  /** YYYY-MM-DD, not in the future */
  acceptedAt: string;
  acceptedByName?: string | null;
  acceptedByEmail?: string | null;
  /** optional items of THAT version the customer asked for */
  selectedOptionalItemIds?: string[];
  note?: string | null;
  /** a retry with the same id returns the same acceptance */
  requestId?: string;
}
export interface RevokeQuoteAcceptanceInput {
  reason: string;
}
export interface RejectQuoteInput {
  reason: QuoteCloseReasonValue;
  note?: string | null;
}
export interface PostponeQuoteInput {
  /** YYYY-MM-DD, today or later */
  until: string;
  note?: string | null;
}
export interface CancelQuoteInput {
  reason?: QuoteCloseReasonValue | null;
  note?: string | null;
}
export interface CreateQuoteInput {
  title: string;
  customerId?: string | null;
  ownerUserId?: string | null;
  validUntil: string;
  currency?: string;
  priceDisplay?: QuotePriceDisplay;
}
export interface UpdateQuoteInput {
  title?: string;
  customerId?: string | null;
  ownerUserId?: string | null;
}

// ---- P1: the editor ---------------------------------------------------------

export type QuoteBlockKindValue = QuoteCustomerBlock["kind"];
export type QuoteItemSourceValue = "STANDALONE" | "PRODUCT" | "BOM";
export type QuoteBomKindValue = "PRODUCT" | "CUSTOM" | "SERVICE";
export type QuoteSnippetKindValue =
  "INTRO" | "TEXT" | "DELIVERY" | "WARRANTY" | "PAYMENT";

/** `POST /quotes`: optionally from a template (P1). */
export interface CreateQuoteFromTemplateInput extends CreateQuoteInput {
  templateId?: string | null;
}

export interface QuoteVersionHeaderInput {
  validUntil?: string;
  priceDisplay?: QuotePriceDisplay;
}

export interface QuoteBlockInput {
  kind: QuoteBlockKindValue;
  title?: string | null;
  /** a QuoteRichText `doc` for text kinds; IMAGE metadata for IMAGE */
  content?: unknown;
  keepWithNext?: boolean;
  startOnNewPage?: boolean;
  /** 0-based; omitted: at the end */
  position?: number;
}
export type QuoteBlockPatch = Partial<Omit<QuoteBlockInput, "kind">>;

export interface QuoteItemInput {
  source: QuoteItemSourceValue;
  variantId?: string | null;
  name: string;
  description?: unknown;
  /** decimal strings */
  quantity: string;
  unit: string;
  unitNetPrice: string;
  vatRatePercent: string;
  isOptional?: boolean;
  /** the item this OPTIONAL item stands in for (same version, not optional); null clears it; only with isOptional */
  replacesItemId?: string | null;
  position?: number;
}
export type QuoteItemPatch = Partial<Omit<QuoteItemInput, "position">> & {
  /**
   * BOM -> STANDALONE IN ONE STEP (Luca, task t-20261116-bom-tetel-visszavaltas): a standalone item has no BOM, so the
   * switch was refused while the item had BOM lines. With this the switch deletes the item's BOM lines in the same
   * write, after the user confirmed it on the screen. Only the draft's lines go; a published version keeps its own.
   */
  dropBomItems?: boolean;
};

export interface QuoteBomItemInput {
  kind: QuoteBomKindValue;
  variantId?: string | null;
  customName?: string | null;
  quantity: string;
  unit: string;
  /** a manual cost (HUF, net per unit); omitted on PRODUCT: snapshot from the last purchase */
  unitCost?: string | null;
  supplierId?: string | null;
  supplierSku?: string | null;
  internalNote?: string | null;
  position?: number;
}
export type QuoteBomItemPatch = Partial<Omit<QuoteBomItemInput, "position">> & {
  /** take a fresh snapshot from the last purchase (PRODUCT only) */
  refreshCost?: boolean;
};

export interface QuoteMilestoneInput {
  label: string;
  /** decimal string, the list sums to 100 */
  percent: string;
}

export interface QuoteReorderInput {
  ids: string[];
}

/** One line of the costing (`GET /quotes/:id/versions/:v/costing`, `quotes.costs.view`). */
export interface QuoteCostingLineDto {
  itemId: string;
  name: string;
  isOptional: boolean;
  quantity: string;
  unitNetPrice: string;
  lineNet: string;
  /** the BOM cost of the whole line (HUF); null when no BOM line has a cost */
  bomCost: string | null;
  /** false when a BOM line lacks its cost: `bomCost` is then a lower bound */
  bomCostComplete: boolean;
  suggestedUnitPrice: string | null;
  /** where the suggestion comes from, so a markup rule can stand beside it later */
  suggestedPriceSource: "LIST_PRICE" | "BOM_SUM" | null;
  suggestedPriceComplete: boolean;
  marginAmount: string | null;
  marginPercent: string | null;
  warnings: string[];
}
/**
 * A VÁLTOZAT MAI ELADÁSI ÁRA NETTÓBAN, egy tétel kitöltéséhez (Luca, 2026-11-13: a termék kiválasztása után
 * a név és az ár nem töltődött ki, csak mentés és újranyitás után). Ugyanaz az ár, amit a javasolt egységár ad
 * (`loadVariantListPrices`): a törzsadat gazdája dönt, a nettót a változat áfakulcsa adja. Ha nincs ár,
 * `unitNetPrice` null és a `reason` megnevezi az okot, soha nem nulla.
 */
export interface QuoteVariantListPriceDto {
  variantId: string;
  unitNetPrice: string | null;
  /** futó akciós ár */
  sale: boolean;
  reason: string | null;
}
export interface QuoteCostingDto {
  versionId: string;
  currency: string;
  lines: QuoteCostingLineDto[];
  totals: {
    /** non-optional lines only */
    net: string;
    cost: string | null;
    costComplete: boolean;
    marginAmount: string | null;
    marginPercent: string | null;
  };
  warnings: string[];
}

export interface QuoteSnippetDto {
  id: string;
  name: string;
  kind: QuoteSnippetKindValue;
  content: QuoteRichText | null;
  milestones: QuoteMilestoneInput[] | null;
  archivedAt: string | null;
  updatedAt: string;
}
export interface QuoteSnippetInput {
  name: string;
  kind: QuoteSnippetKindValue;
  content: unknown;
  milestones?: QuoteMilestoneInput[] | null;
}
export type QuoteSnippetPatch = Partial<Omit<QuoteSnippetInput, "kind">>;

export interface QuoteTemplateSummaryDto {
  id: string;
  name: string;
  priceDisplay: QuotePriceDisplay;
  defaultValidityDays: number;
}
/** A template's block: text only, no items (C3: the blocks live in JSON). */
export interface QuoteTemplateBlockDto {
  kind: QuoteBlockKindValue;
  title: string | null;
  content: QuoteRichText | null;
  keepWithNext: boolean;
  startOnNewPage: boolean;
}
/** The template manager's view of one template (Beállítások). */
export interface QuoteTemplateDto extends QuoteTemplateSummaryDto {
  blocks: QuoteTemplateBlockDto[];
  milestones: Array<{ label: string; percent: string }>;
  archivedAt: string | null;
  updatedAt: string;
}
export interface QuoteTemplateInput {
  name: string;
  priceDisplay: QuotePriceDisplay;
  defaultValidityDays: number;
  blocks: Array<{
    kind: QuoteBlockKindValue;
    title?: string | null;
    content?: QuoteRichText | null;
    keepWithNext?: boolean;
    startOnNewPage?: boolean;
  }>;
  milestones: QuoteMilestoneInput[];
}
export type QuoteTemplatePatch = Partial<QuoteTemplateInput>;

/**
 * P4b: a version's public acceptance link, as the quote page sees it. The
 * token is never here: it is shown once, in the issue answer.
 */
export interface QuoteAcceptanceLinkDto {
  id: string;
  versionId: string;
  expiresAt: string;
  firstOpenedAt: string | null;
  createdAt: string;
}

/** The answer to issuing a link: the only time the token is shown. */
export interface QuoteAcceptanceLinkIssuedDto extends QuoteAcceptanceLinkDto {
  /** the page path, `/ajanlat/<token>`; the web adds its own origin */
  path: string;
}

/**
 * WHAT THE CUSTOMER SEES ON THE PUBLIC LINK (P4b). An allowlist: no internal
 * id but the optional items' (the customer picks those), no cost, margin,
 * BOM, owner, note or internal status detail.
 */
export interface PublicQuoteDto {
  quoteNumber: string;
  title: string;
  versionNumber: number;
  /** YYYY-MM-DD */
  validUntil: string;
  /** YYYY-MM-DD, Budapest: the day this version was published, i.e. when the offer the customer sees was last changed (Luca 2026-12-02, 672b8462). Optional: an older answer has none. */
  modifiedAt?: string;
  currency: string;
  priceDisplay: string;
  customerName: string | null;
  items: Array<{
    /** only an optional item's id, for the customer to choose it */
    id: string | null;
    name: string;
    quantity: string;
    unit: string;
    unitNetPrice: string;
    vatRatePercent: string;
    netTotal: string;
    isOptional: boolean;
    /** KIVÁLTOTT TÉTEL: egy opcionális tételen az a (nem opcionális) tétel neve, amelynek a helyére lép; null: kiegészítés vagy nem opcionális */
    replacesName: string | null;
    /**
     * ALTERNATÍVA (Luca 2026-11-27): ha egy tételt TÖBB opcionális is kivált, ezeken a kiváltott tétel helye a `items` listában; az azonos értékű
     * opciók kizárják egymást (a lap a bejelölésnél a többit leveszi). Null: nem alternatíva (egyetlen kiváltó, kiegészítés vagy nem opcionális).
     */
    alternativeOf: number | null;
    /** az ELFOGADOTT kiválasztás szerint ezt a tételt kiváltották (áthúzva mutatandó); elfogadás előtt mindig false */
    replaced: boolean;
    /** az ELFOGADOTT kiválasztás szerint ezt az opcionális tételt kérték; elfogadás előtt mindig false */
    chosen: boolean;
  }>;
  netTotal: string;
  optionalNetTotal: string;
  /** az összes opcionális tétellel együtt, a kiváltott tételek nélkül (a szerveren számolva); alternatíváknál csoportonként a legdrágábbal */
  netTotalWithOptionals: string;
  /** igaz, ha van olyan tétel, amelyet több opció válthat ki: ekkor a fenti összeg a legdrágább alternatívákkal számol */
  hasAlternatives: boolean;
  /** az elfogadott kiválasztás nettó összege (a kiváltott tételek nélkül), elfogadás előtt null */
  acceptedNetTotal: string | null;
  /** OPEN: it can be accepted; ACCEPTED: it was (date below); CLOSED: no */
  state: "OPEN" | "ACCEPTED" | "CLOSED";
  /** YYYY-MM-DD, when state is ACCEPTED */
  acceptedAt: string | null;
}

/** A nyilvános lap végösszeg-kérése egy kiválasztásra (a szerver számol). */
export interface PublicQuoteTotalInput {
  selectedOptionalItemIds?: string[];
}
export interface PublicQuoteTotalDto {
  /** a kiválasztott tételekkel számolt nettó összeg */
  netTotal: string;
  /** a kiváltott tételek helye a nyilvános lap `items` listájában (a sorrend stabil) */
  replacedItems: number[];
}

export interface PublicQuoteAcceptInput {
  name: string;
  email?: string;
  selectedOptionalItemIds?: string[];
  /** a retry with the same id is the same acceptance */
  requestId?: string;
}

/** A quote send log's `redirectedTo` when the test site collected the mail: it reached nobody (task teszt-levelgyujto-os). */
export const QUOTE_SEND_COLLECTED = "teszt-gyujto";
