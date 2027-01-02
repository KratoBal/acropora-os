import type {
  ApplyInventoryCountInput,
  InventoryCountApplyResult,
  InventoryCountClosePreview,
  InventoryCountDetail,
  InventoryCountListResponse,
  InventoryCountMissingLines,
  InventoryCountSortField,
  InventoryCountStatus,
  InventoryCountUploadResult,
  StockItemReconciliationPage,
  StockItemReconciliationSummary,
  UpdateInventoryCountLineInput,
} from "@acropora/types";

import { ApiError, apiAuthHeaders, apiRequest } from "./client";
import { API_PREFIX } from "./api-prefix";
import { uploadWithProgress } from "./upload-with-progress";

export interface InventoryCountListQuery {
  page?: number;
  pageSize?: number;
  status?: InventoryCountStatus;
  sort?: InventoryCountSortField;
  direction?: "asc" | "desc";
}

function listQueryString(query: InventoryCountListQuery): string {
  const params = new URLSearchParams();
  if (query.page) params.set("page", String(query.page));
  if (query.pageSize) params.set("pageSize", String(query.pageSize));
  if (query.status) params.set("status", query.status);
  if (query.sort && query.direction) {
    params.set("sort", query.sort);
    params.set("direction", query.direction);
  }
  return params.toString();
}

function uploadCounts(
  token: string,
  id: string,
  file: File,
): Promise<InventoryCountUploadResult> {
  const form = new FormData();
  form.append("file", file);
  return uploadWithProgress<InventoryCountUploadResult>(
    `${API_PREFIX}/inventory/counts/${encodeURIComponent(id)}/upload`,
    token,
    form,
    {
      networkError: "A szerver nem érhető el. Ellenőrizd a kapcsolatot.",
      failure: "Az XLSX feldolgozása nem sikerült.",
    },
  );
}

async function downloadTemplate(
  token: string,
  id: string,
  filename: string,
): Promise<void> {
  const response = await fetch(
    `${API_PREFIX}/inventory/counts/${encodeURIComponent(id)}/template.xlsx`,
    { headers: apiAuthHeaders(token) },
  );
  if (!response.ok) {
    throw new ApiError("A sablon letöltése nem sikerült.", response.status);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export const inventoryApi = {
  list(token: string, query: InventoryCountListQuery) {
    return apiRequest<InventoryCountListResponse>(
      `/inventory/counts?${listQueryString(query)}`,
      token,
    );
  },
  detail(token: string, id: string) {
    return apiRequest<InventoryCountDetail>(
      `/inventory/counts/${encodeURIComponent(id)}`,
      token,
    );
  },
  create(token: string) {
    return apiRequest<InventoryCountDetail>(`/inventory/counts`, token, {
      method: "POST",
    });
  },
  downloadTemplate,
  uploadCounts,
  updateLineCount(
    token: string,
    id: string,
    lineId: string,
    input: UpdateInventoryCountLineInput,
  ) {
    return apiRequest<InventoryCountDetail>(
      `/inventory/counts/${encodeURIComponent(id)}/lines/${encodeURIComponent(lineId)}`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /** A barcode scanned or typed on a line: added to the line's variant, never replacing one (os-leltar-s4). */
  addLineBarcode(token: string, id: string, lineId: string, code: string) {
    return apiRequest<InventoryCountDetail>(
      `/inventory/counts/${encodeURIComponent(id)}/lines/${encodeURIComponent(lineId)}/barcodes`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      },
    );
  },
  /** How many countable variants the count has no line for (stock-take review point 18); read only. */
  missingLines(token: string, id: string) {
    return apiRequest<InventoryCountMissingLines>(
      `/inventory/counts/${encodeURIComponent(id)}/missing-lines`,
      token,
    );
  },
  /** Adds them, with the stock now and the user; the button's click only (acrobot 75670). */
  addMissingLines(token: string, id: string) {
    return apiRequest<
      InventoryCountMissingLines & { detail: InventoryCountDetail }
    >(`/inventory/counts/${encodeURIComponent(id)}/missing-lines`, token, {
      method: "POST",
    });
  },
  /** Discards an open count without a close: it is deleted with its lines (acrobot 75691, 75930). */
  discard(token: string, id: string) {
    return apiRequest<{ deleted: true; countNumber: string }>(
      `/inventory/counts/${encodeURIComponent(id)}/discard`,
      token,
      { method: "POST" },
    );
  },
  /** What a close now would do, against the stock now (card ffe35453); read only. */
  closePreview(token: string, id: string) {
    return apiRequest<InventoryCountClosePreview>(
      `/inventory/counts/${encodeURIComponent(id)}/close-preview`,
      token,
    );
  },
  apply(token: string, id: string, input: ApplyInventoryCountInput) {
    return apiRequest<InventoryCountApplyResult>(
      `/inventory/counts/${encodeURIComponent(id)}/apply`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
};

/**
 * A TÉTELES KÉSZLET-ÖSSZEVETÉS: soronként egy variáns és egy raktár.
 *
 * NEM UGYANAZ, MINT a `unasOrdersApi.checkStockReconciliation` -- az egy
 * összefoglaló riport az UNAS-rendelések oldaláról, és ma azt mutatja a
 * /keszlet-egyeztetes oldal. Ez a hívás a `inventory/reconciliation` modulé,
 * és a javító végpontok EHHEZ tartoznak.
 *
 * Mérve 2026-09-01: a két összevetés ugyanazon a néven futott a fejekben, és
 * emiatt úgy tűnt, hogy már látjuk azt, amit valójában soha nem kértünk le.
 */
export const stockItemReconciliationApi = {
  page(
    token: string,
    query: { page?: number; pageSize?: number } = {},
    signal?: AbortSignal,
  ) {
    const params = new URLSearchParams();
    if (query.page) params.set("page", String(query.page));
    if (query.pageSize) params.set("pageSize", String(query.pageSize));
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return apiRequest<StockItemReconciliationPage>(
      `/inventory/reconciliation${suffix}`,
      token,
      { signal },
    );
  },

  summary(token: string, signal?: AbortSignal) {
    return apiRequest<StockItemReconciliationSummary>(
      "/inventory/reconciliation/summary",
      token,
      { signal },
    );
  },
};

/**
 * A UNAS KESZLET-KIMENOSOR: az ot vegpont, aminek eddig NULLA fogyasztoja volt.
 *
 * A mert allapot (nautilus, 2026-09-02): a summary vegpont pontosan azt az
 * alakot adja, amit a #337-ben bekotottunk, es sem a web, sem a mobil nem hivja
 * (pozitiv kontrollal ellenorizve). Vagyis senki nem latja, hany tetel torlodik
 * es mikor ment ki utoljara keszlet -- epp azt a ket szamot, amit a summary ad.
 *
 * A TIPUSOK A DROTON ATJOVO ALAKOT irjak le, nem a szerver belso tipusait: a
 * `Date` ISO-stringkent, a `Prisma.Decimal` pedig stringkent erkezik. Ha ide a
 * szerver-oldali alakot masolnank, a kulonbseg CSENDBEN jelenne meg a
 * kepernyon (ugyanaz a csapda, mint a mobil tipus-masolatnal, 2026-09-02).
 */
export type StockSyncOutboxStatus =
  "PENDING" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "DEAD_LETTER";

export interface StockSyncOutboxSummary {
  /** Set when this server writes nothing to UNAS at all (the test server). */
  writeBlockedBy?: string | null;
  workerEnabled: boolean;
  /** `null`, ha a munkas ki van kapcsolva -- a vegpont maga donti el. */
  intervalMs: number | null;
  counts: Record<StockSyncOutboxStatus, number>;
  /** ISO idobelyeg, vagy `null`, ha meg SOHA nem ment ki keszlet. */
  lastSuccessfulPublishAt: string | null;
}

export interface StockSyncOutboxRow {
  id: string;
  variantId: string;
  warehouseId: string;
  sku: string;
  /** Decimal a szerveren, STRING a droton. */
  targetOnHand: string;
  status: StockSyncOutboxStatus;
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  resolutionNote: string | null;
  sourceProcess: string;
  sourceRecordId: string;
  createdAt: string;
  updatedAt: string;
  processedAt: string | null;
}

/**
 * A KEZI UJRAPROBALAS VALASZA NEM SOR, HANEM KET MEZO -- es ez a kulonbseg
 * eddig hamisan allt itt (`StockSyncOutboxRow`).
 *
 * A szerver `manualRetry` aga `{ retried, status }` alakot ad vissza, es a
 * `retried: false` NEM hiba: azt jelenti, hogy a sor idokozben mar kikerult a
 * FAILED/DEAD_LETTER allapotbol (a munkas elvitte, vagy valaki mas mar
 * ujraindította). Ha a hivo sornak nezi, `undefined` mezoket olvas, es a
 * kepernyon ures cellak jelennek meg hibauzenet nelkul -- pontosan az a nema
 * alak, amit ez a fajl fejleceben mar egyszer kimondtunk a `Date`/`Decimal`
 * kapcsan: a tipus a DROTON ATJOVO alakot irja le, nem azt, amit varunk.
 */
export interface StockSyncOutboxRetryResult {
  retried: boolean;
  status: StockSyncOutboxStatus;
}

/** Egy koteg feldolgozasanak merlege, ahogy az utemezo is naplozza. */
export interface StockSyncOutboxBatchSummary {
  claimed: number;
  succeeded: number;
  superseded: number;
  retried: number;
  deadLettered: number;
}

/**
 * A KEZI FUTTATASNAK HAROM KIMENETE VAN, ES A KETTO NEM-MERLEG A FONTOSABB:
 *
 *   "DISABLED"  a munkas ki van kapcsolva, tehat SEMMI nem futott le
 *   "FAILED"    a koteg hibara futott (a reszleteket a szerver naplozza)
 *   merleg      lefutott, es ennyi tetelt vitt ki
 *
 * A `"DISABLED"` azert a legfontosabb, mert az alapertelmezes: a munkas
 * kikapcsolva indul. Aki ezt sikernek mutatja, epp azt a nema allapotot
 * vezeti vissza, ami miatt ez a lap egyaltalan letezik.
 */
export type StockSyncOutboxRunResult =
  StockSyncOutboxBatchSummary | "DISABLED" | "FAILED";

const OUTBOX_BASE = "/integrations/unas/stock-sync/outbox";

export const stockSyncOutboxApi = {
  summary(token: string, signal?: AbortSignal) {
    return apiRequest<StockSyncOutboxSummary>(`${OUTBOX_BASE}/summary`, token, {
      signal,
    });
  },

  list(
    token: string,
    query: {
      status?: StockSyncOutboxStatus;
      limit?: number;
      /** A lapozás kezdete a legújabbtól számítva; nélküle az első oldal. */
      offset?: number;
    } = {},
    signal?: AbortSignal,
  ) {
    const params = new URLSearchParams();
    if (query.status) params.set("status", query.status);
    if (query.limit) params.set("limit", String(query.limit));
    if (query.offset) params.set("offset", String(query.offset));
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return apiRequest<StockSyncOutboxRow[]>(`${OUTBOX_BASE}${suffix}`, token, {
      signal,
    });
  },

  /**
   * Egy FAILED vagy DEAD_LETTER sor ujra sorba allitasa. `inventory.manage`
   * jogot igenyel, nem `view`-t: ez ujra utemez egy IRAST a UNAS fele.
   */
  retry(token: string, id: string) {
    return apiRequest<StockSyncOutboxRetryResult>(
      `${OUTBOX_BASE}/${encodeURIComponent(id)}/retry`,
      token,
      { method: "POST" },
    );
  },

  /** Egy koteg azonnali lefuttatasa, az utemezo sajat kodutjan. */
  run(token: string) {
    return apiRequest<StockSyncOutboxRunResult>(`${OUTBOX_BASE}/run`, token, {
      method: "POST",
    });
  },
};
