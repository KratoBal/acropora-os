export { magyarSzamErteke } from "./magyar-szam.js";
export {
  currencyLabel,
  formatMoney,
  formatNumber,
  formatPercent,
  formatQuantity,
  MISSING_VALUE_TEXT,
} from "./number-format.js";
export type { FormatMoneyOptions } from "./number-format.js";
export {
  AQUARIUM_DOCUMENT_ROLES,
  PARTNER_DOCUMENT_ROLES,
  SOURCING_ITEM_DOCUMENT_ROLES,
  SUPPLIER_DOCUMENT_ROLES,
} from "./owned-document.js";
export type {
  AquariumDocumentRole,
  AquariumDocumentSummary,
  PartnerDocumentRole,
  SourcingItemDocumentRole,
  SourcingItemPhoto,
  SupplierDocumentRole,
  OwnedDocumentOwnerType,
  OwnedDocumentSummary,
} from "./owned-document.js";
export {
  ICP_LETTER_TITLES,
  ICP_ORGANIC_GROUPS,
  ICP_ORGANIC_GROUP_LABELS,
  ICP_SCREENING_CATEGORY_LABELS,
  icpLetterMentions,
  icpLetterSections,
  icpOrganicDirection,
  icpOrganicName,
  icpOrganicSections,
} from "./icp-organic.js";
export type {
  IcpLetterSection,
  IcpLetterSectionKey,
  IcpLetterStaffView,
  IcpLetterView,
  IcpOrganicGroup,
  IcpOrganicResultRow,
  IcpOrganicSections,
  IcpReportKind,
  IcpScreeningHitRow,
} from "./icp-organic.js";
export {
  ICP_LABORATORY_NAMES,
  ICP_LAB_RATINGS,
  icpElementLabel,
  icpLaboratoryName,
  icpRowRank,
  icpRangePosition,
  icpReportNote,
} from "./icp-reports.js";
export type {
  IcpLabRating,
  IcpRangePosition,
  IcpReportDetail,
  IcpReportListItem,
  IcpReportListResponse,
  IcpReportResultRow,
} from "./icp-reports.js";
export {
  ICP_READ_FAILURES,
  ICP_READ_FAILURE_MESSAGES,
  ICP_READ_STATUSES,
} from "./icp-read.js";
export type {
  IcpDocumentReadSummary,
  IcpReadFailure,
  IcpReadStatus,
} from "./icp-read.js";
export { SEARCH_GROUPS } from "./search.js";
export type {
  SearchGroup,
  SearchResponse,
  SearchResultItem,
} from "./search.js";
export { munkaoraEgysegFigyelmeztetes } from "./munkaora-egyseg.js";
export {
  personDisplayName,
  personGivenName,
  personLegalName,
} from "./person-name.js";
export {
  DOCUMENT_THUMBNAIL_VARIANT,
  DOCUMENT_VARIANT_PARAM,
} from "./document-variant.js";
export {
  ALL_SERVICE_JOB_STATUS_VALUES,
  SERVICE_JOB_LIST_SORT_FIELDS,
  SERVICE_JOB_FINISHED_STATUSES,
  isFinishedServiceJob,
  PARTNER_STATUS_LABELS,
  partnerStatusLabel,
  partnerStatusTone,
  isPartnerServiceJobDetail,
  partnerServiceJobDetail,
  partnerServiceJobListItem,
  partnerVisibleStatus,
  serviceJobTimeline,
  serviceJobWorksheetLabel,
  worksheetListLines,
} from "./service-job-management.js";
export {
  BILLING_DOCUMENT_STATUSES,
  BILLING_DOCUMENT_TYPES,
  BILLING_NEW_DOCUMENT_TYPES,
  BILLING_EMAIL_STATUSES,
  BILLING_SOURCE_TYPES,
  BILLING_DRAFT_SOURCE_TYPES,
  BILLING_STORNABLE_TYPES,
  INVOICE_FORMATS,
  INVOICE_FORMAT_LABELS,
  billingDrawerCta,
  billingEmailDelivery,
  billingIssueConfirm,
  billingIssueCta,
  canTransitionBillingDocument,
  getDocumentCapabilities,
  resolveInvoiceFormat,
} from "./billing-document.js";
export type {
  BillingDocumentCapabilities,
  BillingDocumentStatus,
  BillingDocumentType,
  BillingEmailDelivery,
  BillingEmailStatus,
  BillingFormatError,
  BillingSourceType,
  InvoiceFormat,
} from "./billing-document.js";
export { computeBillingDocumentAmounts } from "./billing-document-amounts.js";
export { trimPercentText } from "./percent-text.js";
export {
  CONTRACT_BILLING_STATE_LABELS,
  contractBilling,
  contractOverbillingProblem,
} from "./contract-billing.js";
export type {
  ContractBilledLine,
  ContractBilling,
  ContractBillingItemInput,
  ContractBillingState,
  ContractDraftLine,
  ContractItemBilling,
} from "./contract-billing.js";
export type {
  BillingAmountError,
  BillingAmounts,
  BillingAmountsResult,
  BillingDocumentAmounts,
  BillingLineAmounts,
  BillingLineInput,
  BillingVatRateTotal,
  DecimalText,
} from "./billing-document-amounts.js";
export type {
  BillingDocumentAdvanceLink,
  BillingDocumentAutoAdvance,
  BillingDocumentAdvanceDeduction,
  BillingDocumentDeductedAdvance,
  BillingDocumentFinalInvoiceNotice,
  BillingDocumentFinalInvoiceLink,
  BillingRelatedDocument,
  BillingDocumentCancellation,
  BillingDocumentCustomer,
  BillingDocumentDetail,
  BillingDocumentProformaLink,
  BillingDocumentDraftInput,
  BillingDocumentLine,
  BillingDocumentLineInput,
} from "./billing-document-draft.js";
export {
  buyerNeedsTaxNumber,
  buyerTaxNumberProblem,
  looksLikeOrganization,
  ORGANIZATION_NAME_MARKERS,
} from "./buyer-tax-number.js";
export type { BuyerTaxSubject, PartnerTaxHint } from "./buyer-tax-number.js";
export {
  BILLING_CUSTOMER_SOURCES,
  BILLING_DELIVERY_OUTCOMES,
  BILLING_DOCUMENT_LIST_PAGE_SIZE,
  BILLING_DOCUMENT_ORIGINS,
  BILLING_LIST_PAYMENT_FILTERS,
  BILLING_LIST_SORT_FIELDS,
  CASH_REGISTER_RECEIPT_SORT_FIELDS,
  BILLING_EMAIL_MODES,
  BILLING_LINE_STOCK_OUTCOMES,
  BILLING_LIST_PATH,
  billingDocumentPath,
  billingEmailModeFor,
  billingEmailUnanswered,
  BILLING_MAIL_NOT_SENT,
  BILLING_MAIL_OUTCOME_UNKNOWN,
  incomingDocumentPath,
} from "./billing-document-read.js";
export type {
  BillingCustomerSource,
  BillingDeliveryOutcome,
  BillingDocumentDeliveryInfo,
  BillingDocumentEmailInput,
  BillingDocumentListItem,
  BillingDocumentListQuery,
  BillingDocumentListResponse,
  BillingDocumentListTarget,
  BillingListCurrencyTotal,
  BillingNumberPrefixFacet,
  BillingMaintenanceDraftLink,
  BillingDocumentOrigin,
  BillingListPaymentFilter,
  BillingListSortField,
  CashRegisterReceiptSortField,
  BillingDocumentPdfInfo,
  BillingDocumentPdfState,
  BillingOwnPaymentMark,
  BillingPaymentSource,
  BillingExternalDocumentDetail,
  BillingExternalDocumentLine,
  ExternalBillingSource,
  BillingDocumentSzamlazzInfo,
  BillingEmailMode,
  BillingEmailRecipients,
  BillingLineStockOutcome,
} from "./billing-document-read.js";
export { billingProductPrice } from "./billing-product-price.js";
export type {
  ProductDiscontinuation,
  ProductDiscontinuationReplacement,
  SetProductDiscontinuationInput,
} from "./product-discontinuation.js";
export {
  outgoingMissingPayments,
  FIZMODUNIFIED_MISSING_PAYMENTS,
  paymentStateOf,
} from "./billing-payment-state.js";
export type {
  BillingPaymentState,
  OutgoingMissingPayments,
} from "./billing-payment-state.js";
export type { BillingProductPrice } from "./billing-product-price.js";
export {
  BILLING_ISSUING_ACTIONS,
  BILLING_ISSUING_KINDS,
  BILLING_ISSUING_LOOKUPS,
  BILLING_ISSUING_MIN_AGE_MINUTES,
} from "./billing-issuing-resolution.js";
export type {
  BillingIssuingAction,
  BillingIssuingCheck,
  BillingIssuingKind,
  BillingIssuingLookup,
  BillingIssuingResolveInput,
} from "./billing-issuing-resolution.js";
export {
  BILLING_DOCUMENT_STATUS_LABELS,
  BILLING_EMAIL_STATUS_LABELS,
} from "./billing-document-labels.js";
export {
  SZAMLAZZ_AMOUNT_RULE,
  szamlazzDocumentTotals,
  szamlazzLineAmounts,
  szamlazzMoneyDecimals,
  szamlazzUnitNetFromGross,
} from "./billing-szamlazz-amounts.js";
export { posSalePaidLineGross } from "./billing-pos-sale.js";
export type {
  BillingPosSale,
  BillingPosSaleLine,
  BillingPosSaleLoyaltyLine,
} from "./billing-pos-sale.js";
export type {
  SzamlazzAmountRule,
  SzamlazzDocumentTotals,
  SzamlazzLineAmounts,
  SzamlazzLineAmountsInput,
  SzamlazzUnitNetFromGross,
  SzamlazzUnitNetFromGrossInput,
} from "./billing-szamlazz-amounts.js";
export {
  MAIL_TEMPLATE_EVENTS,
  MAIL_TEMPLATE_GROUPS,
  MAIL_TEMPLATE_VARIABLES,
  WEBSHOP_ENGLISH_KEY_SUFFIX,
  isMailTemplateEvent,
  renderMailTemplate,
  renderMailTemplateHtml,
  splitTemplateVariables,
  unknownTemplateVariables,
  mailTemplateEventVariables,
} from "./mail-template.js";
export type {
  MailTemplateRender,
  MailTemplateValues,
  MailTemplateEvent,
  MailTemplateGroup,
  MailTemplateVariable,
} from "./mail-template.js";
export {
  misplacedBlockVariables,
  renderMailTemplateWithBlocks,
} from "./mail-blocks.js";
export type {
  MailBlock,
  MailBlockRender,
  MailBlocks,
  MailRenderSteps,
} from "./mail-blocks.js";
export {
  SHOP_CONTACT,
  SHOP_NAME,
  WEBSHOP_MAIL_KEYS,
  WEBSHOP_MAIL_LOCALES,
  WEBSHOP_USAGE_GUIDE_LIMITS,
  WEBSHOP_MAIL_SAMPLE_FACTS,
  WEBSHOP_SPLIT_PAYMENTS,
  WEBSHOP_REFUND_KINDS,
  WEBSHOP_STATUS_TEMPLATES,
  mailForint,
  mailDay,
  mailMinutes,
  hungarianDay,
  isWebshopMailTemplate,
  parseWebshopMailFacts,
  PASSWORD_RESET_URL_MAX_LENGTH,
  safeOrderViewUrl,
  safeBuyerCompany,
  safeRefunds,
  safeLegalUrls,
  webshopMailContent,
  webshopMailKey,
  webshopMailLocaleOf,
  webshopMailTemplateOf,
  webshopMailText,
} from "./webshop-mail.js";
export {
  renderWebshopMail,
  webshopMailDocument,
} from "./webshop-mail-render.js";
export {
  WEBSHOP_LEGAL_BLOCK_IDS,
  WEBSHOP_LEGAL_PLACEHOLDER_MARK,
  WEBSHOP_LEGAL_VERSIONS,
  WEBSHOP_LEGAL_TEST_VERSION,
  webshopLegalBlocks,
  webshopLegalHasOpenMark,
  webshopLegalIsComplete,
  webshopLegalMissing,
  webshopLegalParagraphs,
  webshopLegalPart,
  webshopLegalSendRefusal,
  webshopLegalVersionKnown,
} from "./webshop-legal.js";
export type {
  WebshopLegalBlock,
  WebshopLegalBlockId,
  WebshopLegalBlockView,
  WebshopLegalOverview,
  WebshopLegalPart,
  WebshopLegalTexts,
  WebshopLegalVersion,
  WebshopLegalVersions,
  WebshopLegalVersionView,
} from "./webshop-legal.js";
export {
  WEBSHOP_ACCLIMATION_TEXTS,
  WEBSHOP_LIVESTOCK_KINDS,
  isWebshopLivestockKind,
  webshopAcclimationValue,
} from "./webshop-acclimation.js";
export type {
  WebshopAcclimationTexts,
  WebshopLivestockKind,
} from "./webshop-acclimation.js";
export {
  WEBSHOP_USAGE_GUIDE_TEXT,
  webshopDoseLine,
} from "./webshop-usage-guide.js";
export {
  LIVESTOCK_ARRIVAL_KINDS,
  LIVESTOCK_ARRIVAL_KIND_LABELS,
  LIVESTOCK_ARRIVAL_LIMITS,
  LIVESTOCK_ARRIVAL_OPEN_STATUSES,
  LIVESTOCK_ARRIVAL_STATUSES,
  LIVESTOCK_ARRIVAL_STATUS_LABELS,
  isLivestockArrivalOpen,
} from "./livestock-arrival.js";
export type {
  LivestockArrival,
  LivestockArrivalKind,
  LivestockArrivalListResponse,
  LivestockArrivalProductOption,
  LivestockArrivalStatus,
} from "./livestock-arrival.js";
export {
  ACCEPTED_UPLOAD_MIMETYPES,
  uploadAccept,
  UPLOADED_FILE_TYPES,
} from "./upload-file-type.js";
export type { UploadedFileKind } from "./upload-file-type.js";
export { DOCUMENT_UPLOAD_LIMITS } from "./document-upload-limits.js";
export type {
  WebshopMailRender,
  WebshopRenderSteps,
  WebshopTemplateText,
} from "./webshop-mail-render.js";
export type {
  WebshopFactsParse,
  WebshopMailCommonFacts,
  WebshopMailContent,
  WebshopMailFacts,
  WebshopMailLine,
  WebshopMailLocale,
  WebshopMailText,
  WebshopMailOrder,
  WebshopMailTemplate,
  WebshopPaymentRole,
  WebshopBuyerCompany,
  WebshopLegalUrls,
  WebshopPlacedOrder,
  WebshopCustomerAddress,
  WebshopCustomerData,
  WebshopRefundFacts,
  WebshopRefundKind,
  WebshopRefundPart,
  WebshopShippedFacts,
  WebshopSplitPayment,
  WebshopUsageGuide,
  WebshopStuckMail,
  WebshopStuckMailList,
} from "./webshop-mail.js";
export {
  COMMON_SERVICE_STATUSES,
  commonJobStatus,
  commonServiceReasonLabel,
  commonServiceStateText,
  commonServiceStateTone,
  commonServiceStatusLabel,
  commonWorksheetStatus,
  partnerClosedReasonLabel,
  partnerStatusFromCommon,
  partnerWorksheetRejectedLabel,
  partnerWorksheetState,
  partnerWorksheetVersionLabel,
} from "./common-service-status.js";
export type {
  CommonJobWorksheetFacts,
  CommonServiceState,
  CommonServiceStatus,
  CommonServiceStatusReason,
  CommonServiceTone,
  PartnerClosedReason,
  PartnerCommonState,
  PartnerWorksheetState,
} from "./common-service-status.js";
export {
  worksheetStatusLabel,
  worksheetStatusTone,
  worksheetDisplayStatus,
  worksheetDisplayStatusLabel,
  worksheetDisplayStatusTone,
} from "./worksheet-management.js";
export type {
  MaintenancePackageMailPreview,
  MaintenancePackageMailRecipient,
  MaintenancePackageMailResult,
  MaintenancePackageMailSendSkipReason,
  MaintenancePackageMailSkipReason,
  ServiceJobAssetLink,
  ServiceJobAssignee,
  ServiceJobDetail,
  ServiceJobDocumentRemoval,
  ServiceJobDocumentSummary,
  ServiceJobDocumentType,
  ServiceJobHandoverMailPreview,
  ServiceJobHandoverMailRecipient,
  ServiceJobHandoverMailResult,
  ServiceJobHandoverMailSendSkipReason,
  ServiceJobHandoverMailSkipReason,
  ServiceJobKind,
  ServiceJobListItem,
  ServiceJobListFacets,
  ServiceJobServiceWorksheet,
  ServiceJobListResponse,
  ServiceJobListSortField,
  ServiceJobStatusCounts,
  ServiceJobPartnerDetail,
  ServiceJobPartnerStatus,
  ServiceJobPartnerStatusEvent,
  ServiceJobPartnerTimelineEntry,
  ServiceJobPartnerWorksheetLink,
  ServiceJobSource,
  ServiceJobSourceContract,
  ServiceJobStatusEvent,
  ServiceJobStatusValue,
  ServiceJobTimelineEntry,
  ServiceJobWorksheetLink,
  ServiceJobLinkedWorksheet,
  ServiceJobLinkedWorksheetEvent,
  ServiceJobLinkedWorksheetsResponse,
  ServiceJobLinkableWorksheet,
  ServiceJobLinkableWorksheetsResponse,
} from "./service-job-management.js";
export type { NamedPerson } from "./person-name.js";
export type {
  DashboardActivity,
  DashboardActivityItem,
  DashboardAquariumAlert,
  DashboardAquariumAlerts,
  DashboardAssigneeLoad,
  DashboardDeadline,
  DashboardDeadlines,
  DashboardInventoryDiscrepancies,
  DashboardInventoryDiscrepancy,
  DashboardManagerTiles,
  DashboardMaterialRequest,
  DashboardMaterialRequests,
  DashboardMyWorksheets,
  DashboardOpenTickets,
  DashboardPurchaseOrder,
  DashboardPurchasing,
  DashboardSummary,
  DashboardTeamLoad,
  DashboardTicket,
  DashboardUpcomingMaintenance,
  DashboardUpcomingMaintenanceItem,
  DashboardWorksheet,
} from "./dashboard.js";

export type HealthStatus = "ok" | "unavailable";

export interface DependencyHealth {
  status: HealthStatus;
  latencyMs?: number;
  error?: string;
}

/**
 * THE DOSE-LIST PROJECTION ON /health (card 2f0d7acd): the four numbers and flags the fleet's
 * monitor needs, readable without a login. Never the failure's text: that stays behind
 * PRODUCTS_VIEW on GET /dose-effects/projection.
 */
export interface DoseProjectionHealth {
  stale: boolean;
  ageHours: number | null;
  rowCount: number;
  failingSinceLastSuccess: boolean;
  /**
   * THE CUSTOMER CANDIDATES the projection holds (V3.4): how many rows, how many of them rest on a shop text (only the test ReefClub
   * has any, behind the switch), and when the last successful rebuild (the one that built them) finished. Product data only, never a
   * customer's: so the measurement of a deployment does not depend on a database role.
   */
  customerCandidates: {
    rows: number;
    shopText: number;
    builtAt: string | null;
  };
}

/**
 * WHERE THE VIDEO UPLOAD KEEPS ITS CHUNKS, and whether that place survives a redeploy (2026-12-10): read without a login, from the process's own
 * environment and `/proc/self/mountinfo`, so a deployment can be measured with one request and no access to the hosting panel. No secret is in it:
 * a folder path and a word.
 */
export interface VideoUploadTempHealth {
  /** `MEDIATAR_VIDEO_UPLOAD_ENABLED` is exactly "true" (the upload may still be off for another reason: the picture upload, the cleaner, an unwritable folder). */
  enabled: boolean;
  /** The folder `MEDIATAR_VIDEO_TEMP_DIR` names (an absolute path), or null when it is unset or not absolute. There is NO default folder in the code. */
  dir: string | null;
  /**
   * `mounted`: the folder is at or under a mount point of a disk file system (a volume), so a redeploy keeps the chunks. `layer`: it is not, so a redeploy
   * deletes them. `unknown`: no folder, or the mount table could not be read: no claim.
   */
  storage: "mounted" | "layer" | "unknown";
  /**
   * What the start's write probe found: `true` the process wrote and removed a small file in the folder, `false` it could not (a volume that is readable but
   * not writable, or owned by root: the upload is then OFF), `null` the probe has not run (the upload is not configured on, or no folder). A moment of the
   * start, not a live test: `enabled` is only the switch, so a volume the process can read but not write still shows `enabled: true` and tells itself here.
   */
  writableAtStart: boolean | null;
}

export interface HealthResponse {
  /**
   * A FUTO KIADAS AZONOSSAGA.
   *
   * A `version` egy kezzel irt karakterlanc, ami minden kiadasnal ugyanaz marad
   * (`0.1.0`), tehat arra a kerdesre, hogy MELYIK kod fut a szerveren, nem
   * valaszol. A `commit` igen: a kepbe beegetett kiadas-azonosito.
   *
   * `null`, ha nincs beallitva vagy nem ep a formaja -- es ez SZANDEKOS: a
   * hianyzo adat ne latszon adatnak. Aki ezt olvassa, a `null`-t ugy kell
   * ertelmezze, hogy a kiadas azonossaga NEM ellenorizheto, nem ugy, hogy
   * barmelyik kiadas megfelel.
   */
  application: DependencyHealth & {
    version: string;
    /** Backwards-compatible runtime commit field. */
    commit: string | null;
    imageCommit: string | null;
    runtimeCommit: string | null;
    commitSourceState:
      | "match"
      | "mismatch"
      | "image-missing"
      | "runtime-missing"
      | "both-missing";
  };
  database: DependencyHealth;
  redis: DependencyHealth;
  uptime: number;
  timestamp: string;
  /**
   * The ReefClub dose-list projection (slice 8), numbers and flags only. `null`: it could not be
   * read. It never changes the health's own status: a stale projection is the fleet's alarm, not a
   * reason to restart the API.
   */
  doseProjection?: DoseProjectionHealth | null;
  /** Where the video upload keeps its chunks and whether that place survives a redeploy; `null` only if reading it failed. */
  videoUploadTemp?: VideoUploadTempHealth | null;
}

export interface NavigationItem {
  label: string;
  description: string;
}

export {
  effectivePermissions,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  roleTemplateHasPermission,
  rolesWithPermission,
  HUMAN_ROLES,
  INTERNAL_ROLES,
  isMachineRole,
  MACHINE_ROLES,
  PARTNER_ROLES,
  partnerMembership,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  ROLE_LABELS,
  USER_ROLES,
  ASSIGNABLE_ROLES,
  THEME_PREFERENCES,
} from "./auth.js";
export { CATALOG_ACTION_KINDS } from "./catalog-actions.js";
export type {
  CatalogActionKind,
  CatalogActionMode,
  CatalogActionRun,
  CatalogActionRunStatus,
  CatalogActionView,
  CatalogActionsHostGuard,
  CatalogActionsResponse,
} from "./catalog-actions.js";
export {
  isNavigationEntryVisible,
  navigationEntry,
  navigationIdsFor,
  NAVIGATION_ENTRIES,
  visibleNavigationFor,
  servedNavigationFeatures,
  NAVIGATION_FEATURES,
} from "./navigation.js";
export type {
  NavigationEntry,
  NavigationEntryView,
  NavigationFeature,
  NavigationSurface,
  NavigationVisibility,
} from "./navigation.js";
export type {
  BrandImportAssistantResponse,
  BrandImportBatchOption,
  BrandImportAssistantRow,
  BrandImportAssistantSummary,
  BrandImportClassification,
  BrandImportExample,
  BrandImportMutationResult,
  BulkCreateBrandsInput,
  BulkBrandCreateResponse,
  BulkBrandCreateResult,
  BulkBrandCreateStatus,
  CreateBrandFromImportInput,
  MapBrandAliasInput,
  MapBrandExternalInput,
} from "./brand-import-assistant.js";
export type {
  BrandAlias,
  BrandAliasInput,
  BrandDetail,
  BrandShopPage,
  BrandExternalMapping,
  BrandListResponse,
  BrandListSortField,
  BrandMutationResponse,
  BrandStatusFilter,
  BrandSummary,
  BrandUsage,
  CreateBrandInput,
  UpdateBrandInput,
} from "./brand-management.js";
export { BRAND_LIST_SORT_FIELDS } from "./brand-management.js";
export {
  BRAND_ACCENT_MIN_CONTRAST,
  BRAND_ALT_MAX,
  BRAND_CATEGORY_IMAGES_MAX,
  BRAND_FACTS_MAX,
  BRAND_FACT_LABEL_MAX,
  BRAND_FACT_VALUE_MAX,
  BRAND_GALLERY_MAX,
  BRAND_HERO_FOCUS_DEFAULT,
  BRAND_HERO_FOCUS_PREFIX,
  BRAND_TAGLINE_MAX,
  brandTemplateErrors,
  contrastWithWhite,
  isBrandHexColor,
  isBrandImageUrl,
  splitHeroFocus,
  withHeroFocus,
} from "./brand-template.js";
export type {
  BrandFact,
  BrandGalleryImage,
  BrandTemplateInput,
} from "./brand-template.js";
export type {
  StoreCategoryAdminDetail,
  StoreCategoryAdminInput,
  StoreCategoryAdminNode,
  StoreCategoryReorderInput,
} from "./store-category-management.js";
export { STORE_CATEGORY_LIMITS } from "./store-category-management.js";
export type {
  AuthenticatedUser,
  PermissionSubject,
  CurrentUserResponse,
  MachineRole,
  PartnerMembership,
  Permission,
  Session,
  ThemePreference,
  UserRole,
} from "./auth.js";
export type {
  AssetAddressSummary,
  AssetAquariumSummary,
  AssetCriticality,
  AssetCustomerSummary,
  AssetDetail,
  AssetDeletionBlockers,
  AssetPhaseConnection,
  AssetDocumentSummary,
  AssetDocumentOcr,
  AssetDocumentOcrStop,
  AssetDocumentText,
  AssetDocumentType,
  AssetEventSummary,
  AssetEventType,
  AssetHierarchyItem,
  AssetKind,
  AssetLabelScanResult,
  AssetListItem,
  AssetListNeighbors,
  AssetListResponse,
  AssetOwnerListResponse,
  AssetOwnerOption,
  AssetOwnerSummary,
  AssetOwnerType,
  AssetProductSummary,
  AssetQrCode,
  AssetStatus,
  AssetUnitSummary,
  CreateAssetInput,
  UpdateAssetInput,
} from "./asset-management.js";
export {
  assetKindLabel,
  assetStatusLabel,
  assetStatusTone,
  ASSET_CURRENT_DRAW_UNIT,
  ASSET_POWER_CONSUMPTION_UNIT,
  assetCriticalityLabel,
  assetPhaseConnectionLabel,
  assetUnitApplies,
  withAssetUnit,
  assetEventLabel,
  assetEventText,
} from "./asset-management.js";
export {
  ASSET_EXPORT_HEADERS,
  ASSET_EXPORT_MAX,
  assetExportCells,
} from "./asset-export.js";
export {
  addMonthsClamped,
  applyMaintenanceStep,
  isMaintenanceStep,
  MAINTENANCE_STEP_LABELS,
  MAINTENANCE_STEPS,
  ASSET_MAINTENANCE_DEFAULT_MONTHS,
  ASSET_MAINTENANCE_KIND_LABELS,
  ASSET_MAINTENANCE_KINDS,
  ASSET_MAINTENANCE_MAX_MONTHS,
  assetCombinedNextDue,
  assetMaintenanceNextDue,
  isAssetMaintenanceKind,
  isValidMaintenanceMonths,
} from "./asset-maintenance.js";
export type {
  AssetMaintenanceCadence,
  AssetMaintenanceDueItem,
  AssetMaintenanceDueResponse,
  AssetMaintenanceKind,
  AssetMaintenanceStart,
  MaintenanceStep,
  MaintenanceStepDates,
  MaintenanceStepTimes,
} from "./asset-maintenance.js";
export type { AssetLabel, AssetLabelIssueResult } from "./asset-label.js";
export type {
  UnitOfMeasure,
  UnitOfMeasureKind,
  UnitOfMeasureListResponse,
} from "./unit-of-measure.js";
export {
  normalizePerformanceValue,
  performanceValueProblem,
  UNIT_OF_MEASURE_KINDS,
  unitOfMeasureKindLabel,
} from "./unit-of-measure.js";
export type { AssetLabelBatchSummary } from "./asset-label-batch.js";
export {
  ASSET_LABEL_BATCH_MAX,
  ASSET_LABEL_BATCH_MIN,
  assetLabelCsv,
  randomAssetLabelCode,
} from "./asset-label-batch.js";
export {
  ASSET_LABEL_CODE_SHAPE_MESSAGE,
  ASSET_LABEL_CODE_STORED_PATTERN,
  ASSET_LABEL_REQUIRED_ON_CREATE,
  assetLabelCreateProblem,
  normalizeAssetLabelCode,
} from "./asset-label.js";
export type {
  ContentChannel,
  ContentComment,
  ContentClaimSummary,
  ContentDetail,
  ContentListItem,
  ContentListResponse,
  ContentMoveOption,
  ContentOrigin,
  ContentPairingSuggestion,
  ContentState,
  ContentStateEvent,
  ContentViewerRole,
  ContentWaitingOnMeResponse,
} from "./content-management.js";
export {
  CONTENT_CALENDAR_GAP_DAYS,
  CONTENT_CALENDAR_SETTING_LIMITS,
  CONTENT_TEMPLATE_ANCHORS,
  CONTENT_TEMPLATE_EVENT_KINDS,
  CONTENT_TEMPLATE_EVENT_KIND_LABELS,
  CONTENT_TEMPLATE_LIMITS,
  CONTENT_TEMPLATE_ONE_DAY_KINDS,
  CALENDAR_EVENT_KINDS,
  CALENDAR_EVENT_KIND_LABELS,
  CALENDAR_EVENT_LIMITS,
  CONTENT_CALENDAR_ENTRY_KINDS,
  CONTENT_CALENDAR_MAX_DAYS,
  CONTENT_CALENDAR_UNKNOWN,
} from "./content-calendar.js";
export type {
  CalendarDay,
  CalendarDayOrUnknown,
  CalendarEvent,
  CalendarEventKind,
  CalendarEventResponsible,
  CalendarEventResponsibleOption,
  ContentCalendarContentEntry,
  ContentCalendarEntry,
  ContentCalendarEntryKind,
  ContentCalendarEventEntry,
  ContentTemplateAnchor,
  ContentTemplateEventKind,
  ContentTemplateRule,
  ContentCalendarFeed,
  ContentCalendarLivestockEntry,
  ContentCalendarPurchaseEntry,
  ContentCalendarSaleEntry,
  ContentCalendarSaleSource,
  ContentCalendarSlotsResult,
  ContentCalendarGapEvent,
  ContentCalendarGapSlot,
  ContentCalendarGaps,
  ContentCalendarSettings,
  ContentCalendarSlotStatus,
  LivestockArrivalCalendarState,
} from "./content-calendar.js";
export type {
  AquariumDetail,
  AquariumEquipment,
  AquariumEquipmentKind,
  AquariumListResponse,
  AquariumListSortField,
  AquariumMaintainer,
  AquariumMeasurementListResponse,
  AquariumMeasurementListQuery,
  AquariumMeasurementLatestValue,
  AquariumMeasurementLatestResponse,
  AquariumMeasurementOccasion,
  AquariumMeasurementParameterCode,
  AquariumMeasurementParameterDefinition,
  AquariumMeasurementTarget,
  AquariumMeasurementValue,
  AquariumOwnershipType,
  AquariumSelectableCustomer,
  AquariumSelectableCustomerListResponse,
  AquariumSummary,
  CreateAquariumEquipmentInput,
  CreateAquariumInput,
  CreateAquariumMeasurementInput,
  UpdateAquariumInput,
  WaterBodyType,
  WaterType,
} from "./aquarium-management.js";
export {
  AQUARIUM_AGGREGATE_MIN_AQUARIUMS,
  AQUARIUM_AGGREGATE_MIN_CELL,
  AQUARIUM_AGGREGATE_SOURCES,
  AQUARIUM_AGGREGATE_WATER_TYPES,
  AQUARIUM_AGGREGATE_WINDOW_MONTHS,
} from "./aquarium-measurement-aggregate.js";
export type {
  AquariumAggregateBin,
  AquariumAggregateCount,
  AquariumAggregateSource,
  AquariumAggregateWaterType,
  AquariumMeasurementAggregate,
  AquariumMeasurementAggregateReady,
  AquariumMeasurementAggregateUnavailable,
} from "./aquarium-measurement-aggregate.js";
export {
  AQUARIUM_LIST_SORT_FIELDS,
  AQUARIUM_MEASUREMENT_PARAMETER_COLOR,
  AQUARIUM_MEASUREMENT_PARAMETERS,
  AQUARIUM_MEASUREMENT_LIST_MAX_LIMIT,
  AQUARIUM_MEASUREMENT_TARGET_RANGE,
  aquariumEffectiveMeasurementTargetRange,
  aquariumMeasurementParameter,
  aquariumMeasurementParametersFor,
  aquariumMeasurementTargetRange,
} from "./aquarium-management.js";
export type {
  MeasurementRange,
  MeasurementStatus,
  MeasurementTrend,
} from "./aquarium-measurement-evaluation.js";
export {
  isOutsideMeasurementRange,
  measurementDistanceFromRange,
  measurementStatus,
  measurementTrend,
} from "./aquarium-measurement-evaluation.js";
export type {
  MaintenanceOrderDocumentContentType,
  MaintenanceOrderDocumentSummary,
  MaintenanceOrderPartnerDetail,
  MaintenanceOrderPartnerItem,
  MaintenanceOrderPartnerListResponse,
  MaintenanceOrderPartnerSummary,
  MaintenanceOrderSourceValue,
  MaintenanceOrderStatusTone,
  MaintenanceOrderStatusValue,
} from "./maintenance-order-management.js";
export {
  maintenanceOrderSheetDocument,
  maintenanceOrderSourceLabel,
  maintenanceOrderStatusLabel,
  maintenanceOrderStatusTone,
} from "./maintenance-order-management.js";
export type {
  CompletionCertificateDocumentContentType,
  CompletionCertificateDocumentSummary,
  CompletionCertificatePartnerDetail,
  CompletionCertificatePartnerItem,
  CompletionCertificatePartnerListResponse,
  CompletionCertificatePartnerSummary,
} from "./completion-certificate-management.js";
export type {
  CreateCustomerAddressInput,
  CreateCustomerInput,
  CustomerAddress,
  CustomerAddressType,
  CustomerDetail,
  CustomerOrderListItem,
  CustomerOrderListResponse,
  CustomerListResponse,
  CustomerListRole,
  CustomerListSortField,
  CustomerPartnerRole,
  CustomerSource,
  CustomerStatusFilter,
  CustomerSummary,
  CustomerType,
  UpdateCustomerAddressInput,
  UpdateCustomerInput,
} from "./customer-management.js";
export {
  CUSTOMER_LIST_PAGE_SIZE,
  CUSTOMER_LIST_ROLES,
  CUSTOMER_LIST_SORT_FIELDS,
  CUSTOMER_PARTNER_ROLES,
} from "./customer-management.js";
export type {
  LoyaltyCardLinkSource,
  LoyaltyCardRequestResult,
  LoyaltyCardWalletRefreshPreview,
  LoyaltyCardWalletRefreshResult,
} from "./loyalty-card.js";
export type {
  AcroporaDomainEvent,
  CatalogImportApplied,
  AquariumMeasurementImported,
  AquariumMeasurementRecorded,
  BrandAliasAdded,
  BrandAliasRemoved,
  BrandArchived,
  BrandCollectionPaired,
  BrandCreated,
  BrandRestored,
  BrandUpdated,
  CustomerCreated,
  DomainEventEnvelope,
  GoodsReceived,
  IcpReportImported,
  QuoteAccepted,
  ProductCreated,
  ProductUpdated,
  PurchaseOrderApproved,
  SalesOrderConfirmed,
  SalesOrderShipped,
  ServiceJobCompleted,
  StockMovementPosted,
} from "./domain-events.js";
export type {
  ProductExtensionDetail,
  ProductExtensionUpdateInput,
} from "./product-extension.js";
export type {
  CreateSupplierInput,
  SupplierListResponse,
  SupplierListSortField,
  PartnerDeletionPlan,
  PartnerReferenceSummary,
  SupplierSummary,
  UpdateSupplierInput,
} from "./supplier-management.js";
export { SUPPLIER_LIST_SORT_FIELDS } from "./supplier-management.js";
export type {
  CreatePurchaseInvoiceInput,
  CreatePurchaseInvoiceLineInput,
  CreateProjectInput,
  ExchangeRateLookupResult,
  ProjectOption,
  ProjectStatus,
  PurchaseInvoiceDetail,
  PurchaseInvoiceScan,
  UpdatePurchaseInvoiceInput,
  CancelPurchaseInvoiceInput,
  PurchaseInvoiceLineDetail,
  PurchaseInvoiceLineProjectAllocation,
  PurchaseInvoiceLineSyncStatus,
  PurchaseInvoiceListItem,
  PurchaseInvoiceListResponse,
  PurchaseInvoiceResult,
  PurchaseInvoiceSource,
  PurchaseInvoiceStatus,
  PurchaseInvoiceSortField,
  PurchaseInvoiceSummary,
  PurchaseProductConflictLookup,
  PurchaseProductConflictOwner,
  PurchaseProductSearchResult,
  SupplierInvoiceImportFormat,
  SupplierLineSuggestionRequest,
  SupplierLineSuggestionResult,
  SupplierLineSuggestionSource,
  SupplierInvoiceImportLine,
  SupplierCodeConflict,
  SupplierInvoiceImportResult,
  SupplierInvoiceMailSyncRunSummary,
  SupplierInvoiceMailSyncState,
  SupplierInvoiceMailSyncStatus,
  SupplierDocumentUnread,
  SupplierDocumentRereadResult,
  ExpectedArrivalDetail,
  ExpectedArrivalListItem,
  ExpectedArrivalListQuery,
  ExpectedArrivalListResponse,
  ExpectedArrivalSource,
  PurchaseInvoiceLineCorrection,
  CorrectPurchaseInvoiceLinesInput,
  AddPurchaseInvoiceLinesInput,
  ClosePurchaseInvoiceReceivingInput,
} from "./purchasing.js";
export {
  EXPECTED_ARRIVAL_LIST_PAGE_SIZE,
  PURCHASE_INVOICE_SORT_FIELDS,
} from "./purchasing.js";
export type {
  CreatePosInternalUseInput,
  CreatePosSaleInput,
  CreatePosSaleLineInput,
  PosInternalUseDetail,
  PosInternalUseLineDetail,
  PosInternalUseListItem,
  PosInternalUseListResponse,
  PosInternalUseSummaryResponse,
  PosInternalUseResult,
  PosCustomerLookup,
  PosLoyaltyRedeemInput,
  PosLoyaltySkipReason,
  PosLoyaltyState,
  PosPaymentMethod,
  PosPaymentSummaryCell,
  PosPaymentSummaryDay,
  PosPaymentSummaryKey,
  PosPaymentSummaryResponse,
  PosProductSearchResult,
  PosRedemptionRules,
  PosSaleDetail,
  PosSaleLineDetail,
  PosSaleListItem,
  PosSaleListResponse,
  PosLoyaltyUnasIssue,
  CreatePosLoyaltyReversalInput,
  PosLoyaltyReversalIssue,
  PosLoyaltyReversalMode,
  PosLoyaltyReversalState,
  PosLoyaltyReversalView,
  PosSaleLoyaltyReversals,
  PosSaleLoyalty,
  PosSaleResult,
  PosSaleStockWarning,
  SalesOrderLineSyncStatus,
  PosSaleLineSyncStatus,
  PosWebshopOrders,
} from "./pos.js";
export type {
  CreatePosReturnInput,
  CreatePosReturnLineInput,
  PosReturnBack,
  PosReturnLineView,
  PosReturnListResponse,
  PosReturnLoyalty,
  PosReturnLoyaltyIssue,
  PosReturnLoyaltyReason,
  PosReturnLoyaltyState,
  PosReturnView,
  PosSaleReturnableLine,
  PosSaleReturnLoyalty,
  PosSaleReturns,
} from "./pos-return.js";
export {
  POS_RETURN_KEY_PATTERN,
  POS_RETURN_NOTE_MAX,
  posReturnBack,
  posReturnBackText,
  posReturnLineGross,
} from "./pos-return.js";
export { isRefusalStatus } from "./lost-answer.js";
export type { PosRedemptionCheck } from "./pos-redemption.js";
export {
  checkPosRedemption,
  maxPosRedeemablePoints,
} from "./pos-redemption.js";
export {
  POS_INTERNAL_USE_NOTE_MAX,
  POS_LOYALTY_REVERSAL_KEY_PATTERN,
  POS_MANUAL_LINE_SKU,
  POS_MANUAL_VAT_RATES,
  POS_REQUEST_KEY_PATTERN,
} from "./pos.js";
export type {
  AddInventoryCountLineBarcodeInput,
  ApplyInventoryCountInput,
  InventoryCountApplyResult,
  InventoryCountBarcodeRow,
  InventoryCountClosePreview,
  InventoryCountDetail,
  InventoryCountLineDetail,
  InventoryCountLineSyncStatus,
  InventoryCountListItem,
  InventoryCountListResponse,
  InventoryCountMissingLines,
  InventoryCountSortField,
  InventoryCountStatus,
  InventoryCountMove,
  InventoryCountMovedLine,
  InventoryCountMoveKind,
  InventoryCountSuspiciousLine,
  InventoryCountUploadResult,
  UpdateInventoryCountLineInput,
} from "./inventory-count.js";
export {
  INVENTORY_COUNT_LINE_CHANGED,
  INVENTORY_COUNT_OPEN_STATUSES,
  INVENTORY_COUNT_SORT_FIELDS,
  INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED,
  INVENTORY_COUNT_ZEROED_NOT_CONFIRMED,
  INVENTORY_COUNT_ZEROED_WITHOUT_TICK,
  isOpenInventoryCount,
  isSuspiciousCount,
  needsZeroedTick,
  INVENTORY_COUNT_MOVED_NOT_CONFIRMED,
  movedLineKey,
  suspiciousLineKey,
} from "./inventory-count.js";
export {
  huLayoutScanCandidate,
  loyaltyCardNumber,
  MAX_STOCK_QUANTITY,
  repairScannedText,
  stockQuantityRefusal,
} from "./hand-scanner.js";
export { IMPORT_ISSUE_SEVERITIES } from "./integrations/import-staging.js";
export type {
  BrandResolutionCandidate,
  BrandResolutionEvidence,
  BrandResolutionResult,
  BrandResolutionReviewItem,
  BrandResolutionSource,
  BrandResolutionStatus,
  BrandResolutionSummary,
  BrandReviewBulkDecisionInput,
  BrandReviewConfidence,
  BrandReviewDecision,
  BrandReviewDecisionInput,
  BrandReviewDecisionStatus,
  BrandReviewListItem,
  BrandReviewListResponse,
  BrandReviewReason,
  BrandReviewSourceFacts,
  BrandReviewSummary,
} from "./integrations/brand-resolution.js";
export type {
  UnasApplySummary,
  UnasApprovalResult,
} from "./integrations/unas-apply.js";
export type {
  CanonicalUnasProduct,
  UnasApiCategory,
  UnasApiCustomer,
  UnasApiCustomerAddress,
  UnasApiOrder,
  UnasApiOrderItem,
  UnasApiProduct,
  UnasApiStock,
  UnasApiVariantStock,
  UnasPackageComponent,
  UnasSimilarProduct,
  UnasVariantValue,
  UnasProductIdentitySnapshot,
  UnasProductSyncAction,
  UnasProductSyncDiff,
} from "./integrations/unas-api.js";
export type {
  UnasCustomerSyncRun,
  UnasCustomerSyncRunStatus,
  UnasCustomerSyncSummary,
} from "./integrations/unas-customer-sync.js";
export type {
  StockItemReconciliationPage,
  StockItemReconciliationRow,
  StockItemReconciliationStatus,
  StockItemReconciliationSummary,
} from "./inventory/stock-item-reconciliation.js";
export type {
  StockCorrectionComponentView,
  StockCorrectionHistoryRow,
  StockCorrectionRefusal,
  StockCorrectionRequest,
  StockCorrectionResult,
  StockCorrectionVariantView,
  StockCorrectionView,
} from "./inventory/stock-correction.js";
export type {
  StockReconciliationMismatch,
  StockReconciliationReport,
  UnasOrderDeletionReconciliationStatus,
  UnasOrderDetail,
  UnasOrderInvoiceSummary,
  UnasOrderLineDetail,
  UnasOrderListItem,
  UnasOrderListResponse,
  UnasOrderRefreshResult,
  UnasOrderStockPublishSummary,
  UnasOrderSyncRun,
  UnasOrderSyncRunStatus,
  UnasOrderSyncSummary,
} from "./integrations/unas-order-sync.js";
export type {
  UnasProductSyncKind,
  UnasProductSyncRun,
  UnasProductSyncRunStatus,
  UnasProductSyncSummary,
} from "./integrations/unas-product-sync.js";
export {
  unasRelationRebuildDrift,
  unasRelationRebuildEmptyReason,
  unasRelationRebuildRunState,
} from "./integrations/unas-relation-rebuild.js";
export type {
  UnasRelationRebuildEmptyReason,
  UnasRelationRebuildRun,
  UnasRelationRebuildRunState,
  UnasRelationRebuildRunsResponse,
  UnasRelationRebuildSchedulerStatus,
} from "./integrations/unas-relation-rebuild.js";
export type {
  UnasConnectionVerificationStatus,
  UnasConnectionView,
} from "./integrations/unas-connection.js";
export type {
  WebshopOrderTaxCheck,
  WebshopOrderTaxCheckState,
} from "./webshop-order-tax-check.js";
export type {
  NavTaxpayerAddress,
  NavTaxpayerLookupResult,
} from "./integrations/nav-taxpayer.js";
export type {
  MedusaConnectionCredentialInput,
  MedusaConnectionStateView,
  MedusaConnectionVerificationStatus,
  MedusaConnectionView,
  MedusaCredentialSource,
  MedusaIntegrationStateKind,
} from "./integrations/medusa-connection.js";
export {
  MEDIA_SHARE_DEFAULT_ALBUM_DAYS,
  MEDIA_SHARE_DEFAULT_DAYS,
  MEDIA_SHARE_MAX_ASSETS,
  MEDIA_SHARE_MAX_DAYS,
  MEDIA_SHARE_STATES,
} from "./integrations/media-share.js";
export type {
  MediaCollectionShareInput,
  MediaShareCreateInput,
  MediaShareLinkView,
  MediaShareState,
} from "./integrations/media-share.js";
export {
  MEDIA_SHARE_EVENT_KINDS,
  MEDIA_SHARE_LOG_MAX_PAGE_SIZE,
} from "./integrations/media-share-log.js";
export type {
  MediaShareEventKind,
  MediaShareLogActor,
  MediaShareLogEntry,
  MediaShareLogPage,
  MediaShareLogQuery,
} from "./integrations/media-share-log.js";
export {
  MEDIA_ERASURE_REFERENCE_PATTERN,
  MEDIA_LIBRARY_ASSET_TYPES,
  MEDIA_LIBRARY_SORTS,
  MEDIA_LIBRARY_THUMBNAIL_SIZES,
  MEDIA_LINK_SUBJECT_TYPES,
} from "./integrations/media-library.js";
export type {
  MediaLibraryAlbum,
  MediaLibraryAsset,
  MediaLibraryAssetType,
  MediaLibraryErrorCode,
  MediaLibrarySearchQuery,
  MediaLibrarySearchResult,
  MediaLibrarySort,
  MediaLibraryStatus,
  MediaLibraryThumbnailSize,
  MediaLinkCreateInput,
  MediaLinkSubjectType,
  MediaLinkView,
} from "./integrations/media-library.js";
export {
  MEDIA_UPLOAD_ACCEPT,
  MEDIA_UPLOAD_KINDS,
  MEDIA_UPLOAD_LIMITS,
  MEDIA_UPLOAD_VIDEO_ACCEPT,
  MEDIA_UPLOAD_VIDEO_KINDS,
  MEDIA_VIDEO_UPLOAD_LIMITS,
  MEDIA_VIDEO_UPLOAD_STATES,
} from "./integrations/media-upload.js";
export type {
  MediaUploadKind,
  MediaUploadResult,
  MediaUploadStatus,
  MediaUploadVideoKind,
  MediaVideoUploadState,
  MediaVideoUploadStatus,
  MediaVideoUploadView,
} from "./integrations/media-upload.js";
export {
  MEDIA_EQUIPMENT_V1,
  MEDIA_PERSON_V1,
  MEDIA_QUALITY_V1,
  MEDIA_SCENES_V1,
  MEDIA_TAG_SELECTION,
  MEDIA_TAG_CONFIDENCES,
  MEDIA_TAG_KINDS,
  MEDIA_TAG_SOURCES,
  MEDIA_TAG_VOCABULARY_VERSION,
  MEDIA_TAGGING_PROMPT_VARIANTS,
  MEDIA_TAXA,
  MEDIA_TAXA_V1,
  MEDIA_TAXA_V2,
  MEDIA_TAXON_LEVELS,
  isMediaTagKey,
  mediaTagVocabulary,
  mediaTaxonAncestors,
  mediaTaxonWithDescendants,
} from "./integrations/media-tags.js";
export { MEDIA_DOWNLOAD_VARIANTS } from "./integrations/media-download.js";
export type {
  MediaDownloadLogEntry,
  MediaDownloadLogResponse,
  MediaDownloadVariant,
} from "./integrations/media-download.js";
export {
  MEDIA_COLLECTION_DESCRIPTION_MAX,
  MEDIA_COLLECTION_MEMBER_MODES,
  MEDIA_COLLECTION_NAME_MAX,
  mediaTagExpressionMatches,
  mediaTagExpressionProblem,
} from "./integrations/media-collection.js";
export type {
  MediaAssetCollectionState,
  MediaAssetCollectionView,
  MediaCollectionCreateInput,
  MediaCollectionMemberMode,
  MediaCollectionUpdateInput,
  MediaCollectionView,
} from "./integrations/media-collection.js";
export {
  MEDIA_PROJECT_FOLDERS,
  MEDIA_PROJECT_LIBRARY_FOLDERS,
  MEDIA_PROJECT_NAS_FAILURES,
  MEDIA_PROJECT_NAS_STATES,
  MEDIA_PROJECT_SLUG_MAX,
  MEDIA_PROJECT_STATUSES,
  MEDIA_PROJECT_TITLE_MAX,
  isMediaProjectCode,
  isMediaProjectMonth,
  mediaProjectCode,
  mediaProjectOfPath,
  mediaProjectRelativePath,
  mediaProjectSlug,
  mediaProjectTitle,
  mediaProjectTitleProblem,
  youtubeVideoId,
} from "./integrations/media-project.js";
export type {
  MediaAssetProjectView,
  MediaProjectAssetPage,
  MediaProjectCreateInput,
  MediaProjectCreateResult,
  MediaProjectFolder,
  MediaProjectLibraryFolder,
  MediaProjectList,
  MediaProjectNasFailure,
  MediaProjectNasFolder,
  MediaProjectNasState,
  MediaProjectStatus,
  MediaProjectUpdateInput,
  MediaProjectView,
} from "./integrations/media-project.js";
export { MEDIA_TAXA_V2_ADDITIONS } from "./integrations/media-taxa-v2.js";
export {
  MEDIA_TAG_EXPRESSION_MAX_TERMS,
  MEDIA_TAG_MATCHES,
  formatMediaTagTerms,
  mediaFileNameSortKey,
  mediaTagTermKeys,
  parseMediaTagTerms,
} from "./integrations/media-tag-expression.js";
export type {
  MediaTagExpression,
  MediaTagMatch,
  MediaTagTerm,
} from "./integrations/media-tag-expression.js";
export type {
  MediaQualityEntry,
  MediaTagAddInput,
  MediaTagConfidence,
  MediaTagEntry,
  MediaTagKind,
  MediaTaggingPromptVariant,
  MediaTaggingRunInput,
  MediaTaggingRunItem,
  MediaTaggingRunResult,
  MediaTaggingRunTaxon,
  MediaTagSource,
  MediaTagView,
  MediaTagVocabulary,
  MediaTagVocabularyEntry,
  MediaTagVocabularyKind,
  MediaTaxonEntry,
  MediaTaxonLevel,
} from "./integrations/media-tags.js";
export type {
  MedusaPriceStopKindView,
  MedusaPriceStopsView,
  MedusaPriceStopView,
} from "./integrations/medusa-price-stops.js";
export type {
  NavConnectionCredentialInput,
  NavConnectionVerificationStatus,
  NavConnectionView,
} from "./integrations/nav-connection.js";
export type {
  AquaWizConnectionUpdateInput,
  AquaWizConnectionView,
  AquaWizCredentialKeyState,
  AquaWizSyncOutcome,
  AquaWizSyncRunView,
  AquaWizSyncStatusView,
  AquaWizTargetAquarium,
} from "./integrations/aquawiz-connection.js";
export type {
  SzamlazzConnectionCredentialInput,
  SzamlazzConnectionView,
} from "./integrations/szamlazz-connection.js";
export type {
  MaintenanceInvoiceConfirmation,
  MaintenanceInvoiceIssueResult,
  MaintenanceInvoiceSummary,
} from "./maintenance-invoice.js";
export type {
  NavIncomingInvoiceAddress,
  NavIncomingInvoiceDetail,
  NavIncomingInvoiceLine,
  NavIncomingInvoiceListResponse,
  NavIncomingInvoiceOperation,
  NavIncomingInvoiceProductCode,
  NavIncomingInvoiceSortField,
  NavIncomingInvoiceStatus,
  NavIncomingInvoiceSummary,
  NavInvoiceSyncRun,
  NavInvoiceSyncRunStatus,
  NavInvoiceSyncSummary,
} from "./integrations/nav-incoming-invoice.js";
export { NAV_INCOMING_INVOICE_SORT_FIELDS } from "./integrations/nav-incoming-invoice.js";
export type {
  FoxpostManualApprovalInput,
  FoxpostManualApprovalResult,
  FoxpostMonthlyReportSummary,
  FoxpostReprocessResult,
  FoxpostResolutionSource,
  FoxpostSettlementDetail,
  FoxpostSettlementLine,
  FoxpostSettlementLineStatus,
  FoxpostSettlementListResponse,
  FoxpostSettlementStatus,
  FoxpostSettlementSortField,
  FoxpostSettlementSummary,
  FoxpostSyncRunSummary,
  FoxpostSyncState,
  FoxpostSyncStatus,
  FoxpostSyncSummary,
} from "./integrations/foxpost-settlement.js";
export {
  FOXPOST_INVOICE_NOT_PAYABLE,
  FOXPOST_SETTLEMENT_SORT_FIELDS,
} from "./integrations/foxpost-settlement.js";
export type {
  GlsCodLineError,
  GlsCodLineStatus,
  GlsCodReportDetail,
  GlsCodReportLine,
  GlsCodReportListResponse,
  GlsCodReportStatus,
  GlsCodReportSortField,
  GlsCodReportSummary,
  GlsCodResolutionSource,
  GlsDocumentUploadResult,
  GlsInvoiceSummary,
  GlsManualApprovalInput,
  GlsSyncRunSummary,
  GlsSyncState,
  GlsSyncStatus,
} from "./integrations/gls-settlement.js";
export { GLS_COD_REPORT_SORT_FIELDS } from "./integrations/gls-settlement.js";
export type {
  SimplePayLineError,
  SimplePayLineStatus,
  SimplePayManualApprovalInput,
  SimplePayReportDetail,
  SimplePayReportListResponse,
  SimplePayReportStatus,
  SimplePayReportSortField,
  SimplePayReportSummary,
  SimplePayReportUploadResult,
  SimplePayResolutionSource,
  SimplePaySyncRunSummary,
  SimplePaySyncState,
  SimplePaySyncStatus,
  SimplePayTransactionLine,
} from "./integrations/simplepay-settlement.js";
export { SIMPLEPAY_REPORT_SORT_FIELDS } from "./integrations/simplepay-settlement.js";
export type {
  StripeLineError,
  StripeLineStatus,
  StripeManualApprovalInput,
  StripePayoutDetail,
  StripePayoutError,
  StripePayoutListResponse,
  StripePayoutStatus,
  StripePayoutSortField,
  StripePayoutSummary,
  StripeResolutionSource,
  StripeSyncRunSummary,
  StripeSyncState,
  StripeSyncStatus,
  StripeTransactionLine,
} from "./integrations/stripe-settlement.js";
export { STRIPE_PAYOUT_SORT_FIELDS } from "./integrations/stripe-settlement.js";
export {
  AI_ACCURACY_RATINGS,
  AI_LANGUAGE_RATINGS,
  AI_RATING_AXES,
  AI_RATINGS_BY_AXIS,
} from "./integrations/ai-chat.js";
export type {
  AiAccuracyRating,
  AiAnswerRating,
  AiAnswerRatingResult,
  AiLanguageRating,
  AiRatingAxis,
} from "./integrations/ai-chat.js";
export type { PostalCodeLookupResult } from "./integrations/postal-code.js";
export type { ViesVatLookupResult } from "./integrations/vies-vat.js";
export type {
  ImportIssue,
  ImportIssueSeverity,
  ImportRowResult,
} from "./integrations/import-staging.js";
export { stageUnasProductRow } from "./integrations/unas.js";
export type {
  CatalogDiffField,
  CatalogFieldDiff,
  UnasImportReport,
  UnasImportSummary,
  UnasParsedWorkbook,
  UnasProductDryRunRow,
} from "./integrations/unas-import-report.js";
export type {
  UnasBrandImportRow,
  UnasCategoryImportRow,
  UnasProductImportRow,
} from "./integrations/unas.js";
export type {
  AddProductBarcodeInput,
  CatalogOption,
  ProductBarcodeListResponse,
  ProductBarcodeSummary,
  ProductBrandSummary,
  ProductCategorySummary,
  ProductChannelListingSummary,
  ProductDetail,
  ProductImageSummary,
  ProductListApiQuery,
  PosQrSheetItem,
  PosQrSheetResponse,
  ProductListItem,
  ProductOrigin,
  ProductCatalogAuthority,
  ProductAdvisorKind,
  ElhelyezesiIgeny,
  UnasProductMirrorDetail,
  ProductListResponse,
  ProductLivestockKind,
  ProductCreateInput,
  ProductUpdateInput,
  ProductType,
  ProductVariantSummary,
} from "./product-catalog.js";
export type {
  CreateTaskInput,
  TaskAssigneeOptionsResponse,
  TaskIngestInput,
  TaskIngestResult,
  TaskListResponse,
  TaskPersonSummary,
  TaskSource,
  TaskStatus,
  TaskStatusFilter,
  TaskSummary,
} from "./task-management.js";
export type {
  CreateUserInput,
  SetUserPasswordInput,
  UpdateUserInput,
  UserDetail,
  UserListResponse,
  UserListSortField,
  UserStatusFilter,
  UserSummary,
} from "./user-management.js";
export { USER_LIST_SORT_FIELDS } from "./user-management.js";
export {
  formatWorksheetNumber,
  formatWorksheetSequence,
  formatWorksheetVersionLabel,
  isWorksheetIssuedSheet,
  preferSignedSheet,
  worksheetIssuedSheetLabel,
  WORKSHEET_DEPARTMENT_CODE_PATTERN,
  WORKSHEET_ISSUED_SHEET_TYPES,
  WORKSHEET_LIST_SORT_FIELDS,
  WORKSHEET_PARTNER_CODE_PATTERN,
  WORKSHEET_PHOTO_PHASES,
  WORKSHEET_SEQUENCE_MIN_DIGITS,
  worksheetPhotoPhaseLabel,
} from "./worksheet-management.js";
export type {
  AmendWorksheetInput,
  CreateWorksheetDepartmentInput,
  UpdateWorksheetDepartmentInput,
  CreateWorksheetInput,
  SetWorksheetAssigneesInput,
  SignWorksheetVersionInput,
  UpdateWorksheetDraftInput,
  WorksheetAssetLink,
  WorksheetAssignableUser,
  WorksheetAssignableUserListResponse,
  WorksheetAssignee,
  WorksheetContentInput,
  WorksheetCustomerSummary,
  WorksheetDepartmentListResponse,
  WorksheetDepartmentSummary,
  WorksheetAttachableItem,
  WorksheetAttachableListResponse,
  WorksheetDetail,
  WorksheetEntryDetail,
  WorksheetEntryListResponse,
  WorksheetFieldChange,
  WorksheetLineDetail,
  WorksheetLineInput,
  WorksheetLineKindValue,
  WorksheetListItem,
  WorksheetListResponse,
  WorksheetListSortField,
  WorksheetChainLink,
  WorksheetCopyResult,
  WorksheetSelectablePartner,
  WorksheetSelectablePartnerListResponse,
  WorksheetSignerCandidate,
  WorksheetSignerListResponse,
  WorksheetNumberParts,
  WorksheetSignatureDecision,
  WorksheetSignatureDetail,
  WorksheetVersionDetail,
  WorksheetVersionDiff,
  WorksheetVersionStatus,
  WorksheetDisplayStatus,
  WorksheetVersionSummary,
  WorksheetDocumentListResponse,
  WorksheetSheetRegeneration,
  WorksheetDocumentSummary,
  WorksheetDocumentType,
  WorksheetPhotoPhase,
} from "./worksheet-management.js";

export {
  NOTIFICATION_ROLES,
  NOTIFICATION_ROLE_VALUES,
} from "./notification-roles.js";
export type {
  NotificationRoleInfo,
  NotificationRoleValue,
} from "./notification-roles.js";
export {
  SERVICE_CAPABILITIES,
  SERVICE_CAPABILITY_VALUES,
} from "./service-capabilities.js";
export type {
  ServiceCapabilityInfo,
  ServiceCapabilityValue,
} from "./service-capabilities.js";
export {
  normalizeAssetCategoryName,
  normalizeAssetCategoryCode,
} from "./asset-category.js";
export type {
  AssetCategory,
  AssetCategoryListResponse,
} from "./asset-category.js";
export {
  OPERATIONS_FIELD_TYPE_LABELS,
  OPERATIONS_FIELD_TYPES,
  OPERATIONS_FREQUENCY_LABELS,
  OPERATIONS_METER_ROLE_LABELS,
  OPERATIONS_METER_ROLES,
  OPERATIONS_TASK_FREQUENCIES,
  OPERATIONS_TEMPLATE_LIMITS,
  assignOperationsFieldKeys,
  normalizeOperationsText,
  operationsFieldErrors,
  operationsFieldKeyOf,
} from "./operations-log.js";
export type {
  OperationsMeterRole,
  OperationsTaskFieldDto,
  OperationsTaskFieldInput,
  OperationsTaskFieldType,
  OperationsTaskFrequency,
  OperationsTaskTarget,
  OperationsTaskTemplateDto,
  OperationsTaskTemplateInput,
  OperationsTaskTemplateListResponse,
} from "./operations-log.js";
export {
  OPERATIONS_ENTRY_LIMITS,
  operationsEntryErrors,
  operationsEntryValueFilled,
} from "./operations-log-entry.js";
export type {
  OperationsEntryValue,
  OperationsLogEntryCreateResponse,
  OperationsLogEntryDto,
  OperationsLogEntryInput,
  OperationsLogEntryListResponse,
  OperationsLogEntryPersonDto,
  OperationsLogEntryPhotoDto,
  OperationsLogEntryServiceJobDto,
  OperationsLogEntryValueDto,
} from "./operations-log-entry.js";
export {
  OPERATIONS_REPORT_PARTNER_PERFORMER,
  OPERATIONS_REPORT_TIME_ZONE,
  budapestDayKey,
  budapestMidnight,
  buildOperationsReport,
  isMonthKey,
  lastDayOfMonth,
  monthBounds,
  mondayOf,
} from "./operations-report.js";
export type {
  OperationsReport,
  OperationsReportAssetBlock,
  OperationsReportAudience,
  OperationsReportEntryInput,
  OperationsReportEntryRow,
  OperationsReportMissed,
  OperationsReportResponse,
  OperationsReportScheduleInput,
} from "./operations-report.js";
export {
  operationsDurationText,
  operationsMeterSharedNote,
  operationsMonthTitle,
  operationsNumberText,
  operationsPeriodText,
  operationsSignedNumberText,
} from "./operations-report-format.js";
export { FAVORITE_LIMITS, isFavoriteHref } from "./favorite.js";
export type { FavoriteListResponse } from "./favorite.js";
export { normalizeAssetFunctionName } from "./asset-function.js";
export {
  normalizeOptionalRentalText,
  normalizeRentalSerialNumber,
  RENTAL_EQUIPMENT_LIMITS,
} from "./rental-equipment.js";
export type {
  RentalEquipment,
  RentalEquipmentListResponse,
} from "./rental-equipment.js";
export {
  RENTAL_LIMITS,
  RENTAL_STATUSES,
  rentalFeeHuf,
  rentalPeriodCount,
  rentalSettlement,
} from "./rental.js";
export type {
  Rental,
  RentalCustomerMatchResponse,
  RentalCustomerSummary,
  RentalListResponse,
  RentalReturnInput,
  RentalReturnPreview,
  RentalReturnRecord,
  RentalSettlement,
  RentalStatus,
} from "./rental.js";
export {
  fillRentalContractTemplate,
  RENTAL_CONTRACT_LIMITS,
  RENTAL_CONTRACT_MISSING_VALUE,
  RENTAL_CONTRACT_VARIABLES,
  rentalContractBlocks,
  unknownRentalContractVariables,
} from "./rental-contract.js";
export type {
  RentalContractBlock,
  RentalContractValues,
  RentalContractVariable,
  RentalSettings,
} from "./rental-contract.js";
export type {
  AssetFunction,
  AssetFunctionListResponse,
} from "./asset-function.js";
export type {
  CreateMaterialRequestInput,
  MaterialRequestDetail,
  MaterialRequestHistoryEntry,
  MaterialRequestHistoryListResponse,
  MaterialRequestItem,
  MaterialRequestItemInput,
  MaterialRequestListResponse,
  MaterialRequestStatusValue,
  PendingMaterialRequest,
  PendingMaterialRequestListResponse,
  MaterialRequestActions,
  MaterialRequestCommentEntry,
  MaterialRequestCommentInput,
  MaterialRequestConflictBody,
  MaterialRequestEventEntry,
  MaterialRequestEventKindValue,
  MaterialRequestFullDetail,
  MaterialRequestContext,
  MaterialRequestHandlerOption,
  MaterialRequestPage,
  MaterialRequestPriorityValue,
  MaterialRequestReassignInput,
  MaterialRequestReceiveItemsInput,
  MaterialRequestStatusCounts,
  MaterialRequestSummary,
  MaterialRequestView,
} from "./material-request-management.js";
export {
  MATERIAL_REQUEST_ACTIVE_STATUSES,
  MATERIAL_REQUEST_LEADER_ROLES,
  MATERIAL_REQUEST_PRIORITIES,
  MATERIAL_REQUEST_VIEWS,
} from "./material-request-management.js";
export {
  ACROPORA_COMPANY,
  ACROPORA_SERVICE_CONTACT,
  acroporaFooterLine,
  documentFooterLine,
} from "./company.js";
export type { DocumentFooterKind } from "./company.js";
export {
  MISSING_INVOICE_ACTIONS,
  MISSING_INVOICE_CATEGORIES,
  MISSING_INVOICE_CATEGORY_LABELS,
  MISSING_INVOICE_SORT_DIRECTIONS,
  MISSING_INVOICE_SORT_FIELDS,
  MISSING_INVOICE_SOURCE_LABELS,
  MISSING_INVOICE_ITEM_STATES,
  MISSING_INVOICE_STATE_LABELS,
  MISSING_INVOICE_MONTH_STATUSES,
  MISSING_INVOICE_PACKAGE_PDF,
  MISSING_INVOICE_PACKAGE_PDF_LACKING,
  MISSING_INVOICE_TABS,
  INVOICE_COLLECTION_ITEM_SOURCES,
  INVOICE_COLLECTION_ITEM_VERDICTS,
  INVOICE_COLLECTION_REASONS,
  SUGGESTION_NOT_INVOICE_LABELS,
} from "./missing-invoices.js";
export type {
  BankStatementImportResult,
  InvoiceCollectionItemRow,
  InvoiceCollectionReason,
  InvoiceCollectionItemSource,
  InvoiceCollectionItemVerdict,
  InvoiceCollectionItemsResponse,
  InvoiceCollectionRunRow,
  InvoiceCollectionRunsResponse,
  AcceptWithRuleInput,
  AcceptWithRuleResult,
  AutoAcceptUndoResult,
  AutoAcceptedView,
  InvoiceCollectionBeforeBankData,
  InvoiceCollectionNotInvoice,
  InvoiceCollectionNotInvoiceResponse,
  InvoiceCollectionRejectBeforeInput,
  InvoiceCollectionRejectBeforeResult,
  InvoiceCollectionSuggestion,
  InvoiceCollectionSuggestionAttachment,
  InvoiceCollectionSuggestionDebitPair,
  InvoiceCollectionSuggestionDecision,
  InvoiceCollectionSuggestionPairNote,
  SuggestionNotInvoiceReason,
  SupplierRuleKind,
  SupplierRulePreview,
  SupplierRuleRefusalCode,
  SupplierRuleView,
  InvoiceCollectionSuggestionsResponse,
  MissingInvoiceAction,
  MissingInvoiceCandidate,
  MissingInvoiceCandidateDiagnosis,
  MissingInvoiceCategory,
  MissingInvoiceCategoryInput,
  MissingInvoiceCommentInput,
  MissingInvoiceDocumentSource,
  MissingInvoiceDuplicateInput,
  MissingInvoiceDuplicateItem,
  MissingInvoiceDuplicateResult,
  MissingInvoiceDuplicatesResponse,
  MissingInvoiceItem,
  MissingInvoiceItemDetail,
  MissingInvoiceJevSuggestion,
  MissingInvoicePendingSuggestion,
  MissingInvoiceMatchInput,
  MissingInvoicePaperOriginalInput,
  MissingInvoicePayeeDocument,
  MissingInvoicePayeeInput,
  MissingInvoiceItemState,
  MissingInvoiceMonth,
  MissingInvoiceMonthDetail,
  MissingInvoicePackageCheck,
  MissingInvoicePackageCheckItem,
  MissingInvoicePackagePdf,
  MissingInvoicePackageUnpaidInvoice,
  MissingInvoiceMonthQuery,
  MissingInvoiceSortDirection,
  MissingInvoiceSortField,
  MissingInvoiceMonthStatus,
  MissingInvoiceMonthsResponse,
  MissingInvoiceTab,
} from "./missing-invoices.js";
export {
  INCOMING_BANK_MATCH_LABELS,
  INCOMING_BANK_MATCH_STATES,
  INCOMING_NOT_TO_PAIR_REASON_LABELS,
  incomingBankMatchLabel,
  INCOMING_PAYMENT_STATE_LABELS,
  INCOMING_PAYMENT_STATES,
  INCOMING_SORT_FIELDS,
  INCOMING_READING_FIELD_LABELS,
  INCOMING_READING_FIELDS,
  INCOMING_READING_REQUIRED,
  INCOMING_READING_SOURCE_LABELS,
  INCOMING_REVIEW_LABELS,
  INCOMING_REVIEW_STATES,
  POSSIBLE_DUPLICATE_CODE,
  SAME_INVOICE_CODE,
} from "./billing-incoming.js";
export type {
  IncomingBankMatch,
  IncomingBankMatchState,
  IncomingDateBasis,
  IncomingNotToPairReason,
  IncomingClosedAsCopy,
  IncomingClosedCopy,
  IncomingDocumentDetail,
  IncomingRelatedDocument,
  IncomingDocumentLine,
  IncomingDocumentListItem,
  IncomingDocumentReview,
  IncomingReadingField,
  IncomingReadingSource,
  IncomingReadingValues,
  IncomingApprovalInput,
  IncomingReviewInput,
  IncomingReviewState,
  IncomingDocumentOrigin,
  IncomingDocumentListQuery,
  IncomingSortField,
  IncomingDocumentListResponse,
  IncomingPaymentState,
  ReceiptsResponse,
} from "./billing-incoming.js";
export {
  DASHBOARD_LAYOUT_VERSION,
  DASHBOARD_ROLE_PRESETS,
  DASHBOARD_STARTER_LAYOUTS,
  DASHBOARD_SYSTEM_SOURCES,
  DASHBOARD_WIDGETS,
  DASHBOARD_WIDGET_IDS,
  DASHBOARD_WIDGET_SIZES,
  availableDashboardWidgets,
  availableStarterLayouts,
  dashboardWidget,
  dashboardWidgetInfo,
  isDashboardWidgetAvailable,
  isDashboardWidgetId,
  presetDashboardLayout,
  resolveDashboardLayout,
  sanitizeDashboardLayoutInput,
  starterDashboardLayout,
} from "./dashboard-widgets.js";
export type {
  DashboardAquariumAlertsWidgetData,
  DashboardAquariumEquipmentWidgetData,
  DashboardAttentionItem,
  DashboardAttentionWidgetData,
  DashboardJevCounts,
  DashboardJevIntelligenceWidgetData,
  DashboardSystemSource,
  DashboardSystemState,
  DashboardSystemStatusWidgetData,
  DashboardExpectedArrivalsWidgetData,
  DashboardPartnerOrderBacklogWidgetData,
  DashboardIncomingInvoicesWidgetData,
  DashboardLayoutEntry,
  DashboardMaintenanceCalendarWidgetData,
  DashboardMaterialRequestsWidgetData,
  DashboardMissingInvoicesWidgetData,
  DashboardWebshopOrdersWidgetData,
  DashboardMessagesWidgetData,
  DashboardContentApprovalWidgetData,
  DashboardOverdueInvoicesWidgetData,
  DashboardServiceTicketsWidgetData,
  DashboardSettlementsWidgetData,
  DashboardStockReconciliationWidgetData,
  DashboardStockSyncOutboxWidgetData,
  DashboardWaterValuesWidgetData,
  DashboardWorksheetsWidgetData,
  DashboardLayoutInputResult,
  DashboardLayoutResponse,
  DashboardLayoutUpdate,
  DashboardStarterLayoutId,
  DashboardTasksWidgetData,
  DashboardViewer,
  DashboardWidgetAvailability,
  DashboardWidgetCategory,
  DashboardWidgetDefinition,
  DashboardWidgetId,
  DashboardWidgetInfo,
  DashboardWidgetResult,
  DashboardWidgetSize,
  DashboardWidgetsResponse,
  ResolvedDashboardLayout,
} from "./dashboard-widgets.js";
export {
  PRODUCT_ENRICHMENT_FIELDS,
  PRODUCT_EVIDENCE_SOURCE_TYPES,
  PRODUCT_FIELD_STATUSES,
  PRODUCT_INTERNAL_SOURCE_TYPES,
  PRODUCT_QUALITY_QUEUE_FILTERS,
} from "./product-enrichment-review.js";
export type {
  ProductEnrichmentAvailability,
  ProductEnrichmentFieldKey,
  ProductEnrichmentReview,
  ProductEvidenceEntry,
  ProductEvidenceSourceType,
  ProductFieldReview,
  ProductFieldStatus,
  ProductFieldTier,
  ProductFieldValue,
  ProductQualityQueueRow,
  ProductQualityQueueFilter,
  ProductQualityQueuePage,
} from "./product-enrichment-review.js";
export {
  PRODUCT_COPY_BLOCKS,
  PRODUCT_COPY_STATUSES,
  PRODUCT_KNOWLEDGE_ACCEPTABLE_STATUSES,
  PRODUCT_KNOWLEDGE_PUBLIC_STATUSES,
  PRODUCT_MANUAL_EVIDENCE_SOURCE_TYPES,
  productKnowledgeFactKey,
} from "./product-knowledge.js";
export type {
  ProductCopyBlock,
  ProductCopyEntry,
  ProductCopyStatus,
  ProductKnowledge,
  ProductKnowledgeFact,
  ProductManualEvidenceInput,
  ProductManualEvidenceResult,
  ProductManualEvidenceSourceType,
} from "./product-knowledge.js";

export type {
  ServiceDraftItem,
  ServiceDraftListResponse,
  ServiceDraftFilterState,
  ServiceDraftIntakeState,
  ServiceDraftPlace,
  ServiceDraftSource,
  TicketMailIntakeStatus,
  ServiceDraftFilteredItem,
  ServiceDraftJevClass,
  ServiceDraftStatus,
  ServiceDraftSyncStatus,
} from "./service-drafts.js";

export { serviceJobReporterName } from "./service-job-reporter.js";

export {
  MESSAGE_ATTACHMENTS_MAX,
  MESSAGE_REACTIONS,
  SUTYERAK_USER_ID,
  CONVERSATION_MAX_MEMBERS,
  MESSAGE_PAGE_DEFAULT,
  MESSAGE_PAGE_MAX,
  MESSAGE_TEXT_MAX_LENGTH,
  MESSAGE_SEARCH_MIN_LENGTH,
  MESSAGE_SEARCH_MAX_LENGTH,
  MESSAGE_SEARCH_LIMIT,
  MESSAGE_SEARCH_COUNT_CAP,
  CONVERSATION_NOTIFY_MODES,
  CONVERSATION_CONTEXT_TYPES,
} from "./messages.js";
export type {
  ConversationAudienceValue,
  ConversationDetail,
  ConversationListItem,
  ConversationContextCard,
  ConversationContextType,
  ConversationListResponse,
  ConversationNotificationState,
  ConversationNotifyMode,
  AssistantHandoffReply,
  ConversationPerson,
  ConversationTypeValue,
  MessageAttachmentItem,
  MessageAttachmentKindValue,
  MessageItem,
  MessagePage,
  MessageSearchHit,
  MessageSearchResponse,
  PinnedItem,
  PinnedItemsResponse,
  MessageReactionSummary,
  MessageReactionValue,
  MessageReplyPreview,
  MessagePeopleResponse,
  MessageStreamEvent,
  MessageTypeValue,
  MessagesUnreadResponse,
  PartnerConversationMessage,
  PartnerConversationPage,
  SharedAttachmentItem,
  SharedAttachmentPage,
} from "./messages.js";

export type { CashRegisterReceiptListResponse } from "./cash-registers.js";

export {
  WEBSHOP_ORDER_CLOSED_STATUSES,
  WEBSHOP_ORDER_PAYMENT_STATE_LABELS,
  WEBSHOP_INVOICE_DUE_DAYS,
  webshopNegativeTotalRefusal,
  WEBSHOP_PROFORMA_DUE_DAYS,
  WEBSHOP_PROFORMA_MISSING_AFTER_DAYS,
  WEBSHOP_CONFIRMATION_MISSING_AFTER_HOURS,
  WEBSHOP_PLACEMENT_LETTER_AFTER_MINUTES,
  webshopConfirmsFirst,
  webshopProformaExpired,
  WEBSHOP_ORDER_STAGES,
  WEBSHOP_ORDER_STAGE_LABELS,
  WEBSHOP_ORDER_STALE_DEFAULTS,
  WEBSHOP_ORDER_STATUSES,
  PICKUP_INVOICE_SENTENCE_PREFIX,
  PICKUP_UNPAID_SENTENCE_PREFIX,
  pickupUnpaidSentence,
  WEBSHOP_PICKUP_CLOSE_CHOICES,
  SHIPPING_GATE_SENTENCE_PREFIX,
  SHIPPING_OVERRIDE_REASON_MIN,
  WEBSHOP_ORDER_SIGNALS,
  WEBSHOP_SENT_BACK_HOW,
  WEBSHOP_SENT_BACK_SENT,
  WEBSHOP_SIGNAL_REASON_MIN,
  WEBSHOP_SIGNAL_REASON_MAX,
  SHIPPING_OVERRIDE_REASON_MAX,
  PERSONAL_DELIVERY_REASON,
  WEBSHOP_ORDER_STATUS_LABELS,
  WEBSHOP_PARCEL_SIZES,
  WEBSHOP_MPL_PARCEL_SIZES,
  WEBSHOP_MPL_WEIGHT_MIN_KG,
  WEBSHOP_CUSTOM_LINE_QUANTITY_MAX,
  WEBSHOP_CUSTOM_LINE_TITLE_MAX,
  WEBSHOP_LINE_PRICE_MAX,
  WEBSHOP_LINE_PRICE_MIN,
  WEBSHOP_MPL_WEIGHT_MAX_KG,
  mplPointType,
  WEBSHOP_CARD_PAYMENT_STATES,
  WEBSHOP_CARD_PAYMENT_STATE_LABELS,
  webshopCardPaymentLabel,
  WEBSHOP_STALE_STATUSES,
  WEBSHOP_STALE_THRESHOLD_DEFAULTS,
  staleHoursOf,
  pointKindOf,
  glsDeliveryLabel,
  foxpostPointType,
  WEBSHOP_CARRIER_NOTE_MAX,
  WEBSHOP_CUSTOMER_NOTE_MAX,
  WEBSHOP_MANUAL_REFUND_NOTE_MAX,
  webshopLineChange,
  webshopLineTotalRefusal,
} from "./webshop-orders.js";
export type {
  WebshopOrderAddress,
  WebshopOrderAttentionItem,
  WebshopOrderAttentionKind,
  WebshopOrderAttentionOwn,
  WebshopOrderAttentionResponse,
  WebshopOrderCredit,
  WebshopOrderDetail,
  WebshopOrderProforma,
  WebshopTransferReceipt,
  WebshopBalanceReceipt,
  WebshopExternalInvoice,
  WebshopTransferReceiptInput,
  WebshopTransferRefundInput,
  WebshopOrderHistoryEntry,
  WebshopOrderLine,
  WebshopOrderStep,
  WebshopConfirmationMissing,
  WebshopPlacementLetterMissing,
  WebshopOrderSignal,
  WebshopOrderSignalKind,
  WebshopSentBackHow,
  WebshopSentBackRef,
  WebshopSentBackRefund,
  WebshopSentBackSettleInput,
  WebshopSentBackSettlement,
  WebshopSignalRef,
  WebshopSignalSettlement,
  WebshopSignalSettleInput,
  WebshopOrderListItem,
  WebshopOrderListQuery,
  WebshopOrderListResponse,
  WebshopOrderPaymentState,
  WebshopOrderSortField,
  WebshopOrderStage,
  WebshopOrderStatus,
  WebshopOrderView,
  WebshopOrderParcel,
  WebshopOrderParcelCreate,
  WebshopMplDayCloseEntry,
  WebshopMplDayCloseListResponse,
  WebshopMplDayCloseResult,
  WebshopOrderParcelCancelResult,
  WebshopOrderParcelResult,
  WebshopOrderMailState,
  WebshopOrderCustomLineAdd,
  WebshopOrderLineAdd,
  WebshopOrderLineEdit,
  WebshopCardPaymentState,
  WebshopHoldWarning,
  WebshopOrderCardPayment,
  WebshopStaleStatus,
  WebshopStaleThreshold,
  WebshopOrderAddressInput,
  WebshopOrderManualRefundSettleInput,
  WebshopOrderNotesInput,
  WebshopParcelTracking,
  WebshopOrderSplitInput,
  WebshopOrderSplitResult,
  WebshopPickupPointOption,
  WebshopPickupCloseChoice,
  WebshopPickupPointSearch,
  WebshopPickupUnpaid,
  WebshopShippingOption,
  WebshopShippingOptions,
  WebshopOrderMethodInput,
  WebshopOrderMethodResult,
  WebshopPointKind,
  WebshopStaleUnit,
  WebshopVariantOption,
  WebshopOrderStatusChangeResult,
  WebshopOrderTransferSwitchResult,
  WebshopStatusMailOutcome,
  WebshopParcelSize,
  WebshopShippingNoticeOutcome,
  WebshopLineTotalLimits,
} from "./webshop-orders.js";
export {
  NAVIGATION_COUNTER_IDS,
  isNavigationCounterId,
  navigationCounterLabel,
} from "./navigation-counters.js";
export type {
  NavigationCounterId,
  NavigationCounters,
} from "./navigation-counters.js";

export {
  MY_SERVICE_WORK_VIEWS,
  serviceJobOverdueSince,
  serviceJobWorkBucket,
  sortMyServiceWork,
  worksheetWorkBucket,
} from "./my-service-work.js";
export type {
  MyServiceWorkBucket,
  MyServiceWorkItem,
  MyServiceWorkKind,
  MyServiceWorkResponse,
  MyServiceWorkView,
} from "./my-service-work.js";
export {
  MORTALITY_LIST_PAGE_SIZE,
  MORTALITY_LIST_SORT_FIELDS,
  MORTALITY_SOURCE_LABELS,
  MORTALITY_PRODUCT_NAME_MAX,
  MORTALITY_SOURCE_NOTE_MAX,
  MORTALITY_SOURCE_TYPES,
} from "./mortality.js";
export type {
  CreateMortalityInput,
  MortalityAquariumOption,
  MortalityDetail,
  MortalityListItem,
  MortalityListQuery,
  MortalityListResponse,
  MortalityListSortField,
  MortalityLocationOption,
  MortalityPhoto,
  MortalityProductOption,
  MortalityRecorderOption,
  MortalitySource,
  MortalitySourceType,
  MortalityStockEffect,
  MortalityStockReason,
  MortalitySummary,
  MortalitySupplierOption,
  UpdateMortalityInput,
} from "./mortality.js";
export {
  ALL_PERMISSION_VALUES,
  applyPermissionOverrides,
  isPermission,
  MANAGE_VIEW_PAIRS,
  normalizePermissionOverrides,
  OWNER_GRANTED_PERMISSIONS,
  PERMISSION_OVERRIDE_EFFECTS,
  permissionOverrideChangeProblem,
  permissionsWithOverrides,
} from "./permission-overrides.js";
export {
  accountAccessProblem,
  LAST_OWNER_PROBLEM,
  OWN_ROLE_PROBLEM,
  roleChangeProblem,
  rolesGivenBy,
} from "./user-admin-rules.js";
export type {
  PermissionOverride,
  PermissionOverrideEffect,
  PermissionOverrideTarget,
  UpdateUserPermissionOverridesInput,
  UserPermissionOverview,
} from "./permission-overrides.js";
export {
  areaLevel,
  areaLevels,
  overridesForDesired,
  PERMISSION_AREAS,
  withAreaLevel,
} from "./permission-areas.js";
export type { PermissionArea, PermissionLevel } from "./permission-areas.js";
export type {
  QuoteStatusValue,
  QuotePriceDisplay,
  QuoteRichText,
  QuoteCustomerItem,
  QuoteCustomerBlock,
  QuoteMilestoneDto,
  QuoteCustomerVersion,
  QuoteCustomerDto,
  QuoteEventDto,
  QuoteInternalDto,
  QuoteCopySourceDto,
  QuoteReplacementDto,
  QuoteInternalBlock,
  QuoteInternalVersion,
  QuoteBomItemDto,
  QuoteInternalCostsDto,
  QuoteDetailDto,
  QuoteListItemDto,
  QuoteListResponse,
  CreateQuoteInput,
  UpdateQuoteInput,
  QuoteBomLineDto,
  QuoteBlockKindValue,
  QuoteItemSourceValue,
  QuoteBomKindValue,
  QuoteSnippetKindValue,
  CreateQuoteFromTemplateInput,
  QuoteVersionHeaderInput,
  QuoteBlockInput,
  QuoteBlockPatch,
  QuoteItemInput,
  QuoteItemPatch,
  QuoteBomItemInput,
  QuoteBomItemPatch,
  QuoteMilestoneInput,
  QuoteReorderInput,
  QuoteCostingLineDto,
  QuoteCostingDto,
  QuoteVariantListPriceDto,
  QuoteSnippetDto,
  QuoteSnippetInput,
  QuoteSnippetPatch,
  QuoteTemplateSummaryDto,
  QuoteAcceptanceSourceValue,
  QuoteAcceptanceRecordedSource,
  QuoteAcceptanceLinkDto,
  QuoteAcceptanceLinkIssuedDto,
  PublicQuoteDto,
  PublicQuoteAcceptInput,
  PublicQuoteTotalDto,
  PublicQuoteTotalInput,
  QuoteCloseReasonValue,
  QuoteAcceptanceDto,
  RecordQuoteAcceptanceInput,
  RevokeQuoteAcceptanceInput,
  RejectQuoteInput,
  PostponeQuoteInput,
  CancelQuoteInput,
  QuoteTemplateBlockDto,
  QuoteTemplateDto,
  QuoteTemplateInput,
  QuoteTemplatePatch,
  QuoteMailDeliveryDto,
  QuoteSendDraftDto,
  QuoteSendInput,
} from "./quotes.js";
export { QUOTE_SEND_COLLECTED } from "./quotes.js";
export type {
  QuoteHandoffReservationDto,
  QuoteHandoffLineDto,
  QuoteHandoffWarehouseDto,
  QuoteHandoffPlanDto,
  QuoteHandoffPreviewInput,
  ExecuteQuoteHandoffInput,
  QuoteHandoffSummaryDto,
  QuoteHandoffResultDto,
  QuoteProformaResultDto,
  QuoteMilestoneProformaDto,
} from "./quote-handoff.js";
export {
  EMPTY_QUOTE_RICH_TEXT,
  parseQuoteRichText,
  quoteRichTextFromEditor,
  QUOTE_RICH_TEXT_MARKS,
  QUOTE_RICH_TEXT_MAX_CHARS,
  QUOTE_RICH_TEXT_MAX_DEPTH,
  QUOTE_RICH_TEXT_NODES,
  validateQuoteRichText,
} from "./quote-text-schema.js";
export {
  HU_TAX_NUMBER_PROBLEM,
  huTaxNumberProblem,
  normalizeHuTaxNumber,
} from "./hu-tax-number.js";
export {
  EU_COUNTRY_NAMES_HU,
  navFill,
  normalizeEuTaxNumber,
  splitViesAddress,
  viesCountry,
  viesFill,
} from "./vies-address.js";
export type { ViesAddressFields, ViesFillField } from "./vies-address.js";
export {
  hasMalformedRecommendationToken,
  parseRecommendationText,
  RECOMMENDATION_FAILURE_CATEGORIES,
  RECOMMENDATION_HEADINGS,
  RECOMMENDATION_PRODUCT_TOKEN,
  RECOMMENDATION_REQUEST_FAILED_ACTION,
  recommendationBlocks,
  recommendationHeadingsIn,
  recommendationProductIds,
} from "./measurement-recommendation.js";
export type {
  ApproveMeasurementRecommendationInput,
  MeasurementRecommendationCandidate,
  MeasurementRecommendationSegment,
  MeasurementRecommendationStatus,
  MeasurementRecommendationSummary,
  MeasurementRecommendationView,
  RecommendationBlock,
  RecommendationCandidateBasis,
  RecommendationFailureCategory,
  RecommendationHeading,
  RecommendationTextPart,
  UpdateMeasurementRecommendationInput,
} from "./measurement-recommendation.js";
export {
  CONTRACT_KIND_LABELS,
  CONTRACT_KINDS,
  contractMaintenanceSwitchBlocker,
  contractPurchaseSwitchBlocker,
  contractKindSwitchBlocker,
} from "./contract.js";
export type { ContractKind } from "./contract.js";
export {
  HOMEPAGE_BLOCK_KEYS,
  HOMEPAGE_LIMITS,
  HOMEPAGE_NEWSLETTER_DEFAULT,
  HOMEPAGE_TEXT_FIELDS,
  isSafeHomepageAddress,
  isShopHref,
  isSlideHref,
  SLIDE_CHANNEL_HOSTS,
  isShortTextKey,
  SHORT_HTML_TAG,
  looksLikeShortHtml,
  normalizeShopHref,
  SHOP_HREF_RULE,
  parseHomepageContentInput,
} from "./homepage-content.js";
export type {
  HomepageBlock,
  HomepageBlockKey,
  HomepageBrand,
  HomepageContent,
  HomepageContentInput,
  HomepageFooter,
  HomepageFooterColumn,
  HomepageFooterLink,
  HomepageNewsletter,
  HomepageContentParse,
  HomepageFieldType,
  HomepageSlide,
  HomepageTextField,
} from "./homepage-content.js";
export {
  ARTICLE_BODY_CHANNELS,
  ARTICLE_CHANNELS,
  ARTICLE_DIFF_FIELDS,
  ARTICLE_LIMITS,
  ARTICLE_SLUG,
  ARTICLE_TAXON_KEY,
  hasArticleBody,
  parseArticleBodyInput,
  publishableChannels,
} from "./article.js";
export type {
  ArticleBodyInput,
  ArticleBodyParse,
  ArticleChannel,
  ArticleDetail,
  ArticleDiffBlock,
  ArticleDiffField,
  ArticleDiffSegment,
  ArticleDiffSide,
  ArticleEditorData,
  ArticleRevisionDiff,
  ArticleRevisionSummary,
  ArticleTaxonOption,
} from "./article.js";
export {
  analyzeTeachingSource,
  findTeachingReferences,
  parseTeachingSourceInput,
  TEACHING_AUDIENCES,
  TEACHING_KEY,
  TEACHING_NOTE_STATES,
  TEACHING_NUMBER_STATES,
  TEACHING_SOURCE_LIMITS,
} from "./teaching-source.js";
export type {
  TeachingAudience,
  TeachingFormKey,
  TeachingInflection,
  TeachingLocation,
  TeachingNoteState,
  TeachingNumber,
  TeachingNumberState,
  TeachingOpenQuestion,
  TeachingPart,
  TeachingProblem,
  TeachingProblemCode,
  TeachingQuantity,
  TeachingReference,
  TeachingSourceAnalysis,
  TeachingSourceDetail,
  TeachingSourceDocument,
  TeachingSourceEditorData,
  TeachingSourceInput,
  TeachingSourceListItem,
  TeachingSourceParse,
  TeachingSourceVersionSummary,
  TeachingSpeakerNote,
  TeachingSubpart,
  TeachingTypedNumber,
  TeachingValue,
} from "./teaching-source.js";
export {
  buildTeachingNarration,
  buildTeachingOutput,
  buildTeachingPrintable,
  buildTeachingSlides,
  fillTeachingText,
  parseTeachingSentInput,
  TEACHING_OPEN_MARK,
  TEACHING_OUTPUT_KINDS,
  TEACHING_SENT_TO_MAX,
  TEACHING_PART_SLIDES,
  TEACHING_CAPTION_MAX,
  TEACHING_NOTE_MAX,
  TEACHING_SLIDE_POINTS,
  TEACHING_SLIDE_POINTS_WITH_ORPHAN,
  TEACHING_SUBPART_SLIDES,
  TEACHING_TABLE_ROWS,
  teachingOutputFlags,
  teachingOutputStamp,
  teachingSentences,
} from "./teaching-output.js";
export type {
  TeachingNarration,
  TeachingNarrationChapter,
  TeachingOutputBody,
  TeachingOutputDetail,
  TeachingOutputKind,
  TeachingOutputSent,
  TeachingOutputSource,
  TeachingOutputSummary,
  TeachingOutputStamp,
  TeachingOverFrame,
  TeachingPrintable,
  TeachingPrintableNumberRow,
  TeachingPrintablePart,
  TeachingSlide,
  TeachingSlideDeck,
  TeachingSlideKind,
  TeachingSlideTable,
  TeachingTableOverflow,
} from "./teaching-output.js";
export {
  estimateTeachingTableHeight,
  fitTeachingTable,
  TEACHING_TABLE_FONT_SIZES,
} from "./teaching-table-fit.js";
export type { TeachingTableFit } from "./teaching-table-fit.js";
export {
  cleanEditedSlides,
  compareTeachingDecks,
  compareTeachingTexts,
  parseTeachingEditDecision,
  TEACHING_EDIT_NOTE_MAX,
  TEACHING_TEXT_SENTENCES_MAX,
  teachingDeckText,
  teachingTextSentences,
} from "./teaching-edit.js";
export type {
  TeachingDeckDiff,
  TeachingEditDecision,
  TeachingEditDiff,
  TeachingTextDiff,
  TeachingOutputEditDetail,
  TeachingOutputEditSummary,
  TeachingSlideChange,
  TeachingSlideDiff,
  TeachingSlideText,
} from "./teaching-edit.js";
export { parseSeoLandingInput, SEO_LANDING_LIMITS } from "./seo-landing.js";
export type {
  SeoLandingAttributeFilter,
  SeoLandingFilter,
  SeoLandingOptions,
  SeoLandingPage,
  SeoLandingPageInput,
  SeoLandingParse,
} from "./seo-landing.js";
export {
  SUPPLIER_PRICE_LIST_FORMATS,
  SUPPLIER_PRICE_LIST_FORMAT_LABELS,
} from "./supplier-price-lists.js";
export type {
  SupplierPriceListFormat,
  SupplierPriceListMatching,
  SupplierPriceListSummary,
  SupplierPriceListCoverage,
  SupplierPriceMatchCounts,
  SupplierPriceSuggestionItem,
  SupplierPriceSuggestionsResponse,
  SupplierPriceSuggestionDecision,
  SupplierPriceListUploadResult,
  SupplierPriceListsResponse,
  SupplierPriceRow,
  VariantSupplierPrices,
} from "./supplier-price-lists.js";
export {
  PARTNER_ORDER_BACKLOG_DAYS_DEFAULT,
  PARTNER_ORDER_BACKLOG_DAYS_MAX,
  PARTNER_ORDER_CHAIN_FILTERS,
  PARTNER_ORDER_DOCUMENT_STEPS,
  PARTNER_ORDER_LIST_SORT_FIELDS,
  PARTNER_ORDER_STATUSES,
  partnerOrderBacklog,
  partnerOrderMatchesChainFilter,
} from "./partner-orders.js";
export type {
  PartnerOrderCandidateDto,
  PartnerOrderChain,
  PartnerOrderChainFilter,
  PartnerOrderDetailDto,
  PartnerOrderDocumentDto,
  PartnerOrderSystemDocumentDto,
  PartnerOrderDocumentStepValue,
  PartnerOrderLineDto,
  PartnerOrderListItemDto,
  PartnerOrderListResponse,
  PartnerOrderListSortField,
  PartnerOrderSettingsDto,
  PartnerOrderStatusValue,
  PartnerOrderTotalsDto,
  PartnerOrderVatBreakdownDto,
} from "./partner-orders.js";
export type {
  PartnerDuplicateCustomer,
  PartnerDuplicateGroup,
  PartnerDuplicateKeyKind,
  PartnerDuplicatePair,
  PartnerDuplicateReferences,
  PartnerDuplicateResponse,
  PartnerDuplicateSupplier,
} from "./partner-duplicates.js";
export { PARTNER_MIGRATION_ACTIONS } from "./partner-migration.js";
export type {
  PartnerMigrationAction,
  PartnerMigrationApplyInput,
  PartnerMigrationApplyOutcome,
  PartnerMigrationApplyResult,
  PartnerMigrationFill,
  PartnerMigrationFillField,
  PartnerMigrationCustomer,
  PartnerMigrationPlan,
  PartnerMigrationRestoreInput,
  PartnerMigrationRestoreOutcome,
  PartnerMigrationRestorePreview,
  PartnerMigrationRestoreResult,
  PartnerMigrationRow,
  PartnerMigrationRunOperation,
  PartnerMigrationRunPreview,
} from "./partner-migration.js";
export { PARTNER_MERGE_REFERENCE_TABLES } from "./partner-merge.js";
export type {
  PartnerMergeExecuteInput,
  PartnerMergeFieldFill,
  PartnerMergeLogEntry,
  PartnerMergePreview,
  PartnerMergeReferenceTable,
  PartnerMergeSide,
  PartnerMergeUndoResult,
} from "./partner-merge.js";
export {
  BANK_TRANSFER_NOT_A_PAYMENT_LABEL,
  BANK_TRANSFER_POSSIBLE_DOUBLE_TEXT,
  BANK_TRANSFER_REFUSAL_TEXT,
  BANK_TRANSFER_SETTLED_BADGE,
} from "./bank-transfer-pairing.js";
export type {
  BankTransferCreditView,
  BankTransferDecisionView,
  BankTransferPairResult,
  BankTransferRefusalValue,
} from "./bank-transfer-pairing.js";
export {
  HUSBANDRY_FILTER_VALUES,
  isHusbandryFilterValue,
  isShippingFilterValue,
  SHIPPING_FILTER_VALUES,
  SHIPPING_FLAG_KEYS,
  SHIPPING_FLAG_SHORT_LABELS,
} from "./product-catalog.js";
export type {
  HusbandryFilterValue,
  ProductListHusbandry,
  ShippingFilterValue,
  ShippingFlagKey,
} from "./product-catalog.js";
export {
  christmasCandidates,
  drawGameWinner,
  drawGameWinnerInOrder,
  GAME_GRAND_PRIZE_NAME,
  GAME_QUESTION_TYPES,
  GAME_WEEK_SCHEDULE,
  gameLocalTime,
  gameWindowProblems,
  isGameAnswerCorrect,
  normalizeGameAnswer,
  normalizeGameEmail,
} from "./game.js";
export type {
  GameDrawCandidate,
  GameOption,
  GameQuestionType,
  GameWindowProblem,
  GameWindowProblemCode,
  GameWindowQuestion,
} from "./game.js";
export {
  HUSBANDRY_DIFFICULTIES,
  HUSBANDRY_DIFFICULTY_SCALE,
  HUSBANDRY_MISSING_TEXT,
} from "./product-husbandry.js";
export type {
  HusbandryAggression,
  HusbandryDifficulty,
  HusbandryFeeding,
  HusbandryReefSafe,
  HusbandrySizeDimension,
  HusbandrySocialKeeping,
  HusbandrySourcing,
  HusbandryZone,
  ProductHusbandry,
  ProductHusbandryFacts,
  ProductHusbandryField,
  ProductHusbandryInput,
} from "./product-husbandry.js";
export {
  AI_CHAT_SETTINGS_DEFAULTS,
  AI_CHAT_SETTINGS_LIMITS,
  checkAiChatSettings,
} from "./ai-chat-settings.js";
export type {
  AiChatSettings,
  AiChatSettingsCheck,
  AiChatSettingsServiceView,
} from "./ai-chat-settings.js";
export {
  AI_LINK_OWN_DOMAIN,
  AI_LINK_SOURCE_CATEGORIES,
  AI_LINK_SOURCE_LIMITS,
  checkAiLinkSource,
  normalizeAiLinkHost,
} from "./ai-link-sources.js";
export type {
  AiLinkSource,
  AiLinkSourceCategory,
  AiLinkSourceCheck,
  AiLinkSourceInput,
  AiLinkSourceServiceEntry,
} from "./ai-link-sources.js";
export {
  AI_CONTACT_CHANNELS,
  AI_CONTACT_VALUE_MAX_LENGTH,
  checkAiContactRequestInput,
} from "./ai-contact-request.js";
export type {
  AiContactChannel,
  AiContactRequestCheck,
  AiContactRequestInput,
  AiContactRequestReceipt,
  AiContactRequestView,
} from "./ai-contact-request.js";
export type {
  ReefClubWaterHintProduct,
  ReefClubWaterHintRow,
  ReefClubWaterHints,
  ReefClubWaterHintsProductsState,
  ReefClubWaterHintsState,
  ReefClubWaterHintStatus,
} from "./reefclub-water-hints.js";
export {
  checkBillingIssueDates,
  isCardPayment,
  OPEN_ADVANCES_SHOWN,
  WEBSHOP_INVOICE_BUYER_MISMATCH_PREFIX,
  proposedIssueDueDate,
} from "./billing-issue-summary.js";
export type {
  BillingIssueConfirmation,
  BillingIssueDatesCheck,
  BillingIssueSummary,
  WebshopInvoiceConfirmation,
  WebshopInvoiceIssueResult,
  WebshopInvoiceSummary,
  WebshopProformaAdvance,
  WebshopProformaSummary,
} from "./billing-issue-summary.js";
export {
  ATTENDANCE_DAY_KIND_LABELS,
  ATTENDANCE_DAY_KINDS,
  ATTENDANCE_WEEKDAYS,
  ATTENDANCE_NOTE_MAX_LENGTH,
  ATTENDANCE_NOTE_TAKEN,
  ATTENDANCE_OWN_MONTH_CLOSED,
  ATTENDANCE_OWN_SICK_AHEAD,
  ATTENDANCE_SELF_TAKEN,
  attendanceDayProblem,
  attendanceNoteProblem,
  attendanceNoteText,
  attendanceOwnDayProblem,
  attendanceRangeProblem,
  attendanceWeekProblem,
  formatAttendanceClock,
  isAttendanceDate,
  isAttendanceEmployeeRole,
  parseAttendanceClock,
} from "./attendance.js";
export type {
  AttendanceDayEntry,
  AttendanceDayInput,
  AttendanceDayNote,
  AttendanceEmployee,
  AttendanceEmployeeListResponse,
  AttendanceDayKind,
  AttendanceDayListResponse,
  AttendanceSchedule,
  AttendanceScheduleDay,
  AttendanceScheduleListResponse,
} from "./attendance.js";
export {
  addDays,
  easterSunday,
  HUNGARIAN_WORKDAY_SWAPS,
  hungarianCalendarDay,
  hungarianPublicHolidays,
} from "./hungarian-work-calendar.js";
export type {
  HungarianCalendarDay,
  WorkdaySwap,
} from "./hungarian-work-calendar.js";
export {
  ATTENDANCE_SHEET_ROW_KINDS,
  attendanceClock,
  attendanceSheet,
  isAttendanceMonth,
  isoWeekday,
  monthDays,
  scheduleOn,
} from "./attendance-sheet.js";
export type {
  AttendanceClock,
  AttendanceSheet,
  AttendanceSheetResponse,
  AttendanceSheetRow,
  AttendanceSheetRowKind,
  AttendanceSignedCopy,
} from "./attendance-sheet.js";
export {
  CONTENT_RESULT_FIELDS,
  CONTENT_RESULT_FIELD_LABELS,
  CONTENT_RESULT_LIMITS,
  contentDaypart,
  contentTrackingUrl,
} from "./content-results.js";
export type {
  ContentDaypart,
  ContentResultValues,
  ContentResultWeek,
  ContentResults,
  ContentResultsSummary,
} from "./content-results.js";

export {
  WEBSHOP_SHORTAGE_CHANNELS,
  WEBSHOP_SHORTAGE_CHOICES,
  WEBSHOP_SHORTAGE_STATUSES,
} from "./webshop-order-shortages.js";
export type {
  WebshopOrderShortageAgreementInput,
  WebshopOrderShortageLineView,
  WebshopOrderShortageOpenInput,
  WebshopOrderShortageResolveInput,
  WebshopOrderShortageView,
  WebshopShortageChannel,
  WebshopShortageChoice,
  WebshopShortageStatus,
} from "./webshop-order-shortages.js";
export type {
  MedusaRedirectPlanChange,
  MedusaRedirectPlanRow,
  MedusaRedirectPlanState,
  MedusaRedirectPlanView,
  MedusaRedirectRetargeted,
} from "./integrations/medusa-redirect-plan.js";

export type {
  ServiceJobDeletePreview,
  ServiceJobDeleteResult,
  WorksheetDeletePreview,
  WorksheetDeleteResult,
} from "./service-job-delete.js";
export {
  parseWebshopCouponInput,
  WEBSHOP_COUPON_LIMITS,
} from "./webshop-coupons.js";
export type {
  WebshopCoupon,
  WebshopCouponInput,
  WebshopCouponKind,
  WebshopCouponParse,
  WebshopCouponState,
  CouponShippingOption,
} from "./webshop-coupons.js";
export {
  isWebshopCustomerId,
  parseWebshopAccountDeletionInput,
  WEBSHOP_DELETION_MAILS,
} from "./webshop-account-deletion.js";
export type {
  WebshopAccountDeletion,
  WebshopAccountDeletionInput,
  WebshopAccountDeletionParse,
  WebshopAccountToDelete,
  WebshopDeletionMail,
} from "./webshop-account-deletion.js";
export {
  parseWebshopCustomerDiscountInput,
  WEBSHOP_CUSTOMER_DISCOUNT_LIMITS,
} from "./webshop-customer-discounts.js";
export type {
  WebshopCustomerDiscount,
  WebshopCustomerDiscountInput,
  WebshopCustomerDiscountParse,
  WebshopCustomerHit,
} from "./webshop-customer-discounts.js";
export {
  WEBSHOP_LOYALTY_POINTS_MAX,
  WEBSHOP_LOYALTY_REASON_MAX,
  isLoyaltyPoints,
} from "./webshop-order-loyalty.js";
export type {
  WebshopLoyaltyAdjustmentInput,
  WebshopLoyaltyAdjustmentResult,
  WebshopLoyaltyEntry,
  WebshopOrderLoyalty,
  WebshopLoyaltyTakeBack,
} from "./webshop-order-loyalty.js";
export {
  impossiblePaymentReason,
  parseWebshopPaymentMatrixInput,
  parseWebshopShippingFeesInput,
  WEBSHOP_PAYMENT_ROLE_LABELS,
  WEBSHOP_PAYMENT_ROLES,
  WEBSHOP_SHIPPING_FEE_MAX,
  WEBSHOP_SHIPPING_FEES,
  WEBSHOP_SHIPPING_ROLE_LABELS,
  WEBSHOP_SHIPPING_ROLES,
} from "./webshop-shipping-settings.js";
export type {
  WebshopPaymentMatrix,
  WebshopPaymentMatrixParse,
  WebshopShippingFeeField,
  WebshopShippingFees,
  WebshopShippingFeesParse,
  WebshopShippingRole,
  WebshopShippingSettings,
} from "./webshop-shipping-settings.js";
export {
  parseWebshopMailEventInput,
  toWebshopMailEvents,
  WEBSHOP_MAIL_EVENT_SOURCE_LABELS,
} from "./webshop-mail-events.js";
export type {
  WebshopMailEvent,
  WebshopMailEventFromShop,
  WebshopMailEventInputParse,
  WebshopMailEventSource,
  WebshopMailEvents,
} from "./webshop-mail-events.js";
export {
  parseWebshopPriceRulesInput,
  WEBSHOP_PRICE_RULE_SECTIONS,
  WEBSHOP_PRICE_RULES,
} from "./webshop-price-rules.js";
export type {
  WebshopPriceRuleField,
  WebshopPriceRules,
  WebshopPriceRulesParse,
  WebshopPriceRuleSection,
  WebshopPriceRuleSource,
  WebshopPriceRuleValues,
} from "./webshop-price-rules.js";
export {
  isLoyaltyCardImageSlot,
  isLoyaltyCardTextKey,
  LOYALTY_CARD_IMAGE_SLOTS,
  LOYALTY_CARD_TEXT_CATALOG,
  LOYALTY_CARD_TEXT_DEFAULTS,
  LOYALTY_CARD_TEXT_GROUP,
} from "./loyalty-card-texts.js";
export type {
  LoyaltyCardImageInfo,
  LoyaltyCardImageSlot,
  LoyaltyCardTextKey,
  LoyaltyCardTexts,
} from "./loyalty-card-texts.js";
export {
  customerTextProblem,
  customerTextSlots,
  parseWebshopCustomerTextInput,
  searchWebshopCustomerTexts,
  WEBSHOP_CUSTOMER_MAIL_TEMPLATES_HREF,
  WEBSHOP_CUSTOMER_TEXT_GROUPS,
  WEBSHOP_CUSTOMER_TEXT_LOCALES,
  WEBSHOP_CUSTOMER_TEXT_MAX_LENGTH,
} from "./webshop-customer-texts.js";
export type {
  WebshopCustomerText,
  WebshopCustomerTextGroup,
  WebshopCustomerTextInput,
  WebshopCustomerTextLocale,
  WebshopCustomerTextParse,
  WebshopCustomerTexts,
} from "./webshop-customer-texts.js";
export type {
  WebshopPhoneCart,
  WebshopPhoneCartAddress,
  WebshopPhoneCartContactInput,
  WebshopPhoneCartCreateInput,
  WebshopPhoneCartCustomer,
  WebshopPhoneCartItemInput,
  WebshopPhoneCartLine,
  WebshopPhoneCartLink,
  WebshopPhoneCartLinkResult,
  WebshopPhoneCartLinkState,
  WebshopPhoneCartReady,
  WebshopPhoneCartRow,
} from "./webshop-phone-carts.js";
export {
  EMPTY_PHONE_CART_ADDRESS,
  isPhoneCartQuantity,
  isUsablePhoneNumber,
  phoneCartContactErrors,
  phoneCartOpens,
  WEBSHOP_PHONE_CART_LIMITS,
} from "./webshop-phone-carts.js";
export {
  AI_GLOSSARY_LANGUAGES,
  AI_GLOSSARY_LIMITS,
  hasAiGlossaryControlCharacter,
  parseAiGlossarySaveInput,
} from "./ai-glossary.js";
export type {
  AiGlossaryEntry,
  AiGlossaryEntryInput,
  AiGlossaryLanguage,
  AiGlossaryParse,
  AiGlossarySaveInput,
  AiGlossarySaveResult,
  AiGlossaryVersion,
  AiGlossaryVersionInfo,
} from "./ai-glossary.js";
export {
  parseWebshopGiftCardDesignsInput,
  parseWebshopGiftCardIssueInput,
  WEBSHOP_GIFT_CARD_DESIGN_LIMITS,
  WEBSHOP_GIFT_CARD_LIMITS,
  WEBSHOP_GIFT_CARD_TRANSACTION_LABELS,
} from "./webshop-gift-cards.js";
export type {
  WebshopGiftCard,
  WebshopGiftCardDesign,
  WebshopGiftCardDesignInput,
  WebshopGiftCardDesignsParse,
  WebshopGiftCardDetail,
  WebshopGiftCardIssued,
  WebshopGiftCardIssueInput,
  WebshopGiftCardIssueParse,
  WebshopGiftCardStatus,
  WebshopGiftCardTransaction,
  WebshopGiftCardTransactionKind,
} from "./webshop-gift-cards.js";
export {
  DUE_INVOICE_ACCOUNT_SOURCE_NOTES,
  dueInvoiceCreditNotes,
  probablyNotTransferNote,
} from "./due-invoices.js";
export type {
  DueInvoiceAccountSource,
  DueInvoiceCredit,
  DueInvoiceItem,
  DueInvoicesMailSettings,
  DueInvoicesMailSettingsInput,
  DueInvoicesMailSettingsView,
  DueInvoicesResponse,
  ProbablyNotTransferEvidence,
  ProbablyNotTransferItem,
  SupplierAccountFillPlanResponse,
  SupplierAccountFillPlanRow,
  SupplierAccountFillState,
} from "./due-invoices.js";
export {
  PARTNER_NEWS_FIRST_VISIT_DAYS,
  PARTNER_NEWS_LABELS,
  partnerNewsOf,
  partnerNewsSince,
  PARTNER_TODO_ITEMS,
  PARTNER_TODO_LABELS,
  certificateAwaitsSignedCopy,
  maintenanceOrderAwaitsSignedCopy,
  partnerTodosOf,
  ticketAwaitsPartnerReply,
  worksheetAwaitsPartnerSignature,
  worksheetAwaitsMySignature,
} from "./partner-overview.js";
export type {
  PartnerNewsGroup,
  PartnerSeenArea,
  PartnerOverview,
  PartnerTodoGroup,
  PartnerTodoItem,
  PartnerTodoKind,
} from "./partner-overview.js";
export type {
  FollowOptions,
  FollowResult,
  PrompterLine,
  PrompterLineKind,
  PrompterScript,
  PrompterWord,
  VoiceGateOptions,
  VoiceGateState,
} from "./teleprompter.js";
export {
  followSpeech,
  normalizePrompterWord,
  parsePrompterScript,
  prompterLineOf,
  prompterNextLineStart,
  prompterPreviousLineStart,
  prompterWords,
  prompterWordsMatch,
  samplesToDb,
  VOICE_GATE_CLOSED,
  voiceGateStep,
} from "./teleprompter.js";
export type {
  MediaTaggingAlbumSetInput,
  MediaTaggingAlbumSetting,
  MediaTaggingAlbumsResponse,
  MediaTaggingBatchSummary,
  MediaTaggingProgress,
  MediaTaggingUsageToday,
} from "./media-tagging-status.js";
export {
  MEDIA_TAGGING_ALBUM_REASON_MAX,
  MEDIA_TAGGING_ALBUM_REASON_MIN,
  mediaTaggingStopReasonText,
} from "./media-tagging-status.js";
export { TELEPROMPTER_SCRIPT_LIMITS } from "./teleprompter-scripts.js";
export type {
  TeleprompterScriptDetail,
  TeleprompterScriptInput,
  TeleprompterScriptListResponse,
  TeleprompterScriptSummary,
} from "./teleprompter-scripts.js";
export {
  AQUAWIZ_MEASUREMENT_SOURCE,
  MEASUREMENT_SOURCE_FILTERS,
  isAquaWizMeasurement,
  matchesMeasurementSource,
} from "./measurement-source.js";
export type { MeasurementSourceFilter } from "./measurement-source.js";
export { PRODUCT_STORE_CATEGORY_MAX } from "./product-store-categories.js";
export type {
  ProductStoreCategories,
  ProductStoreCategoryAssignment,
  ProductStoreCategoryRow,
  SetProductStoreCategoriesInput,
  StoreCategoryOption,
} from "./product-store-categories.js";
export {
  SOURCING_ITEM_CLOSED_STATUSES,
  SOURCING_ITEM_STATUS_LABELS,
  SOURCING_ITEM_STATUSES,
  SOURCING_ITEM_WAITING_STATUSES,
  SOURCING_NEXT_STEP_HINTS,
  SOURCING_PRICE_GIVEN_STALE_DAYS,
  SOURCING_STATUS_TURNS,
  SOURCING_STEP_ACTION_LABELS,
  SOURCING_TURN_LABELS,
  SOURCING_TURNS,
  SOURCING_LOST_REASON_CHOICES,
  SOURCING_LOST_REASON_LABELS,
  SOURCING_LOST_REASONS,
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_REQUEST_CHANNELS,
  SOURCING_REQUEST_LOG_KINDS,
  isSourcingItemClosed,
  isSourcingItemOverdue,
  isSourcingItemStale,
  isSourcingRequestOpen,
  sourcingItemNextStatuses,
  sourcingItemNextStep,
  sourcingItemTurn,
  sourcingRequestTurn,
  sourcingStatusesOfTurn,
  sourcingMergeGroups,
  sourcingMergeKey,
  sourcingMergeProblem,
  sourcingStatusNeedsQuotedPrice,
  sourcingTransitionProblem,
} from "./sourcing-requests.js";
export type {
  CreateSourcingRequestInput,
  SourcingHeaderInput,
  SourcingItemInput,
  SourcingItemStatus,
  SourcingLostReason,
  SourcingMergeFacts,
  SourcingMergeInput,
  SourcingNoteInput,
  SourcingPerson,
  SourcingRequestChannel,
  SourcingRequestDetail,
  SourcingRequestItemView,
  SourcingRequestListQuery,
  SourcingRequestLogEntry,
  SourcingRequestLogKind,
  SourcingRequestPage,
  SourcingRequestSummary,
  SourcingStatusInput,
  SourcingTurn,
  SourcingTurnCounts,
} from "./sourcing-requests.js";
export {
  VISITOR_ADDRESS_HEADER,
  vouchForVisitor,
  WEB_PROXY_SECRET_HEADER,
  WEB_PROXY_SECRET_MIN,
  webProxySecretOf,
} from "./visitor-address.js";
