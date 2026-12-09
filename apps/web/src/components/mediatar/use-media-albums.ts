"use client";

import type { MediaLibraryAlbum } from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { mediatarApi } from "@/lib/api/mediatar";

/**
 * A könyvtár albumai az album-választóhoz. `ready` akkor igaz, amikor a válasz megérkezett VAGY elbukott: az alapértelmezett album
 * ismerete nélkül a keresés még nem indulhat (különben egy üres, album nélküli kérés villanna fel az első találat előtt). Ha a lista
 * nem jön, az album-lista üres, és a keresés a saját képeken megy, mint azelőtt. A `reload` feltöltés után frissít (a darabszám és az
 * alapértelmezett album is ebből jön); közben a régi lista marad, a `ready` nem esik vissza.
 */
export function useMediaAlbums(
  token: string,
  enabled: boolean,
): { albums: MediaLibraryAlbum[]; ready: boolean; reload: () => void } {
  const [state, setState] = useState<{
    albums: MediaLibraryAlbum[];
    ready: boolean;
  }>({ albums: [], ready: false });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    mediatarApi
      .albums(token, controller.signal)
      .then((albums) => {
        if (!controller.signal.aborted) setState({ albums, ready: true });
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setState((current) =>
          current.ready ? current : { albums: [], ready: true },
        );
      });
    return () => controller.abort();
  }, [enabled, token, tick]);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { ...state, reload };
}
