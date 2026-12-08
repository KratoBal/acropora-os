"use client";

import { Alert, PilotButton } from "@acropora/ui";
import type { MediaAssetCollectionView } from "@acropora/types";
import { useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import {
  COLLECTION_STATE_LABELS,
  collectionErrorMessage,
  liveLinksWarning,
  memberActions,
  type CollectionMemberAction,
} from "./media-collections-format";

/**
 * EGY KÉP A GYŰJTEMÉNYEKBEN (b4058c7e): hol áll a kép az egyes gyűjteményekhez képest (a szabály hozza, kézzel betették, kézzel kivették,
 * nincs benne), és a kézi felülírás: betenni, kivenni, vissza a szabályhoz. A kézi döntés erősebb a címkénél. Ahol nincs gyűjtemény, a
 * szakasz nem látszik. A szerver minden módosításra a kép új állapotát adja vissza, azt mutatjuk.
 */
export function MediaCollectionPanel({
  token,
  assetId,
  canTag,
  onChanged,
}: {
  token: string;
  assetId: string;
  canTag: boolean;
  /** A kézi jelölés után (a gyűjtemények darabszáma és a megnyitott gyűjtemény listája változhat). */
  onChanged: () => void;
}) {
  const [views, setViews] = useState<MediaAssetCollectionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setViews(null);
    setError(null);
    mediatarApi
      .assetCollections(token, assetId, controller.signal)
      .then(setViews)
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError
            ? collectionErrorMessage(cause.status, cause.code)
            : collectionErrorMessage(null),
        );
      });
    return () => controller.abort();
  }, [assetId, token]);

  const act = async (
    view: MediaAssetCollectionView,
    action: CollectionMemberAction,
  ) => {
    setBusy(true);
    setError(null);
    try {
      setViews(
        action.kind === "set"
          ? await mediatarApi.setCollectionMember(
              token,
              view.collectionId,
              assetId,
              action.mode,
            )
          : await mediatarApi.clearCollectionMember(
              token,
              view.collectionId,
              assetId,
            ),
      );
      onChanged();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? collectionErrorMessage(cause.status, cause.code)
          : collectionErrorMessage(null),
      );
    } finally {
      setBusy(false);
    }
  };

  if (!error && (views === null || views.length === 0)) return null;
  return (
    <section
      aria-label="Gyűjtemények"
      className="space-y-2 border-t border-pilot-grey-200 pt-3"
    >
      <h3 className="text-xs font-medium text-pilot-grey-500">Gyűjtemények</h3>
      {error ? <Alert variant="danger" title={error} /> : null}
      <ul className="space-y-2">
        {views?.map((view) => (
          <li
            key={view.collectionId}
            className="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <div className="min-w-0">
              <div className="font-medium text-pilot-grey-900">{view.name}</div>
              <div className="text-xs text-pilot-grey-500">
                {COLLECTION_STATE_LABELS[view.state]}
              </div>
              {liveLinksWarning(view.state, view.liveLinks) ? (
                <p
                  role="note"
                  className="mt-1 text-xs font-medium text-amber-800"
                >
                  {liveLinksWarning(view.state, view.liveLinks)}
                </p>
              ) : null}
            </div>
            {canTag ? (
              <div className="flex flex-wrap gap-1">
                {memberActions(view.state, view.matchesRule).map((action) => (
                  <PilotButton
                    key={action.label}
                    variant="secondary"
                    disabled={busy}
                    aria-label={`${action.label}: ${view.name}`}
                    onClick={() => void act(view, action)}
                  >
                    {action.label}
                  </PilotButton>
                ))}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
