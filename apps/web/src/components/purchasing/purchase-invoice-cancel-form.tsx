"use client";

import {
  Alert,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  Textarea,
} from "@acropora/ui";
import type { PurchaseInvoiceDetail } from "@acropora/types";
import { useState } from "react";

import { ApiError } from "@/lib/api/client";
import { purchasingApi } from "@/lib/api/purchasing";

/** The server's question when a stock count already set the stock of the invoice's goods; anything else is an ordinary error. */
const countQuestionOf = (cause: unknown): string | null =>
  cause instanceof ApiError && cause.code === "CANCEL_AFTER_COUNT_REQUIRED"
    ? cause.message
    : null;

/**
 * A RÖGZÍTETT SZÁMLA SZTORNÓJA (Balázs „A 1”, acrobot 28092). A szerver
 * mondja meg, ha nem lehet (kifizetett számla, felhasznált projektfoglalás,
 * már elfogyott készlet); itt csak az ok kell, és hogy mi fog történni.
 *
 * Ha a számla áruját közben leltárban megszámolták, a szerver előbb kérdez (`countedGoodsLeft`): a számolt készletből csak akkor von le, ha
 * az áru azóta elment. A két válasz közül egyik sem az elsődleges gomb, mert a rossz válasz a készletet rontja el.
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

  const [question, setQuestion] = useState<string | null>(null);

  const submit = async (countedGoodsLeft?: boolean) => {
    setBusy(true);
    setError(null);
    try {
      onCancelled(
        await purchasingApi.cancel(token, detail.id, {
          reason: reason.trim(),
          ...(countedGoodsLeft === undefined ? {} : { countedGoodsLeft }),
        }),
      );
    } catch (cause) {
      const asked = countQuestionOf(cause);
      setQuestion(asked);
      if (!asked)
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
        <label className="block text-sm text-dusk-700">
          A sztornó oka
          <Textarea
            aria-label="A sztornó oka"
            rows={3}
            value={reason}
            disabled={question !== null}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        {question ? (
          <div
            role="group"
            aria-label="Elment az áru a leltár óta?"
            className="space-y-3"
          >
            <p className="text-sm text-dusk-900">{question}</p>
            <p className="text-sm text-dusk-700">
              Ha nem ment el, csak a számla volt rossz, akkor a számolt készlet
              marad. Ha elment, a sztornó levonja. Ha csak egy részük ment el,
              válaszd azt, hogy nem ment el, és az elment darabot a termék
              lapján, a Készlet javításánál vedd le.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <PilotButton variant="ghost" onClick={onClose}>
                Mégse
              </PilotButton>
              <PilotButton
                variant="secondary"
                disabled={busy}
                onClick={() => void submit(false)}
              >
                Nem ment el, maradjon a készlet
              </PilotButton>
              <PilotButton
                variant="secondary"
                disabled={busy}
                onClick={() => void submit(true)}
              >
                Elment, vonja le
              </PilotButton>
            </div>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <PilotButton variant="ghost" onClick={onClose}>
              Mégse
            </PilotButton>
            <PilotButton
              variant="danger"
              disabled={busy || reason.trim().length < 3}
              onClick={() => void submit()}
            >
              Sztornózás
            </PilotButton>
          </div>
        )}
      </div>
    </PilotCard>
  );
}
