"use client";

import { Alert, ConfirmDialog } from "@acropora/ui";
import type { MediaShareLinkView } from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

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
 * EGY KÉP MEGOSZTÁSA LINKKEL (os-mediatar-menu; a szabályok acrobot döntései, 68170). A link a képet bárkinek megmutatja, aki ismeri a
 * címét, ezért a szabályok az OS-éi: a lejárat kötelező (alapból 7 nap, legfeljebb 30), a jelszó nem kötelező és sehol nem marad meg, a
 * letöltés alapból tilos, és a kép saját adatai (a helye is) nem látszanak. A létrehozás és a visszavonás naplósor. A visszavonás előtt a
 * panel kérdez: a fogadó onnantól nem látja a képet. A panel csak a mediatar.share jogúnak jelenik meg: a cím a titok.
 */
export function MediaSharePanel({
  token,
  assetId,
}: {
  token: string;
  assetId: string;
}) {
  const [links, setLinks] = useState<MediaShareLinkView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // a most elkészült link: a cím itt látszik elöl, hogy a küldő rögtön átmásolhassa
  const [made, setMade] = useState<MediaShareLinkView | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // a link, aminek a visszavonása a kérdés válaszára vár
  const [asking, setAsking] = useState<MediaShareLinkView | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setLinks(await mediatarApi.shares(token, assetId, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(shareErrorOf(cause));
      }
    },
    [assetId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLinks(null);
    setError(null);
    setMade(null);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await load();
    } catch (cause) {
      setError(shareErrorOf(cause));
      throw cause;
    } finally {
      setBusy(false);
    }
  };

  const copy = async (link: MediaShareLinkView) =>
    setCopied((await copyShareUrl(link.url)) ? link.id : null);

  return (
    <section
      aria-label="Megosztás linkkel"
      className="space-y-2 border-t border-pilot-grey-200 pt-3"
    >
      <h3 className="text-xs font-medium text-pilot-grey-500">
        Megosztás linkkel
      </h3>
      {error ? <Alert variant="danger" title={error} /> : null}

      <ShareForm
        busy={busy}
        onCreate={(values) =>
          act(async () => {
            setMade(
              await mediatarApi.createShare(token, {
                assetIds: [assetId],
                ...shareFieldsOf(values),
              }),
            );
            setCopied(null);
          })
        }
      />

      {made ? (
        <ShareMade link={made} copied={copied} onCopy={(l) => void copy(l)} />
      ) : null}

      {links === null && !error ? (
        <p className="text-sm text-pilot-grey-500">Betöltés…</p>
      ) : null}
      {links?.length === 0 ? (
        <p className="text-sm text-pilot-grey-500">
          Ezt a képet még nem osztotta meg senki linkkel.
        </p>
      ) : null}
      <ShareLinkItems
        links={links ?? []}
        busy={busy}
        copied={copied}
        onCopy={(l) => void copy(l)}
        onAskRevoke={setAsking}
      />

      <ConfirmDialog
        open={asking !== null}
        title="Visszavonod a linket?"
        consequence="Aki a címet ismeri, onnantól nem látja a képet. A link nem éleszthető fel újra."
        recovery="Új link készíthető ugyanerre a képre, új címmel. A visszavonás a naplóban megmarad."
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
    </section>
  );
}
