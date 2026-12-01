"use client";

import {
  Alert,
  PilotBadge,
  PilotButton,
  PilotFormField,
  PilotSelect,
} from "@acropora/ui";
import { POS_MANUAL_VAT_RATES } from "@acropora/types";
import { useState } from "react";

import { productApi } from "@/lib/api/products";

/**
 * A VÁLTOZAT ÁFA-KULCSA (kártya f95615b5, acrobot 64432). Csak OS-gazdájú terméknél jelenik meg: UNAS-gazdánál a kulcsot
 * a tükör adja. A kulcs csak a kódban már használt értékek közül választható (a pénztár kézi tételének kulcsai), szabad
 * szám nem; a „Nincs megadva” törli. Az ÁFA nélküli termék a pénztárban nem adható el, és az árajánlat kihagyja: a
 * számlasorból felvett terméknél EU-s vagy kulcs nélküli sor után itt kell megadni.
 */
const NONE = "";

export function vatRateLabel(stored: string | null): string | null {
  if (stored === null) return null;
  const value = Number(stored);
  return Number.isFinite(value) ? `${value.toLocaleString("hu-HU")}%` : null;
}

export function VariantVatRateEditor({
  productId,
  variantId,
  vatRate,
  canManage,
  token,
  onSaved,
}: {
  productId: string;
  variantId: string;
  vatRate: string | null;
  canManage: boolean;
  token: string;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState(NONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = vatRateLabel(vatRate);
  const known = (POS_MANUAL_VAT_RATES as readonly number[]).includes(
    Number(vatRate),
  );

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await productApi.setVariantVatRate(
        token,
        productId,
        variantId,
        choice === NONE ? null : Number(choice),
      );
      setEditing(false);
      onSaved();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Az ÁFA-kulcs mentése nem sikerült.",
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
            label="ÁFA-kulcs"
            help="A pénztár és a számla ebből dolgozik. ÁFA nélkül a termék a pénztárban nem adható el."
          >
            <PilotSelect
              value={choice}
              onChange={setChoice}
              aria-label="ÁFA-kulcs"
            >
              <option value={NONE}>Nincs megadva</option>
              {POS_MANUAL_VAT_RATES.map((rate) => (
                <option key={rate} value={String(rate)}>
                  {rate}%
                </option>
              ))}
            </PilotSelect>
          </PilotFormField>
          <div className="flex flex-wrap gap-2">
            <PilotButton onClick={() => void save()} disabled={busy}>
              ÁFA-kulcs mentése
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
            <p className="text-xs font-medium text-pilot-grey-500">ÁFA-kulcs</p>
            <p className="mt-1 text-sm font-semibold text-pilot-grey-900">
              {current ?? (
                <PilotBadge variant="amber">Nincs megadva</PilotBadge>
              )}
            </p>
          </div>
          {canManage ? (
            <PilotButton
              variant="secondary"
              onClick={() => {
                // a tárolt kulcs, ha a választhatók között van; különben üresen indul
                setChoice(
                  known && vatRate !== null ? String(Number(vatRate)) : NONE,
                );
                setEditing(true);
              }}
            >
              {current ? "ÁFA-kulcs módosítása" : "ÁFA-kulcs megadása"}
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
