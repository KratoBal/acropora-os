import type {
  IcpLetterView,
  IcpReportDetail,
  IcpReportListResponse,
} from "@acropora/types";

import { apiRequest } from "./client";

/**
 * AZ ICP MENÜ (kártya 8c0f2138). A címek kiírva állnak, nem helperrel összerakva: a repó útvonal-mérője
 * (`mobile-api-routes.spec.ts`) a kliensfájlokból olvassa ki őket.
 */
export const icpReportsApi = {
  list(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<IcpReportListResponse>(`/icp-reports?${query}`, token, {
      signal,
    });
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<IcpReportDetail>(
      `/icp-reports/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  requestLetter(token: string, id: string) {
    return apiRequest<IcpLetterView>(
      `/icp-reports/${encodeURIComponent(id)}/letter/request`,
      token,
      { method: "POST" },
    );
  },
  saveLetter(
    token: string,
    id: string,
    body: { text: string; expectedUpdatedAt: string },
  ) {
    return apiRequest<IcpLetterView>(
      `/icp-reports/${encodeURIComponent(id)}/letter`,
      token,
      { method: "PATCH", body: JSON.stringify(body) },
    );
  },
  approveLetter(
    token: string,
    id: string,
    body: { expectedUpdatedAt: string },
  ) {
    return apiRequest<IcpLetterView>(
      `/icp-reports/${encodeURIComponent(id)}/letter/approve`,
      token,
      { method: "POST", body: JSON.stringify(body) },
    );
  },
};
