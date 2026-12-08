"use client";

import {
  Alert,
  Icon,
  PilotButton,
  PilotInput,
  PilotSelect,
} from "@acropora/ui";
import type {
  MediaLibraryAsset,
  MediaLibrarySearchResult,
} from "@acropora/types";
import { useEffect, useRef, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { MediaImage } from "./media-image";
import {
  OWN_PICTURES,
  effectiveAlbum,
  mediaErrorMessage,
  mediaSearchParams,
} from "./mediatar-format";
import { useMediaAlbums } from "./use-media-albums";

/**
 * EGY KÉP VÁLASZTÁSA A KÖNYVTÁRBÓL (os-mediatar-szerviz-foto): egy kis ablak, amelyből a hibajegy vagy a munkalap egy képet választ.
 * Keresés a fájlnévben (a Mediatár keresője) egy albumon belül (az első album az alapértelmezett, lásd effectiveAlbum), a találatok bélyegképei, egy kattintás választ. A választás NEM kapcsol:
 * a hívó dönt (`onPick`), az ablak csak megmutatja a könyvtárat. A már kapcsolt képek (`taken`) jelölve vannak, és nem választhatók, hogy
 * ugyanaz a kép kétszer ne kerüljön a rekordra. Az ablak csak a mediatar.view jogúnak nyílik (a gomb a hívó dolga).
 */
const PAGE = 24;

export function MediaPickerDialog({
  token,
  title,
  taken,
  onPick,
  onClose,
}: {
  token: string;
  title: string;
  /** A rekordon már rajta lévő képek azonosítói. */
  taken: ReadonlySet<string>;
  onPick: (asset: MediaLibraryAsset) => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [text, setText] = useState("");
  const [applied, setApplied] = useState("");
  const { albums, ready: albumsReady } = useMediaAlbums(token, true);
  const [chosenAlbum, setChosenAlbum] = useState("");
  const album = effectiveAlbum(chosenAlbum, albums);
  const [items, setItems] = useState<MediaLibraryAsset[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // a keresés késleltetve indul, hogy minden betű ne legyen kérés
  useEffect(() => {
    const timer = setTimeout(() => {
      setApplied(text.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    // az alapértelmezett album ismerete nélkül nem indul keresés (egy album nélküli kérés egy nem tulajdonos fiókon üres)
    if (!albumsReady) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const query = mediaSearchParams(
      {
        text: applied,
        type: "",
        takenAfter: "",
        takenBefore: "",
        city: "",
        album,
        tags: "",
      },
      page,
    );
    query.set("size", String(PAGE));
    mediatarApi
      .search(token, query, controller.signal)
      .then((result: MediaLibrarySearchResult) => {
        if (controller.signal.aborted) return;
        setItems((old) =>
          page === 1 ? result.items : [...old, ...result.items],
        );
        setNext(result.nextPage);
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          mediaErrorMessage(cause instanceof ApiError ? cause.code : undefined),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [album, albumsReady, applied, page, token]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-3xl flex-col gap-3 overflow-auto rounded-2xl bg-white p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-pilot-grey-900">
            {title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Bezárás"
            className="cursor-pointer rounded-md p-1 text-pilot-grey-600 hover:bg-pilot-grey-100"
          >
            <Icon name="x" size={18} />
          </button>
        </div>
        {albums.length ? (
          <PilotSelect
            chevron
            aria-label="Album"
            value={album}
            onChange={(value) => {
              setChosenAlbum(value);
              setPage(1);
            }}
            className="[&_select]:h-10"
          >
            {albums.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.assetCount})
              </option>
            ))}
            <option value={OWN_PICTURES}>Saját képek (albumon kívül)</option>
          </PilotSelect>
        ) : null}
        <PilotInput
          aria-label="Keresés a fájlnévben"
          value={text}
          onChange={setText}
          leadingIcon={<Icon name="search" size={17} />}
          placeholder="Keresés a fájlnévben…"
          className="h-10"
        />
        {error ? <Alert variant="danger" title={error} /> : null}
        {!loading && !error && items.length === 0 ? (
          <p className="text-sm text-pilot-grey-500">Nincs találat.</p>
        ) : null}
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {items.map((asset) => {
            const already = taken.has(asset.id);
            return (
              <li key={asset.id}>
                <button
                  type="button"
                  disabled={already}
                  onClick={() => onPick(asset)}
                  aria-label={
                    already
                      ? `${asset.fileName}, már kapcsolva`
                      : `${asset.fileName}, kiválasztás`
                  }
                  className="block w-full cursor-pointer overflow-hidden rounded-xl border border-pilot-grey-200 text-left hover:border-pilot-aqua-400 disabled:cursor-default disabled:opacity-50"
                >
                  <MediaImage
                    token={token}
                    assetId={asset.id}
                    size="thumbnail"
                    alt={asset.description ?? asset.fileName}
                    className="aspect-[4/3] w-full object-cover"
                    badge={asset.type === "VIDEO" ? "Videó" : null}
                  />
                  <p className="truncate px-2 py-1 text-xs text-pilot-grey-900">
                    {asset.fileName}
                  </p>
                  {already ? (
                    <p className="px-2 pb-1 text-xs text-pilot-grey-500">
                      Már kapcsolva
                    </p>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
        {next !== null ? (
          <PilotButton
            variant="secondary"
            disabled={loading}
            onClick={() => setPage(next)}
          >
            Több kép
          </PilotButton>
        ) : null}
      </div>
    </div>
  );
}
