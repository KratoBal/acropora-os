import { apiRequest } from "./client";
import { buildDocumentUpload } from "./document-upload";
import type { PickedFile } from "./picked-image";
import type {
  CreateSourcingRequestInput,
  SourcingCustomerMatch,
  SourcingItemInput,
  SourcingItemPhoto,
  SourcingNoteInput,
  SourcingRequestDetail,
  SourcingRequestPage,
  SourcingStatusInput,
  SourcingTurnCounts,
} from "@/lib/sourcing/types";
import type { SourcingTurn } from "@/lib/sourcing/rules";

/**
 * BESZERZÉSTÁMOGATÁS ON THE PHONE (task beszerzes-s3): the S1 API, as the web's `apps/web/src/lib/api/sourcing-requests.ts`
 * calls it. Every write answers with the whole, fresh request (items and log), so the detail screen puts the answer in its
 * cache and needs no second read.
 *
 * The paths stay written out inline in each call: `apps/api/src/mobile/mobile-api-routes.spec.ts` reads them as text and
 * cuts them at the first "?", so a query is built BEFORE the call and glued on as `${search}`.
 */
const BASE = "/sourcing-requests";

/** The list's and the counts' query: `""` or `"?..."`; a flag goes as "1", an absent or empty field not at all. */
export function sourcingListSearch(query: {
  turn?: SourcingTurn;
  attention?: boolean;
  q?: string;
  cursor?: string;
}): string {
  const params = new URLSearchParams();
  if (query.turn) params.set("turn", query.turn);
  if (query.attention !== undefined)
    params.set("attention", query.attention ? "1" : "0");
  if (query.q) params.set("q", query.q);
  if (query.cursor) params.set("cursor", query.cursor);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function listSourcingRequests(search: string) {
  return apiRequest<SourcingRequestPage>(`${BASE}${search}`);
}

/** The turn buttons' numbers, within the same text search as the list. */
export function getSourcingTurnCounts(search: string) {
  return apiRequest<SourcingTurnCounts>(`${BASE}/turn-counts${search}`);
}

export function getSourcingRequest(id: string) {
  return apiRequest<SourcingRequestDetail>(`${BASE}/${encodeURIComponent(id)}`);
}

export function createSourcingRequest(input: CreateSourcingRequestInput) {
  return apiRequest<SourcingRequestDetail>(`${BASE}`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** Only the expected arrival day is written from the phone (with the "Megrendeltem" step); the other fields on the web. */
export function updateSourcingItem(
  id: string,
  itemId: string,
  input: SourcingItemInput,
) {
  return apiRequest<SourcingRequestDetail>(
    `${BASE}/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

/** A status step with the status the screen showed: a 409 when the item moved meanwhile. */
export function changeSourcingItemStatus(
  id: string,
  itemId: string,
  input: SourcingStatusInput,
) {
  return apiRequest<SourcingRequestDetail>(
    `${BASE}/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/status`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function addSourcingNote(id: string, input: SourcingNoteInput) {
  return apiRequest<SourcingRequestDetail>(
    `${BASE}/${encodeURIComponent(id)}/notes`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

/** The items' photos of the request in one list, each with its `itemId` (beszerzes-kep). */
export function listSourcingPhotos(id: string) {
  return apiRequest<{ items: SourcingItemPhoto[] }>(
    `${BASE}/${encodeURIComponent(id)}/photos`,
  );
}

/** Photos of one item, from the camera or the gallery; no role in the body (the server writes PHOTO). */
export async function uploadSourcingItemPhotos(
  id: string,
  itemId: string,
  files: readonly PickedFile[],
) {
  const built = buildDocumentUpload({ files });
  if (!built.ok) throw new Error(built.reason);
  return apiRequest<unknown[]>(
    `${BASE}/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/photos`,
    { method: "POST", body: built.body },
  );
}

export function deleteSourcingItemPhoto(
  id: string,
  itemId: string,
  documentId: string,
) {
  return apiRequest<{ removed: true; documentDeleted: boolean }>(
    `${BASE}/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/photos/${encodeURIComponent(documentId)}`,
    { method: "DELETE" },
  );
}

/**
 * An existing customer for the quick entry, by name or phone (`customers.view`; the screen asks only with it). A few
 * active ones; the rest of `CustomerSummary` is not read here.
 */
export function searchSourcingCustomers(text: string) {
  const query = new URLSearchParams({
    search: text,
    status: "ACTIVE",
    page: "1",
    pageSize: "5",
  });
  return apiRequest<{ items: SourcingCustomerMatch[] }>(`/customers?${query}`);
}
