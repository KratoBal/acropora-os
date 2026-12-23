"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import {
  PilotButton,
  PilotDataRow,
  PilotFormField,
  PilotInput,
  PilotSelect,
} from "@acropora/ui";
import {
  checkBillingIssueDates,
  type BillingIssueConfirmation,
  type BillingIssueSummary,
} from "@acropora/types";

/**
 * THE INVOICE CONFIRMATION (card 7ba97e0d; Balázs 2026-11-11 11:12-11:20 UTC).
 *
 * Before an invoice is issued, this window shows its basic data as the SERVER will send it (the issue summary comes
 * from the issue's own builder): the buyer's name, address and tax number, the issue date, the fulfilment date, the
 * payment due date, the payment method, and the address it goes to. The three dates are editable and the invoice is
 * made with them; the rest is shown only. For a card payment the due date follows the issue date (Balázs 11:14).
 *
 * "Elküldöm e-mailben" (Balázs 11:20): checked, the issued invoice goes to the address shown here. Where the sending
 * is part of the issue (an e-invoice), it is checked and cannot be unchecked; where the type is never sent, it is
 * not shown.
 */
export type BillingIssueDelivery = "REQUIRED" | "OPTIONAL" | "NONE";

export function BillingIssueConfirmDialog({
  open,
  title,
  consequence,
  confirmLabel,
  summary,
  loadError,
  customerHref,
  recipients,
  delivery,
  send,
  onSendChange,
  busy = false,
  paymentMethodChoices,
  onPaymentMethodChange,
  loadErrorAction,
  testIssuer,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  /** What issuing means (the text the old confirmation carried). */
  consequence?: string;
  confirmLabel: string;
  /** Null while it loads. */
  summary: BillingIssueSummary | null;
  /** Why the summary could not be made (the issue would refuse the same way). */
  loadError: string | null;
  /**
   * The buyer's own page (Luca, 2026-11-12, card 7dd76d60): the server names a missing or incomplete buyer address in
   * `loadError`, and the fix lives on the customer, so the error links there. It opens in a new tab, so the dialog
   * and the draft behind it stay. Absent: no link.
   */
  customerHref?: string;
  /**
   * A FIX NEXT TO THE SERVER'S REASON (Balázs 2026-12-17, acrobot 75969): "Partner frissítése a rendelés adataival", so the person
   * does not have to leave the window. The caller decides when it applies (the reason it can fix) and asks for a new summary after.
   */
  loadErrorAction?: { label: string; onClick: () => void; busy?: boolean };
  /**
   * The server issues through the stub (`useBillingTestIssuer`): the TESZT notice shows in every state of the window, also while the
   * summary loads or after it was refused (barracuda 76010). The summary's own flag still counts.
   */
  testIssuer?: boolean;
  /** The address(es) the invoice goes to, as the letter will carry them. */
  recipients: readonly string[];
  delivery: BillingIssueDelivery;
  send: boolean;
  onSendChange: (send: boolean) => void;
  busy?: boolean;
  /**
   * THE PAYMENT METHOD IS A CHOICE when the server offers one (a pay-at-store webshop order: Készpénz or Bankkártya, Balázs
   * 2026-12-17 08:12:52 UTC). Picking asks the caller for a new summary with it (the digest covers the method); absent: shown only.
   */
  paymentMethodChoices?: readonly string[] | null;
  onPaymentMethodChange?: (method: string) => void;
  onConfirm: (confirmation: BillingIssueConfirmation, send: boolean) => void;
  onCancel: () => void;
}) {
  /*
    THE DATES ARE THE SUMMARY'S UNTIL EDITED, IN THE SAME RENDER: the edited values belong to one summary (its key),
    and a new summary starts from its own dates. Copying them in an effect left one render with empty dates, in which
    "Kiállítom" was off and a quick click was lost.
  */
  const [edited, setEdited] = useState<{
    key: string;
    issueDate: string;
    fulfillmentDate: string;
    dueDate: string;
  } | null>(null);
  const key = summary
    ? [
        summary.fingerprint,
        summary.issueDate,
        summary.fulfillmentDate,
        summary.dueDate,
      ].join("|")
    : "";
  const current =
    edited && edited.key === key
      ? edited
      : {
          key,
          issueDate: summary?.issueDate ?? "",
          fulfillmentDate: summary?.fulfillmentDate ?? "",
          dueDate: summary?.dueDate ?? "",
        };
  const { issueDate, fulfillmentDate, dueDate } = current;
  // A VEVŐ MÁS NYITOTT ELŐLEGE (barracuda 75116): a "másik munka" jelölés az adott összesítőé, egy új összesítő újra kérdez
  const [otherWorkFor, setOtherWorkFor] = useState<string | null>(null);
  const openAdvances = summary?.openAdvances ?? [];
  const otherWork = otherWorkFor === key;
  const setIssueDate = (value: string) =>
    setEdited({ ...current, issueDate: value });
  const setFulfillmentDate = (value: string) =>
    setEdited({ ...current, fulfillmentDate: value });
  const setDueDate = (value: string) =>
    setEdited({ ...current, dueDate: value });

  // ESC is "Mégsem": the safe direction, as in every confirmation
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const follows = summary?.dueDateFollowsIssueDate ?? false;
  const shownDue = follows ? issueDate : dueDate;
  const dates = summary
    ? checkBillingIssueDates(
        { issueDate, fulfillmentDate, dueDate: shownDue || null },
        {
          today: summary.issueDate,
          showsPaymentFields: summary.showsPaymentFields,
          dueDateFollowsIssueDate: follows,
        },
      )
    : null;
  const sending = delivery === "REQUIRED" || (delivery === "OPTIONAL" && send);
  const blocked =
    !summary || !dates?.ok
      ? dates && !dates.ok
        ? dates.error
        : null
      : sending && recipients.length === 0
        ? "Nincs e-mail cím, ahová a számla kimehetne: add meg a kiküldési e-mailben, vagy ne küldd ki."
        : openAdvances.length > 0 && !otherWork
          ? "Jelöld, hogy ez a számla másik munkáról szól, vagy készíts végszámlát az előlegszámláról."
          : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-pilot-grey-900/30 p-4"
      onClick={busy ? undefined : onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="billing-issue-confirm"
        className="w-full max-w-lg space-y-4 rounded-xl bg-white p-5 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="text-sm font-semibold text-pilot-grey-900">{title}</p>
        {testIssuer || summary?.testIssuer ? (
          <p
            role="note"
            data-testid="billing-issue-test-issuer"
            className="rounded-lg bg-amber-50 p-3 text-sm font-semibold text-amber-900"
          >
            TESZT-SZERVER: a kiállítás nem hívja a Számlázz.hu-t, valódi
            bizonylat nem készül. Az álszámlázó TESZT- kezdetű sorszámot ad, a
            PDF-en is az áll, hogy nem valódi.
          </p>
        ) : consequence ? (
          <p className="text-sm text-pilot-grey-700">{consequence}</p>
        ) : null}

        {loadError ? (
          <div role="alert" className="space-y-1 text-sm text-rose-700">
            <p>{loadError}</p>
            {loadErrorAction ? (
              <PilotButton
                variant="secondary"
                onClick={loadErrorAction.onClick}
                disabled={loadErrorAction.busy}
              >
                {loadErrorAction.busy ? "Frissítés…" : loadErrorAction.label}
              </PilotButton>
            ) : null}
            {customerHref ? (
              <p>
                Ha a hiba a vevő adatairól szól (például a címről), az
                adatlapján javítható:{" "}
                <Link
                  href={customerHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline"
                >
                  A vevő adatlapja
                </Link>{" "}
                (új lapon nyílik, a számla vázlata itt megmarad).
              </p>
            ) : null}
          </div>
        ) : !summary ? (
          <p className="text-sm text-pilot-grey-500">
            A számla adatainak betöltése…
          </p>
        ) : (
          <>
            <div>
              <PilotDataRow
                label="Vevő neve"
                value={summary.buyerName}
                labelWidth="140px"
              />
              <PilotDataRow
                label="Vevő címe"
                value={summary.buyerAddress}
                labelWidth="140px"
              />
              <PilotDataRow
                label="Adószám"
                value={
                  summary.buyerTaxNumber ??
                  summary.buyerEuTaxNumber ??
                  undefined
                }
                labelWidth="140px"
              />
              {summary.showsPaymentFields &&
              paymentMethodChoices?.length &&
              onPaymentMethodChange ? (
                <PilotFormField label="Fizetési mód">
                  <PilotSelect
                    aria-label="Fizetési mód"
                    value={summary.paymentMethod ?? paymentMethodChoices[0]!}
                    onChange={(next) => onPaymentMethodChange(next)}
                    disabled={busy}
                    chevron
                  >
                    {paymentMethodChoices.map((method) => (
                      <option key={method} value={method}>
                        {method}
                      </option>
                    ))}
                  </PilotSelect>
                </PilotFormField>
              ) : summary.showsPaymentFields ? (
                <PilotDataRow
                  label="Fizetési mód"
                  value={summary.paymentMethod ?? undefined}
                  labelWidth="140px"
                />
              ) : null}
              {delivery !== "NONE" ? (
                <PilotDataRow
                  label="Küldési cím"
                  value={recipients.join(", ") || undefined}
                  labelWidth="140px"
                />
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <PilotFormField label="Számla kelte">
                <PilotInput
                  aria-label="Számla kelte"
                  type="date"
                  value={issueDate}
                  max={summary.issueDate}
                  onChange={setIssueDate}
                  disabled={busy}
                />
              </PilotFormField>
              <PilotFormField label="Teljesítés ideje">
                <PilotInput
                  aria-label="Teljesítés ideje"
                  type="date"
                  value={fulfillmentDate}
                  onChange={setFulfillmentDate}
                  disabled={busy}
                />
              </PilotFormField>
              {summary.showsPaymentFields ? (
                <PilotFormField label="Fizetési határidő">
                  <PilotInput
                    aria-label="Fizetési határidő"
                    type="date"
                    value={shownDue}
                    min={issueDate || undefined}
                    onChange={setDueDate}
                    disabled={busy || follows}
                    title={
                      follows
                        ? "Kártyás fizetés: azonnal esedékes, a határidő a számla kelte."
                        : undefined
                    }
                  />
                </PilotFormField>
              ) : null}
            </div>
            {follows ? (
              <p className="text-xs text-pilot-grey-500">
                Kártyás fizetés: azonnal esedékes, a fizetési határidő a számla
                kelte.
              </p>
            ) : null}

            {delivery !== "NONE" ? (
              <label className="flex items-center gap-2 text-sm text-pilot-grey-800">
                <input
                  type="checkbox"
                  aria-label="Elküldöm e-mailben"
                  checked={sending}
                  disabled={busy || delivery === "REQUIRED"}
                  onChange={(event) => onSendChange(event.target.checked)}
                />
                Elküldöm e-mailben
                {delivery === "REQUIRED" ? (
                  <span className="text-xs text-pilot-grey-500">
                    (e-számlánál a kiküldés a kiállítás része)
                  </span>
                ) : null}
              </label>
            ) : null}

            {summary.stockWarnings?.length ? (
              <ul
                className="space-y-1 rounded-lg border border-pilot-accent-warm bg-pilot-accent-warm-soft px-3 py-2 text-sm text-pilot-grey-900"
                data-testid="billing-issue-stock-warnings"
              >
                {summary.stockWarnings.map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
            ) : null}

            {openAdvances.length > 0 ? (
              <div
                className="rounded-lg border border-pilot-accent-warm bg-pilot-accent-warm-soft px-3 py-2 text-sm text-pilot-grey-900"
                data-testid="billing-issue-open-advances"
              >
                <p>
                  A vevőnek nyitott előlegszámlája van, végszámla nélkül:{" "}
                  {openAdvances
                    .map(
                      (advance) =>
                        `${advance.invoiceNumber ?? "szám nélkül"}${advance.reference ? ` (${advance.reference})` : ""}`,
                    )
                    .join(", ")}
                  {summary?.openAdvancesMore
                    ? ` és még ${summary.openAdvancesMore}`
                    : ""}
                  . Ha ez a számla ugyanarról a munkáról szól, ne sima számlát
                  állíts ki, hanem végszámlát az előlegszámláról, különben a
                  vevő az előleget kétszer fizeti.
                </p>
                <label className="mt-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={otherWork}
                    disabled={busy}
                    onChange={(event) =>
                      setOtherWorkFor(event.target.checked ? key : null)
                    }
                  />
                  Ez a számla másik munkáról szól
                </label>
              </div>
            ) : null}

            {blocked ? (
              <p role="alert" className="text-sm text-rose-700">
                {blocked}
              </p>
            ) : null}
          </>
        )}

        <div className="flex gap-2">
          <PilotButton
            variant="primary"
            size="regular"
            disabled={
              busy ||
              !summary ||
              Boolean(loadError) ||
              Boolean(blocked) ||
              !dates?.ok
            }
            onClick={() => {
              if (!summary || !dates?.ok) return;
              onConfirm(
                {
                  issueDate: dates.value.issueDate,
                  fulfillmentDate: dates.value.fulfillmentDate,
                  dueDate: dates.value.dueDate,
                  fingerprint: summary.fingerprint,
                  ...(openAdvances.length > 0
                    ? { otherWorkConfirmed: otherWork }
                    : {}),
                },
                sending,
              );
            }}
          >
            {busy ? "Kiállítás folyamatban…" : confirmLabel}
          </PilotButton>
          <PilotButton
            variant="secondary"
            size="regular"
            disabled={busy}
            onClick={onCancel}
          >
            Mégsem
          </PilotButton>
        </div>
        <p className="text-xs text-pilot-grey-500">
          Egy kiállított számla nem vonható vissza; javítani csak sztornóval
          vagy helyesbítő bizonylattal lehet.
        </p>
      </div>
    </div>
  );
}
