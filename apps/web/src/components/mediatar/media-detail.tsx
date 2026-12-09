"use client";

import { Alert, Icon } from "@acropora/ui";
import type { MediaLibraryAsset, MediaTagVocabulary } from "@acropora/types";
import { useEffect, useRef } from "react";

import { MediaAssetLinks } from "./media-asset-links";
import { MediaAssetProject } from "./media-asset-project";
import { MediaCollectionPanel } from "./media-collection-panel";
import { MediaDownloadPanel } from "./media-download-panel";
import { MediaImage } from "./media-image";
import { MediaSharePanel } from "./media-share-panel";
import { MediaTagsPanel } from "./media-tags-panel";
import { MediaVideo } from "./media-video";
import {
  formatDuration,
  formatFileSize,
  formatTaken,
  isFreshUpload,
} from "./mediatar-format";

/** Egy kép megnyitva: nagyobb előnézet és az adatai. Esc és a háttér zár; a fájl az Immichben marad. */
export function MediaDetail({
  token,
  asset,
  canManage,
  vocabulary,
  canTag,
  canShare,
  onCollectionsChanged,
  onClose,
  onPrevious,
  onNext,
}: {
  token: string;
  asset: MediaLibraryAsset;
  canManage: boolean;
  vocabulary: MediaTagVocabulary | null;
  canTag: boolean;
  canShare: boolean;
  onCollectionsChanged: () => void;
  onClose: () => void;
  /** Az előző és a következő kép a szűrt találatok sorrendjében; hiányzik, ha nincs ilyen. */
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // a question opened over this dialog (detaching a link) answers its own keys: only the topmost dialog acts
      if (document.querySelectorAll('[role="dialog"]').length > 1) return;
      if (event.key === "Escape") onClose();
      // the arrows page the pictures, except while typing (a tag field, a note)
      // the target can be the document itself (no element was focused), which has no closest()
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "ArrowLeft" && onPrevious) {
        event.preventDefault();
        onPrevious();
      } else if (event.key === "ArrowRight" && onNext) {
        event.preventDefault();
        onNext();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, onPrevious, onNext]);

  const rows: [string, string][] = [
    ["Fájlnév", asset.fileName],
    ["Készült", formatTaken(asset.takenAt)],
    [
      "Méret",
      asset.width && asset.height ? `${asset.width} × ${asset.height}` : "",
    ],
    ["Fájlméret", formatFileSize(asset.fileSizeBytes)],
    ["Hossz", formatDuration(asset.durationMs)],
    ["Hely", [asset.city, asset.country].filter(Boolean).join(", ")],
    ["Leírás", asset.description ?? ""],
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={asset.fileName}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-5xl flex-col gap-4 overflow-auto rounded-2xl bg-white p-4 md:flex-row"
      >
        <div className="min-w-0 flex-[2_1_0%]">
          {asset.type === "VIDEO" ? (
            // a video plays here (task os-mediatar-video-lejatszas); without a playable copy its preview picture stays, with a line
            <MediaVideo
              token={token}
              assetId={asset.id}
              alt={asset.description ?? asset.fileName}
              className="max-h-[70vh] w-full rounded-lg bg-black object-contain"
            />
          ) : (
            <MediaImage
              token={token}
              assetId={asset.id}
              size="preview"
              alt={asset.description ?? asset.fileName}
              fresh={isFreshUpload(asset.fileName)}
              className="max-h-[70vh] w-full rounded-lg object-contain"
            />
          )}
        </div>
        <div className="min-w-[240px] flex-[1_1_0%] space-y-3">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-base font-semibold text-pilot-grey-900">
              {asset.type === "VIDEO" ? "Videó" : "Fotó"}
            </h2>
            <div className="ml-auto flex gap-1">
              <button
                type="button"
                onClick={onPrevious}
                disabled={!onPrevious}
                aria-label="Előző kép"
                className="cursor-pointer rounded-md p-1 text-pilot-grey-600 hover:bg-pilot-grey-100 disabled:cursor-default disabled:opacity-40"
              >
                <Icon name="chevron-left" size={18} />
              </button>
              <button
                type="button"
                onClick={onNext}
                disabled={!onNext}
                aria-label="Következő kép"
                className="cursor-pointer rounded-md p-1 text-pilot-grey-600 hover:bg-pilot-grey-100 disabled:cursor-default disabled:opacity-40"
              >
                <Icon name="chevron-left" size={18} className="rotate-180" />
              </button>
            </div>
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
          {asset.isOffline ? (
            <Alert
              variant="danger"
              title="A fájl most nem érhető el az Immichben"
              description="Az Immich felsorolja, de nem találja a lemezen (a NAS megosztása nincs csatolva, vagy a fájlt áthelyezték)."
            />
          ) : null}
          <dl className="space-y-2 text-sm">
            {rows
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-pilot-grey-500">{label}</dt>
                  <dd className="break-words text-pilot-grey-900">{value}</dd>
                </div>
              ))}
          </dl>
          <MediaAssetProject token={token} assetId={asset.id} />
          <MediaDownloadPanel
            token={token}
            assetId={asset.id}
            assetType={asset.type}
            canShare={canShare}
            checkFace={vocabulary !== null}
          />
          {vocabulary ? (
            <MediaTagsPanel
              token={token}
              assetId={asset.id}
              assetType={asset.type}
              vocabulary={vocabulary}
              canTag={canTag}
            />
          ) : null}
          {vocabulary ? (
            <MediaCollectionPanel
              token={token}
              assetId={asset.id}
              canTag={canTag}
              onChanged={onCollectionsChanged}
            />
          ) : null}
          {canShare ? (
            <MediaSharePanel token={token} assetId={asset.id} />
          ) : null}
          <MediaAssetLinks
            token={token}
            assetId={asset.id}
            canManage={canManage}
          />
        </div>
      </div>
    </div>
  );
}
