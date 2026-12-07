import type {
  TeleprompterScriptDetail,
  TeleprompterScriptInput,
  TeleprompterScriptListResponse,
} from "@acropora/types";

import { apiRequest } from "./client";

/**
 * THE PROMPTER'S TEXTS ON THE SERVER (task os-sugo-hangkovetes, acrobot 68682): the user's own, so a text typed on the computer is there
 * on the iPad and the iPhone too. The paths are written out, not assembled by a helper: the repository's route checker reads them here.
 */
export const teleprompterScriptsApi = {
  list(token: string, signal?: AbortSignal) {
    return apiRequest<TeleprompterScriptListResponse>(
      "/teleprompter-scripts",
      token,
      { signal },
    );
  },
  get(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<TeleprompterScriptDetail>(
      `/teleprompter-scripts/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  create(token: string, input: TeleprompterScriptInput) {
    return apiRequest<TeleprompterScriptDetail>(
      "/teleprompter-scripts",
      token,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  },
  update(token: string, id: string, input: TeleprompterScriptInput) {
    return apiRequest<TeleprompterScriptDetail>(
      `/teleprompter-scripts/${encodeURIComponent(id)}`,
      token,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },
  remove(token: string, id: string) {
    return apiRequest<void>(
      `/teleprompter-scripts/${encodeURIComponent(id)}`,
      token,
      { method: "DELETE" },
    );
  },
};
