/**
 * THE STORE'S OWN DOCUMENTS (task t-20261204-dokumodell-tar, step 2): documents that belong to an aquarium, a partner or a supplier,
 * any number of them, kept in the shared `Document` store. The service-job, worksheet and asset documents are NOT
 * here: those are mirrors of their own tables and keep their own endpoints.
 */
// not ORDER: the order's documents are its own table's, mirrored into the store (acrobot 66325)
export type OwnedDocumentOwnerType =
  "AQUARIUM" | "PARTNER" | "SUPPLIER" | "SOURCING_REQUEST_ITEM";

import type { IcpDocumentReadSummary } from "./icp-read.js";

export interface OwnedDocumentSummary {
  id: string;
  /** What the document is for THIS owner (the link's role, e.g. "ICP_RESULT"); the owner's slice fixes the vocabulary. */
  role: string;
  fileName: string;
  contentType: "application/pdf" | "image/jpeg" | "image/png";
  sizeBytes: number;
  sha256: string;
  /** `null` when there is none (never an empty string). */
  caption: string | null;
  /** When the document was linked to this owner. */
  createdAt: string;
}

/**
 * WHAT A DOCUMENT CAN BE FOR AN AQUARIUM (step 2, the aquarium slice). The ICP result and the aquarium log are why the aquarium
 * needed documents at all (plan, step 2); a photo and "other" cover the rest. The retention class of each is in the migration
 * that adds them to `document_retention_class_for` (all HOST_LIFETIME: they live with the aquarium).
 */
export const AQUARIUM_DOCUMENT_ROLES = [
  "ICP_RESULT",
  "LOG",
  "PHOTO",
  "OTHER",
] as const;
export type AquariumDocumentRole = (typeof AQUARIUM_DOCUMENT_ROLES)[number];

/**
 * WHAT A DOCUMENT CAN BE FOR A SUPPLIER (step 2, the supplier slice). A supplier here is the supplier PROFILE of a partner (the
 * `Supplier` row, `/partnerek/[supplierId]`): its contract, its price list and "other". The documents are internal: a partner-bound
 * account never sees them (price lists and contracts are ours). The contract's class is NOT decided here (NULL in the migration: the
 * accountant's eight years from the document's date is the next slice's, `ACCOUNTING_8Y`); the price list and "other" live with the
 * supplier (HOST_LIFETIME).
 */
export const SUPPLIER_DOCUMENT_ROLES = [
  "CONTRACT",
  "PRICE_LIST",
  "OTHER",
] as const;
export type SupplierDocumentRole = (typeof SUPPLIER_DOCUMENT_ROLES)[number];

/**
 * WHAT A DOCUMENT CAN BE FOR A PARTNER (step 2, the partner slice). A partner here is the CUSTOMER row, the partner master (the supplier is its
 * role profile and has its own slice): the contract and "other". The documents are internal, as the supplier's. The contract's class is a
 * decided NULL in the migration (the accountant's eight years from the document's date is the next slice's, `ACCOUNTING_8Y`); "other" lives with
 * the partner (HOST_LIFETIME).
 */
export const PARTNER_DOCUMENT_ROLES = ["CONTRACT", "OTHER"] as const;
export type PartnerDocumentRole = (typeof PARTNER_DOCUMENT_ROLES)[number];

/**
 * WHAT A DOCUMENT CAN BE FOR A SOURCING REQUEST'S ITEM (task beszerzes-kep): a photo of what the customer asked for, from the phone or
 * the web. It belongs to the ITEM, not the request: a customer asks for several things, and a photo shows one of them. Only JPEG and
 * PNG (the API refuses a PDF here). It lives with the item (HOST_LIFETIME).
 */
export const SOURCING_ITEM_DOCUMENT_ROLES = ["PHOTO"] as const;
export type SourcingItemDocumentRole =
  (typeof SOURCING_ITEM_DOCUMENT_ROLES)[number];

/** A sourcing item's photo, as the request's photo list returns it: which item it belongs to. */
export interface SourcingItemPhoto extends OwnedDocumentSummary {
  itemId: string;
}

/** An aquarium's document: an ICP_RESULT one also says what became of its reading (`null` when it was never read, absent for other roles). */
export interface AquariumDocumentSummary extends OwnedDocumentSummary {
  icpRead?: IcpDocumentReadSummary | null;
}
