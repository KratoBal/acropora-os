import type {
  SourcingRequestDetail,
  SourcingRequestItemView,
  SourcingRequestSummary,
} from "@acropora/types";

/** Invented requests for the sourcing screens' tests (beszerzes-s2). */
export function sourcingItem(
  overrides: Partial<SourcingRequestItemView> = {},
): SourcingRequestItemView {
  return {
    id: "item-1",
    position: 0,
    product: null,
    description: "Kitalált só 25 kg",
    species: null,
    size: null,
    quantity: 1,
    supplier: null,
    supplierName: null,
    purchasePrice: null,
    quotedPrice: null,
    expectedArrivalOn: null,
    status: "NEW",
    statusChangedAt: "2026-12-14T09:00:00.000Z",
    lostReason: null,
    lostNote: null,
    overdue: false,
    stale: false,
    ...overrides,
  };
}

export function sourcingSummary(
  overrides: Partial<SourcingRequestSummary> = {},
): SourcingRequestSummary {
  return {
    id: "sr-1",
    customer: null,
    contactName: "Kitalált Vevő",
    contactPhone: null,
    contactEmail: null,
    channel: "EMAIL",
    receivedAt: "2026-12-14T08:00:00.000Z",
    owner: { id: "luca", name: "Luca" },
    note: null,
    open: true,
    overdue: false,
    turn: "MINE",
    attention: false,
    items: [sourcingItem()],
    updatedAt: "2026-12-14T08:00:00.000Z",
    ...overrides,
  };
}

export function sourcingDetail(
  overrides: Partial<SourcingRequestDetail> = {},
): SourcingRequestDetail {
  return {
    ...sourcingSummary(),
    createdBy: { id: "luca", name: "Luca" },
    createdAt: "2026-12-14T08:00:00.000Z",
    log: [
      {
        id: "log-1",
        kind: "CREATED",
        itemId: null,
        fromStatus: null,
        toStatus: null,
        channel: "EMAIL",
        text: null,
        changedFields: null,
        actor: { id: "luca", name: "Luca" },
        createdAt: "2026-12-14T08:00:00.000Z",
      },
    ],
    ...overrides,
  };
}
