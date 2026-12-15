import {
  DOCUMENT_THUMBNAIL_VARIANT,
  DOCUMENT_VARIANT_PARAM,
  type OwnedDocumentSummary,
  type SourcingItemPhoto,
} from "@acropora/types";
import type {
  CreateSourcingRequestInput,
  SourcingHeaderInput,
  SourcingItemInput,
  SourcingMergeInput,
  SourcingNoteInput,
  SourcingPerson,
  SourcingRequestDetail,
  SourcingRequestListQuery,
  SourcingRequestPage,
  SourcingStatusInput,
  SourcingTurnCounts,
} from "@acropora/types";

import { API_PREFIX } from "./api-prefix";
import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";

const base = "/sourcing-requests";

function requestPath(id: string) {
  return `${base}/${encodeURIComponent(id)}`;
}

/**
 * The list's and the counts' query string with its "?" (or ""); a flag goes as "1"/"0", an absent field not at all. Built
 * before the call: the route guard reads the path template as text and cuts it at the first "?".
 */
function listParams(query: SourcingRequestListQuery) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === "") continue;
    params.set(
      key,
      typeof value === "boolean" ? (value ? "1" : "0") : String(value),
    );
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/**
 * BESZERZÉSTÁMOGATÁS (beszerzes-s2, card 7fdeb4bb): the S1 API. Every write answers with the whole, fresh request
 * (items and log), so a screen replaces what it shows with the answer and needs no second read.
 */
export const sourcingRequestsApi = {
  list(token: string, query: SourcingRequestListQuery, signal?: AbortSignal) {
    const search = listParams(query);
    return apiRequest<SourcingRequestPage>(`${base}${search}`, token, {
      signal,
    });
  },
  /** The turn buttons' numbers, within the same channel, owner and text as the list. */
  turnCounts(
    token: string,
    query: Pick<SourcingRequestListQuery, "channel" | "ownerId" | "q">,
    signal?: AbortSignal,
  ) {
    const search = listParams(query);
    return apiRequest<SourcingTurnCounts>(
      `${base}/turn-counts${search}`,
      token,
      { signal },
    );
  },
  ownerOptions(token: string, signal?: AbortSignal) {
    return apiRequest<SourcingPerson[]>(`${base}/owner-options`, token, {
      signal,
    });
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<SourcingRequestDetail>(requestPath(id), token, {
      signal,
    });
  },
  create(token: string, input: CreateSourcingRequestInput) {
    return apiRequest<SourcingRequestDetail>(base, token, send("POST", input));
  },
  updateHeader(token: string, id: string, input: SourcingHeaderInput) {
    return apiRequest<SourcingRequestDetail>(
      requestPath(id),
      token,
      send("PATCH", input),
    );
  },
  addItem(token: string, id: string, input: SourcingItemInput) {
    return apiRequest<SourcingRequestDetail>(
      `${requestPath(id)}/items`,
      token,
      send("POST", input),
    );
  },
  updateItem(
    token: string,
    id: string,
    itemId: string,
    input: SourcingItemInput,
  ) {
    return apiRequest<SourcingRequestDetail>(
      `${requestPath(id)}/items/${encodeURIComponent(itemId)}`,
      token,
      send("PATCH", input),
    );
  },
  /** A status step with the status the screen showed: a 409 (`currentStatus`) when the item moved meanwhile. */
  changeStatus(
    token: string,
    id: string,
    itemId: string,
    input: SourcingStatusInput,
  ) {
    return apiRequest<SourcingRequestDetail>(
      `${requestPath(id)}/items/${encodeURIComponent(itemId)}/status`,
      token,
      send("POST", input),
    );
  },
  /** Pieces of the same thing merged into `itemId` (Luca, 2026-12-15): a 400 says why when the rule refuses. */
  mergeItems(
    token: string,
    id: string,
    itemId: string,
    input: SourcingMergeInput,
  ) {
    return apiRequest<SourcingRequestDetail>(
      `/sourcing-requests/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/merge`,
      token,
      send("POST", input),
    );
  },
  addNote(token: string, id: string, input: SourcingNoteInput) {
    return apiRequest<SourcingRequestDetail>(
      `${requestPath(id)}/notes`,
      token,
      send("POST", input),
    );
  },
  /*
    THE ITEMS' PHOTOS (beszerzes-kep): one list for the whole request, each photo with its item; upload, the bytes and the removal per
    item. The addresses are written out in full: the route guard reads them as text.
  */
  photos(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<{ items: SourcingItemPhoto[] }>(
      `/sourcing-requests/${encodeURIComponent(id)}/photos`,
      token,
      { signal },
    );
  },
  uploadItemPhotos(token: string, id: string, itemId: string, files: File[]) {
    const body = new FormData();
    // the same field name for every file: the server reads `FilesInterceptor("file")`
    for (const file of files) body.append("file", file);
    return apiRequest<OwnedDocumentSummary[]>(
      `/sourcing-requests/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/photos`,
      token,
      { method: "POST", body },
    );
  },
  async itemPhoto(
    token: string,
    id: string,
    itemId: string,
    documentId: string,
  ) {
    const response = await fetch(
      `${API_PREFIX}/sourcing-requests/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/photos/${encodeURIComponent(documentId)}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  async itemPhotoThumbnail(
    token: string,
    id: string,
    itemId: string,
    documentId: string,
  ) {
    const response = await fetch(
      `${API_PREFIX}/sourcing-requests/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/photos/${encodeURIComponent(documentId)}?${DOCUMENT_VARIANT_PARAM}=${DOCUMENT_THUMBNAIL_VARIANT}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  deleteItemPhoto(
    token: string,
    id: string,
    itemId: string,
    documentId: string,
  ) {
    return apiRequest<{ removed: true; documentDeleted: boolean }>(
      `/sourcing-requests/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/photos/${encodeURIComponent(documentId)}`,
      token,
      { method: "DELETE" },
    );
  },
};

/** One JSON write; each path stays written out in its own `apiRequest` call for the route-parity guard. */
function send(method: "POST" | "PATCH", body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}
