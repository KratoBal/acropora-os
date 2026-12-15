"use client";

import { Alert, ConfirmDialog } from "@acropora/ui";
import { uploadAccept, type SourcingItemPhoto } from "@acropora/types";
import { useState } from "react";

import { ServiceDocumentGallery } from "@/components/service/service-document-gallery";

/**
 * ONE ITEM'S PHOTOS ON THE DETAIL PAGE (beszerzes-kep, card 269fab59): what the customer asked for, as they sent it. The page loads the
 * request's photos once and hands each item its own; the calls are the page's (the gallery and this block know no address).
 */
export function SourcingItemPhotos({
  photos,
  canManage,
  onUpload,
  onRemove,
  loadThumbnail,
  loadPhoto,
}: {
  photos: readonly SourcingItemPhoto[];
  canManage: boolean;
  /** Resolves when the upload and the reload are done; a rejection's message is shown here. */
  onUpload: (files: File[]) => Promise<void>;
  onRemove: (photo: SourcingItemPhoto) => Promise<void>;
  loadThumbnail: (documentId: string) => Promise<Blob>;
  loadPhoto: (documentId: string) => Promise<Blob>;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<SourcingItemPhoto | null>(null);

  const run = async (action: () => Promise<void>, fallback: string) => {
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    }
  };

  const download = (photo: SourcingItemPhoto) =>
    void run(async () => {
      const url = URL.createObjectURL(await loadPhoto(photo.id));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = photo.fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    }, "A letöltés nem sikerült.");

  // nothing to show and nothing to add: no empty block on a read-only page
  if (!canManage && photos.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      {error ? (
        <Alert variant="danger" title="Hiba a képekkel" description={error} />
      ) : null}
      {photos.length ? (
        <ServiceDocumentGallery
          items={photos}
          loadBlob={loadThumbnail}
          onDownload={download}
          onDelete={canManage ? setToDelete : undefined}
          emptyText="Nincs kép."
        />
      ) : null}
      {canManage ? (
        <label
          className="flex h-11 w-fit cursor-pointer items-center rounded-lg border-2 border-dashed border-pilot-grey-300 px-4 text-sm text-pilot-grey-600 transition-colors focus-within:ring-2 focus-within:ring-pilot-aqua-500 hover:border-pilot-aqua-400 hover:text-pilot-aqua-700"
          aria-disabled={uploading}
        >
          {uploading ? "Feltöltés…" : "+ kép"}
          <input
            type="file"
            multiple
            accept={uploadAccept(["jpeg", "png"])}
            className="sr-only"
            disabled={uploading}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (!files.length) return;
              setUploading(true);
              void run(
                () => onUpload(files),
                "A feltöltés nem sikerült.",
              ).finally(() => setUploading(false));
            }}
          />
        </label>
      ) : null}
      <ConfirmDialog
        open={toDelete !== null}
        title="Törlöd ezt a képet?"
        consequence={
          toDelete ? `A(z) ${toDelete.fileName} lekerül a tételről.` : ""
        }
        recovery="Nem állítható vissza: csak úgy kerül vissza, ha újra feltöltöd."
        confirmLabel="Törlés"
        onConfirm={() => {
          const photo = toDelete;
          setToDelete(null);
          if (photo) void run(() => onRemove(photo), "A törlés nem sikerült.");
        }}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
