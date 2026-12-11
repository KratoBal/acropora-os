import type {
  AquaWizConnectionUpdateInput,
  AquaWizConnectionView,
  AquaWizSyncStatusView,
} from "@acropora/types";

import { apiRequest } from "./client";

export const aquawizConnectionApi = {
  get(token: string, signal?: AbortSignal) {
    return apiRequest<AquaWizConnectionView>(
      "/integrations/aquawiz/connection",
      token,
      { signal },
    );
  },
  /** A partial update: a key that is absent is left as it is; an empty or absent password keeps the stored one. */
  update(token: string, input: AquaWizConnectionUpdateInput) {
    return apiRequest<AquaWizConnectionView>(
      "/integrations/aquawiz/connection",
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  clearPassword(token: string) {
    return apiRequest<AquaWizConnectionView>(
      "/integrations/aquawiz/connection/password",
      token,
      { method: "DELETE" },
    );
  },
  syncStatus(token: string, signal?: AbortSignal) {
    return apiRequest<AquaWizSyncStatusView>(
      "/integrations/aquawiz/sync",
      token,
      { signal },
    );
  },
};
