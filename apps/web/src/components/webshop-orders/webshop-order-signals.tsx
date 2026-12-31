"use client";
import {
  WEBSHOP_SIGNAL_REASON_MAX,
  WEBSHOP_SIGNAL_REASON_MIN,
  type WebshopOrderDetail,
  type WebshopOrderSignal,
  type WebshopOrderSignalKind,
  type WebshopSignalRef,
  type WebshopSignalSettleInput,
} from "@acropora/types";
import { PilotButton } from "@/components/pilot/pilot-ui";
import { useId, useState } from "react";

import { formatDateTimeHu } from "@/lib/format/date";

/** The settling of this signal as it stands now; its own notice is then silent, the section says it instead. */
export const settledSignal = (
  order: Pick<WebshopOrderDetail, "signals">,
  kind: WebshopOrderSignalKind,
) => order.signals?.find((one) => one.signal === kind)?.settled;

/** What each signal says, and what settling it by hand means (card 95d0169f). */
const SIGNAL_TEXT: Record<
  WebshopOrderSignalKind,
  { says: string; settling: string }
> = {
  placement_letter: {
    says: "A leadáskor menő levél nem ment ki.",
    settling:
      "Akkor jelöld rendezettnek, ha az ÁSZF-et és az elállási tájékoztatót kézzel elküldted a vevőnek.",
  },
  pickup_unpaid: {
    says: "A lezárt átvétel pénze nem látszik.",
    settling:
      "Akkor jelöld rendezettnek, ha a pénz megvan, csak a rendszer nem látja (például a vevő a pénztárnál fizetett), vagy már nem jár.",
  },
  invoice: {
    says: "A lezárt rendelésnek nincs számlája.",
    settling:
      "Akkor jelöld rendezettnek, ha ehhez a rendeléshez nem készül számla (például visszahozták az árut). A „Számla hiányzik” listáról is lekerül.",
  },
};

/** The signals that may be settled by hand, each with its button; the settled ones with who, when and why. */
export function SignalsSection({
  signals,
  canManage,
  onSettle,
  onReopen,
}: {
  signals: readonly WebshopOrderSignal[];
  canManage: boolean;
  onSettle: (input: WebshopSignalSettleInput) => Promise<void>;
  onReopen: (input: WebshopSignalRef) => Promise<void>;
}) {
  return (
    <section
      aria-label="Kézzel rendezhető jelzések"
      className="space-y-3 rounded-2xl border border-pilot-grey-200 bg-white px-5 py-4 text-sm"
    >
      {signals.map((signal) => (
        <SignalRow
          // a signal come back on another basis is another question: its half-written reason goes with it
          key={`${signal.signal}-${signal.basis}`}
          signal={signal}
          canManage={canManage}
          onSettle={onSettle}
          onReopen={onReopen}
        />
      ))}
    </section>
  );
}

/** One call at a time, and its refusal in the server's own words. */
export function useAct() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const act = async (job: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    try {
      await job();
    } catch (error) {
      setFailure(
        error instanceof Error && error.message
          ? error.message
          : "A művelet nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, act };
}

export function Refusal({ children }: { children: string | null }) {
  return children ? (
    <p role="alert" className="text-pilot-red-700">
      {children}
    </p>
  ) : null;
}

/** Why and how it was settled: a sentence, not a word. */
export function ReasonField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block text-xs text-pilot-grey-600">
      {label} (legalább {WEBSHOP_SIGNAL_REASON_MIN} karakter)
      <textarea
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={WEBSHOP_SIGNAL_REASON_MAX}
        rows={2}
        className="mt-1 w-full rounded-lg border border-pilot-grey-500 p-2 text-sm"
      />
    </label>
  );
}

function SignalRow({
  signal: { signal, basis, settled },
  canManage,
  onSettle,
  onReopen,
}: {
  signal: WebshopOrderSignal;
  canManage: boolean;
  onSettle: (input: WebshopSignalSettleInput) => Promise<void>;
  onReopen: (input: WebshopSignalRef) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { busy, failure, act } = useAct();
  const { says, settling } = SIGNAL_TEXT[signal];
  // two signals under each other have the same two buttons: which one is meant is said by its sentence
  const sentence = useId();
  const run = (job: () => Promise<void>) =>
    act(async () => {
      await job();
      setOpen(false);
      setReason("");
    });
  const refusal = <Refusal>{failure}</Refusal>;
  if (settled)
    return (
      <div data-testid={`jel-rendezve-${signal}`} className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p id={sentence} className="min-w-0 break-words text-pilot-grey-600">
            {says} Rendezve: {settled.by ?? "ismeretlen kezelő"},{" "}
            {formatDateTimeHu(settled.at)}: {settled.reason}
          </p>
          {canManage ? (
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={busy}
              aria-describedby={sentence}
              onClick={() => void run(() => onReopen({ signal, basis }))}
            >
              Rendezés visszavonása
            </PilotButton>
          ) : null}
        </div>
        {refusal}
      </div>
    );
  return (
    <div data-testid={`jel-${signal}`} className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p id={sentence} className="font-medium text-pilot-red-700">
          {says}
        </p>
        {canManage && !open ? (
          <PilotButton
            size="regular"
            variant="secondary"
            aria-describedby={sentence}
            onClick={() => setOpen(true)}
          >
            Rendezve
          </PilotButton>
        ) : null}
      </div>
      {canManage && open ? (
        <div className="space-y-2">
          <p className="text-pilot-grey-700">
            {settling} A neved, az idő és az indok a rendelésen marad.
          </p>
          <ReasonField
            label="Hogyan rendeződött?"
            value={reason}
            onChange={setReason}
          />
          {refusal}
          <div className="flex gap-2">
            <PilotButton
              size="regular"
              variant="primary"
              disabled={
                busy || reason.trim().length < WEBSHOP_SIGNAL_REASON_MIN
              }
              onClick={() =>
                void run(() =>
                  onSettle({ signal, basis, reason: reason.trim() }),
                )
              }
            >
              Rendezettnek jelölöm
            </PilotButton>
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Mégse
            </PilotButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
