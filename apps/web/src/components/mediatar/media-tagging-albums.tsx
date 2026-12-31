"use client";
import { PilotButton, PilotInput } from "@acropora/ui";
import {
  formatNumber,
  hasPermission,
  MEDIA_TAGGING_ALBUM_REASON_MAX,
  MEDIA_TAGGING_ALBUM_REASON_MIN,
  PERMISSIONS,
  type MediaTaggingAlbumSetting,
  type MediaTaggingAlbumsResponse,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";

/**
 * A CÍMKÉZETT ALBUMOK (task os-mediatar-cimkezes-albumok; Balázs 2026-12-11 10:14:17 UTC, OS szál, msg 1580890462011531275: „de meg jobb
 * lenne, ha lenne olyan beallitas, ahol en tudom bekapcsolni, hogy melyik albumot cimkezze”). A képtár albumai, mindegyik mellett a
 * kapcsoló. Olvasni a mediatar.tag joggal lehet; kapcsolni a settings.manage joggal (tulajdonos, admin), és csak indokkal: a szerver a
 * sorba és a naplóba írja, ki, mikor és miért. A feltöltő album mellett kiírjuk, hogy a feltöltött képek emberrel együtt mennek az
 * AI-szolgáltatóhoz: ott a bekapcsolás a tulajdonos döntése (barracuda 70400).
 */
const timeFormatter = new Intl.DateTimeFormat("hu-HU", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export const UPLOAD_ALBUM_WARNING =
  "A feltöltött képek és videók egy külső AI-szolgáltatóhoz mennek címkézésre, akár van rajtuk ember, akár nincs.";

export function MediaTaggingAlbums({ token }: { token: string }) {
  const { session } = useAuth();
  const canRead = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_VIEW) &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_TAG),
  );
  const canSwitch = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SETTINGS_MANAGE),
  );
  const [data, setData] = useState<MediaTaggingAlbumsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<MediaTaggingAlbumSetting | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setError(null);
      try {
        setData(await mediatarApi.taggingAlbums(token, signal));
      } catch (cause) {
        if (signal?.aborted) return;
        setError(
          cause instanceof ApiError
            ? cause.message
            : "A címkézett albumok listája nem töltődött be.",
        );
      }
    },
    [token],
  );

  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [canRead, load]);

  if (!canRead) return null;

  const trimmed = reason.trim();
  const reasonOk =
    trimmed.length >= MEDIA_TAGGING_ALBUM_REASON_MIN &&
    trimmed.length <= MEDIA_TAGGING_ALBUM_REASON_MAX;

  const save = async () => {
    if (!editing || !reasonOk) return;
    setBusy(true);
    setSaveError(null);
    try {
      await mediatarApi.setTaggingAlbum(token, editing.albumId, {
        enabled: !editing.enabled,
        reason: trimmed,
      });
      setEditing(null);
      setReason("");
      await load();
    } catch (cause) {
      setSaveError(
        cause instanceof ApiError ? cause.message : "A kapcsolás nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h3 className="mb-2 text-sm font-medium text-pilot-grey-900">
        Címkézett albumok
      </h3>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
      {data?.libraryError ? (
        <p className="mb-2 text-sm text-amber-700">
          A fotótár nem válaszolt ({data.libraryError}): csak a már kapcsolt
          albumok látszanak.
        </p>
      ) : null}
      {data && data.albums.length === 0 ? (
        <p className="text-sm text-pilot-grey-500">Nincs album a képtárban.</p>
      ) : null}
      {data && data.albums.length > 0 ? (
        <ul className="divide-y divide-pilot-grey-50">
          {data.albums.map((album) => (
            <li key={album.albumId} className="py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span
                  className={
                    album.enabled
                      ? "rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800"
                      : "rounded-full bg-pilot-grey-50 px-2 py-0.5 text-xs font-medium text-pilot-grey-600"
                  }
                >
                  {album.enabled ? "Címkézve" : "Nincs címkézve"}
                </span>
                <span className="text-sm text-pilot-grey-900">
                  {album.name ?? "Névtelen album"}
                </span>
                <span className="text-xs text-pilot-grey-500">
                  {album.assetCount !== null
                    ? `${formatNumber(album.assetCount, 0)} elem`
                    : album.inLibrary
                      ? ""
                      : "a fotótárban már nincs meg"}
                </span>
                {album.uploadAlbum ? (
                  <span className="text-xs text-pilot-grey-500">
                    (az OS feltöltései ide kerülnek)
                  </span>
                ) : null}
                {canSwitch && editing?.albumId !== album.albumId ? (
                  <span className="ml-auto">
                    <PilotButton
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        setEditing(album);
                        setReason("");
                        setSaveError(null);
                      }}
                    >
                      {album.enabled ? "Kikapcsolás" : "Bekapcsolás"}
                    </PilotButton>
                  </span>
                ) : null}
              </div>
              {album.changedAt ? (
                <p className="mt-0.5 text-xs text-pilot-grey-500">
                  Utoljára kapcsolva:{" "}
                  {timeFormatter.format(new Date(album.changedAt))}
                  {album.reason ? ` · ${album.reason}` : ""}
                </p>
              ) : album.source === "DEFAULT" ? (
                <p className="mt-0.5 text-xs text-pilot-grey-500">
                  Alapból címkézve (a beállított próbaalbum).
                </p>
              ) : null}
              {album.uploadAlbum ? (
                <p className="mt-0.5 text-xs text-amber-700">
                  {UPLOAD_ALBUM_WARNING}
                </p>
              ) : null}
              {editing?.albumId === album.albumId ? (
                <div className="mt-2 flex flex-col gap-2 rounded-xl border border-pilot-grey-100 p-3">
                  <label
                    className="text-xs text-pilot-grey-700"
                    htmlFor={`indok-${album.albumId}`}
                  >
                    {album.enabled
                      ? "Miért kapcsolod ki? (a naplóba kerül)"
                      : "Miért kapcsolod be? (a naplóba kerül)"}
                  </label>
                  <PilotInput
                    id={`indok-${album.albumId}`}
                    aria-label="Indoklás"
                    value={reason}
                    onChange={setReason}
                    placeholder={`${MEDIA_TAGGING_ALBUM_REASON_MIN}–${MEDIA_TAGGING_ALBUM_REASON_MAX} karakter`}
                    maxLength={MEDIA_TAGGING_ALBUM_REASON_MAX}
                    className="h-10"
                  />
                  {saveError ? (
                    <p className="text-sm text-red-700">{saveError}</p>
                  ) : null}
                  <div className="flex gap-2">
                    <PilotButton
                      disabled={busy || !reasonOk}
                      onClick={() => void save()}
                    >
                      {album.enabled ? "Kikapcsolom" : "Bekapcsolom"}
                    </PilotButton>
                    <PilotButton
                      variant="secondary"
                      disabled={busy}
                      onClick={() => setEditing(null)}
                    >
                      Mégse
                    </PilotButton>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {!canSwitch && data ? (
        <p className="mt-2 text-xs text-pilot-grey-500">
          Albumot a tulajdonos vagy az admin kapcsolhat be vagy ki.
        </p>
      ) : null}
    </div>
  );
}
