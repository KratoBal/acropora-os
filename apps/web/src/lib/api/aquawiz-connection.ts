import type {
  AquaWizConnectionUpdateInput,
  AquaWizConnectionView,
  AquaWizSyncStatusView,
  AquaWizTargetAquarium,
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
  /** The aquariums the import may be pointed at: the settings right is enough, and no read of a customer's aquarium is logged. */
  targetAquariums(token: string, signal?: AbortSignal) {
    return apiRequest<AquaWizTargetAquarium[]>(
      "/integrations/aquawiz/connection/aquariums",
      token,
      { signal },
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
