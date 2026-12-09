"use client";

import { Alert, ConfirmDialog, PilotButton, PilotSelect } from "@acropora/ui";
import type {
  MediaLibraryAssetType,
  MediaTagView,
  MediaTagVocabulary,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import {
  MEDIA_TAG_CONFIDENCE_LABELS,
  MEDIA_TAG_KIND_LABELS,
  MEDIA_TAG_VOCABULARY_KEYS,
  kindOf,
  splitTags,
  tagErrorMessage,
  tagLabel,
  tagLatin,
  type MediaTagVocabularyKey,
} from "./media-tags-format";

/**
 * EGY KÉP CÍMKÉI (os-mediatar-menu, címke-felület; a szerződés: nautilus 68088). A címkék zárt szótár kulcsai: az AI csak abból választ, és
 * ami nem fér bele, nem lesz címke. Az AI-címkét az ember elutasíthatja (visszaállítható, a sor megmarad, és egy újrafutás nem hozza
 * vissza), hozzáadhat kézi címkét (az mindig nyer), és a kézi címkét törölheti (előbb megkérdezi). A képernyő a szótár alakjára épül,
 * és csak akkor jelenik meg, ha a szerver szótár-végpontja létezik.
 */
export function MediaTagsPanel({
  token,
  assetId,
  assetType,
  vocabulary,
  canTag,
}: {
  token: string;
  assetId: string;
  /** A video's AI tags come from ONE frame of its start (the library's preview; task os-mediatar-video-cimkezes): the panel says so. */
  assetType?: MediaLibraryAssetType;
  vocabulary: MediaTagVocabulary;
  canTag: boolean;
}) {
  const [tags, setTags] = useState<MediaTagView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // a kézi címke, aminek a törlése a kérdés válaszára vár
  const [asking, setAsking] = useState<MediaTagView | null>(null);
  const kinds = MEDIA_TAG_VOCABULARY_KEYS.filter(
    (kind) => vocabulary[kind]?.entries.length,
  );
  const [addKind, setAddKind] = useState<MediaTagVocabularyKey>(
    kinds[0] ?? "taxon",
  );
  const [addKey, setAddKey] = useState("");

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setTags(await mediatarApi.assetTags(token, assetId, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          tagErrorMessage(cause instanceof ApiError ? cause.status : null),
        );
      }
    },
    [assetId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    setTags(null);
    setError(null);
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
      setError(
        tagErrorMessage(cause instanceof ApiError ? cause.status : null),
      );
    } finally {
      setBusy(false);
    }
  };

  const { active, rejected } = splitTags(tags ?? []);
  const entries = vocabulary[addKind]?.entries ?? [];

  return (
    <section
      aria-label="Címkék"
      className="space-y-2 border-t border-pilot-grey-200 pt-3"
    >
      <h3 className="text-xs font-medium text-pilot-grey-500">Címkék</h3>
      {error ? <Alert variant="danger" title={error} /> : null}
      {tags === null && !error ? (
        <p className="text-sm text-pilot-grey-500">Betöltés…</p>
      ) : null}
      {tags && active.length === 0 ? (
        <p className="text-sm text-pilot-grey-500">
          {assetType === "VIDEO"
            ? "Ennek a videónak még nincs címkéje."
            : "Ennek a képnek még nincs címkéje."}
        </p>
      ) : null}
      {assetType === "VIDEO" && active.some((tag) => tag.source === "AI") ? (
        <p className="text-xs text-pilot-grey-600">
          A videó AI-címkéi egyetlen képkocka alapján készültek, a videó
          elejéről: ami később látszik benne, azt nem ismerik.
        </p>
      ) : null}
      <ul className="flex flex-wrap gap-2">
        {active.map((tag) => {
          const latin = tagLatin(vocabulary, tag.kind, tag.key);
          return (
            <li
              key={tag.id}
              className="flex items-center gap-1 rounded-full border border-pilot-grey-200 bg-pilot-grey-50 py-0.5 pl-3 pr-1 text-sm text-pilot-grey-900"
            >
              <span title={latin ?? undefined}>
                {tagLabel(vocabulary, tag.kind, tag.key)}
              </span>
              <span className="text-xs text-pilot-grey-500">
                {tag.source === "AI"
                  ? `AI${tag.confidence ? `, ${MEDIA_TAG_CONFIDENCE_LABELS[tag.confidence]}` : ""}`
                  : "kézi"}
              </span>
              {canTag ? (
                <button
                  type="button"
                  disabled={busy}
                  className="cursor-pointer rounded-full px-2 py-0.5 text-xs text-pilot-grey-600 hover:bg-pilot-grey-200"
                  aria-label={`${tag.source === "AI" ? "Elutasítás" : "Törlés"}: ${tagLabel(vocabulary, tag.kind, tag.key)}`}
                  onClick={() =>
                    tag.source === "AI"
                      ? void act(() =>
                          mediatarApi.rejectTag(token, assetId, tag.id),
                        )
                      : setAsking(tag)
                  }
                >
                  {tag.source === "AI" ? "Elutasítom" : "Törlöm"}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {rejected.length > 0 ? (
        <div className="space-y-1">
          <h4 className="text-xs text-pilot-grey-500">Elutasított</h4>
          <ul className="flex flex-wrap gap-2">
            {rejected.map((tag) => (
              <li
                key={tag.id}
                className="flex items-center gap-1 rounded-full border border-dashed border-pilot-grey-300 py-0.5 pl-3 pr-1 text-sm text-pilot-grey-500 line-through"
              >
                <span>{tagLabel(vocabulary, tag.kind, tag.key)}</span>
                {canTag ? (
                  <button
                    type="button"
                    disabled={busy}
                    className="cursor-pointer rounded-full px-2 py-0.5 text-xs text-pilot-grey-600 no-underline hover:bg-pilot-grey-200"
                    aria-label={`Visszaállítás: ${tagLabel(vocabulary, tag.kind, tag.key)}`}
                    onClick={() =>
                      void act(() =>
                        mediatarApi.restoreTag(token, assetId, tag.id),
                      )
                    }
                  >
                    Visszaállítom
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {canTag && kinds.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <PilotSelect
            chevron
            aria-label="Címke fajtája"
            value={addKind}
            onChange={(value) => {
              setAddKind(value as MediaTagVocabularyKey);
              setAddKey("");
            }}
            className="min-w-[140px] flex-[1_1_140px] [&_select]:h-10"
          >
            {kinds.map((kind) => (
              <option key={kind} value={kind}>
                {MEDIA_TAG_KIND_LABELS[kind]}
              </option>
            ))}
          </PilotSelect>
          <PilotSelect
            chevron
            aria-label="Címke"
            value={addKey}
            onChange={setAddKey}
            className="min-w-[160px] flex-[2_1_180px] [&_select]:h-10"
          >
            <option value="">Válassz címkét</option>
            {entries.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.labelHu}
              </option>
            ))}
          </PilotSelect>
          <PilotButton
            variant="secondary"
            disabled={busy || !addKey}
            onClick={() =>
              void act(async () => {
                await mediatarApi.addTag(token, assetId, {
                  kind: kindOf(addKind),
                  key: addKey,
                });
                setAddKey("");
              })
            }
          >
            Hozzáadás
          </PilotButton>
        </div>
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        title="Törlöd a címkét?"
        consequence={`A kézzel adott „${asking ? tagLabel(vocabulary, asking.kind, asking.key) : ""}” címke törlődik erről a képről.`}
        recovery="Visszaállítható: a címke újra hozzáadható. A kép fájlja nem változik."
        confirmLabel="Törlés"
        busy={busy}
        onConfirm={() =>
          asking &&
          void act(async () => {
            await mediatarApi.removeTag(token, assetId, asking.id);
            setAsking(null);
          })
        }
        onCancel={() => setAsking(null)}
      />
    </section>
  );
}
