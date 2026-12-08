"use client";

import { Alert, PilotButton } from "@acropora/ui";
import { useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";

/**
 * Egy letöltött fájl mentése a böngészőben: egy ideiglenes blob-cím. A böngésző a letöltést a `click()` UTÁN, aszinkron indítja: egy azonnal visszavont
 * cím Safariban (iOS és iPadOS-en különösen) csendben megszakíthatja a letöltést vagy üres fájlt ad (barracuda, #3319). A cím ezért néhány másodperc
 * múlva szabadul fel, nem a kattintás után rögtön; így is felszabadul, csak nem a letöltés előtt.
 */
export const BLOB_URL_LIFETIME_MS = 60_000;
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_LIFETIME_MS);
}

/**
 * EGY KÉP LETÖLTÉSE EREDETI MÉRETBEN (39bb3232; barracuda felmérése 2026-12-08, 4. szakasz). Az eredeti fájl a telefonról jön a TELJES metaadatával:
 * a felvétel helye, a készülék és gyakran a sorozatszáma, a szerző, szabad szöveg. Ezért két letöltés van:
 *  - TISZTÍTOTT másolat (mediatar.view): ugyanaz a kép, a helyadat, a készülék, a szerző és a szabad szöveg nélkül; a tájolás és a felvétel ideje marad;
 *  - ORIGINAL: az eredeti metaadattal, CSAK a mediatar.share jogúnak (OWNER és ADMIN): ott a gomb nem is jelenik meg másnak.
 * Minden letöltés naplósor (ki, melyik kép, mikor). Ha a kép nem tisztítható biztosan (pl. videó), a szerver magyar mondata látszik, és a letöltés
 * nem indul. A felismerhető arcos képnél figyelmeztet (barracuda): a vevői képeknél számít, kinek adjuk tovább.
 */
export function MediaDownloadPanel({
  token,
  assetId,
  assetType,
  canShare,
  checkFace,
}: {
  token: string;
  assetId: string;
  assetType: string;
  canShare: boolean;
  /** Is the tag screen on here (the tag vocabulary is served)? Without it the picture's tags are not asked for, so there is no face warning. */
  checkFace: boolean;
}) {
  const [busy, setBusy] = useState<"CLEANED" | "ORIGINAL" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [face, setFace] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    setSaved(null);
    setFace(false);
    if (!checkFace) return;
    mediatarApi
      .assetTags(token, assetId, controller.signal)
      .then((tags) =>
        setFace(
          tags.some(
            (tag) =>
              tag.kind === "PERSON" &&
              tag.key === "RECOGNIZABLE_FACE" &&
              !tag.rejected,
          ),
        ),
      )
      .catch(() => setFace(false));
    return () => controller.abort();
  }, [assetId, checkFace, token]);

  const take = async (variant: "CLEANED" | "ORIGINAL") => {
    setBusy(variant);
    setError(null);
    setSaved(null);
    try {
      const file = await mediatarApi.download(token, assetId, variant);
      saveBlob(file.blob, file.fileName);
      setSaved(file.fileName);
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : "A letöltés nem sikerült. Próbáld újra.",
      );
    } finally {
      setBusy(null);
    }
  };

  const video = assetType === "VIDEO";
  if (video && !canShare)
    return (
      <section
        aria-label="Letöltés"
        className="space-y-2 border-t border-pilot-grey-200 pt-3"
      >
        <h3 className="text-xs font-medium text-pilot-grey-500">Letöltés</h3>
        <p className="text-sm text-pilot-grey-600">
          Videót csak az eredetiben lehet letölteni, ahhoz megosztási jog kell.
        </p>
      </section>
    );

  return (
    <section
      aria-label="Letöltés"
      className="space-y-2 border-t border-pilot-grey-200 pt-3"
    >
      <h3 className="text-xs font-medium text-pilot-grey-500">Letöltés</h3>
      {face ? (
        <Alert
          title="Ezen a képen felismerhető arc van"
          description="Mielőtt továbbadod, gondold át, kinek és mire adhatod ki."
        />
      ) : null}
      {error ? <Alert variant="danger" title={error} /> : null}
      {video ? null : (
        <div className="space-y-1">
          <PilotButton
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void take("CLEANED")}
          >
            {busy === "CLEANED" ? "Letöltés…" : "Letöltés (tisztított)"}
          </PilotButton>
          <p className="text-xs text-pilot-grey-600">
            Teljes felbontású másolat: a helyadat, a készülék, a szerző és a
            szabad szöveg kikerül belőle.
          </p>
        </div>
      )}
      {canShare ? (
        <div className="space-y-1">
          <PilotButton
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void take("ORIGINAL")}
          >
            {busy === "ORIGINAL"
              ? "Letöltés…"
              : "Eredeti letöltése (metaadattal)"}
          </PilotButton>
          <p className="text-xs text-pilot-grey-600">
            Az eredetiben benne van a felvétel helye és a készülék adata. Csak
            olyannak add tovább, akinek ez nem baj.
          </p>
        </div>
      ) : null}
      <p className="text-xs text-pilot-grey-500">
        Minden letöltés naplóba kerül: ki, melyik kép, mikor.
      </p>
      {saved ? (
        <p role="status" className="text-sm text-pilot-grey-700">
          Letöltve: {saved}
        </p>
      ) : null}
    </section>
  );
}
