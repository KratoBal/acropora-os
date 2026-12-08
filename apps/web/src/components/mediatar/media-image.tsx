"use client";

import type { MediaLibraryThumbnailSize } from "@acropora/types";
import { useEffect, useRef, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";

/**
 * A FRISSEN FELTÖLTÖTT KÉP VÁRAKOZÁSA (56d7a410): az Immich a bélyegképet a feltöltés után készíti el, addig 404-et ad. Ilyenkor
 * a csempe „Előnézet készül…” állapotban vár, és ennyi idő múlva újrakér; a végén, ha még mindig nincs, a szokásos hiba.
 */
export const FRESH_RETRY_DELAYS_MS = [1500, 3000, 5000, 8000] as const;

/**
 * EGY KÉP: a tartalmát a lap saját hitelesítésével tölti be blob-címbe (egy `<img src>` nem tud fejlécet küldeni), és csak akkor,
 * amikor a kép a képernyő közelébe ér, hogy egy 48 képes lap ne induljon el 48 kéréssel egyszerre. Ahol nincs
 * IntersectionObserver (teszt), azonnal tölt.
 */
export function MediaImage({
  token,
  assetId,
  linkId,
  size,
  alt,
  className,
  badge,
  fresh = false,
}: {
  token: string;
  assetId: string;
  /** A kapcsolt kép a KAPCSOLATON át kéri a bélyegképét (a szerviz-kapcsolat: a mediatar.view nélküli szervizes is látja); csak `thumbnail` méretben. */
  linkId?: string;
  size: MediaLibraryThumbnailSize;
  alt: string;
  className?: string;
  badge?: string | null;
  /** A kép most került fel (`isFreshUpload`): a 404 nem hiba, hanem egy még el nem készült bélyegkép. */
  fresh?: boolean;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // how many times a fresh picture's thumbnail was asked again; a change runs the loading effect once more
  const [attempt, setAttempt] = useState(0);
  const [processing, setProcessing] = useState(false);

  useEffect(() => {
    if (near || !box.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    const controller = new AbortController();
    let made: string | null = null;
    // another picture (or size) starts blank: the address of the previous one was revoked by the cleanup, so showing it would be a broken image
    setUrl(null);
    setFailed(false);
    let retry: ReturnType<typeof setTimeout> | undefined;
    (linkId
      ? mediatarApi.linkThumbnail(token, linkId, controller.signal)
      : mediatarApi.thumbnail(token, assetId, size, controller.signal)
    )
      .then((blob) => {
        if (controller.signal.aborted) return;
        made = URL.createObjectURL(blob);
        setProcessing(false);
        setUrl(made);
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        const delay = FRESH_RETRY_DELAYS_MS[attempt];
        if (
          fresh &&
          cause instanceof ApiError &&
          cause.status === 404 &&
          delay !== undefined
        ) {
          setProcessing(true);
          retry = setTimeout(() => setAttempt((n) => n + 1), delay);
          return;
        }
        setProcessing(false);
        setFailed(true);
      });
    return () => {
      controller.abort();
      if (retry) clearTimeout(retry);
      if (made) URL.revokeObjectURL(made);
    };
  }, [assetId, attempt, fresh, linkId, near, size, token]);

  // another picture starts its own count
  useEffect(() => {
    setAttempt(0);
    setProcessing(false);
  }, [assetId, size]);

  return (
    <div ref={box} className="relative bg-pilot-grey-100">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={alt} className={className} />
      ) : (
        <div
          aria-busy={!failed}
          className={`${className ?? ""} flex items-center justify-center text-xs text-pilot-grey-500 ${failed ? "" : "animate-pulse"}`}
        >
          {failed
            ? "A kép nem tölthető be"
            : processing
              ? "Előnézet készül…"
              : null}
        </div>
      )}
      {badge ? (
        <span className="absolute bottom-2 left-2 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white">
          {badge}
        </span>
      ) : null}
    </div>
  );
}
