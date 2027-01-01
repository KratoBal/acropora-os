"use client";

import { PilotButton } from "@acropora/ui";
import { stockQuantityRefusal } from "@acropora/types";
import { useLayoutEffect, useRef, useState } from "react";

/** A product that already has a number, and a new one typed for it. */
export interface CountChoice {
  lineId: string;
  productName: string;
  sku: string;
  /** the number that stands */
  base: number;
  /** who wrote it and when, as the line shows it; null when the page does not know */
  baseBy: string | null;
  typed: number;
}

export type CountAnswer = "add" | "replace" | "cancel";

const quantity = (value: number) =>
  value.toLocaleString("hu-HU", { maximumFractionDigits: 6 });

/** Decimal places the database keeps, without the binary tail of 0.1 + 0.2. */
export function addCounts(left: number, right: number): number {
  return Number((left + right).toFixed(6));
}

/*
  THE SAME PRODUCT COUNTED TWICE (acrobot 88663): it stands on the shelf and in the store room, or a colleague has counted it too. The
  counter says what the second number means. No button has the focus and no Enter presses one: the reader types a code and an Enter into
  whatever is open, and that must not decide. What it types here goes nowhere; a line says so.
*/
export function InventoryCountChoiceDialog({
  choice,
  waiting,
  onAnswer,
}: {
  choice: CountChoice;
  /** how many more questions stand behind this one */
  waiting: number;
  onAnswer: (answer: CountAnswer) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [scanned, setScanned] = useState(false);
  const answered = useRef(false);
  const sum = addCounts(choice.base, choice.typed);

  // before the first key can arrive: what is scanned as the window opens must not reach the field behind it
  useLayoutEffect(() => {
    box.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        setScanned(true);
        return;
      }
      if (event.key.length !== 1 || event.key === " ") return;
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  // the second click of a double click decides nothing: not this question again, and not the next one that opens under the pointer
  const answer = (value: CountAnswer, clicks: number) => {
    if (answered.current || clicks > 1) return;
    answered.current = true;
    onAnswer(value);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-dusk-900/40 p-4">
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Ez a termék már meg van számolva"
        className="max-h-full w-full max-w-md space-y-3 overflow-y-auto rounded-xl border border-dusk-200 bg-white p-5 shadow-lg outline-none"
      >
        <p className="text-sm font-semibold text-dusk-900">
          Ez a termék már meg van számolva
        </p>
        <p className="text-sm text-dusk-700">
          {choice.productName} ({choice.sku})
        </p>
        <p className="text-sm text-dusk-700">
          Már beírva: <strong>{quantity(choice.base)}</strong>
          {choice.baseBy ? ` (${choice.baseBy})` : ""}. Te most ezt írtad:{" "}
          <strong>{quantity(choice.typed)}</strong>.
        </p>
        <p className="text-sm text-dusk-500">
          Ha máshol is áll belőle (polc és raktár), add össze. Ha az előző szám
          rossz volt, cseréld le.
        </p>
        <div className="flex flex-col gap-2">
          <PilotButton
            onClick={(event) => answer("add", event.detail)}
            disabled={stockQuantityRefusal(sum) !== null}
          >
            {`Összeadom (${quantity(choice.base)} + ${quantity(choice.typed)} = ${quantity(sum)})`}
          </PilotButton>
          <PilotButton
            variant="secondary"
            onClick={(event) => answer("replace", event.detail)}
          >
            {`Lecserélem (${quantity(choice.typed)})`}
          </PilotButton>
          <PilotButton
            variant="ghost"
            onClick={(event) => answer("cancel", event.detail)}
          >
            {`Mégsem (marad ${quantity(choice.base)})`}
          </PilotButton>
        </div>
        {scanned ? (
          <p role="status" className="text-sm font-semibold text-amber-700">
            A beolvasás most nem számít: előbb válassz itt.
          </p>
        ) : null}
        {waiting > 0 ? (
          <p className="text-xs text-dusk-500">
            {`Utána még ${quantity(waiting)} ilyen kérdés jön.`}
          </p>
        ) : null}
      </div>
    </div>
  );
}
