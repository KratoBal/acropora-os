"use client";

import { Alert } from "@acropora/ui";
import type { BillingPosSale } from "@acropora/types";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { posSaleInvoicePath } from "@/components/billing/pos-sale-invoice";
import {
  PilotButton,
  PilotCard,
  PilotCardHeader,
} from "@/components/pilot/pilot-ui";
import { billingDocumentsApi } from "@/lib/api/billing-documents";

/*
  THE SALE'S INVOICE (card 159ffef1). An invoice typed by hand after a recorded sale took the goods off the stock a second time. This
  card is the way to the right one: it opens the sale's live invoice, continues its draft, or starts a new one from the sale. What can
  be done is the server's answer, not this page's guess.
*/
export function PilotPosSaleInvoice({
  saleId,
  token,
  canCreate,
}: {
  saleId: string;
  token: string;
  /** `billing.create`; without it only the finished invoice can be opened. */
  canCreate: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<BillingPosSale | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setState(null);
    setError(null);
    billingDocumentsApi
      .posSale(token, saleId, controller.signal)
      .then(setState)
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "Az eladás számlája nem tölthető be.",
        );
      });
    return () => controller.abort();
  }, [saleId, token]);

  if (error)
    return (
      <Alert
        variant="danger"
        title="Az eladás számlája nem tölthető be"
        description={error}
      />
    );
  if (!state) return null;

  const { invoice, draft, refusal } = state;
  const open = (id: string, edit = false) =>
    router.push(
      `/penzugy/szamlazas/${encodeURIComponent(id)}${edit ? "/szerkesztes" : ""}`,
    );
  const action = invoice
    ? { label: "Számla megnyitása", run: () => open(invoice.id) }
    : refusal || !canCreate
      ? null
      : draft
        ? { label: "Vázlat folytatása", run: () => open(draft.id, true) }
        : {
            label: "Számla készítése",
            run: () => router.push(posSaleInvoicePath(saleId)),
          };
  const text = invoice
    ? `Az eladásról számla készült: ${invoice.number ?? "a kiállítása folyamatban van"}.`
    : (refusal ??
      (draft
        ? "Az eladás számlája vázlatban van, még nincs kiállítva."
        : "Ha a vevő utólag kér számlát, itt készítsd el. A készletet az eladás már levonta, ez a számla nem vonja le újra."));
  const warning = invoice?.holdsReturned
    ? "A számlán még rajta van, amit azóta visszavettek. Sztornózd a számlát, és ha maradt tétel a vevőnél, készíts innen újat."
    : null;

  return (
    <PilotCard>
      <PilotCardHeader title="Számla" />
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2 text-xs">
          <p className="text-pilot-grey-700">{text}</p>
          {warning ? (
            <p role="alert" className="font-semibold text-pilot-amber-700">
              {warning}
            </p>
          ) : null}
        </div>
        {action ? (
          <PilotButton
            variant={invoice ? "secondary" : "primary"}
            size="regular"
            onClick={action.run}
          >
            {action.label}
          </PilotButton>
        ) : null}
      </div>
    </PilotCard>
  );
}
