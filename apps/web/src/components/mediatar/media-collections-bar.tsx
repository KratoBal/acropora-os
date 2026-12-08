"use client";

import { PilotButton } from "@acropora/ui";
import type { MediaCollectionView } from "@acropora/types";

/**
 * A GYŰJTEMÉNYEK SÁVJA (b4058c7e): a gyűjtemények, mint virtuális mappák, a darabszámukkal; a kiválasztott az URL-ben él (`collection`), hogy
 * egy kép megnyitásából visszalépve ugyanott legyen a lista. Ahol nincs gyűjtemény és nincs jog újat csinálni, a sáv nem látszik.
 */
export function MediaCollectionsBar({
  collections,
  selectedId,
  canCreate,
  onSelect,
  onCreate,
}: {
  collections: readonly MediaCollectionView[];
  selectedId: string;
  canCreate: boolean;
  /** Üres azonosító: vissza a teljes keresésre. */
  onSelect: (id: string) => void;
  onCreate: () => void;
}) {
  if (collections.length === 0 && !canCreate) return null;
  const chip = (active: boolean) =>
    `cursor-pointer rounded-full border px-3 py-1 text-sm ${
      active
        ? "border-pilot-grey-900 bg-pilot-grey-900 text-white"
        : "border-pilot-grey-200 bg-white text-pilot-grey-800 hover:border-pilot-grey-400"
    }`;
  return (
    <nav
      aria-label="Gyűjtemények"
      className="flex flex-wrap items-center gap-2 rounded-2xl border border-pilot-grey-200 bg-white px-5 py-3"
    >
      <button
        type="button"
        aria-pressed={selectedId === ""}
        className={chip(selectedId === "")}
        onClick={() => onSelect("")}
      >
        Minden kép
      </button>
      {collections.map((collection) => (
        <button
          key={collection.id}
          type="button"
          aria-pressed={selectedId === collection.id}
          title={collection.description ?? undefined}
          className={chip(selectedId === collection.id)}
          onClick={() => onSelect(collection.id)}
        >
          {collection.name} ({collection.total.toLocaleString("hu-HU")})
        </button>
      ))}
      {canCreate ? (
        <PilotButton variant="secondary" onClick={onCreate}>
          Új gyűjtemény
        </PilotButton>
      ) : null}
    </nav>
  );
}
