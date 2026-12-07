import type {
  MediaLibrarySearchResult,
  MediaLibraryStatus,
  MediaLibraryThumbnailSize,
  MediaLinkCreateInput,
  MediaLinkSubjectType,
  MediaLinkView,
} from "@acropora/types";

import { API_PREFIX } from "./api-prefix";
import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";

/**
 * A MEDIATÁR (os-mediatar-menu, 2. szelet). A címek kiírva állnak, nem helperrel összerakva: a repó útvonal-mérője
 * (`mobile-api-routes.spec.ts`) a kliens-fájlokból olvassa ki őket. A képek bájtjai nem JSON-ként jönnek: a fejléces
 * hitelesítéssel töltjük be őket, és a hívó blob-címet készít belőlük (egy `<img src>` nem tud fejlécet küldeni).
 */
export const mediatarApi = {
  status(token: string, signal?: AbortSignal) {
    return apiRequest<MediaLibraryStatus>("/mediatar/status", token, {
      signal,
    });
  },
  search(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<MediaLibrarySearchResult>(
      `/mediatar/search?${query}`,
      token,
      { signal },
    );
  },
  /** A rekord képei (a termék kapcsolt képei), legújabb elöl. */
  links(
    token: string,
    subjectType: MediaLinkSubjectType,
    subjectId: string,
    signal?: AbortSignal,
  ) {
    const query = new URLSearchParams({ subjectType, subjectId });
    return apiRequest<MediaLinkView[]>(`/mediatar/links?${query}`, token, {
      signal,
    });
  },
  /** Egy kép kapcsolatai: hova van már kapcsolva. */
  assetLinks(token: string, assetId: string, signal?: AbortSignal) {
    return apiRequest<MediaLinkView[]>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/links`,
      token,
      { signal },
    );
  },
  createLink(token: string, input: MediaLinkCreateInput) {
    return apiRequest<{ link: MediaLinkView; created: boolean }>(
      "/mediatar/links",
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  removeLink(token: string, linkId: string) {
    return apiRequest<{ ok: true }>(
      `/mediatar/links/${encodeURIComponent(linkId)}`,
      token,
      { method: "DELETE" },
    );
  },
  async thumbnail(
    token: string,
    assetId: string,
    size: MediaLibraryThumbnailSize,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/mediatar/assets/${encodeURIComponent(assetId)}/thumbnail?size=${size}`,
      {
        credentials: "same-origin",
        headers: apiAuthHeaders(token),
        signal,
      },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
};
