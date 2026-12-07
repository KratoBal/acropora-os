"use client";

import { Alert, ConfirmDialog, Icon, PilotSelect } from "@acropora/ui";
import {
  MEDIA_SHARE_DEFAULT_ALBUM_DAYS,
  type MediaLibraryAlbum,
  type MediaShareLinkView,
} from "@acropora/types";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { mediaErrorMessage } from "./mediatar-format";
import {
  ShareForm,
  ShareLinkItems,
  ShareMade,
  copyShareUrl,
  shareErrorOf,
  shareFieldsOf,
} from "./media-share-parts";

/** A jelölőnégyzet szövege: a küldőnek ezt ki kell pipálnia, a szerver is kéri (acrobot 68231, barracuda 68228). */
const ALBUM_ACKNOWLEDGEMENT =
  "Tudom, hogy amit a lejáratig az albumba tesznek, az is látszik annak, aki a címet ismeri.";

/**
 * EGY EGÉSZ ALBUM MEGOSZTÁSA LINKKEL (os-mediatar-menu; acrobot 68222): ugyanazok a szabályok, mint a kép linkjénél (lejárat alapból 7 nap,
 * legfeljebb 30, nem kötelező jelszó, a letöltés alapból tiltva, a kép saját adata nem látszik), és ugyanúgy naplósor a létrehozás és a
 * visszavonás. EGY KÜLÖNBSÉG, amit ki kell mondani: az album linkje az albumot MUTATJA, ahogy éppen van, tehát ami a link lejártáig az
 * albumba kerül, azt is látja, aki a címet ismeri. A felület ezt a választó alatt kimondja, mert a küldő nem ezt várná.
 */
export function MediaAlbumShareDialog({
  token,
  onClose,
}: {
  token: string;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [albums, setAlbums] = useState<MediaLibraryAlbum[] | null>(null);
  const [links, setLinks] = useState<MediaShareLinkView[] | null>(null);
  const [albumId, setAlbumId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<MediaShareLinkView | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [asking, setAsking] = useState<MediaShareLinkView | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      // a visszavonás kérdése fölött az Escape csak a kérdést zárja
      if (
        event.key === "Escape" &&
        document.querySelectorAll('[role="dialog"]').length <= 1
      )
        onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const loadLinks = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setLinks(await mediatarApi.albumShares(token, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(shareErrorOf(cause));
      }
    },
    [token],
  );

  useEffect(() => {
    const controller = new AbortController();
    mediatarApi
      .albums(token, controller.signal)
      .then(setAlbums)
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError
            ? mediaErrorMessage(cause.code)
            : "Az albumok nem tölthetők be.",
        );
      });
    void loadLinks(controller.signal);
    return () => controller.abort();
  }, [loadLinks, token]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await loadLinks();
    } catch (cause) {
      setError(shareErrorOf(cause));
      throw cause;
    } finally {
      setBusy(false);
    }
  };

  const copy = async (link: MediaShareLinkView) =>
    setCopied((await copyShareUrl(link.url)) ? link.id : null);

  const chosen = albums?.find((album) => album.id === albumId) ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Album megosztása linkkel"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-xl flex-col gap-3 overflow-auto rounded-2xl bg-white p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-pilot-grey-900">
            Album megosztása linkkel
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
        {error ? <Alert variant="danger" title={error} /> : null}

        <PilotSelect
          chevron
          aria-label="Album"
          value={albumId}
          onChange={(value) => {
            setAlbumId(value);
            setMade(null);
          }}
          className="[&_select]:h-10"
        >
          <option value="">
            {albums === null ? "Albumok betöltése…" : "Válassz albumot"}
          </option>
          {albums?.map((album) => (
            <option
              key={album.id}
              value={album.id}
              // az üres albumot nincs mit megosztani
              disabled={album.assetCount === 0}
            >
              {album.name} ({album.assetCount} kép)
            </option>
          ))}
        </PilotSelect>
        {albums?.length === 0 ? (
          <p className="text-sm text-pilot-grey-500">
            A fotótárban még nincs album.
          </p>
        ) : null}
        <p className="text-xs text-pilot-grey-600">
          Az album linkje az albumot úgy mutatja, ahogy éppen van: ami a link
          lejártáig az albumba kerül, azt is látja, aki a címet ismeri.
        </p>

        {chosen ? (
          <>
            <ShareForm
              // a fresh form (and a cleared acknowledgement) for every album chosen
              key={chosen.id}
              busy={busy}
              defaultDays={MEDIA_SHARE_DEFAULT_ALBUM_DAYS}
              acknowledge={ALBUM_ACKNOWLEDGEMENT}
              onCreate={(values) =>
                act(async () => {
                  setMade(
                    await mediatarApi.createShare(token, {
                      albumId: chosen.id,
                      acknowledgeLiveAlbum: values.acknowledged,
                      ...shareFieldsOf(values),
                    }),
                  );
                  setCopied(null);
                })
              }
            />
            {made ? (
              <ShareMade
                link={made}
                copied={copied}
                onCopy={(link) => void copy(link)}
              />
            ) : null}
          </>
        ) : null}

        <h3 className="text-xs font-medium text-pilot-grey-500">
          Az album-linkjeink
        </h3>
        {links === null && !error ? (
          <p className="text-sm text-pilot-grey-500">Betöltés…</p>
        ) : null}
        {links?.length === 0 ? (
          <p className="text-sm text-pilot-grey-500">
            Még nem osztottunk meg albumot linkkel.
          </p>
        ) : null}
        <ShareLinkItems
          links={links ?? []}
          busy={busy}
          copied={copied}
          onCopy={(link) => void copy(link)}
          onAskRevoke={setAsking}
        />
      </div>

      <ConfirmDialog
        open={asking !== null}
        title="Visszavonod a linket?"
        consequence="Aki a címet ismeri, onnantól nem látja az albumot. A link nem éleszthető fel újra."
        recovery="Új link készíthető ugyanerre az albumra, új címmel. A visszavonás a naplóban megmarad."
        confirmLabel="Visszavonás"
        busy={busy}
        onConfirm={() =>
          asking &&
          void act(async () => {
            await mediatarApi.revokeShare(token, asking.id);
            setAsking(null);
          }).catch(() => undefined)
        }
        onCancel={() => setAsking(null)}
      />
    </div>
  );
}
