"use client";

import { Alert, ConfirmDialog } from "@acropora/ui";
import {
  uploadAccept,
  type AquariumDocumentSummary,
  type OwnedDocumentSummary,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import {
  PilotCard,
  PilotCardHeader,
  PilotSelect,
} from "@/components/pilot/pilot-ui";
import { ServiceDocumentGallery } from "@/components/service/service-document-gallery";

import { icpReadLine } from "./icp-read-status";

/**
 * THE DOCUMENTS OF ONE OWNER OF THE SHARED STORE (t-20261204-dokumodell-tar, step 2): an aquarium today, an order, a partner and a
 * supplier in the next slices. The owner page hands in its own API calls (each owner's client writes its addresses out, the route
 * spec reads them there) and its role vocabulary; the list, the upload, the gallery, the caption and the delete are here once.
 */
export interface OwnedDocumentsApi<Role extends string> {
  list(signal?: AbortSignal): Promise<{ items: AquariumDocumentSummary[] }>;
  upload(role: Role, files: File[]): Promise<unknown>;
  download(documentId: string): Promise<Blob>;
  thumbnail(documentId: string): Promise<Blob>;
  setCaption(documentId: string, caption: string | null): Promise<unknown>;
  remove(documentId: string): Promise<unknown>;
  /** Only the aquarium has it: read an ICP_RESULT document again (the "Újra" button). */
  rereadIcp?(documentId: string, sampledAt?: string): Promise<unknown>;
}

export function OwnedDocumentsCard<Role extends string>({
  api,
  roles,
  canManage,
  emptyText,
  ownerLabel,
}: {
  api: OwnedDocumentsApi<Role>;
  /** The owner's roles, the first one is the upload's default. */
  roles: readonly { value: Role; label: string }[];
  canManage: boolean;
  emptyText: string;
  /** In the delete question: "... végleg törlődik az akváriumról." */
  ownerLabel: string;
}) {
  const [items, setItems] = useState<AquariumDocumentSummary[]>([]);
  const [rereading, setRereading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<Role>(roles[0]!.value);
  const [uploading, setUploading] = useState(false);
  const [toDelete, setToDelete] = useState<OwnedDocumentSummary | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setItems((await api.list(signal)).items);
        setError(null);
      } catch (cause) {
        if (signal?.aborted) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "A dokumentumok nem tölthetők be.",
        );
      }
    },
    [api],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const upload = async (files: File[]) => {
    setUploading(true);
    try {
      await api.upload(role, files);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A feltöltés nem sikerült.",
      );
    } finally {
      setUploading(false);
    }
  };

  const download = async (item: OwnedDocumentSummary) => {
    try {
      const url = URL.createObjectURL(await api.download(item.id));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A letöltés nem sikerült.",
      );
    }
  };

  const remove = async (item: OwnedDocumentSummary) => {
    setToDelete(null);
    try {
      await api.remove(item.id);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A törlés nem sikerült.",
      );
    }
  };

  /** The sampling day typed beside a report that prints none, per document. */
  const [samplingDays, setSamplingDays] = useState<Record<string, string>>({});

  const reread = async (item: OwnedDocumentSummary, sampledAt?: string) => {
    if (!api.rereadIcp) return;
    setRereading(item.id);
    try {
      await (sampledAt
        ? api.rereadIcp(item.id, sampledAt)
        : api.rereadIcp(item.id));
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A kiolvasás nem sikerült.",
      );
    } finally {
      setRereading(null);
    }
  };

  const roleLabel = (value: string) =>
    roles.find((r) => r.value === value)?.label ?? null;

  return (
    <PilotCard>
      <PilotCardHeader title="Dokumentumok" />
      <div className="flex flex-col gap-4 p-5">
        {error ? (
          <Alert variant="danger" title="Hiba" description={error} />
        ) : null}
        <ServiceDocumentGallery
          items={items}
          loadBlob={(id) => api.thumbnail(id)}
          onDownload={(item) => void download(item)}
          onDelete={canManage ? setToDelete : undefined}
          onSaveCaption={
            canManage
              ? async (item, caption) => {
                  await api.setCaption(item.id, caption);
                  await load();
                }
              : undefined
          }
          itemLabel={(item) => roleLabel(item.role)}
          itemStatus={(item) => {
            const line = icpReadLine(item);
            if (!line) return null;
            return (
              <div
                className="mt-1 text-xs"
                data-testid="icp-read-status"
                role={line.tone === "warning" ? "alert" : undefined}
              >
                <p
                  className={
                    line.tone === "warning"
                      ? "font-medium text-red-700"
                      : "text-dusk-500"
                  }
                >
                  {line.headline}
                </p>
                {line.detail ? (
                  <p className="text-dusk-500">{line.detail}</p>
                ) : null}
                {line.needsSamplingDay && canManage && api.rereadIcp ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      aria-label="Mintavétel napja"
                      className="rounded border border-pilot-grey-200 px-2 py-1"
                      value={samplingDays[item.id] ?? ""}
                      onChange={(event) =>
                        setSamplingDays((days) => ({
                          ...days,
                          [item.id]: event.target.value,
                        }))
                      }
                    />
                    <button
                      type="button"
                      className="underline disabled:opacity-50"
                      disabled={rereading === item.id || !samplingDays[item.id]}
                      onClick={() => void reread(item, samplingDays[item.id])}
                    >
                      {rereading === item.id ? "Kiolvasás…" : "Beolvasás"}
                    </button>
                  </div>
                ) : line.retry && canManage && api.rereadIcp ? (
                  <button
                    type="button"
                    className="mt-1 underline disabled:opacity-50"
                    disabled={rereading === item.id}
                    onClick={() => void reread(item)}
                  >
                    {rereading === item.id ? "Kiolvasás…" : "Újra"}
                  </button>
                ) : null}
              </div>
            );
          }}
          emptyText={emptyText}
        />
        {canManage ? (
          <div className="flex flex-wrap items-center gap-3">
            <PilotSelect
              aria-label="A feltöltendő dokumentum fajtája"
              value={role}
              onChange={(value) => setRole(value as Role)}
              disabled={uploading}
              className="w-48"
            >
              {roles.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </PilotSelect>
            <label
              className="flex h-10 cursor-pointer items-center rounded-lg border-2 border-dashed border-pilot-grey-200 px-4 text-xs text-pilot-grey-400 transition-all hover:border-pilot-aqua-400 hover:text-pilot-aqua-500"
              aria-disabled={uploading}
            >
              {uploading ? "Feltöltés…" : "+ fájl"}
              <input
                type="file"
                multiple
                accept={uploadAccept(["jpeg", "png", "pdf"])}
                className="sr-only"
                disabled={uploading}
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  if (files.length) void upload(files);
                }}
              />
            </label>
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        open={toDelete !== null}
        title="Törlöd ezt a dokumentumot?"
        consequence={
          toDelete ? `A(z) ${toDelete.fileName} lekerül ${ownerLabel}.` : ""
        }
        recovery="Nem állítható vissza: csak úgy kerül vissza, ha újra feltöltöd."
        confirmLabel="Törlés"
        onConfirm={() => {
          if (toDelete) void remove(toDelete);
        }}
        onCancel={() => setToDelete(null)}
      />
    </PilotCard>
  );
}
