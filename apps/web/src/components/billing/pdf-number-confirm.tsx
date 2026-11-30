"use client";

import { ConfirmDialog } from "@acropora/ui";
import { useCallback, useRef, useState, type ReactNode } from "react";

import { ApiError } from "@/lib/api/client";

/**
 * A MÁS SZÁMÚ PDF MEGERŐSÍTÉSE (kártya c6e8632f, FCSM 224565SZC26). A szerver a kézi csatolásnál és hozzárendelésnél elolvassa a PDF
 * számát, és ha az nem a soré, 409-et ad `PDF_NUMBER_MISMATCH` kóddal, mindkét számmal az üzenetben. A felület ilyenkor NEM hibát mutat,
 * hanem megerősítést kér: a jó PDF is lehet különös elrendezésű, és az ember tudhatja, amit a szöveg nem. A megerősítés a második
 * kéréssel megy (`confirmNumberMismatch`), és a szerver naplózza.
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

/**
 * Egy kísérlet, és ha a szerver más számot talált, a megerősítés után egy második. `null`: az ember nem erősítette meg (nincs hiba, nincs
 * csatolás). Minden más hiba továbbmegy a hívónak, a megszokott úton.
 */
export async function withPdfNumberConfirm<T>(
  attempt: (confirmNumberMismatch: boolean) => Promise<T>,
  ask: (message: string) => Promise<boolean>,
): Promise<T | null> {
  try {
    return await attempt(false);
  } catch (cause) {
    if (!isPdfNumberMismatch(cause)) throw cause;
    if (!(await ask(cause.message))) return null;
    return attempt(true);
  }
}

export function usePdfNumberConfirm(): {
  ask: (message: string) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [message, setMessage] = useState<string | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const ask = useCallback(
    (text: string) =>
      new Promise<boolean>((resolve) => {
        resolver.current = resolve;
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
      title="Más számú PDF"
      consequence={message ?? ""}
      recovery="A csatolás a naplóba kerül. A rossz PDF-et a sorról utólag csak adatjavítással lehet levenni."
      confirmLabel="Mégis csatolom"
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  );
  return { ask, dialog };
}
