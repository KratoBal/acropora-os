/**
 * ANONYMIZATION REGISTER: what happens to every text, JSON and binary column
 * when production data is copied to the stage database.
 *
 * Source: the stage protection and anonymization plan of 2026-10-12, section
 * 3.1 point 4 ("the rule lives with the schema, not in the script") and the
 * categories of section 3.2. This file is that register; nothing reads it at
 * runtime yet. The anonymization pipeline itself is a separate, later step.
 *
 * Every String, String[], Json, Bytes and Unsupported(...) field of
 * `prisma/schema.prisma` has exactly one decision, from one of two sources:
 *
 * - a STRUCTURAL rule, applied by `anonymization-register-check.ts`: an `@id`
 *   with `@default(cuid())` or `@default(uuid())` is kept, and a foreign key
 *   inherits the decision of the field it references. These fields have NO
 *   row here; a row for one of them is reported as a double decision.
 * - a ROW in `ANONYMIZATION_REGISTER` below, for every other field.
 *
 * THE SCOPE IS BY TYPE: String, String[], Json, Bytes and Unsupported(...) are
 * the types that can carry free-form data. DateTime, Int, Float, Decimal,
 * Boolean and enum fields are outside it. On 2026-10-15 none of them held
 * personal data (barracuda searched the schema), but a future `birthDate
 * DateTime` or a `lat`/`lng` Float would pass this check unclassified: such a
 * field needs the scope widened, not just a row.
 *
 * `anonymization-register.test.ts` fails when a field has no decision, when a
 * row points to a field that does not exist, or when a field is decided twice.
 * A new column therefore cannot reach the stage copy unclassified.
 *
 * Name patterns are NOT a rule here. They drafted the first version of the
 * rows, but a pattern that decides silently would also classify a future
 * column nobody has looked at.
 */

export type AnonymizationAction =
  /** The value is copied unchanged. */
  | "keep"
  /** Replaced by a deterministic, format-valid fake: the same input gives the same output everywhere. */
  | "pseudonymize"
  /** Replaced by a value that does not depend on the original. */
  | "replace"
  /** Removed (NULL, or the row is deleted when the column is required). */
  | "delete";

export interface AnonymizationKind {
  readonly action: AnonymizationAction;
  readonly description: string;
  /**
   * The action for rows that describe a natural person, when it differs from
   * `action` (a customer or supplier can be a private person or a sole
   * trader). The row is recognised by the customer type field or by the shape
   * of its tax number (plan 3.2, "Cég" row).
   */
  readonly naturalPersonRows?: AnonymizationAction;
  /** Set while the owner's decision on this kind is open. */
  readonly pendingDecision?: string;
}

/**
 * Company names and tax numbers: DECIDED, anonymized too (2026-12-06; the owner approved the anonymization run on the test system
 * and left this point to the cautious direction, task b7b-teszt-anonimizalas). The plan of 2026-10-12 (section 4, point 3) proposed
 * to keep them; a test system that holds a customer's company name and tax number is still a customer's data, and a fake company
 * costs nothing but realism. A company gets a fake `... Kft.` name and a format-valid fake company tax number; a sole trader and a
 * private person were always pseudonymized. Changing this one line changes both kinds that depend on it.
 */
const COMPANY_DATA_ACTION: AnonymizationAction = "pseudonymize";

export const ANONYMIZATION_KINDS = {
  generatedIdentifier: {
    action: "keep",
    description:
      "A database-generated row id (structural rule only, never a register row).",
  },
  identifier: {
    action: "keep",
    description:
      "An internal or external identifier, document number, code or content digest: references between rows and to external systems (UNAS, Számlázz, Gmail, NAV) must keep matching.",
  },
  business: {
    action: "keep",
    description:
      "Business or technical data: product, price, unit, currency, status, configuration, run diagnostics.",
  },
  ownCompany: {
    action: "keep",
    description:
      "Our own company's data: own bank accounts, warehouses, cash registers, mailboxes, mail template images.",
  },
  location: {
    action: "keep",
    description:
      "Postal code, city and country: shipping zones and parcel lockers depend on them.",
  },
  storageReference: {
    action: "keep",
    description:
      "A key or URL pointing into the document store. The stored file itself is outside this register.",
  },
  derived: {
    action: "keep",
    description:
      "A database-generated column; it is recomputed from the anonymized source columns.",
  },
  partyName: {
    action: COMPANY_DATA_ACTION,
    naturalPersonRows: "pseudonymize",
    description:
      "The name of a counterparty that can be a company or a natural person (customer, supplier, invoice partner, bank counterparty).",
  },
  partyTaxNumber: {
    action: COMPANY_DATA_ACTION,
    naturalPersonRows: "pseudonymize",
    description:
      "The tax number or EU VAT number of a counterparty, or a key derived from it.",
  },
  personName: {
    action: "pseudonymize",
    description:
      "The name of a natural person: user, contact person, reporter, signer, issuer, recipient.",
  },
  email: {
    action: "pseudonymize",
    description:
      "An e-mail address; the fake one ends in an undeliverable domain (teszt.acropora.invalid).",
  },
  phone: {
    action: "pseudonymize",
    description: "A phone number, format-valid.",
  },
  streetAddress: {
    action: "pseudonymize",
    description:
      "Street and house number. Postal code, city and country stay (see location).",
  },
  bankAccount: {
    action: "pseudonymize",
    description:
      "A counterparty's IBAN or bank account number, with a valid checksum.",
  },
  parcelNumber: {
    action: "pseudonymize",
    description:
      "A carrier parcel number: with a real one the recipient can be looked up at the carrier.",
  },
  freeText: {
    action: "pseudonymize",
    description:
      "Human-written text: e-mail, phone, IBAN and tax number patterns are replaced, and so are the known real person names, with the same pseudonyms as in the fields.",
  },
  json: {
    action: "pseudonymize",
    description:
      "JSON that can carry personal data: walked recursively, values replaced by key name (name, e-mail, phone, address, tax number) and by the same dictionary as free text.",
  },
  passwordHash: {
    action: "replace",
    description:
      "A password or signature-code hash: replaced by the hash of the stage-only password.",
  },
  rawMessage: {
    action: "replace",
    description:
      "An incoming message body (customer mail, Számlázz feed): fully replaced, the structured data parsed from it stays in its own columns.",
  },
  fileContent: {
    action: "replace",
    description:
      "A stored file (attachment, scan, report, thumbnail): replaced by a neutral placeholder of the same type.",
  },
  opaqueToken: {
    action: "replace",
    description:
      "A random token on a row that must stay, kept from other parties on purpose (an asset's QR label token): replaced by a fresh random value of the same shape. On stage the physical label no longer matches, which does not matter there.",
  },
  secret: {
    action: "delete",
    description:
      "A credential, token, session, share link or encryption material: removed, the stage gets its own.",
  },
  ipAddress: {
    action: "delete",
    description: "An IP address in a log.",
  },
} as const satisfies Record<string, AnonymizationKind>;

export type AnonymizationKindName = keyof typeof ANONYMIZATION_KINDS;

/** Kinds that only a structural rule may assign, never a register row. */
type StructuralKindName = "generatedIdentifier";

export type RegisterKindName = Exclude<
  AnonymizationKindName,
  StructuralKindName
>;

/**
 * One row per field that no structural rule decides, in schema order.
 */
export const ANONYMIZATION_REGISTER: Readonly<
  Record<string, Readonly<Record<string, RegisterKindName>>>
> = {
  SlugHistory: {
    entityId: "identifier",
    slug: "business",
  },
  UrlRedirect: {
    sourcePath: "business",
    sourcePathLower: "business",
    destinationPath: "business",
    destinationPathLower: "business",
    entityId: "identifier",
  },
  User: {
    email: "email",
    displayName: "personName",
    nickname: "personName",
    firstName: "personName",
    lastName: "personName",
    passwordHash: "passwordHash",
    signatureCodeHash: "passwordHash",
    avatarUrl: "storageReference",
  },
  DeviceToken: {
    token: "secret",
    bundleId: "business",
  },
  Session: {
    tokenHash: "secret",
  },
  ReefClubAccount: {
    email: "email",
    passwordHash: "passwordHash",
    consentVersion: "business",
  },
  ReefClubSession: {
    tokenHash: "secret",
  },
  ReefClubAccountToken: {
    tokenHash: "secret",
  },
  // The Google or Apple account id of a person: replaced, so an anonymized
  // copy cannot be entered with the real external account.
  ReefClubIdentity: {
    subject: "opaqueToken",
  },
  // The deletion log of a ReefClub account (slice 6): the account's id with no
  // foreign key, since the account row is gone after the deletion.
  ReefClubAccountDeletion: {
    accountId: "identifier",
  },
  // The SHA-256 of a single-use shop-link code (slice 5); the raw code exists
  // only in the colleague's answer and the customer's e-mail.
  ReefClubLinkCode: {
    codeHash: "secret",
  },
  Product: {
    name: "business",
    description: "business",
    descriptionLong: "business",
    rawSourceHash: "business",
    medusaImageBlockDetails: "business",
  },
  ProductDescriptionImageReference: {
    descriptionPart: "business",
    url: "business",
    host: "business",
  },
  ProductVariant: {
    sku: "business",
    name: "business",
    unit: "business",
    sellingPriceCurrency: "business",
    manufacturerPartNumber: "business",
    secondaryUnit: "business",
    unasBaseSku: "business",
    unasVariantKey: "business",
    unasVariantValues: "business",
  },
  Brand: {
    name: "business",
    normalizedName: "business",
    slug: "business",
    description: "business",
    websiteUrl: "business",
    logoUrl: "business",
    metadata: "business",
    seoTitle: "business",
    metaDescription: "business",
    intro: "business",
    merchantBrandName: "business",
    // the brand page template (card 15b5ad54): colours, picture addresses, texts and numbers of a brand's own page, no personal data
    accentColor: "business",
    heroImageUrl: "business",
    heroImageMobileUrl: "business",
    tagline: "business",
    facts: "business",
    gallery: "business",
    categoryImages: "business",
  },
  BrandSourceDomain: {
    domain: "business",
  },
  BrandAlias: {
    alias: "business",
    normalizedAlias: "business",
    source: "business",
    sourceExternalId: "business",
  },
  Category: {
    name: "business",
    slug: "business",
  },
  StoreCategory: {
    name: "business",
    slug: "business",
    seoTitle: "business",
    metaDescription: "business",
    intro: "business",
    imageUrl: "business",
    // a lista alatti szoveg (kategoria-kezelo, kartya adf9ee85): ugyanaz a fajta, mint az intro
    descriptionBottom: "business",
  },
  SeoLandingPage: {
    slug: "business",
    title: "business",
    seoTitle: "business",
    metaDescription: "business",
    intro: "business",
    filterDefinition: "business",
  },
  HomepageContent: {
    key: "business",
    texts: "business",
    slides: "business",
    blocks: "business",
    footer: "business",
    featuredBrandIds: "business",
    newsletter: "business",
    updatedById: "identifier",
  },
  HomepageFeaturedProduct: {
    updatedById: "identifier",
  },
  UnasCategoryMapping: {
    note: "freeText",
  },
  ProductCategory: {
    source: "business",
  },
  ChannelListing: {
    externalStatus: "business",
    slug: "business",
    productUrl: "business",
    seoTitle: "business",
    seoDescription: "business",
    seoKeywords: "business",
    seoRobots: "business",
    metadata: "business",
  },
  ProductImage: {
    url: "business",
    storageKey: "storageReference",
    altText: "business",
    title: "business",
    fileName: "business",
    source: "business",
  },
  ProductRelation: {
    source: "business",
  },
  ProductBarcode: {
    code: "business",
  },
  CatalogImportBatch: {
    sourceFileName: "freeText",
    fileSha256: "identifier",
    analysisVersion: "business",
    report: "business",
    applyReport: "business",
    approvedBy: "identifier",
    appliedBy: "identifier",
  },
  CatalogImportRow: {
    externalId: "business",
    sku: "business",
    rawPayload: "business",
    parsedPayload: "business",
    issues: "business",
  },
  BrandResolutionReview: {
    sku: "business",
    productName: "business",
    proposedBrandKey: "business",
    resolvedBrandKey: "business",
    reviewedBy: "identifier",
    reviewReasons: "business",
    resolution: "business",
    resolverVersion: "business",
    configVersion: "business",
    schemaVersion: "business",
  },
  Supplier: {
    code: "identifier",
    name: "partyName",
    taxNumber: "partyTaxNumber",
    country: "location",
    email: "email",
    websiteUrl: "business",
    phone: "phone",
    worksheetPartnerCode: "identifier",
    iban: "bankAccount",
    swiftCode: "business",
    bankAccountNumber: "bankAccount",
    contactPersonName: "personName",
    contactPersonPhone: "phone",
    contactPersonEmail: "email",
    postalCode: "location",
    city: "location",
    addressLine1: "streetAddress",
    addressLine2: "streetAddress",
  },
  SupplierProduct: {
    supplierSku: "business",
    supplierName: "business",
    currency: "business",
  },
  SupplierPriceList: {
    currency: "business",
    sourceFileName: "business",
    sourceSha256: "identifier",
  },
  SupplierPriceListEntry: {
    supplierSku: "business",
    supplierName: "business",
    brand: "business",
    gtin: "identifier",
  },
  SupplierPriceMatch: {
    supplierSku: "business",
  },
  SupplierPriceSuggestion: {
    supplierSku: "business",
    // the common words of two product names, nothing personal
    basis: "business",
  },
  Warehouse: {
    code: "ownCompany",
    name: "ownCompany",
  },
  WarehouseLocation: {
    code: "ownCompany",
    name: "ownCompany",
  },
  AiProductSearchDocument: {
    title: "business",
    skus: "business",
    facets: "business",
    descriptionShort: "business",
    descriptionLong: "business",
    parameters: "business",
    searchVector: "derived",
  },
  ProductPriceHistory: {
    currency: "business",
  },
  UnasProductSnapshot: {
    currency: "business",
    priceDisplay: "business",
    descriptionShort: "business",
    descriptionLong: "business",
    productUrl: "business",
    sefUrl: "business",
    manufacturerUrl: "business",
    packageComponents: "business",
    primaryCategoryExternalId: "business",
    alternativeCategoryExternalIds: "business",
    images: "business",
    parameters: "business",
    seo: "business",
    rawPayload: "business",
  },
  ProductExtension: {
    defaultPurchaseCurrency: "business",
    internalNote: "freeText",
  },
  StockItem: {
    lotId: "identifier",
  },
  StockReconciliationRepair: {
    reason: "freeText",
    idempotencyKey: "identifier",
    movementId: "identifier",
    outboxId: "identifier",
    requestDetail: "business",
    resultDetail: "business",
  },
  ReleaseEvidence: {
    commitSha: "business",
    workflowRunId: "business",
    repository: "business",
    workflowName: "business",
    jobName: "business",
    triggerEvent: "business",
    environment: "business",
    databaseEngine: "business",
    databaseEngineVersion: "business",
    testSuite: "business",
    resultDetail: "business",
  },
  StockMovement: {
    movementNumber: "identifier",
    referenceType: "business",
    referenceId: "identifier",
    idempotencyKey: "identifier",
    note: "freeText",
  },
  StockMovementLine: {
    unit: "business",
    lotId: "identifier",
    serialNumberId: "identifier",
  },
  UnasStockSyncOutbox: {
    sku: "business",
    idempotencyKey: "identifier",
    sourceRecordId: "identifier",
    lastError: "freeText",
    resolutionNote: "freeText",
    claimedBy: "business",
  },
  InventoryCount: {
    countNumber: "identifier",
  },
  InventoryCountLine: {
    syncError: "freeText",
  },
  Customer: {
    customerNumber: "identifier",
    displayName: "partyName",
    companyName: "partyName",
    worksheetPartnerCode: "identifier",
    taxNumber: "partyTaxNumber",
    euTaxNumber: "partyTaxNumber",
    email: "email",
    billingEmail: "email",
    phone: "phone",
    // generated from the two tax number columns above (partner register, step 2): recomputed by the database
    huTaxBase: "derived",
    euTaxKey: "derived",
  },
  CustomerAlias: {
    // an old customer number or row id: an identifier, kept so references keep matching
    value: "identifier",
  },
  CustomerExternalAccount: {
    // a further UNAS account of the same company: an identifier, like `ExternalReference.externalId`
    externalId: "identifier",
  },
  // the loyalty card request (card e295215d): the address the card went to, and the webshop customer it was linked to
  LoyaltyCardRequest: {
    email: "email",
    medusaCustomerId: "identifier",
    kind: "business",
  },
  CustomerMergeLog: {
    actorUserId: "identifier",
    reason: "freeText",
    // table, row id and field names only, never values
    movedRefs: "json",
    fieldChanges: "json",
  },
  CustomerAddress: {
    name: "partyName",
    country: "location",
    postalCode: "location",
    city: "location",
    line1: "streetAddress",
    line2: "streetAddress",
  },
  SalesOrder: {
    orderNumber: "identifier",
    posRequestKey: "identifier",
    currency: "business",
    unasExistenceCheckClaimedBy: "business",
    buyerName: "partyName",
    buyerEmail: "email",
    buyerTaxNumber: "partyTaxNumber",
    buyerEuTaxNumber: "partyTaxNumber",
    buyerCustomerType: "business",
    buyerCountryCode: "location",
    buyerZip: "location",
    buyerCity: "location",
    buyerAddress: "streetAddress",
  },
  CarrierShipment: {
    carrier: "business",
    orderReference: "identifier",
    parcelNumber: "parcelNumber",
    status: "business",
  },
  OrderBusinessStatusEvent: {
    note: "freeText",
  },
  SalesOrderLine: {
    sku: "business",
    description: "freeText",
    unit: "business",
    syncError: "freeText",
  },
  PurchaseOrder: {
    orderNumber: "identifier",
    currency: "business",
  },
  PurchaseOrderLine: {
    supplierSku: "business",
    description: "freeText",
    unit: "business",
  },
  GoodsReceipt: {
    receiptNumber: "identifier",
  },
  PurchaseInvoice: {
    documentNumber: "identifier",
    supplierInvoiceNumber: "identifier",
    currency: "business",
    note: "freeText",
    cancelledById: "identifier",
    cancelReason: "freeText",
  },
  PurchaseInvoiceLine: {
    sourceDescription: "freeText",
    navLineDescription: "freeText",
    unit: "business",
    syncStatus: "business",
    syncError: "freeText",
  },
  Project: {
    projectNumber: "identifier",
    name: "freeText",
  },
  NavIncomingInvoice: {
    navInvoiceNumber: "identifier",
    supplierTaxNumber: "partyTaxNumber",
    supplierName: "partyName",
    currency: "business",
    originalInvoiceNumber: "identifier",
    parsedData: "json",
    errorCode: "business",
  },
  NavInvoiceSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  Invoice: {
    szamlazzInvoiceId: "identifier",
    invoiceNumber: "identifier",
    // the quote version a final invoice draft's lines came from (2026-12-15): a trace that must keep matching the kept ids
    linesFromQuoteVersionId: "identifier",
    partnerName: "partyName",
    partnerTaxNumber: "partyTaxNumber",
    currency: "business",
    syncError: "freeText",
    rawPayloadStorageKey: "storageReference",
    pdfStorageKey: "storageReference",
    externalUrl: "secret",
    bookkeepingStatus: "business",
    tags: "business",
    note: "freeText",
    sourceId: "identifier",
    paymentMethod: "business",
    language: "business",
    reference: "identifier",
    buyerSnapshot: "json",
  },
  InvoiceLine: {
    description: "freeText",
    unit: "business",
    comment: "freeText",
    stockOutcome: "business",
  },
  BillingDocumentMailDelivery: {
    recipients: "json",
    subject: "freeText",
    templateId: "identifier",
    outcome: "business",
    error: "freeText",
    requestId: "identifier",
  },
  ServiceJob: {
    previousNumber: "identifier",
    jobNumber: "identifier",
    clientOperationId: "identifier",
    title: "freeText",
    description: "freeText",
    reporterPersonName: "personName",
    assignedUserId: "identifier",
    openedById: "identifier",
    hiddenById: "identifier",
  },
  Contract: {
    number: "identifier",
    title: "freeText",
    notes: "freeText",
    organizationalUnitName: "partyName",
    contactPersonName: "personName",
  },
  ContractItem: {
    description: "freeText",
  },
  ContractDocument: {
    fileName: "freeText",
    contentType: "business",
    content: "fileContent",
    storageKey: "storageReference",
  },
  MaintenanceOrder: {
    number: "identifier",
    issuedByName: "personName",
    revokedByName: "personName",
    revokeReason: "freeText",
  },
  MaintenanceOrderItem: {
    description: "freeText",
  },
  ServiceJobContractItem: {
    description: "freeText",
  },
  MaintenanceOrderDocument: {
    fileName: "freeText",
    contentType: "business",
    content: "fileContent",
    storageKey: "storageReference",
  },
  CompletionCertificate: {
    number: "identifier",
    issuedByName: "personName",
  },
  CompletionCertificateLineItem: {
    description: "freeText",
    quantityUnit: "business",
  },
  CompletionCertificateDocument: {
    fileName: "freeText",
    contentType: "business",
    content: "fileContent",
    storageKey: "storageReference",
  },
  MaintenanceMailDelivery: {
    serviceJobId: "identifier",
    jobNumber: "identifier",
    initiatedByUserId: "identifier",
    subject: "freeText",
    recipients: "json",
    outcome: "business",
    error: "freeText",
  },
  Aquarium: {
    aquariumNumber: "identifier",
    clientOperationId: "identifier",
    name: "freeText",
    notes: "freeText",
    responsibleUserId: "identifier",
    shareConsentVersion: "business",
  },
  AquariumMeasurementTarget: {
    parameterCode: "business",
  },
  // ReefClub slice 7: the product dose list. Product data, not personal:
  // the source is a manufacturer page or a label.
  ProductDoseEffect: {
    parameterCode: "business",
    source: "business",
  },
  ProductDoseEffectVersion: {
    source: "business",
    verifiedById: "identifier",
    recordedByName: "personName",
  },
  // T5.3: the manufacturer's claim about a product and where it stands. The claim and its source
  // are the manufacturer's words and address; the note is a colleague's free text.
  ProductManufacturerClaim: {
    claimText: "business",
    sourceRef: "business",
    valueUnit: "business",
    note: "freeText",
  },
  // The claim log: the snapshot is the claim's fields after the step (the note included), walked as JSON.
  ProductManufacturerClaimEvent: {
    actorName: "personName",
    snapshot: "json",
  },
  // ReefClub 8: the log of the automatic recommendation. The snapshot of the input holds
  // numbers, ids and fixed words (no free text from the customer), and is walked as JSON
  // anyway; the sentence is built from fixed templates and the product's own name.
  ReefClubRecommendation: {
    parameterCode: "business",
    frameVersion: "business",
    input: "json",
    productName: "business",
    source: "business",
    text: "business",
    templateId: "business",
    reservedChanges: "business",
  },
  ReefClubAdministeredDose: {
    parameterCode: "business",
    clientOperationId: "identifier",
  },
  // ReefClub V3.2: the per-product consent of the run-out reminder. A version label, and nothing else: the unsubscribe link's key is
  // computed from the row id and a secret, and stored nowhere.
  ReefClubRunOutReminder: {
    consentVersion: "business",
    // the sender's start-day source: ORDER or CONSENT, a fixed word
    remindStartSource: "business",
  },
  // ReefClub 8: the projection of the product dose list. Numbers, names and fixed refusal codes
  // of products; the run's error text is free text (a database or network error message).
  ReefClubDoseProjectionRun: {
    trigger: "business",
    errorMessage: "freeText",
  },
  ReefClubDoseRow: {
    sourceId: "identifier",
    productId: "identifier",
    productName: "business",
    parameterCode: "business",
    source: "business",
    refusals: "business",
  },
  // ReefClub V3.4 S2b: the products a customer may be offered for a deviation (the projection of the customer candidates): names, categories and
  // addresses of product pages, the maker's reference, the effects as KOD:IRANY entries.
  ReefClubCustomerCandidate: {
    parameterCode: "business",
    productId: "identifier",
    productName: "business",
    category: "business",
    shopUrl: "business",
    evidenceRef: "business",
    effects: "business",
    sideEffects: "business",
  },
  // ReefClub V3.2: the run-out reminder's product list. The manufacturer's dose and pack size, words of a product page.
  ReefClubRunOutProduct: {
    productId: "identifier",
    productName: "business",
    dose: "business",
    packageText: "business",
  },
  // ReefClub 5a: the share log. The consent version and the read's purpose
  // are fixed words, not free text.
  AquariumShareEvent: {
    consentVersion: "business",
    purpose: "business",
  },
  AquariumEquipment: {
    manufacturer: "business",
    model: "business",
    notes: "freeText",
  },
  Asset: {
    assetNumber: "identifier",
    clientOperationId: "identifier",
    qrToken: "opaqueToken",
    name: "business",
    category: "business",
    manufacturer: "business",
    model: "business",
    serialNumber: "business",
    partnerInternalCode: "identifier",
    inventoryNumber: "identifier",
    powerConsumptionRaw: "business",
    currentDraw: "business",
    electricalCode: "business",
    description: "freeText",
    notes: "freeText",
  },
  AssetCategory: {
    name: "business",
    code: "business",
  },
  AssetFunction: {
    name: "business",
  },
  RentalEquipment: {
    name: "business",
    serialNumber: "identifier",
    accessories: "business",
    note: "freeText",
  },
  RentalSetting: {
    id: "identifier",
    contractTemplate: "business",
    updatedById: "identifier",
  },
  Rental: {
    rentalNumber: "identifier",
    contractTemplate: "business",
    accessories: "business",
    note: "freeText",
    depositKeptReason: "freeText",
    returnedById: "identifier",
    createdById: "identifier",
  },
  // The attendance sheet (os-jelenleti-iv): the admin who last changed the row.
  AttendanceSchedule: {
    updatedById: "identifier",
  },
  AttendanceDay: {
    updatedById: "identifier",
  },
  // The employee's own words on a day ("Biodom ügyelet"): free text, it may name a person or a place.
  AttendanceDayNote: {
    note: "freeText",
    updatedById: "identifier",
  },
  // The sheet printed for signature (S2d): the PDF carries the employee's name and days, like any stored document.
  AttendanceSignedSheet: {
    month: "business",
    contentHash: "identifier",
    pdf: "fileContent",
    printedById: "identifier",
  },
  UnitOfMeasure: {
    code: "business",
    name: "business",
  },
  AssetLabel: {
    code: "business",
  },
  AssetDocument: {
    fileName: "freeText",
    contentType: "business",
    sha256: "identifier",
    content: "fileContent",
    storageKey: "storageReference",
    thumbnail: "fileContent",
    caption: "freeText",
    clientOperationId: "identifier",
  },
  WorksheetDocument: {
    fileName: "freeText",
    contentType: "business",
    sha256: "identifier",
    content: "fileContent",
    storageKey: "storageReference",
    thumbnail: "fileContent",
    caption: "freeText",
    clientOperationId: "identifier",
  },
  ServiceJobDocument: {
    fileName: "freeText",
    contentType: "business",
    sha256: "identifier",
    content: "fileContent",
    storageKey: "storageReference",
    thumbnail: "fileContent",
    caption: "freeText",
  },
  /** The shared store's copy of the three tables above: the same decisions, minus the bytes it does not hold. */
  Document: {
    fileName: "freeText",
    contentType: "business",
    sha256: "identifier",
    storageKey: "storageReference",
    caption: "freeText",
    retentionClass: "business",
    retentionHoldReason: "freeText",
    // the store's own documents (step 2): real files, a partner's PDF among them, never kept as they are
    content: "fileContent",
    thumbnail: "fileContent",
  },
  DocumentLink: {
    ownerId: "identifier",
    role: "business",
  },
  AssetEvent: {
    payload: "json",
  },
  ServiceJobEvent: {
    note: "freeText",
  },
  ServiceJobAsset: {
    notes: "freeText",
  },
  ServiceJobLinkedWorksheet: {
    linkedById: "identifier",
  },
  WorksheetDepartment: {
    code: "business",
    name: "business",
  },
  UserPermissionOverride: {
    permission: "business",
  },
  WorksheetNumberSequence: {
    partnerCode: "business",
    departmentCode: "business",
  },
  Worksheet: {
    clientOperationId: "identifier",
    number: "identifier",
  },
  WorksheetVersion: {
    subject: "freeText",
    unitName: "business",
    description: "freeText",
    currency: "business",
    changeReason: "freeText",
    createdByNameAtClose: "personName",
    assigneeNamesAtClose: "personName",
  },
  WorksheetLine: {
    description: "freeText",
    detail: "freeText",
    unit: "business",
  },
  WorksheetEntry: {
    body: "freeText",
    authorName: "personName",
  },
  MaterialRequest: {
    note: "freeText",
  },
  MaterialRequestItem: {
    name: "business",
    quantity: "business",
    unit: "business",
  },
  MaterialRequestEvent: {
    payload: "json",
  },
  MaterialRequestComment: {
    body: "freeText",
  },
  // Beszerzéstámogatás (beszerzes-s1): the written-in customer and every human-written text; species, size and the
  // supplier's name are trade data
  SourcingRequest: {
    contactName: "personName",
    contactPhone: "phone",
    contactEmail: "email",
    note: "freeText",
  },
  SourcingRequestItem: {
    description: "business",
    species: "business",
    size: "business",
    supplierName: "business",
    lostNote: "freeText",
  },
  SourcingRequestLog: {
    text: "freeText",
    payload: "json",
  },
  WorksheetVersionSignature: {
    signerName: "personName",
    note: "freeText",
  },
  AquariumMeasurement: {
    parameterCode: "business",
    unit: "business",
    measuredById: "identifier",
    source: "business",
    notes: "freeText",
    clientOperationId: "identifier",
  },
  AquariumMeasurementRecommendation: {
    input: "business",
    candidates: "business",
    examples: "business",
    aiDraft: "freeText",
    aiModel: "business",
    draftText: "freeText",
    approvedText: "freeText",
    productIds: "identifier",
  },
  IcpReport: {
    reportNumber: "identifier",
    sampleNumber: "identifier",
    aquariumId: "identifier",
    laboratoryCode: "identifier",
    sourceFileUrl: "storageReference",
    sourceFileHash: "identifier",
  },
  IcpResult: {
    elementCode: "business",
    unit: "business",
    trend: "business",
  },
  IcpOrganicResult: {
    groupCode: "business",
    name: "business",
    unit: "business",
  },
  IcpScreeningHit: {
    name: "business",
    category: "business",
  },
  IcpLabLetter: {
    text: "freeText",
    aiInput: "freeText",
    aiDraft: "freeText",
    aiModel: "business",
    draftText: "freeText",
    approvedText: "freeText",
  },
  IcpDocumentRead: {
    aquariumId: "identifier",
    reasonCode: "business",
  },
  ExternalReference: {
    entityType: "business",
    entityId: "identifier",
    externalId: "identifier",
    externalKey: "identifier",
    metadata: "json",
  },
  IntegrationSyncState: {
    provider: "business",
    operation: "business",
    aggregateType: "business",
    aggregateId: "identifier",
    idempotencyKey: "identifier",
    lastError: "freeText",
    payload: "json",
  },
  IntegrationCursor: {
    provider: "business",
    stream: "business",
  },
  UnasConnectionSetting: {
    id: "identifier",
    encryptedApiKey: "secret",
    encryptionIv: "secret",
    authenticationTag: "secret",
    keyVersion: "business",
    lastVerificationCode: "business",
  },
  NavConnectionSetting: {
    id: "identifier",
    encryptedCredentials: "secret",
    encryptionIv: "secret",
    authenticationTag: "secret",
    keyVersion: "business",
    lastVerificationCode: "business",
  },
  // The AquaWiz account (card af1c6852). The user name and the serial number identify the owner's manufacturer account and device, so
  // they go with the encrypted password: the stage gets its own account or none, and no sync can log in there with a copied one.
  AquaWizConnectionSetting: {
    id: "identifier",
    username: "secret",
    serialNumber: "secret",
    encryptedCredentials: "secret",
    encryptionIv: "secret",
    authenticationTag: "secret",
    keyVersion: "business",
  },
  SzamlazzConnectionSetting: {
    id: "identifier",
    encryptedAgentKey: "secret",
    agentKeyEncryptionIv: "secret",
    agentKeyAuthenticationTag: "secret",
    agentKeyVersion: "business",
    encryptedFinancialApiKey: "secret",
    financialApiKeyEncryptionIv: "secret",
    financialApiKeyAuthenticationTag: "secret",
    financialApiKeyVersion: "business",
    lastVerificationCode: "business",
  },
  MedusaConnectionSetting: {
    id: "identifier",
    encryptedApiKey: "secret",
    encryptionIv: "secret",
    authenticationTag: "secret",
    keyVersion: "business",
    lastVerificationCode: "business",
  },
  UnasProductSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  UnasRelationRebuildRun: {
    errorCode: "business",
  },
  UnasOrderSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  UnasCustomerSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  FoxpostSettlement: {
    gmailMessageId: "identifier",
    gmailThreadId: "identifier",
    gmailSubject: "freeText",
    gmailFrom: "email",
    xlsxAttachmentId: "identifier",
    xlsxFileName: "freeText",
    xlsxContent: "fileContent",
    xlsxSha256: "identifier",
    pdfAttachmentId: "identifier",
    pdfFileName: "freeText",
    pdfContent: "fileContent",
    pdfSha256: "identifier",
    partnerCode: "ownCompany",
    settlementCode: "identifier",
    invoiceNumber: "identifier",
    currency: "business",
    errorCode: "business",
  },
  FoxpostSettlementLine: {
    referenceCode: "identifier",
    recipientName: "personName",
    parcelBarcode: "parcelNumber",
    webshopOrderId: "identifier",
    invoiceNumber: "identifier",
    errorCode: "business",
  },
  FoxpostMonthlyReport: {
    filename: "freeText",
    content: "fileContent",
  },
  FoxpostSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  SimplePayReport: {
    fileName: "freeText",
    sha256: "identifier",
    content: "fileContent",
    contentKey: "identifier",
    currency: "business",
    warnings: "business",
    gmailMessageId: "identifier",
    uploadedByUserId: "identifier",
  },
  SimplePayTransactionLine: {
    transactionStatus: "business",
    simplePayTransactionId: "identifier",
    merchantTransactionId: "identifier",
    orderKeySuffix: "business",
    transactionAt: "business",
    currency: "business",
    orderNumber: "identifier",
    invoiceNumbers: "identifier",
    errorCode: "business",
  },
  SimplePayGmailMessage: {
    gmailMessageId: "identifier",
    subject: "freeText",
    errorCode: "business",
  },
  SimplePaySyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  StripePayout: {
    stripePayoutId: "identifier",
    currency: "business",
    errorCode: "business",
  },
  StripeTransactionLine: {
    stripeTransactionId: "identifier",
    type: "business",
    reportingCategory: "business",
    currency: "business",
    paymentIntentId: "identifier",
    chargeId: "identifier",
    refundId: "identifier",
    webshopOrderIds: "identifier",
    orderNumbers: "identifier",
    invoiceNumbers: "identifier",
    errorCode: "business",
  },
  StripeSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  GlsCodReport: {
    fileName: "freeText",
    sha256: "identifier",
    content: "fileContent",
    contentKey: "identifier",
    currency: "business",
    uploadedByUserId: "identifier",
  },
  GlsCodReportLine: {
    reportNumber: "identifier",
    parcelNumber: "parcelNumber",
    codReference: "identifier",
    invoiceNumbers: "identifier",
    errorCode: "business",
    suggestedInvoiceNumber: "identifier",
  },
  GlsInvoice: {
    invoiceNumber: "identifier",
    currency: "business",
    fileName: "freeText",
    sha256: "identifier",
    content: "fileContent",
    uploadedByUserId: "identifier",
  },
  GlsInvoiceParcel: {
    parcelNumber: "parcelNumber",
    clientReference: "identifier",
    codReference: "identifier",
  },
  PaidMarkRun: {
    summary: "json",
    attention: "json",
    errorCode: "business",
    mode: "business",
    trigger: "business",
    triggeredById: "identifier",
    planned: "json",
  },
  PaidMarkAttentionClosure: {
    key: "identifier",
    reason: "business",
    reference: "identifier",
    closedById: "identifier",
  },
  SzamlazzFeedBackfillNumber: {
    number: "identifier",
    series: "business",
    outcome: "business",
    detail: "business",
    checkedById: "identifier",
  },
  GameQuestion: {
    week: "business",
    type: "business",
    prompt: "business",
    options: "json",
    acceptedAnswers: "json",
    prizeName: "business",
    prizeDescription: "business",
  },
  GameEntry: {
    email: "email",
    name: "personName",
    rulesVersion: "business",
    privacyVersion: "business",
    answer: "freeText",
    manualById: "identifier",
    confirmTokenHash: "passwordHash",
    sentMailIds: "identifier",
  },
  GameMailDay: {
    day: "business",
  },
  GameDraw: {
    kind: "business",
    seed: "identifier",
    candidates: "json",
    winnerEmail: "email",
    createdById: "identifier",
  },
  GameStudioKey: {
    name: "business",
    tokenHash: "secret",
    createdById: "identifier",
  },
  LivestockArrival: {
    label: "business",
    note: "freeText",
    createdById: "identifier",
  },
  ContentTemplateRule: {
    label: "business",
  },
  ContentCalendarSetting: {
    id: "identifier",
    updatedById: "identifier",
  },
  CalendarEvent: {
    title: "freeText",
    location: "business",
    responsibleUserId: "identifier",
    createdById: "identifier",
  },
  WebshopInvoiceMailRequest: {
    orderId: "identifier",
    sentInvoiceIds: "identifier",
  },
  ProformaAutoAdvance: {
    advanceId: "identifier",
    // the system's own sentence (a refusal or an issue error); a Számlázz.hu error text may name the buyer
    error: "freeText",
  },
  OutgoingPaymentMark: {
    invoiceNumber: "identifier",
    sourceRef: "identifier",
    requestSha256: "identifier",
    responseCode: "business",
    responseMessage: "freeText",
  },
  GlsCompensationLetter: {
    clientNumber: "ownCompany",
    currency: "business",
    references: "identifier",
    fileName: "freeText",
    sha256: "identifier",
    content: "fileContent",
    uploadedByUserId: "identifier",
  },
  GlsGmailMessage: {
    gmailMessageId: "identifier",
    subject: "freeText",
    errorCode: "business",
  },
  GlsSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  AuditLog: {
    action: "business",
    entityType: "business",
    entityId: "identifier",
    metadata: "json",
    ipAddress: "ipAddress",
  },
  DomainEvent: {
    id: "identifier",
    eventType: "business",
    aggregateType: "business",
    aggregateId: "identifier",
    correlationId: "identifier",
    payload: "json",
  },
  Task: {
    title: "freeText",
    description: "freeText",
    linkUrl: "business",
    sourceRef: "identifier",
  },
  ServiceToken: {
    name: "business",
    slug: "business",
    tokenHash: "secret",
  },
  ProductDatasheet: {
    magyarNev: "business",
    angolNev: "business",
    nemetNev: "business",
    csaladTaxon: "business",
    elohelySzoveg: "business",
    akvariumMeretSzoveg: "business",
    maxMeretSzoveg: "business",
    kulleme: "business",
    tartasa: "business",
    viselkedese: "business",
    ajanlottEleseg: "business",
    erzekenyseg: "business",
    tarsithatosag: "business",
    erdekesseg: "business",
    genus: "business",
    species: "business",
    kereskedelmiNev: "business",
    origin: "business",
    amitOVeszelyeztet: "business",
    amiOtVeszelyezteti: "business",
    reefSafeIndok: "business",
    etetesGyakorisag: "business",
    kinekNem: "business",
    forrasTipus: "business",
    forrasHivatkozas: "business",
    ellenorizteUserId: "identifier",
    handlingWarning: "business",
    acclimatization: "business",
  },
  ProductDatasheetFieldRefusal: {
    indok: "freeText",
  },
  ContentItem: {
    title: "freeText",
    body: "freeText",
    authorId: "identifier",
    reviewerId: "identifier",
    externalPostId: "identifier",
    externalUrl: "business",
    discardReason: "freeText",
    calendarEventKey: "identifier",
    // a tükrözött poszt képe az OS tárában, és a külső kép host+útvonala (os-friss-a-boltbol)
    mirrorImageId: "identifier",
    mirrorImageSource: "business",
  },
  // A tükör által visszatartott Facebook-poszt javaslata (S2b): a poszt azonosítója és linkje, szövegének első sora, és aki döntött.
  ContentPairingSuggestion: {
    externalPostId: "identifier",
    externalUrl: "business",
    postTitle: "freeText",
    decidedById: "identifier",
  },
  // A media library picture attached to an OS record (Mediatar S3): the library's asset id, the record's id, and the linker's note (the linker is a relation).
  MediaLink: {
    assetId: "identifier",
    subjectId: "identifier",
    note: "freeText",
  },
  // What the OS knows of a library picture (5fe0bd74): the file name can be anything a phone or a person called it.
  MediaAssetFact: {
    assetId: "identifier",
    fileName: "freeText",
    fileNameKey: "freeText",
  },
  // A library picture the library answered not_found for (os-mediatar-eltunt-kepek): its id, dates and a count, nothing of the picture.
  MediaAssetMissing: {
    assetId: "identifier",
  },
  // An erasure request (os-mediatar-eltunt-kepek PR 3b): its short reference (closed pattern), the pictures, the links, the people.
  MediaErasureRequest: {
    reference: "identifier",
    assetIds: "identifier",
    requestedById: "identifier",
    linksPending: "identifier",
    linksRevoked: "identifier",
    linksFailed: "identifier",
    immichDoneById: "identifier",
  },
  // A picture erased on a person's request (os-mediatar-eltunt-kepek PR 3): its id and the request's short reference (closed pattern).
  MediaAssetErased: {
    assetId: "identifier",
    reference: "identifier",
  },
  // Where a library picture was last seen (os-mediatar-eltunt-kepek PR 2): two library ids and a moment, no album name.
  MediaAssetAlbumSeen: {
    assetId: "identifier",
    albumId: "identifier",
  },
  // A library picture's tag (mediatar-ai-cimkezes): keys of the closed lists and the model's name, never free text.
  MediaAssetTag: {
    assetId: "identifier",
    key: "business",
    model: "business",
    promptVersion: "business",
    createdById: "identifier",
    rejectedById: "identifier",
  },
  // One scheduled tagging round: its day and why it ended; counts only.
  MediaTaggingBatch: {
    day: "business",
    stopReason: "business",
  },
  // Which albums the tagging may take pictures from (os-mediatar-cimkezes-albumok): the album's id and its name, who switched it and why.
  MediaTaggingAlbum: {
    albumId: "identifier",
    albumName: "freeText",
    changedById: "identifier",
    reason: "freeText",
  },
  // The paid tagging calls of one day: the day is the row's key.
  MediaTaggingDailyUsage: {
    day: "business",
  },
  // One tagging call: its cost and time, measured, and the keys the answer held.
  MediaTaggingRun: {
    assetId: "identifier",
    model: "business",
    promptVersion: "business",
    imageSize: "business",
    detail: "business",
    errorCode: "business",
    answerKeys: "business",
    droppedKeys: "business",
    createdById: "identifier",
  },
  // A share link the OS made for library pictures (os-mediatar-menu): the library's link id and the pictures' ids are identifiers; the secret
  // part of the address gives whoever holds it the pictures, so it is a secret; the description is the maker's own words.
  MediaShareLink: {
    immichLinkId: "identifier",
    immichKey: "secret",
    assetIds: "identifier",
    albumId: "identifier",
    albumName: "freeText",
    collectionName: "freeText",
    description: "freeText",
  },
  // The log of the downloads (os-mediatar-letoltes): the picture's id and the size label (the copy, the byte count and the actor are an enum, a number and a key).
  MediaDownloadEvent: {
    assetId: "identifier",
    size: "business",
  },
  // The Mediatár collections (os-mediatar-gyujtemenyek): a person's name and words for a folder, the saved tag expression (closed lists only), the picture ids of the hand lists.
  MediaCollection: {
    name: "freeText",
    nameKey: "freeText",
    description: "freeText",
    expression: "business",
  },
  MediaCollectionMember: {
    assetId: "identifier",
  },
  // A video project: its code is made from the title, so both are the title's class.
  MediaProject: {
    code: "freeText",
    title: "freeText",
    youtubeVideoId: "identifier",
    publishedRenderAssetId: "identifier",
  },
  // A chunked video upload (os-mediatar-video-feltoltes): the person is an id, the library's id of the video an identifier; the person's file name is never stored.
  MediaVideoUpload: {
    userId: "identifier",
    assetId: "identifier",
    extension: "business",
    reservedOn: "business",
    failureCode: "business",
  },
  // The log of the share links: the pictures it names.
  MediaShareEvent: {
    assetIds: "identifier",
    albumId: "identifier",
    albumName: "freeText",
    collectionId: "identifier",
    collectionName: "freeText",
  },
  ContentResultWeek: {
    enteredById: "identifier",
  },
  ContentComment: {
    authorId: "identifier",
    body: "freeText",
  },
  ContentStateEvent: {
    actorUserId: "identifier",
    note: "freeText",
  },
  ArticleBody: {
    slug: "business",
    excerpt: "freeText",
    bodyHtml: "freeText",
    coverImageUrl: "business",
    coverImageAlt: "freeText",
    byline: "freeText",
    seoTitle: "freeText",
    metaDescription: "freeText",
    ogImageUrl: "business",
    updatedById: "identifier",
  },
  // An article sentence and what it stands on (research S5): the sentence is the
  // article's own text, the reasons are the editor's.
  ArticleCitation: {
    sentence: "freeText",
    sentenceHash: "business",
    targetKey: "identifier",
    reason: "freeText",
    answeredWarnings: "business",
    answerReason: "freeText",
  },
  ArticleRevision: {
    title: "freeText",
    excerpt: "freeText",
    bodyHtml: "freeText",
    coverImageUrl: "business",
    coverImageAlt: "freeText",
    byline: "freeText",
    seoTitle: "freeText",
    metaDescription: "freeText",
    ogImageUrl: "business",
    contentHash: "business",
    approvedById: "identifier",
  },
  ArticleTaxon: {
    taxonKey: "business",
  },
  ArticleImage: {
    contentId: "identifier",
    contentType: "business",
    sha256: "identifier",
    content: "ownCompany",
    uploadedById: "identifier",
  },
  // A teaching material's source (T5.2): the text is the author's and the
  // editor's; the document holds the parts and the number table as JSON.
  TeachingSource: {
    subtitle: "freeText",
    author: "freeText",
    editor: "freeText",
    publicBasis: "freeText",
    disclaimer: "freeText",
    document: "json",
    contentHash: "business",
    updatedById: "identifier",
  },
  TeachingSourceVersion: {
    title: "freeText",
    subtitle: "freeText",
    author: "freeText",
    editor: "freeText",
    publicBasis: "freeText",
    disclaimer: "freeText",
    document: "json",
    contentHash: "business",
    createdById: "identifier",
  },
  // A generated output (T5.2): the source's text in another shape, and where it went.
  TeachingOutput: {
    body: "json",
    generatedById: "identifier",
    sentTo: "freeText",
    sentById: "identifier",
  },
  // An edited output file (T5.2): the editor's copy of a generated deck.
  TeachingOutputEdit: {
    fileName: "freeText",
    contentType: "business",
    sha256: "identifier",
    content: "fileContent",
    slides: "json",
    text: "freeText",
    uploadedById: "identifier",
    decisionNote: "freeText",
    decidedById: "identifier",
  },
  ServiceJobDeletion: {
    jobNumber: "identifier",
    deletedById: "identifier",
  },
  TicketMailDelivery: {
    serviceJobId: "identifier",
    jobNumber: "identifier",
    initiatedByUserId: "identifier",
    subject: "freeText",
    recipients: "json",
    outcome: "business",
    error: "freeText",
  },
  TicketMailTemplate: {
    id: "identifier",
    subject: "freeText",
    body: "freeText",
    bodyHtml: "freeText",
  },
  // the order confirmation's legal texts (the company's own documents, no customer data): a version, a block and a text
  WebshopLegalText: {
    version: "identifier",
    blockId: "identifier",
    text: "ownCompany",
  },
  // the legal versions the checkout can record (the company's own, no customer data)
  WebshopLegalVersion: {
    id: "identifier",
    label: "ownCompany",
  },
  // a test mail kept instead of sent (task teszt-levelgyujto-os): the addresses, the subject and the bodies may carry customer data
  TestMailCapture: {
    fromAddress: "email",
    to: "email",
    cc: "email",
    bcc: "email",
    subject: "freeText",
    text: "freeText",
    html: "freeText",
    attachments: "freeText",
  },
  MailImage: {
    fileName: "business",
    contentType: "business",
    sha256: "identifier",
    content: "ownCompany",
  },
  DecisionRun: {
    policyKey: "identifier",
    projectionHash: "identifier",
    projectionPayload: "json",
    optionsHash: "identifier",
    requestedModel: "business",
    respondedModel: "business",
    selectedValue: "business",
    probabilities: "business",
    resolvedValue: "business",
    errorCode: "business",
    errorMessage: "freeText",
    entityType: "business",
    entityId: "identifier",
    clientOperationId: "identifier",
  },
  ExpectedArrival: {
    supplierKey: "partyTaxNumber",
    arrivalKey: "identifier",
    supplierName: "partyName",
    orderReference: "identifier",
    invoiceNumber: "identifier",
  },
  InvoiceCollectionItem: {
    source: "business",
    externalId: "identifier",
    fileName: "freeText",
    sha256: "identifier",
    verdict: "business",
    // a rögzített kódkészlet egy eleme (INVOICE_COLLECTION_REASONS), nem tartalom: ugyanúgy, mint a verdict
    reason: "business",
    documentId: "identifier",
  },
  InvoiceCollectionRun: {
    activeKey: "business",
    errorCode: "business",
    rulesVersion: "business",
  },
  IncomingSupplierDocument: {
    gmailMessageId: "identifier",
    fileName: "freeText",
    sender: "email",
    subject: "freeText",
    sha256: "identifier",
    content: "fileContent",
    errorCode: "business",
    senderCheck: "business",
    importResult: "json",
    textReading: "json",
    lineSuggestions: "json",
    payeeCheck: "business",
    payeeMarkedByUserId: "identifier",
    origin: "business",
    uploadKind: "business",
    uploadedByUserId: "identifier",
    reviewState: "business",
    suggestionDecisionRunId: "identifier",
    reviewedByUserId: "identifier",
    acceptedByRuleId: "identifier",
    ruleRefusal: "business",
    ruleRefusalRuleId: "identifier",
    reviewReason: "business",
    mainDocumentId: "identifier",
  },
  // a bolti eladás hűségpont-jóváírása: azonosítók és a webshop főkönyvi sorának azonosítója, egy ok-kód, egy rövid hibaszöveg (személyes adat nélkül)
  PosLoyaltyAccrual: {
    customerId: "identifier",
    reason: "business",
    medusaCustomerId: "identifier",
    entryId: "identifier",
    lastError: "business",
    leftOutLineIds: "identifier",
  },
  // a bolti pont a UNAS-egyenlegen (c6607f50): azonosítók, okok és rövid hibakód, személyes adat nélkül; a jóváhagyás a döntés hivatkozása
  PosLoyaltyUnasAccrual: {
    customerId: "identifier",
    reason: "business",
    unasCustomerId: "identifier",
    approval: "business",
    lastError: "business",
    reverseReason: "business",
    leftOutLineIds: "identifier",
  },
  // a bolti pont visszavonása: azonosítók (a kassza kulcsa, a vevők, a főkönyvi sor, a kérő), a tételek (azonosító és darab), okok és rövid hibakód
  PosLoyaltyReversal: {
    requestKey: "identifier",
    customerId: "identifier",
    lines: "business",
    reason: "business",
    medusaCustomerId: "identifier",
    entryId: "identifier",
    unasCustomerId: "identifier",
    approval: "business",
    lastError: "business",
    createdById: "identifier",
  },
  // a bolti beváltás: azonosítók (a pénztár kulcsa, a vevők, a főkönyvi sorok), egy rövid hibaszöveg személyes adat nélkül; a UNAS-beváltás
  // (e295215d) a jóváírás párjaival: a UNAS-vevő azonosító, a jóváhagyás a döntés hivatkozása, az ok rövid kód
  PosLoyaltyRedemption: {
    redeemKey: "identifier",
    customerId: "identifier",
    medusaCustomerId: "identifier",
    entryId: "identifier",
    undoEntryId: "identifier",
    lastError: "business",
    unasCustomerId: "identifier",
    approval: "business",
    reason: "business",
  },
  // az ismert szállító szabálya: cégadat (adószám, név), egy tartomány, számok; vevő és magánszemély nincs benne
  IncomingSupplierRule: {
    kind: "business",
    taxKey: "partyTaxNumber",
    nameKey: "partyName",
    senderDomain: "business",
    label: "partyName",
    grossCeilings: "json",
    sourceDocumentId: "identifier",
    createdByUserId: "identifier",
    disabledByUserId: "identifier",
  },
  SupplierInvoiceMailMessage: {
    gmailMessageId: "identifier",
    sender: "email",
    subject: "freeText",
    errorCode: "business",
  },
  SupplierInvoiceMailSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  BankAccount: {
    accountNumber: "ownCompany",
    currency: "business",
    name: "ownCompany",
  },
  BankStatementImport: {
    fileName: "freeText",
    sha256: "identifier",
    importedByUserId: "identifier",
  },
  SzamlazzFeedMessage: {
    kind: "business",
    externalId: "identifier",
    sha256: "identifier",
    body: "rawMessage",
  },
  ExternalBillingDocument: {
    source: "business",
    externalId: "identifier",
    feedMessageId: "identifier",
    kindCode: "business",
    documentNumber: "identifier",
    paymentMethod: "business",
    paymentMethodUnified: "business",
    orderNumber: "identifier",
    currency: "business",
    customerName: "partyName",
    customerTaxNumber: "partyTaxNumber",
    customerAddress: "streetAddress",
    lines: "json",
    payments: "json",
    pdfStorageKey: "storageReference",
    pdfMissingReason: "business",
    externalPaymentStatus: "business",
    ebizExternalId: "identifier",
  },
  EbizSyncRun: {
    activeKey: "business",
    errorCode: "business",
  },
  IncomingBillingDocument: {
    source: "business",
    externalId: "identifier",
    feedMessageId: "identifier",
    kindCode: "business",
    documentNumber: "identifier",
    paymentMethod: "business",
    currency: "business",
    exchangeBank: "business",
    supplierName: "partyName",
    supplierTaxNumber: "partyTaxNumber",
    supplierEuTaxNumber: "partyTaxNumber",
    supplierAddress: "streetAddress",
    supplierBankAccount: "bankAccount",
    buyerName: "ownCompany",
    buyerTaxNumber: "ownCompany",
    lines: "json",
    vatSummary: "json",
    payments: "json",
    note: "freeText",
    orderNumber: "identifier",
    referencedInvoiceNumber: "identifier",
    referencedProformaNumber: "identifier",
    sourceDocumentId: "identifier",
  },
  SupplierBankAccountFill: {
    supplierKey: "identifier",
    supplierName: "partyName",
    supplierTaxNumber: "partyTaxNumber",
    supplierEuTaxNumber: "partyTaxNumber",
    account: "bankAccount",
    evidenceIds: "identifier",
    enteredByUserId: "identifier",
  },
  BankTransactionSourceKey: {
    key: "identifier",
  },
  BankTransaction: {
    currency: "business",
    counterpartyAccount: "bankAccount",
    counterpartyName: "partyName",
    narrative: "freeText",
    transactionType: "business",
    transactionKey: "identifier",
    comment: "freeText",
    categoryOverride: "business",
    paperOriginalByUserId: "identifier",
    duplicateMarkedByUserId: "identifier",
    duplicateOfId: "identifier",
  },
  BankTransactionMatch: {
    documentSource: "business",
    documentId: "identifier",
    pairedByUserId: "identifier",
  },
  UserDashboardLayout: {
    widgets: "business",
  },
  // A user's favourite menu page: the route of an OS menu item, not personal data.
  UserFavorite: {
    href: "business",
  },
  // A user's own teleprompter texts (the episodes' scripts): human-written, so free text; the title too.
  TeleprompterScript: {
    title: "freeText",
    body: "freeText",
  },
  ProductEnrichmentRun: {
    errorCode: "business",
  },
  ProductEnrichmentRunProduct: {
    errorCode: "business",
  },
  ProductEnrichmentSourceFetch: {
    sourceKind: "business",
    url: "business",
    reason: "business",
  },
  ProductEnrichmentFieldResult: {
    field: "business",
    tier: "business",
    status: "business",
    value: "business",
    sourceType: "business",
    sourceRef: "business",
    currentValue: "business",
    evidence: "business",
    conflicts: "business",
  },
  ProductKnowledgeFact: {
    scopeKey: "business",
    field: "business",
    value: "business",
    unit: "business",
    status: "business",
    acceptedByRule: "business",
  },
  ProductCopy: {
    body: "business",
    basedOn: "business",
    usedFields: "business",
  },
  ServiceDraftMail: {
    source: "business",
    mailbox: "ownCompany",
    messageId: "identifier",
    subject: "freeText",
    originalText: "rawMessage",
    fromAddress: "email",
    authVerdict: "business",
    skipReason: "business",
  },
  ServiceDraftMailFailure: {
    mailbox: "ownCompany",
    messageId: "identifier",
    lastCode: "business",
  },
  ServiceTicketDraft: {
    source: "business",
    mailbox: "ownCompany",
    fingerprint: "identifier",
    repeatKey: "identifier",
    originalProblem: "freeText",
    reporterPersonName: "personName",
    title: "freeText",
    proposedDepartmentId: "identifier",
    decidedById: "identifier",
    acceptedServiceJobId: "identifier",
    repeatedFromId: "identifier",
    jevClass: "business",
    decisionRunId: "identifier",
    senderUserId: "identifier",
    aiSummary: "freeText",
    aiExtractedBy: "business",
  },
  ServiceDraftAttachment: {
    fileName: "freeText",
    contentType: "business",
    content: "fileContent",
    sha256: "identifier",
  },
  Conversation: {
    title: "freeText",
    description: "freeText",
    directKey: "identifier",
    contextType: "business",
    contextId: "identifier",
    lastMessageId: "identifier",
  },
  AssistantConversationThread: {
    threadId: "identifier",
  },
  ConversationMember: {
    lastReadMessageId: "identifier",
  },
  Message: {
    text: "freeText",
    clientMessageId: "identifier",
    assistantSource: "business",
    assistantThreadId: "identifier",
  },
  CashRegister: {
    apNumber: "ownCompany",
  },
  CashRegisterFile: {
    fileName: "freeText",
    validationCode: "business",
    payloadGzip: "fileContent",
    payloadSha256: "identifier",
  },
  CashRegisterReceipt: {
    apNumber: "ownCompany",
    receiptNumber: "identifier",
    paymentMeans: "business",
    payments: "business",
    navCheckCode: "business",
  },
  CashRegisterReceiptLine: {
    name: "business",
    vatCode: "business",
  },
  CashRegisterGap: {
    reason: "freeText",
  },
  CashRegisterSyncRun: {
    activeKey: "business",
    trigger: "business",
    errorCode: "business",
  },
  MessageAttachment: {
    fileName: "freeText",
    contentType: "business",
    sha256: "identifier",
    storageKey: "storageReference",
    thumbnailKey: "storageReference",
  },
  MessageReaction: {
    reaction: "business",
  },
  WebshopOrderStaleThreshold: {
    status: "business",
    updatedByUserId: "identifier",
  },
  WebshopOrderShortage: {
    orderId: "identifier",
    agreementNote: "freeText",
    splitOrderId: "identifier",
    resolutionNote: "freeText",
    detectedByUserId: "identifier",
    resolvedByUserId: "identifier",
  },
  WebshopOrderShortageLine: {
    itemId: "identifier",
    sku: "business",
    title: "business",
    replacementVariantId: "identifier",
    replacementSku: "business",
  },
  WebshopOrderNote: {
    orderId: "identifier",
    text: "freeText",
    updatedByUserId: "identifier",
  },
  WebshopTransferReceipt: {
    orderId: "identifier",
    proformaId: "identifier",
    bankTransactionId: "identifier",
    reference: "freeText",
    currency: "business",
    recordedByUserId: "identifier",
  },
  WebshopBalanceReceipt: {
    // orderId: a foreign key to WebshopTransferReceipt.orderId, decided there
    bankTransactionId: "identifier",
    reference: "freeText",
    currency: "business",
    recordedByUserId: "identifier",
  },
  WebshopInvoiceDownload: {
    jti: "identifier",
    orderId: "identifier",
    invoiceId: "identifier",
  },
  WebshopParcel: {
    commerceOrderId: "identifier",
    carrier: "business",
    reference: "identifier",
    parcelNumber: "parcelNumber",
    carrierParcelId: "parcelNumber",
    size: "business",
    createdByUserId: "identifier",
  },
  MplDayCloseParcel: {
    trackingNumber: "parcelNumber",
  },
  MplDayCloseManifest: {
    storageKey: "storageReference",
  },
  MortalityRecord: {
    recordNumber: "identifier",
    productName: "business",
    sourceNote: "freeText",
    note: "freeText",
  },
  MortalityLocation: {
    name: "business",
  },
  PosInternalUse: {
    number: "identifier",
    requestKey: "identifier",
    note: "freeText",
  },
  // a pénztári visszavétel: a pénztár kulcsa és a szám azonosító, a megjegyzés szabad szöveg
  PosSaleLineStock: { unit: "business" },
  PosReturn: {
    number: "identifier",
    requestKey: "identifier",
    note: "freeText",
    loyaltyReason: "business",
    loyaltyEntryId: "identifier",
    loyaltyLastError: "business",
  },
  PosReturnStock: { unit: "business" },
  PosInternalUseLine: {
    sku: "business",
    productName: "business",
    unit: "business",
  },
  MortalityRecordDocument: {
    fileName: "freeText",
    contentType: "business",
    sha256: "identifier",
    content: "fileContent",
    storageKey: "storageReference",
    thumbnail: "fileContent",
    caption: "freeText",
  },
  PartnerOrder: {
    orderNumber: "identifier",
  },
  AiChatSetting: {
    id: "identifier",
    contactRecipientEmail: "email",
    updatedById: "identifier",
  },
  AiContactRequest: {
    // an e-mail address or a telephone number, whichever the customer gave: the free-text replacement covers both patterns
    value: "freeText",
    conversationRef: "identifier",
    requestKey: "identifier",
    handledById: "identifier",
  },
  CustomerCandidateManualEntry: {
    sku: "identifier",
    parameterCode: "business",
    referenceUrl: "business",
    sideEffects: "business",
    note: "freeText",
    approvedBy: "business",
  },
  AiLinkSource: {
    host: "business",
    brand: "business",
    note: "freeText",
    createdById: "identifier",
  },
  PartnerOrderSetting: {
    id: "identifier",
    updatedById: "identifier",
  },
  // the Lejáró számlák weekly mail (acrobot 58227, 58230): the recipients and the sender are e-mail addresses, the rest settings
  DueInvoicesMailSetting: {
    id: "identifier",
    recipients: "email",
    fromAddress: "email",
    earliest: "business",
    latest: "business",
    lastSentDay: "business",
    updatedById: "identifier",
  },
  // the loyalty card's own wording (card e295215d): company text written by the staff, no personal data
  LoyaltyCardText: {
    key: "identifier",
    hu: "business",
    updatedById: "identifier",
  },
  // the loyalty card's Wallet images (card 55864e4c): the company's own pictures, uploaded by staff
  LoyaltyCardImage: {
    slot: "identifier",
    contentType: "business",
    sha256: "identifier",
    content: "ownCompany",
    updatedById: "identifier",
  },
  // the Wallet refresh outcomes (task t-20261203-wallet-egeszseg): outcome names, counts and short codes, no customer data
  WalletRun: {
    kind: "business",
    outcome: "business",
    code: "business",
  },
  // the Apple Wallet device registrations (card ec749b25): the device's address for the update notice; a secret, so the row is deleted on stage
  AppleWalletRegistration: {
    deviceLibraryIdentifier: "secret",
    pushToken: "secret",
  },
  PartnerOrderDocument: {
    fileName: "freeText",
    contentType: "business",
    content: "fileContent",
    storageKey: "storageReference",
  },
  Quote: {
    quoteNumber: "identifier",
    title: "freeText",
    closeNote: "freeText",
  },
  QuoteVersion: {
    currency: "business",
    priceDisplay: "business",
    customerSnapshot: "json",
    pdfStorageKey: "storageReference",
    pdfSha256: "identifier",
  },
  QuoteBlock: {
    title: "freeText",
    content: "json",
  },
  QuoteItem: {
    name: "business",
    description: "json",
    unit: "business",
    // the earlier version's item this one was copied from (no foreign key): it must keep matching the kept row ids
    copiedFromItemId: "identifier",
  },
  QuoteBomItem: {
    customName: "business",
    unit: "business",
    costCurrency: "business",
    supplierSku: "business",
    internalNote: "freeText",
  },
  QuotePaymentMilestone: {
    label: "business",
  },
  // Üzemeltetési napló (task os-uzemeltetesi-naplo, S1): a sablon neve és mezői üzleti szöveg, a leírás szabad szöveg,
  // a kulcs a mező stabil azonosítója, az actor azonosítók belső hivatkozások
  OperationsTaskTemplate: {
    name: "business",
    description: "freeText",
    createdById: "identifier",
    updatedById: "identifier",
  },
  OperationsTaskField: {
    key: "identifier",
    label: "business",
    unit: "business",
  },
  // Üzemeltetési napló, S2a: a bejegyzés a sablon pillanatfelvételét hordozza (név, mező-címke, mértékegység), a szabad szövegek
  // (rendellenesség, belső megjegyzés, szöveg érték) a kollégák saját szavai
  OperationsLogEntry: {
    clientOperationId: "identifier",
    // a csoportos rögzítés azonosítója (kártya 1a35e8f3): a telefon adja, kulcs, nem személyes adat
    groupId: "identifier",
    templateName: "business",
    anomalyNote: "freeText",
    internalNote: "freeText",
  },
  // a fénykép mezők képei (S2b): ugyanaz a döntés, mint az elhullási napló fényképeinél
  OperationsLogEntryDocument: {
    fieldKey: "identifier",
    fieldLabel: "business",
    clientOperationId: "identifier",
    fileName: "freeText",
    contentType: "business",
    sha256: "identifier",
    content: "fileContent",
    storageKey: "storageReference",
    thumbnail: "fileContent",
    caption: "freeText",
  },
  OperationsLogEntryValue: {
    fieldKey: "identifier",
    label: "business",
    unit: "business",
    textValue: "freeText",
  },
  QuoteTemplate: {
    name: "business",
    blocks: "business",
    milestones: "business",
    priceDisplay: "business",
  },
  QuoteSnippet: {
    name: "business",
    content: "business",
    milestones: "business",
  },
  QuoteAcceptance: {
    acceptedByName: "personName",
    acceptedByEmail: "email",
    selectedOptionalItemIds: "identifier",
    note: "freeText",
    requestId: "identifier",
    revokeReason: "freeText",
  },
  QuoteAcceptanceLink: {
    tokenHash: "secret",
  },
  QuoteProjectHandoff: {
    planHash: "identifier",
    plan: "json",
  },
  QuoteMailDelivery: {
    recipients: "json",
    subject: "freeText",
    outcome: "business",
    error: "freeText",
    requestId: "identifier",
    redirectedTo: "ownCompany",
  },
  QuoteEvent: {
    payload: "json",
  },
  IncomingDocumentReading: {
    supplierName: "partyName",
    supplierTaxNumber: "partyTaxNumber",
    supplierEuTaxNumber: "partyTaxNumber",
    documentNumber: "identifier",
    currency: "business",
    sources: "json",
    warnings: "json",
    incomingBillingDocumentId: "identifier",
  },
  AttributeDefinition: {
    key: "business",
    label: "business",
    canonicalUnit: "business",
    validation: "business",
  },
  AttributeEnumValue: {
    value: "business",
    label: "business",
  },
  AttributeSet: {
    key: "business",
    name: "business",
  },
  AttributeSetAttribute: {
    group: "business",
  },
  // Research knowledge base (S1): published literature metadata and the
  // editors' own analysis of it, no customer data. The authors are published
  // bylines, kept like a title. The editors' handwritten notes are free text.
  KnowledgeSource: {
    doi: "identifier",
    openalexId: "identifier",
    pmid: "identifier",
    pmcid: "identifier",
    s2Id: "identifier",
    url: "business",
    title: "business",
    authors: "business",
    venue: "business",
    license: "business",
    oaUrl: "business",
    discoveredVia: "business",
    controlDescription: "business",
    measurementMethodDetail: "business",
    limitations: "business",
    // the editor's own words on a screening decision
    screeningNote: "freeText",
  },
  KnowledgeSourceVersion: {
    relatedDoi: "identifier",
    detectedVia: "business",
    contentHash: "identifier",
  },
  KnowledgePassage: {
    locator: "business",
    text: "business",
    textHash: "identifier",
    extractedBy: "business",
  },
  KnowledgeClaim: {
    subject: "business",
    population: "business",
    originalUnit: "business",
    conditions: "business",
    effect: "business",
  },
  KnowledgeClaimEvidence: {
    note: "freeText",
    sampleUnit: "business",
    uncertainty: "business",
    species: "business",
    conditions: "business",
    applicabilityReason: "freeText",
  },
  KnowledgeClaimRelation: {
    note: "freeText",
  },
  KnowledgeFieldAnchor: {
    field: "business",
    normalizedValue: "business",
    proposedValue: "business",
    // the editor's correction: passed the same anchor check as normalizedValue
    // (a vocabulary key or text verbatim in the anchor), so the same class
    correctedValue: "business",
  },
  KnowledgeVocabularyEntry: {
    key: "business",
    forms: "business",
    parentKey: "business",
    rank: "business",
    note: "business",
  },
  // Own conclusions (research S5): the editor's text and reasoning.
  KnowledgeConclusion: {
    text: "freeText",
    reasoning: "freeText",
    withdrawnReason: "freeText",
  },
  // T3 gold set (research S7): the frozen claim ids, and the editor's missed claims.
  KnowledgeGoldSource: {
    claimIds: "identifier",
  },
  KnowledgeGoldMissedClaim: {
    text: "freeText",
    locator: "business",
  },
  // The second model's flags (research S4, 7a 3.): ids and digests, the runner's labels.
  KnowledgeModelFlag: {
    targetId: "identifier",
    targetHash: "identifier",
    source: "business",
    runId: "identifier",
    model: "business",
    promptSha256: "identifier",
  },
  KnowledgeResearchDraft: {
    question: "freeText",
    sources: "business",
    candidateClaims: "business",
    summary: "business",
    summaryModel: "business",
    // S6 mode B: the chain's codes and counts, no text
    report: "business",
  },
  // Source discovery runs (S2): the queries, URLs and counts of a literature
  // search, no customer data.
  // Extraction runs (S3): source ids and counts by code, no text.
  KnowledgeExtractionRun: {
    sourceIds: "identifier",
    report: "business",
  },
  KnowledgeDiscoveryRun: {
    label: "business",
    input: "business",
    queries: "business",
    report: "business",
  },
  // Research questions (card 77f91576, R1): the editor's own question text, and the search terms it starts the discovery with.
  KnowledgeResearchQuestion: {
    question: "freeText",
    searchTerms: "business",
  },
};
