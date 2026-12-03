"use client";

import { ConfirmDialog } from "@acropora/ui";
import { useCallback, useRef, useState, type ReactNode } from "react";

import { ApiError } from "@/lib/api/client";

/**
 * A MÁS SZÁMÚ ÉS A NEM ELLENŐRIZHETŐ PDF MEGERŐSÍTÉSE (kártya c6e8632f, FCSM 224565SZC26; acrobot döntése a #3078 review után). A szerver a kézi
 * csatolásnál és hozzárendelésnél elolvassa a PDF számát, és ha az nem a soré, 409-et ad `PDF_NUMBER_MISMATCH` kóddal, mindkét számmal az
 * üzenetben; ha a számot nem tudta kiolvasni (beszkennelt, olvashatatlan), `PDF_NUMBER_UNVERIFIED` kóddal. A felület mindkét esetben NEM hibát
 * mutat, hanem megerősítést kér, más szöveggel: a jó PDF is lehet különös elrendezésű, és az ember tudhatja, amit a szöveg nem. A megerősítés a
 * második kéréssel megy (`confirmNumberCheck`), és a szerver naplózza. Nem tilt.
 *
 * A három hívóhely (a számla oldala, a Hiányzó számlák hónapja, a hozzárendelés) ugyanezt a kettőt használja: egy helyen áll, hogy ne
 * három változat legyen.
 */
export function isPdfNumberMismatch(cause: unknown): cause is ApiError {
  return (
    cause instanceof ApiError &&
    cause.status === 409 &&
    cause.code === "PDF_NUMBER_MISMATCH"
  );
}

/** A szerver nem tudta kiolvasni a PDF számát: ugyanaz a megerősítés, más kérdéssel. */
export function isPdfNumberUnverified(cause: unknown): cause is ApiError {
  return (
    cause instanceof ApiError &&
    cause.status === 409 &&
    cause.code === "PDF_NUMBER_UNVERIFIED"
  );
}

/**
 * Egy kísérlet, és ha a szerver más számot talált, a megerősítés után egy második. `null`: az ember nem erősítette meg (nincs hiba, nincs
 * csatolás). Minden más hiba továbbmegy a hívónak, a megszokott úton.
 */
export async function withPdfNumberConfirm<T>(
  attempt: (confirmNumberCheck: boolean) => Promise<T>,
  ask: (message: string, unverified?: boolean) => Promise<boolean>,
): Promise<T | null> {
  try {
    return await attempt(false);
  } catch (cause) {
    const mismatch = isPdfNumberMismatch(cause);
    if (!mismatch && !isPdfNumberUnverified(cause)) throw cause;
    if (!(await ask((cause as ApiError).message, !mismatch))) return null;
    return attempt(true);
  }
}

export function usePdfNumberConfirm(): {
  ask: (message: string, unverified?: boolean) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [message, setMessage] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const ask = useCallback(
    (text: string, notVerified = false) =>
      new Promise<boolean>((resolve) => {
        resolver.current = resolve;
        setUnverified(notVerified);
        setMessage(text);
      }),
    [],
  );
  const settle = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setMessage(null);
  };
  const dialog = (
    <ConfirmDialog
      open={message !== null}
      title={unverified ? "A PDF száma nem ellenőrizhető" : "Más számú PDF"}
      consequence={message ?? ""}
      recovery="A csatolás a naplóba kerül. A rossz PDF-et a sorról utólag csak adatjavítással lehet levenni."
      tone="accent"
      confirmLabel="Mégis csatolom"
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  );
  return { ask, dialog };
}
