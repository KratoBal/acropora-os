"use client";

import { repairScannedText } from "@acropora/types";
import { useRef, type InputHTMLAttributes } from "react";

/** A reader never waits this long between two keys; a hand that puts the keyboard down for the reader always does. */
const SCAN_PAUSE_MS = 200;
/** The shortest EAN: as many digits in a row are a barcode, not a quantity, a price or a percent. */
const SHORTEST_NUMBER_CODE = 8;
/** With a letter in it (a SKU, the shop's own ACR-L label) a shorter one is a code too; "12q" is a slip of the hand. */
const SHORTEST_LETTER_CODE = 5;

/** The code the reader meant, or null when the keys are an ordinary number. */
function scannedCode(typed: string): string | null {
  // on a Hungarian computer the reader types `ö` for 0 and `ü` for the dash
  const code = repairScannedText(typed);
  const shortest = /\p{L}/u.test(code)
    ? SHORTEST_LETTER_CODE
    : SHORTEST_NUMBER_CODE;
  return code.length >= shortest && /^\d+$|\p{L}/u.test(code) ? code : null;
}

/**
 * A number field a barcode cannot stay in. THE SCANNER TYPES WHERE THE FOCUS IS: after a quantity was corrected by hand, the next
 * product's code landed in the quantity, and in the discount it became 100%. So every key typed without a pause is remembered, the
 * letters too, which a number field itself drops. When Enter closes a code, the field gets back the value it had before it (a
 * correction typed just before the scan stays), and `onEnter` gets the code; at any other Enter it gets null.
 */
export function ScanSafeNumberInput<T extends string | number>({
  value,
  onValue,
  onEnter,
  canReturnTo = () => true,
  ...input
}: {
  value: T;
  onValue: (value: T) => void;
  onEnter: (scannedCode: string | null, preventDefault: () => void) => void;
  /** false for a value the field passes through only while it is emptied */
  canReturnTo?: (value: T) => boolean;
} & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "type" | "step" | "onFocus" | "onKeyDown"
>) {
  const entry = useRef({ before: value, typed: "", at: 0 });
  return (
    <input
      {...input}
      type="number"
      step="any"
      value={value}
      onFocus={() => {
        entry.current = { before: value, typed: "", at: 0 };
      }}
      onKeyDown={(event) => {
        const now = entry.current;
        const paused = event.timeStamp - now.at > SCAN_PAUSE_MS;
        now.at = event.timeStamp;
        if (event.key === "Enter") {
          const code = scannedCode(now.typed);
          now.typed = "";
          if (code !== null) {
            event.preventDefault();
            // letters in an empty number field leave it "empty" for React, and in sight for the person
            if (now.before === "") event.currentTarget.value = "";
            onValue(now.before);
          }
          onEnter(code, () => event.preventDefault());
          return;
        }
        if (paused) {
          now.typed = "";
          if (canReturnTo(value)) now.before = value;
        }
        // the reader holds Shift before a capital; a shortcut (paste) or an editing key is a hand
        if (event.key === "Shift") return;
        now.typed =
          event.key.length === 1 && !event.ctrlKey && !event.metaKey
            ? now.typed + event.key
            : "";
      }}
    />
  );
}
