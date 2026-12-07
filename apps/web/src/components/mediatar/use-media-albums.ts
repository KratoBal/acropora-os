"use client";

import type { MediaLibraryAlbum } from "@acropora/types";
import { useEffect, useState } from "react";

import { mediatarApi } from "@/lib/api/mediatar";

/**
 * A könyvtár albumai az album-választóhoz. `ready` akkor igaz, amikor a válasz megérkezett VAGY elbukott: az alapértelmezett album
 * ismerete nélkül a keresés még nem indulhat (különben egy üres, album nélküli kérés villanna fel az első találat előtt). Ha a lista
 * nem jön, az album-lista üres, és a keresés a saját képeken megy, mint azelőtt.
 */
export function useMediaAlbums(
  token: string,
  enabled: boolean,
): { albums: MediaLibraryAlbum[]; ready: boolean } {
  const [state, setState] = useState<{
    albums: MediaLibraryAlbum[];
    ready: boolean;
  }>({ albums: [], ready: false });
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
        setState({ albums: [], ready: true });
      });
    return () => controller.abort();
  }, [enabled, token]);
  return state;
}
