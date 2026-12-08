"use client";

import type { MediaCollectionView } from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { mediatarApi } from "@/lib/api/mediatar";

/**
 * A gyűjtemények listája (b4058c7e), név szerint, a pontos darabszámmal. `ready`: a válasz megérkezett VAGY elbukott (egy hiányzó lista nem
 * állíthatja meg a keresést). A `reload` a kézi jelölés és a szerkesztés után frissít, a darabszám a szerveré marad.
 */
export function useMediaCollections(
  token: string,
  enabled: boolean,
): {
  collections: MediaCollectionView[];
  ready: boolean;
  reload: () => void;
} {
  const [state, setState] = useState<{
    collections: MediaCollectionView[];
    ready: boolean;
  }>({ collections: [], ready: false });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    mediatarApi
      .collections(token, controller.signal)
      .then((collections) => {
        if (!controller.signal.aborted) setState({ collections, ready: true });
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setState((previous) => ({ ...previous, ready: true }));
      });
    return () => controller.abort();
  }, [enabled, token, tick]);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { ...state, reload };
}
