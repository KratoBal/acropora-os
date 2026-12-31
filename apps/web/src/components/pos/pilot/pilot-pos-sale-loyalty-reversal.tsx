"use client";

import { Alert } from "@acropora/ui";
import type {
  CreatePosLoyaltyReversalInput,
  PosLoyaltyReversalState,
  PosSaleDetail,
  PosSaleLoyaltyReversals,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { refusedByServer } from "@/lib/api/lost-answer";
import { posApi } from "@/lib/api/pos";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  type PilotBadgeVariant,
} from "@/components/pilot/pilot-ui";
import { newPosRequestKey } from "./pilot-pos-shared";

/*
  A BOLTI ELADÁS PONTJÁNAK VISSZAVONÁSA (d21d0594, ac1ef733; acrobot 65293, az A változat). Tételenként (darabra), részlegesen is;
  a pont arányos, és a szerver számolja. CSAK A PONT: a pénz, a készlet és a bizonylat nem változik, ezt a kártya ki is mondja.
  Nincs jóváírt pont (nincs vevő, a jóváírás nem ment át): a kártya nem jelenik meg.
*/

const STATE_LABEL: Record<PosLoyaltyReversalState, string> = {
  DONE: "Levonva",
  PENDING: "Folyamatban",
  SKIPPED: "Nem vont le",
  DIVERGED: "Ellenőrizni kell",
  DRY_RUN: "Próbafuttatás",
};

const STATE_VARIANT: Record<PosLoyaltyReversalState, PilotBadgeVariant> = {
  DONE: "success",
  PENDING: "amber",
  SKIPPED: "danger",
  DIVERGED: "danger",
  DRY_RUN: "grey",
};

const REASON_LABEL: Record<string, string> = {
  INSUFFICIENT_BALANCE: "a vevő egyenlege kevesebb, mint a levonandó pont",
  BELOW_ONE_POINT: "a tételekre nem jut egész pont",
  NO_EMAIL: "a vevőnek nincs e-mail-címe",
  NO_MEDUSA_CUSTOMER: "a webshop nem ismeri a vevőt",
  NO_UNAS_ACCOUNT: "a UNAS-ban nincs ilyen vevő",
  UNAS_AMBIGUOUS: "a UNAS-ban több vevő is van ezzel a címmel",
  UNAS_ACCOUNT_CHANGED: "a UNAS-vevő azóta más",
  BALANCE_UNKNOWN: "a UNAS nem adta meg az egyenleget",
  BALANCE_MOVED: "az egyenleg közben mozdult",
  READBACK_MISMATCH: "a visszaolvasott egyenleg más",
  LEDGER_CONFLICT: "a webshop elutasította",
  GAVE_UP: "a próbák elfogytak",
  WRITE_OFF: "a UNAS-írás ki van kapcsolva",
  WRITE_NO_APPROVAL: "a UNAS-írás jóváhagyás nélkül nem megy",
  ACCRUAL_DRY_RUN: "a jóváírás is csak próbafuttatás volt",
};

const left = (line: PosSaleLoyaltyReversals["lines"][number]): number =>
  Math.max(0, Number(line.quantity) - Number(line.reversedQuantity));

export function PilotPosSaleLoyaltyReversal({
  sale,
  token,
  canManage,
}: {
  sale: PosSaleDetail;
  token: string;
  canManage: boolean;
}) {
  const [summary, setSummary] = useState<PosSaleLoyaltyReversals | null>(null);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The answer was lost: only this same request may go again (`refusedByServer`), so the points cannot be taken twice. */
  const [unanswered, setUnanswered] =
    useState<CreatePosLoyaltyReversalInput | null>(null);

  const load = useCallback(
    () =>
      posApi
        .saleLoyaltyReversals(token, sale.id)
        .then((next) => {
          setSummary(next);
          setQuantities({});
        })
        .catch(() => setSummary(null)),
    [sale.id, token],
  );

  useEffect(() => {
    void load();
  }, [load]);

  if (!summary?.mode) return null;

  const names = new Map(sale.lines.map((line) => [line.id, line]));
  const requested = summary.lines
    .map((line) => ({
      lineId: line.lineId,
      quantity: quantities[line.lineId] ?? 0,
    }))
    .filter((line) => line.quantity > 0);
  const invalid = summary.lines.some(
    (line) => (quantities[line.lineId] ?? 0) > left(line),
  );
  const anyLeft = summary.lines.some((line) => left(line) > 0);

  // what came back at the till and whose points are still with the customer
  const returned = summary.lines
    .map((line) => ({
      lineId: line.lineId,
      // six decimals: 0.3 returned less 0.1 reversed is 0.2, not 0.19999999999999998
      quantity:
        Math.round(
          Math.min(
            left(line),
            Number(line.returnedQuantity) - Number(line.reversedQuantity),
          ) * 1e6,
        ) / 1e6,
    }))
    .filter((line) => line.quantity > 0);

  const submit = async (lines = requested) => {
    setBusy(true);
    setError(null);
    const input = unanswered ?? {
      key: newPosRequestKey("storno"),
      lines,
    };
    try {
      await posApi.reverseSaleLoyalty(token, sale.id, input);
      setUnanswered(null);
      await load();
    } catch (cause) {
      const refused = refusedByServer(cause);
      setUnanswered(refused ? null : input);
      setError(
        refused
          ? cause.message
          : `${cause instanceof ApiError ? `${cause.message} ` : ""}A visszavonás lehet, hogy rögzült. Próbáld újra: ugyanaz a visszavonás kétszer nem von le pontot. Ha előbb újratöltöd a lapot, nézd meg a korábbi visszavonások között, mielőtt újra kéred.`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <PilotCard>
      <PilotCardHeader
        title="Hűségpont"
        action={
          <PilotBadge variant="grey">
            {summary.accruedPoints} pont jóváírva · {summary.reversedPoints}{" "}
            visszavonva
          </PilotBadge>
        }
      />
      <div className="flex flex-col gap-4 p-4 text-xs">
        <p className="text-pilot-grey-600">
          A visszavonás csak a pontot vonja le a vevőtől, a tételek arányában. A
          pénz, a készlet és a bizonylat nem változik.
          {summary.mode === "UNAS"
            ? " A pont a UNAS-egyenlegről jön le."
            : " A pont a webshop egyenlegéről jön le."}
        </p>
        {summary.dryRun ? (
          <Alert
            variant="info"
            title="Próbafuttatás"
            description="A jóváírás sem íródott be a UNAS-ba: a visszavonás csak megmutatja, mit írna."
          />
        ) : null}

        {returned.length > 0 && !unanswered ? (
          <div
            role="status"
            aria-label="Visszáru pontja"
            className="flex flex-col items-start gap-2 rounded-[10px] bg-pilot-grey-100 p-3 text-pilot-grey-900"
          >
            <p>
              Visszáru volt ennél az eladásnál, és a visszahozott tételek pontja
              nincs levonva.
            </p>
            {canManage ? (
              <PilotButton
                variant="secondary"
                size="regular"
                disabled={busy}
                onClick={() => void submit(returned)}
              >
                A visszahozott tételek pontjának levonása
              </PilotButton>
            ) : null}
          </div>
        ) : null}

        {canManage && anyLeft ? (
          <form
            aria-label="Pont visszavonása"
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && (unanswered || (requested.length > 0 && !invalid)))
                void submit();
            }}
          >
            <ul className="flex flex-col gap-2">
              {summary.lines.map((line) => {
                const max = left(line);
                const detail = names.get(line.lineId);
                return (
                  <li
                    key={line.lineId}
                    className="grid grid-cols-[minmax(0,1fr)_auto_96px] items-center gap-3"
                  >
                    <span className="min-w-0 break-words text-pilot-grey-900">
                      {detail?.productName ?? line.lineId}
                    </span>
                    <span className="whitespace-nowrap text-pilot-grey-500 tabular-nums">
                      {line.reversedQuantity} / {line.quantity}{" "}
                      {detail?.unit ?? ""} visszavonva
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={max}
                      step="any"
                      disabled={max <= 0 || busy || unanswered !== null}
                      aria-label={`Visszavont darab: ${detail?.productName ?? line.lineId}`}
                      value={quantities[line.lineId] ?? 0}
                      onChange={(event) =>
                        setQuantities((current) => ({
                          ...current,
                          [line.lineId]: Math.max(
                            0,
                            Number(event.target.value) || 0,
                          ),
                        }))
                      }
                      className="h-[38px] w-full min-w-0 rounded-lg bg-white px-3 py-2 text-right text-[13px] text-pilot-grey-900 ring-1 ring-pilot-grey-500 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500 disabled:opacity-40"
                    />
                  </li>
                );
              })}
            </ul>
            {invalid ? (
              <p className="text-red-600">
                Egy tételből több van megadva, mint amennyi visszavonható.
              </p>
            ) : null}
            {error ? (
              <Alert
                variant="danger"
                title={
                  unanswered ? "Nem tudni, hogy rögzült-e" : "Hiba történt"
                }
                description={error}
              />
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <PilotButton
                variant="secondary"
                size="regular"
                disabled={busy || unanswered !== null}
                onClick={() =>
                  setQuantities(
                    Object.fromEntries(
                      summary.lines.map((line) => [line.lineId, left(line)]),
                    ),
                  )
                }
              >
                Minden tétel
              </PilotButton>
              <PilotButton
                variant="danger"
                size="regular"
                type="submit"
                disabled={
                  busy || (!unanswered && (requested.length === 0 || invalid))
                }
              >
                {unanswered ? "Újrapróbálás" : "Pont visszavonása"}
              </PilotButton>
            </div>
          </form>
        ) : null}

        {summary.reversals.length > 0 ? (
          <ul
            aria-label="Korábbi visszavonások"
            className="flex flex-col gap-2"
          >
            {summary.reversals.map((reversal) => (
              <li
                key={reversal.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-pilot-grey-100 p-3"
              >
                <span className="text-pilot-grey-900">
                  {new Date(reversal.createdAt).toLocaleString("hu-HU")} ·{" "}
                  {reversal.points} pont
                  {reversal.reason ? (
                    <span className="text-pilot-grey-500">
                      {" "}
                      ({REASON_LABEL[reversal.reason] ?? reversal.reason})
                    </span>
                  ) : null}
                </span>
                <PilotBadge variant={STATE_VARIANT[reversal.state]}>
                  {STATE_LABEL[reversal.state]}
                </PilotBadge>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </PilotCard>
  );
}
