"use client";
import { Alert, Button, Card } from "@acropora/ui";
import { useState } from "react";

import { customersApi } from "@/lib/api/customers";
import { formatPoints, formatReadAt } from "./customer-points-format";

/**
 * A VEVŐ PONTEGYENLEGE A UNAS-BÓL (kártya 5cb844bf; acrobot 65361). Az érték a UNAS vevő-szinkron mentett tükre, mellette az olvasás
 * ideje; a Frissítés gomb egy vevőre olvas a UNAS-ból (a UNAS-ba nem ír). Az oldal betöltése nem kérdezi a UNAS-t.
 */
export function CustomerPointsPanel({
  token,
  customerId,
  initial,
  canRefresh,
}: {
  token: string;
  customerId: string;
  initial: { balance: number; readAt: string } | null | undefined;
  canRefresh: boolean;
}) {
  const [points, setPoints] = useState(initial ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setPoints(await customersApi.refreshUnasPoints(token, customerId));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Az egyenleg frissítése nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-6" data-testid="customer-points">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Pontegyenleg</h2>
          {points ? (
            <>
              <p className="mt-2 text-2xl font-semibold tabular-nums">
                {formatPoints(points.balance)}
              </p>
              <p className="mt-1 text-sm text-muted">
                A UNAS-ból olvasva: {formatReadAt(points.readAt)}
              </p>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">
              Még nem olvastuk a UNAS-ból.
            </p>
          )}
        </div>
        {canRefresh ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void refresh()}
            disabled={busy}
          >
            {busy ? "Frissítés…" : "Frissítés"}
          </Button>
        ) : null}
      </div>
      {error ? (
        <Alert
          className="mt-4"
          variant="danger"
          title="Az egyenleg nem frissült"
          description={error}
        />
      ) : null}
    </Card>
  );
}
