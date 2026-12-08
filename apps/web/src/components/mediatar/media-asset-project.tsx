"use client";

import Link from "next/link";
import type { MediaAssetProjectView } from "@acropora/types";
import { useEffect, useState } from "react";

import { mediatarApi } from "@/lib/api/mediatar";

/**
 * EGY KÉP PROJEKT-SORA (mediatar-projektek-s3): ha a kép egy videós projekt mappájában van (az Immich külső könyvtárán át, az útja szerint), egy sor
 * mondja meg, melyik projekté és melyik mappában, linkkel a projekt lapjára. Ha a mappa kódjához nincs projekt az OS-ben, azt mondja ki. Ahol a kép
 * egyik projekté sem (a legtöbb kép), semmi nem látszik, és a hiba sem látszik: a sor hasznos kiegészítés, nem a nagy nézet feltétele.
 */
export function MediaAssetProject({
  token,
  assetId,
}: {
  token: string;
  assetId: string;
}) {
  const [place, setPlace] = useState<MediaAssetProjectView | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setPlace(null);
    mediatarApi
      .assetProject(token, assetId, controller.signal)
      .then((view) => {
        if (!controller.signal.aborted) setPlace(view ?? null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [assetId, token]);

  if (!place) return null;
  return (
    <p
      aria-label="A kép projektje"
      className="rounded-lg border border-pilot-grey-200 bg-pilot-grey-50 px-3 py-2 text-sm text-pilot-grey-800"
    >
      {place.project ? (
        <>
          Ehhez a projekthez tartozik:{" "}
          <Link
            href={`/mediatar/projektek/${place.project.id}`}
            className="font-medium text-pilot-accent-warm-text hover:underline"
          >
            {place.project.title}
          </Link>{" "}
          <span className="text-xs text-pilot-grey-500">
            ({place.folder} mappa)
          </span>
        </>
      ) : (
        <>
          A {place.code} projekt {place.folder} mappájában van, de az OS-ben
          nincs ilyen projekt.
        </>
      )}
    </p>
  );
}
