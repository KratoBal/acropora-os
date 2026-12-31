"use client";

import { Alert, PilotButton } from "@acropora/ui";
import type { PurchaseInvoiceDetail } from "@acropora/types";
import { useState } from "react";

import { purchasingApi } from "@/lib/api/purchasing";

import {
  ArrivalAfterCountDialog,
  arrivalQuestionOf,
} from "./arrival-after-count-dialog";

/**
 * A PISZKOZAT SZÁMLA SÁVJA (2026-12-10, Balázs és Luca): amíg a számla piszkozat, a készlet, a termék utolsó ára és a UNAS-küldés nem mozdul. A „Bevételezés lezárása” gomb
 * egyszer, a betöltött állapotra vételezi be (409, ha közben változott). A nem kötött tételek a lezárás után sem mozdítanak készletet.
 */
export function PurchaseInvoiceDraftBanner({
  token,
  detail,
  canManage,
  onClosed,
}: {
  token: string;
  detail: PurchaseInvoiceDetail;
  canManage: boolean;
  onClosed: (detail: PurchaseInvoiceDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<string | null>(null);
  const unlinked = detail.lines.filter((line) => !line.variantId).length;

  const close = async (arrivedAfterCount?: true) => {
    setQuestion(null);
    setBusy(true);
    setError(null);
    try {
      onClosed(
        await purchasingApi.closeReceiving(token, detail.id, {
          expectedUpdatedAt: detail.updatedAt,
          ...(arrivedAfterCount ? { arrivedAfterCount } : {}),
        }),
      );
    } catch (cause) {
      const asked = arrivalQuestionOf(cause);
      setBusy(false);
      if (asked) return setQuestion(asked);
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "A bevételezés lezárása nem sikerült.",
      );
    }
  };

  return (
    <div className="space-y-3">
      <Alert
        variant="info"
        title="Piszkozat: a készlet még nem mozdult"
        description={`A számla és a tételei rögzítve vannak, de a készlet csak a Bevételezés lezárásakor nő.${
          unlinked > 0
            ? ` ${unlinked.toLocaleString("hu-HU")} tétel nincs termékhez kötve: ezek a lezárás után sem mozdítanak készletet.`
            : ""
        }`}
        action={
          canManage ? (
            <PilotButton disabled={busy} onClick={() => void close()}>
              {busy ? "Lezárás…" : "Bevételezés lezárása"}
            </PilotButton>
          ) : undefined
        }
      />
      {error ? (
        <Alert variant="danger" title="Hiba történt" description={error} />
      ) : null}
      <ArrivalAfterCountDialog
        question={question}
        countedHint="Ha megszámoltátok, a számla piszkozat marad, és a készlet nem változik."
        onCounted={() => setQuestion(null)}
        onNotCounted={() => void close(true)}
        onClose={() => setQuestion(null)}
      />
    </div>
  );
}
