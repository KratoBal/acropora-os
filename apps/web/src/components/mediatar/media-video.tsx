"use client";

import { Alert } from "@acropora/ui";
import { useEffect, useState } from "react";

import { mediatarApi } from "@/lib/api/mediatar";
import { MediaImage } from "./media-image";

type VideoState = "checking" | "ready" | "not_transcoded" | "failed";

/**
 * EGY VIDEÓ A NAGY ELŐNÉZETBEN (task os-mediatar-video-lejatszas). Előbb megkérdezi, lejátszható-e (`videoAvailability`, két bájt); ha
 * igen, a böngésző saját lejátszója játssza, a szerver Range-válaszaival tekerhető (iPhone Safari is: `playsInline`). Ha a fotótárnak még
 * nincs böngészőben lejátszható változata (409), vagy a lejátszás nem indul, nem hibaoldal jön: az előnézeti kép marad, alatta egy mondat.
 */
export function MediaVideo({
  token,
  assetId,
  alt,
  className,
}: {
  token: string;
  assetId: string;
  alt: string;
  className?: string;
}) {
  const [state, setState] = useState<VideoState>("checking");

  useEffect(() => {
    const controller = new AbortController();
    setState("checking");
    mediatarApi
      .videoAvailability(token, assetId, controller.signal)
      .then(setState)
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setState("failed");
      });
    return () => controller.abort();
  }, [assetId, token]);

  if (state === "ready")
    return (
      <video
        key={assetId}
        controls
        playsInline
        preload="metadata"
        src={mediatarApi.videoUrl(assetId)}
        aria-label={alt}
        onError={() => setState("failed")}
        className={className}
      />
    );

  return (
    <div className="space-y-2">
      <MediaImage
        token={token}
        assetId={assetId}
        size="preview"
        alt={alt}
        className={className}
      />
      {state === "not_transcoded" ? (
        <Alert
          title="A videónak még nincs böngészőben lejátszható változata"
          description="A fotótár még átkódolja, vagy ehhez a fájlhoz nem készít ilyet (például egy kamera ProRes vagy BRAW eredetijéhez). Addig az előnézeti kép látszik."
        />
      ) : state === "failed" ? (
        <Alert
          variant="danger"
          title="A videó most nem játszható le"
          description="Próbáld újra egy perc múlva; ha nem megy, a letöltéssel megnyitható."
        />
      ) : null}
    </div>
  );
}
