"use client";

import { Alert, ConfirmDialog, Icon } from "@acropora/ui";
import {
  MEDIA_SHARE_MAX_ASSETS,
  type MediaCollectionView,
  type MediaShareLinkView,
} from "@acropora/types";
import { useCallback, useEffect, useRef, useState } from "react";

import { mediatarApi } from "@/lib/api/mediatar";
import {
  ShareForm,
  ShareLinkItems,
  ShareMade,
  copyShareUrl,
  shareErrorOf,
  shareFieldsOf,
} from "./media-share-parts";

/**
 * EGY GYŰJTEMÉNY MEGOSZTÁSA LINKKEL (93949ded): a link a gyűjtemény MOSTANI képeinek pillanatképe, ugyanazokkal a szabályokkal, mint a kép linkje
 * (lejárat alapból 7 nap, legfeljebb 30, nem kötelező jelszó, letöltés nincs, a kép saját adata nem látszik, napló). EGY KÜLÖNBSÉG, amit ki kell
 * mondani, mert a küldő nem ezt várná: a link NEM követi a gyűjteményt. Ami később kerül bele, nem látszik rajta; ami kikerül belőle, a lejáratig
 * (vagy visszavonásig) látszik. Ezért itt van a gyűjtemény linkjeinek listája is, visszavonással.
 */
export function MediaCollectionShareDialog({
  token,
  collection,
  onClose,
}: {
  token: string;
  collection: MediaCollectionView;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [links, setLinks] = useState<MediaShareLinkView[] | null>(null);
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
        const all = await mediatarApi.shares(token, undefined, signal);
        setLinks(all.filter((link) => link.collectionId === collection.id));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(shareErrorOf(cause));
      }
    },
    [collection.id, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadLinks(controller.signal);
    return () => controller.abort();
  }, [loadLinks]);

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

  const empty = collection.total === 0;
  const tooLarge = collection.total > MEDIA_SHARE_MAX_ASSETS;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Gyűjtemény megosztása linkkel"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-xl flex-col gap-3 overflow-auto rounded-2xl bg-white p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-pilot-grey-900">
            Gyűjtemény megosztása linkkel: {collection.name}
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

        {empty ? (
          <Alert title="A gyűjteményben nincs megosztható kép." />
        ) : tooLarge ? (
          <Alert
            title={`A gyűjteményben ${collection.total.toLocaleString("hu-HU")} kép van: egy link legfeljebb ${MEDIA_SHARE_MAX_ASSETS} képet mutat.`}
            description="Szűkítsd a gyűjtemény szabályát, vagy vegyél ki képeket kézzel, és próbáld újra."
          />
        ) : (
          <>
            <p className="text-sm text-pilot-grey-800">
              A link a gyűjtemény mostani {collection.total} képét mutatja.
            </p>
            <p className="text-xs text-pilot-grey-600">
              Ez pillanatkép: ami később kerül a gyűjteménybe, nem látszik a
              linken; ami kikerül belőle, a lejáratig (vagy a visszavonásig)
              látszik. Ha kiveszel egy képet egy megosztott gyűjteményből, vond
              vissza a linket, és készíts újat.
            </p>
            <ShareForm
              busy={busy}
              onCreate={(values) =>
                act(async () => {
                  setMade(
                    await mediatarApi.createCollectionShare(
                      token,
                      collection.id,
                      shareFieldsOf(values),
                    ),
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
        )}

        <h3 className="text-xs font-medium text-pilot-grey-500">
          A gyűjtemény linkjei
        </h3>
        {links === null && !error ? (
          <p className="text-sm text-pilot-grey-500">Betöltés…</p>
        ) : null}
        {links?.length === 0 ? (
          <p className="text-sm text-pilot-grey-500">
            Ezt a gyűjteményt még nem osztottuk meg linkkel.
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
        consequence="Aki a címet ismeri, onnantól nem látja a gyűjtemény képeit ezen a linken. A link nem éleszthető fel újra."
        recovery="A gyűjteményről új link készíthető, új címmel. A visszavonás a naplóban megmarad."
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
