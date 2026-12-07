"use client";

import { Alert, ConfirmDialog, PilotButton } from "@acropora/ui";
import type { MediaLinkView } from "@acropora/types";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { MediaImage } from "@/components/mediatar/media-image";
import { mediaErrorMessage } from "@/components/mediatar/mediatar-format";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";

const STATE_TEXT: Record<Exclude<MediaLinkView["assetState"], "ok">, string> = {
  missing: "A kép már nincs a fotótárban.",
  unavailable: "A fotótár most nem érhető el, a kép nem látszik.",
};

/**
 * A TERMÉK KÉPEI A MEDIATÁRBÓL (os-mediatar-menu, 3. szelet): a termékhez kapcsolt fotók és videók. A fájl az Immichben (a NAS-on)
 * marad, a kártya csak a kapcsolatot mutatja. Ami a fotótárból kikerült, azt is mutatja (hiányzóként), hogy a kapcsolat ne tűnjön el
 * nyom nélkül. A képet a Mediatárban lehet a termékhez kapcsolni.
 */
export function ProductMediaCard({
  token,
  productId,
  canManage,
}: {
  token: string;
  productId: string;
  canManage: boolean;
}) {
  const [links, setLinks] = useState<MediaLinkView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the picture whose detaching waits for the answer of the question
  const [asking, setAsking] = useState<MediaLinkView | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setLinks(await mediatarApi.links(token, "PRODUCT", productId, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError
            ? mediaErrorMessage(cause.code)
            : "A képek nem tölthetők be.",
        );
      }
    },
    [productId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLinks(null);
    setError(null);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const remove = async (link: MediaLinkView) => {
    setBusy(true);
    setError(null);
    try {
      await mediatarApi.removeLink(token, link.id);
      setAsking(null);
      await load();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? mediaErrorMessage(cause.code)
          : "A leválasztás nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Mediatár képek"
      className="space-y-3 rounded-2xl border border-pilot-grey-200 bg-white p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          Képek a Mediatárból
        </h2>
        <Link
          href="/mediatar"
          className="text-sm text-pilot-blue-700 hover:underline"
        >
          Kép keresése a Mediatárban
        </Link>
      </div>
      {error ? <Alert variant="danger" title={error} /> : null}
      {links === null && !error ? (
        <p className="text-sm text-pilot-grey-500">Betöltés…</p>
      ) : null}
      {links?.length === 0 ? (
        <p className="text-sm text-pilot-grey-500">
          Ehhez a termékhez még nincs kép kapcsolva. A Mediatárban egy kép
          megnyitásakor lehet hozzákapcsolni.
        </p>
      ) : null}
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {links?.map((link) => (
          <li key={link.id} className="space-y-1 text-sm">
            {link.assetState === "ok" && link.asset ? (
              <MediaImage
                token={token}
                assetId={link.assetId}
                size="thumbnail"
                alt={link.asset.description ?? link.asset.fileName}
                className="aspect-[4/3] w-full rounded-lg object-cover"
                badge={link.asset.type === "VIDEO" ? "Videó" : null}
              />
            ) : (
              <p className="rounded-lg bg-pilot-grey-100 p-3 text-xs text-pilot-grey-600">
                {
                  STATE_TEXT[
                    link.assetState === "ok" ? "unavailable" : link.assetState
                  ]
                }
              </p>
            )}
            <p className="truncate text-pilot-grey-900">
              {link.asset?.fileName ?? "Ismeretlen fájl"}
            </p>
            {link.note ? (
              <p className="text-xs text-pilot-grey-600">{link.note}</p>
            ) : null}
            {canManage ? (
              <PilotButton
                variant="secondary"
                disabled={busy}
                onClick={() => setAsking(link)}
                aria-label={`Leválasztás: ${link.asset?.fileName ?? link.assetId}`}
              >
                Leválasztás
              </PilotButton>
            ) : null}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={asking !== null}
        title="Leválasztod a képet a termékről?"
        consequence="A kép nem látszik többé ezen a terméken. A fájl az Immichben marad, nem törlődik."
        recovery="Visszaállítható: a Mediatárban a kép újra hozzákapcsolható a termékhez."
        confirmLabel="Leválasztás"
        busy={busy}
        onConfirm={() => asking && void remove(asking)}
        onCancel={() => setAsking(null)}
      />
    </section>
  );
}
