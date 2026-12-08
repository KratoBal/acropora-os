"use client";

import {
  Alert,
  ConfirmDialog,
  Icon,
  PilotButton,
  PilotInput,
  Textarea,
} from "@acropora/ui";
import type {
  MediaCollectionView,
  MediaTagExpression,
  MediaTagVocabulary,
} from "@acropora/types";
import { useEffect, useRef, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import {
  COLLECTION_DESCRIPTION_MAX,
  COLLECTION_NAME_MAX,
  collectionErrorMessage,
  collectionNameOf,
} from "./media-collections-format";
import { MediaTagExpressionEditor } from "./media-tag-expression-editor";

const EMPTY_RULE: MediaTagExpression = { match: "any", terms: [] };

/**
 * EGY GYŰJTEMÉNY LÉTREHOZÁSA ÉS SZERKESZTÉSE (b4058c7e): név, leírás és a szabály (címkék). A törlés a gyűjteményt és a kézi betét/kivétel
 * jelöléseit viszi el, a képek és a címkéik nem változnak; ezt a kérdés ki is mondja. Mentés után a hívó frissíti a listát.
 */
export function MediaCollectionEditor({
  token,
  vocabulary,
  collection,
  onClose,
  onSaved,
  onRemoved,
}: {
  token: string;
  vocabulary: MediaTagVocabulary;
  /** null: új gyűjtemény. */
  collection: MediaCollectionView | null;
  onClose: () => void;
  onSaved: (saved: MediaCollectionView) => void;
  onRemoved: (id: string) => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [name, setName] = useState(collection?.name ?? "");
  const [description, setDescription] = useState(collection?.description ?? "");
  const [rule, setRule] = useState<MediaTagExpression>(
    collection?.expression ?? EMPTY_RULE,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      // a törlés kérdése fölött az Escape csak a kérdést zárja
      if (
        event.key === "Escape" &&
        document.querySelectorAll('[role="dialog"]').length <= 1
      )
        onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const cleanName = collectionNameOf(name);
  const valid =
    cleanName.length >= 1 &&
    cleanName.length <= COLLECTION_NAME_MAX &&
    description.trim().length <= COLLECTION_DESCRIPTION_MAX &&
    rule.terms.length >= 1;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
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

  const save = () =>
    run(async () => {
      const input = {
        name: cleanName,
        description: description.trim() === "" ? null : description.trim(),
        expression: rule,
      };
      onSaved(
        collection
          ? await mediatarApi.updateCollection(token, collection.id, input)
          : await mediatarApi.createCollection(token, input),
      );
    });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={collection ? "Gyűjtemény szerkesztése" : "Új gyűjtemény"}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-xl flex-col gap-3 overflow-auto rounded-2xl bg-white p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-pilot-grey-900">
            {collection ? "Gyűjtemény szerkesztése" : "Új gyűjtemény"}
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
        <PilotInput
          aria-label="A gyűjtemény neve"
          value={name}
          onChange={setName}
          placeholder="Név, például Doktorhalak"
          className="h-10"
        />
        <Textarea
          aria-label="A gyűjtemény leírása"
          rows={2}
          value={description}
          maxLength={COLLECTION_DESCRIPTION_MAX * 2}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Leírás (nem kötelező)"
        />
        <div className="space-y-1">
          <h3 className="text-xs font-medium text-pilot-grey-500">
            Mi kerül bele a címkék alapján
          </h3>
          <MediaTagExpressionEditor
            vocabulary={vocabulary}
            value={rule}
            onChange={setRule}
            disabled={busy}
          />
        </div>
        <p className="text-xs text-pilot-grey-600">
          A szabály csak az alap: egy képet kézzel is betehetsz vagy kivehetsz,
          és a kézi döntés erősebb a címkénél. A gyűjtemény csak csoportosít, a
          képek láthatóságát nem változtatja.
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {collection ? (
            <PilotButton
              variant="secondary"
              disabled={busy}
              onClick={() => setAsking(true)}
            >
              Gyűjtemény törlése
            </PilotButton>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <PilotButton variant="secondary" disabled={busy} onClick={onClose}>
              Mégsem
            </PilotButton>
            <PilotButton disabled={busy || !valid} onClick={() => void save()}>
              {collection ? "Mentés" : "Létrehozás"}
            </PilotButton>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={asking}
        title="Törlöd a gyűjteményt?"
        consequence={`A „${collection?.name ?? ""}” gyűjtemény és a kézzel betett, kivett képeinek jelölése törlődik.`}
        recovery="A képek és a címkéik nem változnak; a gyűjtemény újra létrehozható, de a kézi betét és kivétel jelölések nem állnak vissza."
        confirmLabel="Törlés"
        busy={busy}
        onConfirm={() =>
          collection &&
          void run(async () => {
            await mediatarApi.removeCollection(token, collection.id);
            setAsking(false);
            onRemoved(collection.id);
          })
        }
        onCancel={() => setAsking(false)}
      />
    </div>
  );
}
