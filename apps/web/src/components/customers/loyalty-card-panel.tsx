"use client";
import { Alert, Button, Card } from "@acropora/ui";
import type { LoyaltyCardRequestResult } from "@acropora/types";
import { useState } from "react";

import { customersApi } from "@/lib/api/customers";

/**
 * THE DIGITAL LOYALTY CARD FROM THE CUSTOMER PAGE (card e295215d, slice 2). The card goes only when the customer asked for it
 * (data handling, acrobot 64894): the colleague ticks that, and the server records who and when. It goes to the SAVED address
 * (an unsaved edit in the form above is not what the server reads), with the customer number and its QR.
 */
export function LoyaltyCardPanel({
  token,
  customerId,
  savedEmail,
}: {
  token: string;
  customerId: string;
  savedEmail: string | null | undefined;
}) {
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<LoyaltyCardRequestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const email = savedEmail?.trim() || null;

  const send = async () => {
    // the button is disabled until ticked and absent without an address; this stops a second click before the re-render
    if (busy) return;
    setBusy(true);
    setError(null);
    setSent(null);
    try {
      setSent(await customersApi.requestLoyaltyCard(token, customerId));
      setAsked(false);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A kártya nem ment ki.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-6">
      <h2 className="font-semibold">Digitális törzskártya</h2>
      <p className="mt-1 text-sm text-muted">
        A vevő e-mailben kapja meg a vevőszámát és a QR-kódját; a bolti és a
        webshopos pontjai közösek.
      </p>
      {email ? (
        <div className="mt-4 space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={asked}
              disabled={busy}
              onChange={(event) => setAsked(event.target.checked)}
            />
            A vevő kérte a törzskártyát
          </label>
          <Button
            type="button"
            disabled={!asked || busy}
            onClick={() => void send()}
          >
            {busy ? "Küldés..." : `Kártya küldése: ${email}`}
          </Button>
        </div>
      ) : (
        <Alert
          className="mt-4"
          variant="info"
          title="Nincs mentett e-mail-cím"
          description="A törzskártya e-mailben megy: előbb add meg és mentsd a vevő e-mail-címét."
        />
      )}
      {sent ? (
        <Alert
          className="mt-4"
          variant="info"
          title="A törzskártya elküldve"
          description={`Címzett: ${sent.email}, vevőszám: ${sent.customerNumber}.`}
        />
      ) : null}
      {error ? (
        <Alert
          className="mt-4"
          variant="danger"
          title="A törzskártya nem ment ki"
          description={error}
        />
      ) : null}
    </Card>
  );
}
