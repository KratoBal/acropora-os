"use client";

import {
  Alert,
  PilotButton,
  PilotFormField,
  PilotSection,
  PilotSelect,
} from "@acropora/ui";
import {
  PRODUCT_STORE_CATEGORY_MAX,
  type ProductStoreCategoryAssignment,
  type StoreCategoryOption,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { productApi } from "@/lib/api/products";

/**
 * A WEBSHOP-KATEGÓRIÁK AZ OS-BEN FELVETT, WEBSHOPOS TERMÉKEN (kártya 94f8e5d0, S2b). A Medusa-vetítés a termék kategóriáit innen veszi (a webshop-kategóriafából), az elsődleges a fő besorolás.
 * A UNAS-ból átvett termék kategóriáit a betöltő parancs adja, ezért ott a kártya nem jelenik meg; a szabályt (legfeljebb tíz, különböző, aktív, pontosan egy elsődleges) a szerver adja,
 * és a hiba üzenete az ok, szó szerint kiírva.
 */
export function ProductStoreCategoriesCard({
  token,
  productId,
  canManage,
}: {
  token: string;
  productId: string;
  canManage: boolean;
}) {
  const [options, setOptions] = useState<StoreCategoryOption[]>([]);
  const [saved, setSaved] = useState<ProductStoreCategoryAssignment[]>([]);
  const [draft, setDraft] = useState<ProductStoreCategoryAssignment[]>([]);
  const [picked, setPicked] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      productApi.storeCategoryOptions(token),
      productApi.storeCategories(token, productId),
    ])
      .then(([tree, current]) => {
        if (!active) return;
        const rows = current.assignments.map((row) => ({
          storeCategoryId: row.storeCategoryId,
          isPrimary: row.isPrimary,
        }));
        setOptions(tree);
        setSaved(rows);
        setDraft(rows);
        setLoaded(true);
      })
      .catch((cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : "A webshop-kategóriák nem tölthetők be.",
          );
      });
    return () => {
      active = false;
    };
  }, [token, productId]);

  const label = (id: string) =>
    options.find((option) => option.id === id)?.label ?? id;
  const available = options.filter(
    (option) =>
      option.isActive &&
      !draft.some((row) => row.storeCategoryId === option.id),
  );
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);

  const add = () => {
    if (!picked || draft.length >= PRODUCT_STORE_CATEGORY_MAX) return;
    setDraft((rows) => [
      ...rows,
      { storeCategoryId: picked, isPrimary: rows.length === 0 },
    ]);
    setPicked("");
  };
  const remove = (id: string) =>
    setDraft((rows) => {
      const left = rows.filter((row) => row.storeCategoryId !== id);
      // az elsődleges kikerült: a következő vált elsődlegessé, a szabály (pontosan egy) így nem sérül
      return left.length > 0 && !left.some((row) => row.isPrimary)
        ? left.map((row, index) => ({ ...row, isPrimary: index === 0 }))
        : left;
    });
  const makePrimary = (id: string) =>
    setDraft((rows) =>
      rows.map((row) => ({ ...row, isPrimary: row.storeCategoryId === id })),
    );

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await productApi.setStoreCategories(
        token,
        productId,
        draft,
      );
      const rows = response.assignments.map((row) => ({
        storeCategoryId: row.storeCategoryId,
        isPrimary: row.isPrimary,
      }));
      setSaved(rows);
      setDraft(rows);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A webshop-kategóriák mentése nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <PilotSection
      title="Webshop-kategóriák"
      subtitle="Melyik kategóriákban jelenik meg a termék a webshopban"
      bodyClassName="space-y-3 px-5 py-5"
    >
      {error ? (
        <Alert
          variant="danger"
          title="A kategóriák nem menthetők"
          description={error}
        />
      ) : null}
      {loaded && draft.length === 0 ? (
        <p className="text-sm text-pilot-grey-600">
          Nincs webshop-kategória: a termék a meglévő besorolása szerint kerül a
          boltba. Vegyél fel legalább egyet.
        </p>
      ) : null}
      {loaded ? (
        <>
          <ul className="space-y-2" data-testid="store-category-list">
            {draft.map((row) => (
              <li
                key={row.storeCategoryId}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="min-w-0 flex-1 truncate">
                  {label(row.storeCategoryId)}
                </span>
                <label className="flex items-center gap-1.5 whitespace-nowrap text-pilot-grey-700">
                  <input
                    type="radio"
                    name="store-category-primary"
                    checked={row.isPrimary}
                    disabled={!canManage || busy}
                    onChange={() => makePrimary(row.storeCategoryId)}
                    aria-label={`${label(row.storeCategoryId)}: elsődleges`}
                  />
                  elsődleges
                </label>
                {canManage ? (
                  <PilotButton
                    size="md"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => remove(row.storeCategoryId)}
                    aria-label={`${label(row.storeCategoryId)} eltávolítása`}
                  >
                    Eltávolítás
                  </PilotButton>
                ) : null}
              </li>
            ))}
          </ul>
          {canManage && draft.length < PRODUCT_STORE_CATEGORY_MAX ? (
            <div className="flex items-end gap-2">
              <PilotFormField
                label="Kategória hozzáadása"
                htmlFor="store-category-add"
                className="flex-1"
              >
                <PilotSelect
                  id="store-category-add"
                  value={picked}
                  onChange={setPicked}
                  disabled={busy}
                >
                  <option value="">Válassz kategóriát</option>
                  {available.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </PilotSelect>
              </PilotFormField>
              <PilotButton
                variant="secondary"
                onClick={add}
                disabled={!picked || busy}
              >
                Hozzáadás
              </PilotButton>
            </div>
          ) : null}
          {canManage ? (
            <PilotButton
              onClick={() => void save()}
              disabled={!changed || busy}
            >
              Mentés
            </PilotButton>
          ) : null}
        </>
      ) : null}
    </PilotSection>
  );
}
