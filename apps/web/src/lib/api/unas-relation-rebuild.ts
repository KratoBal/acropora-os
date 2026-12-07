import type { UnasRelationRebuildRunsResponse } from "@acropora/types";

import { apiRequest } from "./client";

export const unasRelationRebuildApi = {
  /** The runs of the relation rebuild, newest first, and the scheduler's status (read only). */
  listRuns(token: string, limit = 20, signal?: AbortSignal) {
    return apiRequest<UnasRelationRebuildRunsResponse>(
      `/integrations/unas/relation-rebuild-runs?limit=${limit}`,
      token,
      { signal },
    );
  },
};
