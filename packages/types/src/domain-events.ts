export interface DomainEventEnvelope<
  TEventType extends string,
  TAggregateType extends string,
  TPayload,
> {
  eventId: string;
  eventType: TEventType;
  aggregateType: TAggregateType;
  aggregateId: string;
  occurredAt: string;
  actorUserId?: string;
  correlationId?: string;
  payload: TPayload;
  schemaVersion: number;
}

export type ProductCreated = DomainEventEnvelope<
  "product.created",
  "Product",
  { name: string; productType: "PHYSICAL" | "SERVICE" | "LIVESTOCK" }
>;

export type ProductUpdated = DomainEventEnvelope<
  "product.updated",
  "Product",
  { name: string; sku: string; source: "UNAS"; batchId: string }
>;

export type BrandCreated = DomainEventEnvelope<
  "brand.created",
  "Brand",
  { name: string }
>;
export type BrandUpdated = DomainEventEnvelope<
  "brand.updated",
  "Brand",
  /** `slug` and `previousSlug` since card 5f75af52. */
  {
    name: string;
    previousName: string;
    slug?: string;
    previousSlug?: string;
  }
>;
export type BrandArchived = DomainEventEnvelope<
  "brand.archived",
  "Brand",
  { name: string }
>;
export type BrandRestored = DomainEventEnvelope<
  "brand.restored",
  "Brand",
  { name: string }
>;
/** The shop's collection of the brand was paired: its products go to the shop again. No person did it. */
export type BrandCollectionPaired = DomainEventEnvelope<
  "brand.collection-paired",
  "Brand",
  Record<string, never>
>;
export type BrandAliasAdded = DomainEventEnvelope<
  "brand.alias-added",
  "Brand",
  { alias: string; source: string }
>;
export type BrandAliasRemoved = DomainEventEnvelope<
  "brand.alias-removed",
  "Brand",
  { alias: string }
>;

export type CatalogImportApplied = DomainEventEnvelope<
  "catalog-import.applied",
  "CatalogImportBatch",
  { provider: "UNAS"; productCount: number; categoryCount: number }
>;

export type StockMovementPosted = DomainEventEnvelope<
  "stock-movement.posted",
  "StockMovement",
  {
    movementNumber: string;
    movementType: string;
    lineCount: number;
  }
>;

export type PurchaseOrderApproved = DomainEventEnvelope<
  "purchase-order.approved",
  "PurchaseOrder",
  { orderNumber: string; supplierId: string }
>;

export type GoodsReceived = DomainEventEnvelope<
  "goods-receipt.posted",
  "GoodsReceipt",
  { receiptNumber: string; purchaseOrderId: string; stockMovementId: string }
>;

export type SalesOrderConfirmed = DomainEventEnvelope<
  "sales-order.confirmed",
  "SalesOrder",
  { orderNumber: string; channel: string }
>;

export type SalesOrderShipped = DomainEventEnvelope<
  "sales-order.shipped",
  "SalesOrder",
  { orderNumber: string; shipmentId: string }
>;

export type CustomerCreated = DomainEventEnvelope<
  "customer.created",
  "Customer",
  { customerNumber: string; customerType: "PERSON" | "COMPANY" }
>;

export type ServiceJobCompleted = DomainEventEnvelope<
  "service-job.completed",
  "ServiceJob",
  { jobNumber: string; completedAt: string }
>;

export type AquariumMeasurementRecorded = DomainEventEnvelope<
  "aquarium-measurement.recorded",
  "Aquarium",
  { measurementId: string; parameterCode: string; value: string; unit: string }
>;

/**
 * A measurement that came from an UNATTENDED source (the AquaWiz hourly import, card af1c6852), not from a colleague. A different event
 * type on purpose: `aquarium-measurement.recorded` feeds the dashboard's recent-activity list ("vízmérést rögzített"), and an hourly import
 * under that name would push the tickets, the closed worksheets and the hand-made measurements out of it (barracuda, #3434 review).
 */
export type AquariumMeasurementImported = DomainEventEnvelope<
  "aquarium-measurement.imported",
  "Aquarium",
  {
    measurementId: string;
    parameterCode: string;
    value: string;
    unit: string;
    source: string;
  }
>;

export type IcpReportImported = DomainEventEnvelope<
  "icp-report.imported",
  "IcpReport",
  { reportNumber: string; laboratoryCode: string; resultCount: number }
>;

/** #1582 P4a: a customer's acceptance was recorded (by hand in P4a). */
export type QuoteAccepted = DomainEventEnvelope<
  "quote.accepted",
  "Quote",
  { quoteNumber: string; versionNumber: number; acceptanceId: string }
>;

export type AcroporaDomainEvent =
  | ProductCreated
  | ProductUpdated
  | BrandCreated
  | BrandUpdated
  | BrandArchived
  | BrandRestored
  | BrandAliasAdded
  | BrandAliasRemoved
  | CatalogImportApplied
  | StockMovementPosted
  | PurchaseOrderApproved
  | GoodsReceived
  | SalesOrderConfirmed
  | SalesOrderShipped
  | CustomerCreated
  | ServiceJobCompleted
  | AquariumMeasurementRecorded
  | AquariumMeasurementImported
  | IcpReportImported
  | QuoteAccepted;
