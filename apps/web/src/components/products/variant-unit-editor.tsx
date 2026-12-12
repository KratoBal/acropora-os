"use client";

import { Alert, PilotButton, PilotFormField, PilotInput } from "@acropora/ui";
import { useState } from "react";

import { productApi } from "@/lib/api/products";

/**
 * A VÁLTOZAT MÉRTÉKEGYSÉGE (kártya 94f8e5d0, acrobot 71040). Csak az OS-ben felvett terméken jelenik meg, és csak készlet nélkül menthető: ha a terméknek van készlete vagy foglalása, a szerver
 * 409-cel utasítja el, és az üzenete az OK (a mennyiség a régi egységben van), szó szerint kiírva.
 */
export function VariantUnitEditor({
  productId,
  variantId,
  unit,
  canManage,
  token,
  onSaved,
}: {
  productId: string;
  variantId: string;
  unit: string;
  canManage: boolean;
  token: string;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(unit);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const trimmed = value.trim();
    if (!trimmed) {
      setError("A mértékegység nem lehet üres.");
      return;
    }
    if (trimmed.length > 16) {
      setError("A mértékegység legfeljebb 16 karakter.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await productApi.setVariantUnit(token, productId, variantId, trimmed);
      setEditing(false);
      onSaved();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A mértékegység mentése nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 space-y-3">
      {editing ? (
        <div className="space-y-3">
          <PilotFormField
            label="Mértékegység"
            help="Legfeljebb 16 karakter. Csak készlet nélkül írható át."
          >
            <PilotInput
              aria-label="Mértékegység"
              value={value}
              onChange={setValue}
            />
          </PilotFormField>
          <div className="flex flex-wrap gap-2">
            <PilotButton onClick={() => void save()} disabled={busy}>
              Mértékegység mentése
            </PilotButton>
            <PilotButton
              variant="secondary"
              onClick={() => {
                setEditing(false);
                setError(null);
              }}
              disabled={busy}
            >
              Mégsem
            </PilotButton>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-pilot-grey-500">
              Mértékegység
            </p>
            <p className="mt-1 text-sm font-semibold text-pilot-grey-900">
              {unit}
            </p>
          </div>
          {canManage ? (
            <PilotButton
              variant="secondary"
              onClick={() => {
                setValue(unit);
                setEditing(true);
              }}
            >
              Mértékegység módosítása
            </PilotButton>
          ) : null}
        </div>
      )}
      {error ? (
        <Alert
          variant="danger"
          title="Nem sikerült menteni"
          description={error}
        />
      ) : null}
    </div>
  );
}
