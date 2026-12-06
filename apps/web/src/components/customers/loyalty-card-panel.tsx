"use client";
import { Alert, Button, Card, ConfirmDialog } from "@acropora/ui";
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
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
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

  const revoke = async () => {
    if (revoking) return;
    setRevoking(true);
    setRevokeError(null);
    setRevoked(false);
    try {
      await customersApi.revokeWalletLinks(token, customerId);
      setRevoked(true);
    } catch (cause) {
      setRevokeError(
        cause instanceof Error
          ? cause.message
          : "A Wallet linkek visszavonása nem sikerült.",
      );
    } finally {
      setRevoking(false);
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
      <div className="mt-6 border-t pt-4">
        <h3 className="text-sm font-semibold">Wallet letöltő linkek</h3>
        <p className="mt-1 text-sm text-muted">
          A kártya-levélben az Apple és a Google Wallet linkje 180 napig él. Ha
          a levél rossz kézbe kerülhetett, itt zárhatod le a vevő eddig kiadott
          összes linkjét; a telefonra már felvett kártya marad.
        </p>
        <Button
          type="button"
          variant="secondary"
          className="mt-3"
          disabled={revoking}
          onClick={() => setRevokeOpen(true)}
        >
          Wallet linkek visszavonása
        </Button>
        {revoked ? (
          <Alert
            className="mt-4"
            variant="info"
            title="A Wallet linkek visszavonva"
            description="A vevő eddig kiadott linkjei már nem működnek. A kártya e-mailből újra kiküldhető: az új levélben élő link van."
          />
        ) : null}
        {revokeError ? (
          <Alert
            className="mt-4"
            variant="danger"
            title="A visszavonás nem sikerült"
            description={revokeError}
          />
        ) : null}
      </div>
      <ConfirmDialog
        open={revokeOpen}
        title="Visszavonod a vevő Wallet letöltő linkjeit?"
        consequence="A vevőnek eddig e-mailben kiküldött minden Apple és Google Wallet link megszűnik: aki megnyitja, azt látja, hogy a link nem érvényes. A telefonra már felvett kártya marad, és frissül tovább."
        recovery="A visszavonás nem vonható vissza, de a kártya e-mailből újra kiküldhető, az új levélben már élő link van."
        confirmLabel="Visszavonom"
        busy={revoking}
        onConfirm={() => {
          setRevokeOpen(false);
          void revoke();
        }}
        onCancel={() => setRevokeOpen(false)}
      />
    </Card>
  );
}
