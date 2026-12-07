"use client";

import { Alert, ConfirmDialog, PilotButton, PilotInput } from "@acropora/ui";
import type { MediaLinkView, ProductListItem } from "@acropora/types";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { productApi } from "@/lib/api/products";
import { linkTarget, mediaErrorMessage } from "./mediatar-format";

const messageOf = (cause: unknown): string =>
  cause instanceof ApiError
    ? mediaErrorMessage(cause.code)
    : "A művelet nem sikerült. Próbáld újra.";

/**
 * EGY KÉP KAPCSOLATAI (os-mediatar-menu, 3. szelet): hova van már kapcsolva, és ahol a felhasználó kezelheti a terméket, egy termékhez
 * kapcsolható vagy onnan leválasztható. A kapcsolat csak a kép azonosítóját és a termék azonosítóját tárolja; a fájl az Immichben marad.
 * A termék keresése név szerint megy, és a már kapcsolt termékek nem jelennek meg újra találatként.
 */
export function MediaAssetLinks({
  token,
  assetId,
  canManage,
}: {
  token: string;
  assetId: string;
  canManage: boolean;
}) {
  const [links, setLinks] = useState<MediaLinkView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the link whose detaching waits for the answer of the question
  const [asking, setAsking] = useState<MediaLinkView | null>(null);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<ProductListItem[]>([]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setLinks(await mediatarApi.assetLinks(token, assetId, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(messageOf(cause));
      }
    },
    [assetId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLinks(null);
    setError(null);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const words = search.trim();
    if (!canManage || words.length < 2) {
      setFound([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      productApi
        .list(token, { search: words, pageSize: 6, page: 1 })
        .then((result) => {
          if (!controller.signal.aborted) setFound(result.items);
        })
        .catch(() => {
          if (!controller.signal.aborted) setFound([]);
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [canManage, search, token]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await load();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const linkedProducts = new Set(links?.map((link) => link.subjectId));
  const candidates = found.filter((product) => !linkedProducts.has(product.id));

  return (
    <section
      aria-label="Kapcsolatok"
      className="space-y-2 border-t border-pilot-grey-200 pt-3"
    >
      <h3 className="text-xs font-medium text-pilot-grey-500">Hova tartozik</h3>
      {error ? <Alert variant="danger" title={error} /> : null}
      {links === null && !error ? (
        <p className="text-sm text-pilot-grey-500">Betöltés…</p>
      ) : null}
      {links?.length === 0 ? (
        <p className="text-sm text-pilot-grey-500">
          Ez a kép még egy termékhez sincs kapcsolva.
        </p>
      ) : null}
      <ul className="space-y-1">
        {links?.map((link) => (
          <li
            key={link.id}
            className="flex items-center justify-between gap-2 text-sm"
          >
            <Link
              href={linkTarget(link).href}
              className="min-w-0 truncate text-pilot-blue-700 hover:underline"
            >
              {linkTarget(link).text}
            </Link>
            {/* a szerviz-kapcsolatot a hibajegy és a munkalap oldaláról lehet leválasztani (a jog a rekord fajtájáé), innen csak a termékét */}
            {canManage && link.subjectType === "PRODUCT" ? (
              <PilotButton
                variant="secondary"
                disabled={busy}
                onClick={() => setAsking(link)}
                aria-label={`Leválasztás: ${link.subjectLabel ?? "törölt termék"}`}
              >
                Leválasztás
              </PilotButton>
            ) : null}
          </li>
        ))}
      </ul>
      {canManage ? (
        <div className="space-y-2">
          <PilotInput
            aria-label="Termék keresése a kapcsoláshoz"
            value={search}
            onChange={setSearch}
            placeholder="Termék neve (legalább 2 betű)"
            className="h-10"
          />
          <ul className="space-y-1">
            {candidates.map((product) => (
              <li
                key={product.id}
                className="flex items-center justify-between gap-2 text-sm"
              >
                <span className="min-w-0 truncate text-pilot-grey-900">
                  {product.name}
                </span>
                <PilotButton
                  variant="secondary"
                  disabled={busy}
                  aria-label={`Kapcsolás: ${product.name}`}
                  onClick={() =>
                    void act(async () => {
                      await mediatarApi.createLink(token, {
                        assetId,
                        subjectType: "PRODUCT",
                        subjectId: product.id,
                      });
                      setSearch("");
                    })
                  }
                >
                  Kapcsolás
                </PilotButton>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        title="Leválasztod a képet a termékről?"
        consequence={`A kép nem látszik többé ezen a terméken: ${asking?.subjectLabel ?? "törölt termék"}. A fájl az Immichben marad, nem törlődik.`}
        recovery="Visszaállítható: a képet újra hozzá lehet kapcsolni a termékhez."
        confirmLabel="Leválasztás"
        busy={busy}
        onConfirm={() =>
          asking &&
          void act(async () => {
            await mediatarApi.removeLink(token, asking.id);
            setAsking(null);
          })
        }
        onCancel={() => setAsking(null)}
      />
    </section>
  );
}
