"use client";

import type {
  PosReturnLoyaltyReason,
  PosReturnLoyaltyState,
  PosReturnView,
} from "@acropora/types";
import { useState } from "react";

import { posApi } from "@/lib/api/pos";
import { PilotButton, PilotInput } from "@/components/pilot/pilot-ui";

/*
  THE POINTS OF ONE RETURN THAT HAVE NOT GOT BACK TO THE CUSTOMER (card 3b24c63d). Waiting: it goes by itself. Stopped: we owe the
  customer, so it says why and offers the two ways out. "Próbáld újra" comes first: it cannot count twice, the webshop keeps one entry
  per return. By hand only after looking at the customer's points, because a lost answer may hide one that went through.
*/

const REASON: Record<PosReturnLoyaltyReason, string> = {
  NO_CUSTOMER:
    "a vevőnek nincs meg az a fiókja a webshopban, amelyikből fizetett",
  CONFLICT: "a webshopban ehhez a visszavételhez már más pontszám áll",
  GAVE_UP: "a webshop sokadik próbára sem fogadta",
};

const STATE: Record<PosReturnLoyaltyState, string> = {
  DONE: "visszaírva",
  PENDING: "a visszaírása folyamatban, magától megtörténik",
  DIVERGED: "nem ment vissza",
  RESOLVED: "kézzel rendezve",
};

const NOTE_MIN = 10;

export function PilotPosReturnLoyalty({
  row,
  token,
  canManage,
  onChanged,
}: {
  row: PosReturnView;
  token: string;
  canManage: boolean;
  /** Read the returns again; also after a refusal, which means somebody else has settled it. */
  onChanged: () => Promise<unknown>;
}) {
  const [byHand, setByHand] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loyalty = row.loyalty;
  if (!loyalty) return null;
  const stopped = loyalty.state === "DIVERGED";

  const run = async (step: () => Promise<PosReturnView>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
      setByHand(false);
      setNote("");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A művelet nem sikerült.",
      );
    }
    await onChanged();
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-2">
      <span className={stopped ? "text-red-600" : "text-pilot-grey-600"}>
        {loyalty.points} pont: {STATE[loyalty.state]}
        {stopped && loyalty.reason ? `, mert ${REASON[loyalty.reason]}` : ""}.
      </span>
      {stopped && canManage ? (
        <>
          <div className="flex flex-wrap gap-2">
            <PilotButton
              variant="primary"
              size="regular"
              disabled={busy}
              onClick={() =>
                void run(() => posApi.retryReturnLoyalty(token, row.id))
              }
            >
              Próbáld újra
            </PilotButton>
            <PilotButton
              variant="secondary"
              size="regular"
              disabled={busy}
              onClick={() => setByHand((current) => !current)}
            >
              Kézzel rendezve
            </PilotButton>
          </div>
          {byHand ? (
            <form
              aria-label={`Kézi rendezés: ${row.number}`}
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy && note.trim().length >= NOTE_MIN)
                  void run(() =>
                    posApi.resolveReturnLoyalty(token, row.id, note.trim()),
                  );
              }}
            >
              <p className="text-pilot-grey-600">
                Előbb nézd meg a vevő pontmozgásait a webshopban. Ha a{" "}
                {loyalty.points} pont már ott van, ne írd jóvá még egyszer. Az
                OS innen nem ír pontot, csak lezárja ezt a sort.
              </p>
              <PilotInput
                aria-label="Mit ellenőriztél vagy javítottál"
                placeholder="Mit ellenőriztél vagy javítottál (legalább 10 karakter)"
                maxLength={500}
                disabled={busy}
                value={note}
                onChange={setNote}
              />
              <PilotButton
                variant="secondary"
                size="regular"
                type="submit"
                disabled={busy || note.trim().length < NOTE_MIN}
              >
                Lezárás
              </PilotButton>
            </form>
          ) : null}
        </>
      ) : null}
      {error ? (
        <span role="alert" className="text-red-600">
          {error}
        </span>
      ) : null}
    </div>
  );
}
