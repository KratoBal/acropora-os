"use client";

import { PilotButton, PilotDialog } from "@acropora/ui";

import { ApiError } from "@/lib/api/client";

/** The server's question after a stock count, when it asked one instead of moving the stock; anything else is an ordinary error. */
export const arrivalQuestionOf = (cause: unknown): string | null =>
  cause instanceof ApiError && cause.code === "ARRIVAL_AFTER_COUNT_REQUIRED"
    ? cause.message
    : null;

/**
 * A LELTÁR UTÁNI KÉRDÉS (Balázs leltára, 2027. január; acrobot 87733): az áru a leltár előtt vagy után érkezett. A kérdés szövegét és azt,
 * hogy fel kell-e tenni, a szerver mondja meg; itt csak a két válasz áll. Előre kiválasztott válasz nincs, és egyik gomb sem az elsődleges:
 * a rossz válasz a készletet rontja el, tehát ne lehessen átkattintani rajta.
 */
export function ArrivalAfterCountDialog({
  question,
  beforeHint,
  onBefore,
  onAfter,
  onClose,
}: {
  question: string | null;
  /** mi történik, ha előtte érkezett */
  beforeHint: string;
  onBefore: () => void;
  onAfter: () => void;
  onClose: () => void;
}) {
  if (!question) return null;
  return (
    <PilotDialog open onClose={onClose}>
      <div
        role="dialog"
        aria-label="Mikor érkezett az áru?"
        className="space-y-4 p-5"
      >
        <h2 className="text-base font-semibold text-pilot-grey-900">
          Mikor érkezett az áru?
        </h2>
        <p className="text-sm text-pilot-grey-900">{question}</p>
        <p className="text-sm text-pilot-grey-600">{beforeHint}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <PilotButton type="button" variant="ghost" onClick={onClose}>
            Mégse
          </PilotButton>
          <PilotButton type="button" variant="secondary" onClick={onBefore}>
            A leltár előtt
          </PilotButton>
          <PilotButton type="button" variant="secondary" onClick={onAfter}>
            A leltár után
          </PilotButton>
        </div>
      </div>
    </PilotDialog>
  );
}
