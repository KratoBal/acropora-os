"use client";

import { Alert, PilotBadge, PilotButton, PilotSection } from "@acropora/ui";
import type { ProductDetail } from "@acropora/types";
import { useState } from "react";

import { productApi } from "@/lib/api/products";

/**
 * AZ OS-BEN FELVETT TERMÉK KÉSZLETKEZELÉSE (kártya 94f8e5d0, acrobot 71040). Csak helyi (origin LOCAL, Acropora-gazdájú) terméknél jelenik meg; a UNAS- és az átvett termékre nem nyitjuk.
 *
 * AMIT A KAPCSOLÓ MEGMONDJA, HA TILT: a szerver 409-cel utasítja el az átkapcsolást, ha a készlet, a mozgás vagy a pénztári eladás miatt nem egyértelmű, és az üzenete az OK, szó szerint kiírva
 * (például "volt készletmozgás", "van készlet: nullázd le leltárral"). A felület nem találgat, nem ismétli meg a szabályt: a szerver a hiteles.
 *
 * A KÖVETKEZMÉNY ELŐRE: a pénztár a készletkezelt helyi terméket is eladja (`pos-sellable.ts`), de onnantól a készletéből, ami 0-ról indul: a bekapcsolás előtt ez áll a gomb alatt.
 */
export function ProductStockTrackingCard({
  token,
  product,
  canManage,
  onChanged,
}: {
  token: string;
  product: ProductDetail;
  canManage: boolean;
  onChanged: (product: ProductDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tracked = product.stockTracked !== false;

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onChanged(await productApi.setStockTracked(token, product.id, !tracked));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A készletkezelés átkapcsolása nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <PilotSection
      title="Készletkezelés"
      subtitle="Az eladás ír-e készletmozgást, és a termék része-e a leltárnak"
      action={
        <PilotBadge variant={tracked ? "blue" : "teal"}>
          {tracked ? "Készletkezelt" : "Készlet nélküli"}
        </PilotBadge>
      }
      bodyClassName="space-y-3 px-5 py-5"
    >
      <p className="text-sm leading-6 text-pilot-grey-600">
        {tracked
          ? "A termék eladása készletmozgást ír, és a termék benne van a leltárban."
          : "A termék eladása nem ír készletmozgást, és nem kerül a leltárba (például vízmérés, ozmózisvíz)."}
      </p>
      {error ? (
        <Alert
          variant="danger"
          title="Az átkapcsolás nem engedélyezett"
          description={error}
        />
      ) : null}
      {canManage ? (
        <div className="space-y-2">
          <PilotButton
            variant="secondary"
            onClick={() => void toggle()}
            disabled={busy}
          >
            {tracked ? "Készlet nélkülivé teszem" : "Készletkezeltté teszem"}
          </PilotButton>
          {!tracked ? (
            <p className="text-sm text-pilot-grey-600">
              A készletkezelt termék bekerül a leltárba, és minden eladás
              levonja a készletét. A készlete 0-ról indul.
            </p>
          ) : null}
        </div>
      ) : null}
    </PilotSection>
  );
}
