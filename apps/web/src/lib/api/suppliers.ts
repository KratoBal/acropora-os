import {
  DOCUMENT_THUMBNAIL_VARIANT,
  DOCUMENT_VARIANT_PARAM,
  type OwnedDocumentSummary,
  type SupplierDocumentRole,
} from "@acropora/types";
import type {
  PartnerDeletionPlan,
  CreateWorksheetDepartmentInput,
  WorksheetDepartmentListResponse,
  WorksheetDepartmentSummary,
  CreateSupplierInput,
  SupplierListResponse,
  SupplierSummary,
  UpdateSupplierInput,
  UpdateWorksheetDepartmentInput,
} from "@acropora/types";
import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";
import { API_PREFIX } from "./api-prefix";

export const suppliersApi = {
  list(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<SupplierListResponse>(`/suppliers?${query}`, token, {
      signal,
    });
  },
  search(
    token: string,
    search: string,
    countryScope: "DOMESTIC" | "EU",
    signal?: AbortSignal,
  ) {
    const params = new URLSearchParams({
      search,
      pageSize: "10",
      countryScope,
    });
    return apiRequest<SupplierListResponse>(`/suppliers?${params}`, token, {
      signal,
    });
  },
  units(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<WorksheetDepartmentListResponse>(
      `/suppliers/${encodeURIComponent(id)}/units`,
      token,
      { signal },
    );
  },
  createUnit(token: string, id: string, input: CreateWorksheetDepartmentInput) {
    return apiRequest<WorksheetDepartmentSummary>(
      `/suppliers/${encodeURIComponent(id)}/units`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /**
   * Egy meglévő helyszín NEVE és ARCHIVÁLÁSA. A kód és a szülő nem megy át
   * rajta: a szerver `forbidNonWhitelisted` beállítással fut, tehát egy ilyen
   * mező 400-zal esne el, nem csendben hullana le.
   */
  updateUnit(
    token: string,
    id: string,
    unitId: string,
    input: UpdateWorksheetDepartmentInput,
  ) {
    return apiRequest<WorksheetDepartmentSummary>(
      `/suppliers/${encodeURIComponent(id)}/units/${encodeURIComponent(unitId)}`,
      token,
      { method: "PATCH", body: JSON.stringify(input) },
    );
  },
  /**
   * Mi történne törléskor. Külön hívás a törlés előtt, hogy a megerősítő
   * kérdés meg tudja nevezni, mit töröl, és melyik ág fut.
   */
  deletionPlan(token: string, id: string) {
    return apiRequest<PartnerDeletionPlan>(
      `/suppliers/${encodeURIComponent(id)}/deletion-plan`,
      token,
    );
  },
  remove(token: string, id: string) {
    return apiRequest<PartnerDeletionPlan>(
      `/suppliers/${encodeURIComponent(id)}`,
      token,
      { method: "DELETE" },
    );
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<SupplierSummary>(
      `/suppliers/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  create(token: string, input: CreateSupplierInput) {
    return apiRequest<SupplierSummary>("/suppliers", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  update(token: string, id: string, input: UpdateSupplierInput) {
    return apiRequest<SupplierSummary>(
      `/suppliers/${encodeURIComponent(id)}`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /*
    THE SUPPLIER'S DOCUMENTS (t-20261204-dokumodell-tar, step 2): the contract, the price list, other files. The addresses are written out, not
    built with a helper: the route-similarity spec reads them from this file and cannot resolve a helper call inside a template.
  */
  documents(token: string, supplierId: string, signal?: AbortSignal) {
    return apiRequest<{ items: OwnedDocumentSummary[] }>(
      `/suppliers/${encodeURIComponent(supplierId)}/documents`,
      token,
      { signal },
    );
  },
  uploadDocuments(
    token: string,
    supplierId: string,
    role: SupplierDocumentRole,
    files: File[],
  ) {
    const body = new FormData();
    body.append("role", role);
    // the same field name for every file: the server reads `FilesInterceptor("file")`
    for (const file of files) body.append("file", file);
    return apiRequest<OwnedDocumentSummary[]>(
      `/suppliers/${encodeURIComponent(supplierId)}/documents`,
      token,
      { method: "POST", body },
    );
  },
  async downloadDocument(
    token: string,
    supplierId: string,
    documentId: string,
  ) {
    const response = await fetch(
      `${API_PREFIX}/suppliers/${encodeURIComponent(supplierId)}/documents/${encodeURIComponent(documentId)}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  async downloadDocumentThumbnail(
    token: string,
    supplierId: string,
    documentId: string,
  ) {
    const response = await fetch(
      `${API_PREFIX}/suppliers/${encodeURIComponent(supplierId)}/documents/${encodeURIComponent(documentId)}?${DOCUMENT_VARIANT_PARAM}=${DOCUMENT_THUMBNAIL_VARIANT}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  setDocumentCaption(
    token: string,
    supplierId: string,
    documentId: string,
    caption: string | null,
  ) {
    return apiRequest<{ ok: true }>(
      `/suppliers/${encodeURIComponent(supplierId)}/documents/${encodeURIComponent(documentId)}`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caption }),
      },
    );
  },
  deleteDocument(token: string, supplierId: string, documentId: string) {
    return apiRequest<{ removed: true; documentDeleted: boolean }>(
      `/suppliers/${encodeURIComponent(supplierId)}/documents/${encodeURIComponent(documentId)}`,
      token,
      { method: "DELETE" },
    );
  },
};
