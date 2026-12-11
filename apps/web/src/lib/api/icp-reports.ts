import type { IcpReportDetail, IcpReportListResponse } from "@acropora/types";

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
};
