"use client";
import type {
  TeleprompterScriptDetail,
  TeleprompterScriptInput,
  TeleprompterScriptSummary,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/api/client";
import { teleprompterScriptsApi } from "@/lib/api/teleprompter-scripts";

const errorText = (cause: unknown, fallback: string) =>
  cause instanceof ApiError ? cause.message : fallback;

/**
 * THE USER'S SAVED PROMPTER TEXTS (task os-sugo-hangkovetes, acrobot 68682): the list from the server, and opening, saving and deleting
 * one. The list is refreshed after every change, so the computer, the iPad and the iPhone show the same after a reload.
 */
export function useScriptLibrary(token: string, enabled: boolean) {
  const [items, setItems] = useState<TeleprompterScriptSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      setItems((await teleprompterScriptsApi.list(token)).items);
      setError(null);
    } catch (cause) {
      setError(errorText(cause, "A mentett szövegek nem töltődtek be."));
    } finally {
      setLoading(false);
    }
  }, [token, enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const open = useCallback(
    async (id: string): Promise<TeleprompterScriptDetail | null> => {
      try {
        const found = await teleprompterScriptsApi.get(token, id);
        setError(null);
        return found;
      } catch (cause) {
        setError(errorText(cause, "A szöveg nem nyílt meg."));
        return null;
      }
    },
    [token],
  );

  /** A new text without an id, an update with one; the list is refreshed either way. */
  const save = useCallback(
    async (
      id: string | null,
      input: TeleprompterScriptInput,
    ): Promise<TeleprompterScriptDetail | null> => {
      try {
        const saved = id
          ? await teleprompterScriptsApi.update(token, id, input)
          : await teleprompterScriptsApi.create(token, input);
        setError(null);
        await refresh();
        return saved;
      } catch (cause) {
        setError(errorText(cause, "A mentés nem sikerült."));
        return null;
      }
    },
    [token, refresh],
  );

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        await teleprompterScriptsApi.remove(token, id);
        setError(null);
        await refresh();
        return true;
      } catch (cause) {
        setError(errorText(cause, "A törlés nem sikerült."));
        return false;
      }
    },
    [token, refresh],
  );

  return { items, loading, error, open, save, remove };
}
