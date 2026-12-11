"use client";

import { Alert, PilotButton } from "@acropora/ui";
import type {
  MediaLibraryAsset,
  MediaProjectLibraryFolder,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { MediaImage } from "./media-image";
import { formatDuration, formatTaken, isFreshUpload } from "./mediatar-format";
import { projectErrorMessage } from "./media-projects-format";

const PAGE_SIZE = 24;

/**
 * A PROJEKT EGY KÖNYVTÁRI MAPPÁJÁNAK KÉPEI (mediatar-projektek-s3): bélyegképek az Immichből (a külső könyvtáron át, az útjuk szerint), kattintásra a
 * megszokott nagy nézet; a legújabb elöl, a „Több betöltése” a következő oldalt fűzi hozzá. Az OS a mappát nem írja: ami itt látszik, azt a NAS-on
 * kell a mappába tenni, és az Immich olvassa be. A `skipped` a találatok közül kihagyottak száma (nem ennek a projektnek a mappájában vannak): kimondjuk.
 * A render-mappában mindegyik képen ott a „közzétett” jelölés (kézzel, nem a fájlnév alapján).
 */
export function MediaProjectAssets({
  token,
  projectId,
  folder,
  title,
  description,
  publishedAssetId,
  busy,
  onOpen,
  onMarkPublished,
}: {
  token: string;
  projectId: string;
  folder: MediaProjectLibraryFolder;
  title: string;
  description: string;
  /** Csak a render-mappában: melyik kép a közzétett (a projekt jelölése). */
  publishedAssetId?: string | null;
  busy?: boolean;
  onOpen: (asset: MediaLibraryAsset) => void;
  /** Csak a render-mappában: a kép jelölése közzétettnek, vagy a jelölés levétele (null). */
  onMarkPublished?: (assetId: string | null) => void;
}) {
  const [items, setItems] = useState<MediaLibraryAsset[] | null>(null);
  const [total, setTotal] = useState(0);
  // the library counts a path search only up to the page it gave (exact on the last page): the label must not state a total it does not know
  const [totalExact, setTotalExact] = useState(true);
  const [skipped, setSkipped] = useState(0);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(
    async (page: number, signal?: AbortSignal) => {
      try {
        const result = await mediatarApi.projectAssets(
          token,
          projectId,
          new URLSearchParams({
            folder,
            page: String(page),
            size: String(PAGE_SIZE),
          }),
          signal,
        );
        setItems((previous) =>
          page === 1 ? result.items : [...(previous ?? []), ...result.items],
        );
        setTotal(result.total);
        setTotalExact(result.totalIsExact);
        setSkipped((previous) =>
          page === 1 ? result.skipped : previous + result.skipped,
        );
        setNextPage(result.nextPage);
        setError(null);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError
            ? projectErrorMessage(cause.status, cause.code)
            : projectErrorMessage(null),
        );
      }
    },
    [folder, projectId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    setItems(null);
    void load(1, controller.signal);
    return () => controller.abort();
  }, [load]);

  const more = async () => {
    if (nextPage === null) return;
    setLoadingMore(true);
    await load(nextPage);
    setLoadingMore(false);
  };

  return (
    <section
      aria-label={title}
      className="space-y-3 rounded-2xl border border-pilot-grey-200 bg-white p-5"
    >
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          {title}
          {items ? (
            <span className="ml-2 text-xs font-normal text-pilot-grey-500">
              {fileCountText(total, totalExact)}
            </span>
          ) : null}
        </h2>
        <p className="text-xs text-pilot-grey-500">{description}</p>
      </div>
      {error ? (
        <Alert
          variant="danger"
          title={error}
          action={
            <PilotButton variant="secondary" onClick={() => void load(1)}>
              Újrapróbálás
            </PilotButton>
          }
        />
      ) : null}
      {!items && !error ? (
        <p className="text-sm text-pilot-grey-500">Betöltés…</p>
      ) : null}
      {items && items.length === 0 && !error ? (
        <p className="text-sm text-pilot-grey-500">
          Ebben a mappában még nincs fájl, amit a könyvtár lát. A fájlokat a
          NAS-on a(z) {folder} mappába kell tenni, az Immich onnan olvassa be.
        </p>
      ) : null}
      {items && items.length > 0 ? (
        <ul
          aria-label={`${title}: a mappa fájljai`}
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
        >
          {items.map((asset) => {
            const published = publishedAssetId === asset.id;
            return (
              <li key={asset.id} className="space-y-1">
                <button
                  type="button"
                  onClick={() => onOpen(asset)}
                  aria-label={`${asset.fileName}, megnyitás`}
                  className="group block w-full cursor-pointer overflow-hidden rounded-xl border border-pilot-grey-200 bg-white text-left hover:border-pilot-grey-400 focus-visible:outline focus-visible:outline-2"
                >
                  <MediaImage
                    token={token}
                    assetId={asset.id}
                    size="thumbnail"
                    alt=""
                    fresh={isFreshUpload(asset.fileName)}
                    className="aspect-[4/3] w-full object-cover"
                    badge={
                      asset.type === "VIDEO"
                        ? `▶ ${formatDuration(asset.durationMs)}`.trim()
                        : null
                    }
                  />
                  <div className="px-3 py-2">
                    <div className="truncate text-sm font-medium text-pilot-grey-900">
                      {asset.fileName}
                    </div>
                    <div className="text-xs text-pilot-grey-500">
                      {formatTaken(asset.takenAt)}
                    </div>
                  </div>
                </button>
                {onMarkPublished ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {published ? (
                      <span className="rounded-full border border-pilot-grey-200 bg-pilot-grey-50 px-2 py-0.5 text-xs font-medium text-pilot-grey-900">
                        Közzétett render
                      </span>
                    ) : null}
                    <PilotButton
                      variant="secondary"
                      disabled={busy}
                      aria-label={`${published ? "Jelölés levétele" : "Közzétettnek jelölöm"}: ${asset.fileName}`}
                      onClick={() =>
                        onMarkPublished(published ? null : asset.id)
                      }
                    >
                      {published ? "Jelölés levétele" : "Közzétettnek jelölöm"}
                    </PilotButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {skipped > 0 ? (
        <p className="text-xs text-pilot-grey-500">
          A könyvtár {skipped.toLocaleString("hu-HU")} találatát kihagytuk: nem
          ennek a projektnek a mappájában vannak.
        </p>
      ) : null}
      {nextPage !== null ? (
        <PilotButton
          variant="secondary"
          disabled={loadingMore}
          onClick={() => void more()}
        >
          Több betöltése
        </PilotButton>
      ) : null}
    </section>
  );
}

/**
 * A FÁJLSZÁM FELIRATA (task os-mediatar-projekt-fajlszam, kártya 4ddd7996): a könyvtár útvonal-keresése a végösszeget csak az utolsó
 * oldalon tudja, addig a már látott fájlok számát adja. A felirat ezt nem nevezi végösszegnek („legalább 24 fájl”), ahogy a keresési
 * oldal lapozója sem (#3414).
 */
export function fileCountText(total: number, exact: boolean): string {
  const count = total.toLocaleString("hu-HU");
  return exact ? `${count} fájl` : `legalább ${count} fájl`;
}
