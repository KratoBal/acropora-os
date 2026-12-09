import type { MediaLibraryAssetType } from "@acropora/types";

import { API_PREFIX } from "./api-prefix";
import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";

/** What the OS still keeps of a picture the library no longer shows (barracuda on #3349). */
export interface MediaErasureTraces {
  fileName: string | null;
  facts: number;
  tags: number;
  runs: number;
  links: number;
  albumSightings: number;
  missing: number;
  shareLinks: number;
}

/**
 * One picture as the erasure preview shows it (card e3c2977b). Shown: enough to recognise it, its thumbnail comes by this id. Not shown:
 * the library no longer shows it, but the OS keeps traces of it, and those are erased too.
 */
export type MediaErasurePreviewAsset =
  | {
      id: string;
      shown: true;
      fileName: string;
      type: MediaLibraryAssetType;
      takenAt: string;
    }
  | { id: string; shown: false; traces: MediaErasureTraces };

export interface MediaErasurePreview {
  assets: MediaErasurePreviewAsset[];
  /** The request carries this back: it goes only for the pictures the preview showed. */
  confirmHash: string;
}

/** The preview's answer: the pictures, or the ids the library does not show (422 unknown_assets). */
export type MediaErasurePreviewResult =
  | { kind: "ok"; preview: MediaErasurePreview }
  | { kind: "unknown"; unknownAssetIds: string[] };

export interface MediaErasureRequestView {
  id: string;
  reference: string;
  assetIds: string[];
  requestedAt: string;
  linksRevoked: string[];
  linksFailed: string[];
  immichStepDueAt: string;
}

export interface MediaErasureRecord {
  id: string;
  reference: string;
  assetIds: string[];
  requestedAt: string;
  immichStepDueAt: string;
  state: "waiting_in_immich" | "done";
  overdue: boolean;
  immichDoneAt: string | null;
  linksPending: string[];
  linksRevoked: string[];
  linksFailed: string[];
  answer: {
    backupNote: string | null;
    aiNote: string | null;
    complete: boolean;
  };
}

/**
 * A MEDIATÁR TÖRLÉSI KÉRÉSEI (os-mediatar-eltunt-kepek PR 3, a képernyő: kártya e3c2977b). A címek kiírva állnak (a repó
 * útvonal-mérője a kliens-fájlokból olvassa ki őket). Az előnézet nyers `fetch`: a 422 válasz azonosítóit a közös hibaosztály nem
 * hozza át, és épp azokat kell megmutatni.
 */
export const mediaErasureApi = {
  async preview(
    token: string,
    assetIds: readonly string[],
  ): Promise<MediaErasurePreviewResult> {
    const response = await fetch(
      `${API_PREFIX}/mediatar/erasure-requests/preview`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: {
          ...apiAuthHeaders(token, "POST"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ assetIds }),
      },
    );
    if (response.status === 422) {
      const body = (await response
        .clone()
        .json()
        .catch(() => null)) as {
        code?: unknown;
        unknownAssetIds?: unknown;
      } | null;
      if (
        body?.code === "unknown_assets" &&
        Array.isArray(body.unknownAssetIds)
      )
        return {
          kind: "unknown",
          unknownAssetIds: body.unknownAssetIds.filter(
            (id): id is string => typeof id === "string",
          ),
        };
    }
    if (!response.ok) throw await apiErrorOf(response);
    return {
      kind: "ok",
      preview: (await response.json()) as MediaErasurePreview,
    };
  },
  request(
    token: string,
    input: { assetIds: string[]; reference: string; confirmHash: string },
  ) {
    return apiRequest<MediaErasureRequestView>(
      "/mediatar/erasure-requests",
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  list(token: string, signal?: AbortSignal) {
    return apiRequest<MediaErasureRecord[]>(
      "/mediatar/erasure-requests",
      token,
      { signal },
    );
  },
  immichDone(token: string, requestId: string) {
    return apiRequest<MediaErasureRecord>(
      `/mediatar/erasure-requests/${encodeURIComponent(requestId)}/immich-done`,
      token,
      { method: "POST" },
    );
  },
};
