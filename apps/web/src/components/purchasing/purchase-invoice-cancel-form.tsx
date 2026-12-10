"use client";

import {
  Alert,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  Textarea,
} from "@acropora/ui";
import {
  PURCHASE_INVOICE_NEGATIVE_STOCK_CODE,
  type PurchaseInvoiceDetail,
} from "@acropora/types";
import { useState } from "react";

import { ApiError } from "@/lib/api/client";
import { purchasingApi } from "@/lib/api/purchasing";

/**
 * A RÖGZÍTETT SZÁMLA SZTORNÓJA (Balázs „A 1”, acrobot 28092). A szerver
 * mondja meg, ha nem lehet (kifizetett számla, felhasznált projektfoglalás,
 * más projekt foglalása alatt álló készlet); itt csak az ok kell, és hogy mi fog
 * történni.
 *
 * HA A KÉSZLET A SZTORNÓ UTÁN NULLA ALÁ MENNE (2026-12-10, Luca fél számlája: a
 * készlet a leltárig nem valós), a szerver 409-et ad a kóddal és a mondattal, ami
 * megnevezi a terméket és a számokat; itt ez egy megerősítő sor lesz, és a
 * "Sztornózás megerősítéssel" gomb újraküldi ugyanazt az okot a megerősítéssel.
 * Az ok módosítása új kérdés: a megerősítés elveszik.
 */
export function PurchaseInvoiceCancelForm({
  token,
  detail,
  onCancelled,
  onClose,
}: {
  token: string;
  detail: PurchaseInvoiceDetail;
  onCancelled: (detail: PurchaseInvoiceDetail) => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the server's sentence naming the products that would go below zero; set means the next send is the confirmed one
  const [negativeStock, setNegativeStock] = useState<string | null>(null);

  const submit = async (confirmNegativeStock: boolean) => {
    setBusy(true);
    setError(null);
    try {
      onCancelled(
        await purchasingApi.cancel(token, detail.id, {
          reason: reason.trim(),
          ...(confirmNegativeStock ? { confirmNegativeStock: true } : {}),
        }),
      );
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        cause.code === PURCHASE_INVOICE_NEGATIVE_STOCK_CODE
      ) {
        setNegativeStock(cause.message);
        setBusy(false);
        return;
      }
      setNegativeStock(null);
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "A számla nem sztornózható.",
      );
      setBusy(false);
    }
  };

  return (
    <PilotCard>
      <PilotCardHeader title="A rögzítés sztornója" />
      <div className="space-y-4 p-5">
        <p className="text-sm text-dusk-700">
          A számlával érkezett készlet kimegy a raktárból, a projektfoglalásai
          felszabadulnak, és ha NAV-sorból vagy várható beérkezésből jött, azok
          újra rögzíthetők. A számla sztornózottként megmarad, a száma újra
          felhasználható.
        </p>
        {error ? (
          <Alert
            variant="danger"
            title="Nem sztornózható"
            description={error}
          />
        ) : null}
        {negativeStock ? (
          <Alert
            variant="danger"
            title="A készlet nulla alá menne: megerősítés kell"
            description={negativeStock}
          />
        ) : null}
        <label className="block text-sm text-dusk-700">
          A sztornó oka
          <Textarea
            aria-label="A sztornó oka"
            rows={3}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setNegativeStock(null);
            }}
          />
        </label>
        <div className="flex justify-end gap-2">
          <PilotButton variant="ghost" onClick={onClose}>
            Mégse
          </PilotButton>
          {negativeStock ? (
            <PilotButton
              variant="danger"
              disabled={busy || reason.trim().length < 3}
              onClick={() => void submit(true)}
            >
              Sztornózás megerősítéssel
            </PilotButton>
          ) : (
            <PilotButton
              variant="danger"
              disabled={busy || reason.trim().length < 3}
              onClick={() => void submit(false)}
            >
              Sztornózás
            </PilotButton>
          )}
        </div>
      </div>
    </PilotCard>
  );
}
