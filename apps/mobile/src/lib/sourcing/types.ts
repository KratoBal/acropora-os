import type {
  SourcingItemStatus,
  SourcingLostReason,
  SourcingRequestChannel,
  SourcingRequestLogKind,
  SourcingTurn,
} from "./rules";

/**
 * THE API'S ANSWERS AND INPUTS FOR BESZERZÉSTÁMOGATÁS, COPIED (task beszerzes-s3).
 *
 * The field names copy `packages/types/src/sourcing-requests.ts`; `apps/api/src/mobile/mobile-response-mirror.spec.ts`
 * holds the answers to them, `mobile-request-body.spec.ts` the inputs to the server's DTOs. The inputs are written out
 * flat (no `extends`): the request-body guard reads only an interface's own body. Dates are ISO strings, calendar days
 * `YYYY-MM-DD`, prices whole gross forints.
 */

export interface SourcingPerson {
  id: string;
  name: string;
}

export interface SourcingRequestItemView {
  id: string;
  position: number;
  product: { id: string; name: string } | null;
  description: string | null;
  species: string | null;
  size: string | null;
  quantity: number;
  supplier: { id: string; name: string } | null;
  supplierName: string | null;
  purchasePrice: number | null;
  quotedPrice: number | null;
  expectedArrivalOn: string | null;
  status: SourcingItemStatus;
  statusChangedAt: string;
  lostReason: SourcingLostReason | null;
  lostNote: string | null;
  overdue: boolean;
  stale: boolean;
}

/**
 * A photo of an item (task beszerzes-kep): what the customer asked for, as they sent it. The shared side is
 * `SourcingItemPhoto` in `packages/types/src/owned-document.ts` (it extends `OwnedDocumentSummary`); written out here.
 */
export interface SourcingItemPhoto {
  id: string;
  role: string;
  fileName: string;
  contentType: "application/pdf" | "image/jpeg" | "image/png";
  sizeBytes: number;
  sha256: string;
  caption: string | null;
  createdAt: string;
  itemId: string;
}

export interface SourcingRequestLogEntry {
  id: string;
  kind: SourcingRequestLogKind;
  itemId: string | null;
  fromStatus: SourcingItemStatus | null;
  toStatus: SourcingItemStatus | null;
  channel: SourcingRequestChannel | null;
  text: string | null;
  changedFields: string[] | null;
  actor: SourcingPerson | null;
  createdAt: string;
}

export interface SourcingRequestSummary {
  id: string;
  customer: { id: string; name: string } | null;
  contactName: string;
  contactPhone: string | null;
  contactEmail: string | null;
  channel: SourcingRequestChannel;
  receivedAt: string;
  owner: SourcingPerson | null;
  note: string | null;
  open: boolean;
  overdue: boolean;
  turn: SourcingTurn;
  attention: boolean;
  items: SourcingRequestItemView[];
  updatedAt: string;
}

/** The detail: the summary's fields and these (the shared type extends the summary; written out for the mirror guard). */
export interface SourcingRequestDetail {
  id: string;
  customer: { id: string; name: string } | null;
  contactName: string;
  contactPhone: string | null;
  contactEmail: string | null;
  channel: SourcingRequestChannel;
  receivedAt: string;
  owner: SourcingPerson | null;
  note: string | null;
  open: boolean;
  overdue: boolean;
  turn: SourcingTurn;
  attention: boolean;
  items: SourcingRequestItemView[];
  updatedAt: string;
  createdBy: SourcingPerson | null;
  createdAt: string;
  log: SourcingRequestLogEntry[];
}

export interface SourcingRequestPage {
  items: SourcingRequestSummary[];
  nextCursor: string | null;
}

/** The turn buttons' numbers, and all of them; `ATTENTION`: requests with an overdue or a stale item. */
export type SourcingTurnCounts = Record<SourcingTurn, number> & {
  ALL: number;
  ATTENTION: number;
};

/** One item to write. On an edit an absent field stays and `null` clears it. */
export interface SourcingItemInput {
  productId?: string | null;
  description?: string | null;
  species?: string | null;
  size?: string | null;
  quantity?: number;
  supplierId?: string | null;
  supplierName?: string | null;
  purchasePrice?: number | null;
  quotedPrice?: number | null;
  /** `YYYY-MM-DD` */
  expectedArrivalOn?: string | null;
}

/** The quick entry: a linked customer or a typed name (and phone), the channel, one item. */
export interface CreateSourcingRequestInput {
  customerId?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  channel: SourcingRequestChannel;
  items: SourcingItemInput[];
}

export interface SourcingStatusInput {
  status: SourcingItemStatus;
  /** the status the screen showed; a 409 answers if it moved meanwhile */
  fromStatus: SourcingItemStatus;
  lostReason?: SourcingLostReason;
  lostNote?: string;
  quotedPrice?: number;
  text?: string;
}

export interface SourcingNoteInput {
  text: string;
  channel?: SourcingRequestChannel;
}

/** A customer the quick entry offers while typing (`GET /customers`, a few of its fields). */
export interface SourcingCustomerMatch {
  id: string;
  displayName: string;
  phone?: string;
  email?: string;
}
