import type {
  StockCorrectionRequest,
  StockCorrectionResult,
  StockCorrectionView,
} from "@acropora/types";

import { apiRequest } from "./client";

/** One variant's stock set by hand in the main warehouse (card f4ee9eb6). */
export const stockCorrectionApi = {
  view(token: string, productId: string) {
    return apiRequest<StockCorrectionView>(
      `/inventory/stock-corrections?productId=${encodeURIComponent(productId)}`,
      token,
    );
  },
  correct(token: string, body: StockCorrectionRequest) {
    return apiRequest<StockCorrectionResult>(
      "/inventory/stock-corrections",
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
  },
};
