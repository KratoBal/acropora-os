"use client";

import { PilotButton } from "@acropora/ui";
import { useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";

/**
 * A MEGŐRZÉS ALATT ÁLLÓ DOKUMENTUM TÖRLÉSE, ADMINISZTRÁTORI INDOKKAL (task t-20261205-dokumodell-torlo; az API: #3219).
 *
 * A három dokumentum-sor törlés (eszköz, hibajegy, partnermegrendelés) egy PERMANENT vagy még le nem járt osztályú dokumentumra 409-et
 * ad. Ha nincs rajta visszatartás, egy belső OWNER vagy ADMIN indokkal mégis törölheti, és az indok az audit-naplóba kerül. Ez a fájl
 * két dolgot tud:
 *
 *   - `retentionOverrideOf` megmondja egy törlés hibájáról, hogy indokkal feloldható-e. A szerver gépi kódja dönt
 *     (`DOCUMENT_RETAINED_OVERRIDABLE`), nem a mondat vége: a mondat ember számára íródott, és átírható.
 *   - a párbeszéd bekéri az indokot. Az ELSŐ kérdés (biztos törlöd?) a képernyő `ConfirmDialog`-ja marad; ez a második lépés, és
 *     csak akkor jön, ha a szerver a megőrzés miatt nemet mondott.
 *
 * Az indok a DELETE kérés törzsében megy. Mérve (2026-12-05): böngésző, Next rewrite-proxy és a lefordított API között megérkezik.
 */

/** A szerver kódja, ha a dokumentum indokkal törölhető. */
export const RETENTION_OVERRIDABLE_CODE = "DOCUMENT_RETAINED_OVERRIDABLE";

/** Az API `DeleteDocumentDto`-jának határai: rövidebb indokra a szerver angol validátor-üzenettel felelne. */
export const DELETE_REASON_MIN = 5;
export const DELETE_REASON_MAX = 300;

/** A szerver mondata, ha a hiba indokkal feloldható megőrzési elutasítás; különben `null`. */
export function retentionOverrideOf(cause: unknown): string | null {
  return cause instanceof ApiError &&
    cause.status === 409 &&
    cause.code === RETENTION_OVERRIDABLE_CODE
    ? cause.message
    : null;
}

/** Ugyanaz a próba, amit az API `retentionOverrideFor`-ja tesz: belső OWNER vagy ADMIN, partner- és szállítói kötés nélkül. */
export function canOverrideRetention(
  user:
    | {
        role: string;
        customerId?: string | null;
        supplierId?: string | null;
      }
    | null
    | undefined,
): boolean {
  return (
    !!user &&
    ["OWNER", "ADMIN"].includes(user.role) &&
    !user.customerId &&
    !user.supplierId
  );
}

export function deleteReasonProblem(reason: string): string | null {
  const length = reason.trim().length;
  if (length < DELETE_REASON_MIN)
    return `Az indok legalább ${DELETE_REASON_MIN} karakter legyen.`;
  if (length > DELETE_REASON_MAX)
    return `Az indok legfeljebb ${DELETE_REASON_MAX} karakter lehet.`;
  return null;
}

export interface DocumentDeleteReasonDialogProps {
  /** A törlendő dokumentum neve; `null`-nál a párbeszéd zárva. */
  fileName: string | null;
  /** A szerver mondata: miért áll megőrzés alatt (osztály, lejárat). */
  serverMessage: string;
  busy?: boolean;
  onConfirm(reason: string): void;
  onCancel(): void;
}

export function DocumentDeleteReasonDialog({
  fileName,
  serverMessage,
  busy = false,
  onConfirm,
  onCancel,
}: DocumentDeleteReasonDialogProps) {
  const [reason, setReason] = useState("");
  const open = fileName !== null;

  useEffect(() => {
    if (!open) {
      setReason("");
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;
  const problem = deleteReasonProblem(reason);
  const submit = () => {
    if (problem === null && !busy) onConfirm(reason.trim());
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-dusk-900/40 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Megőrzés alatt álló dokumentum törlése"
        className="w-full max-w-md space-y-3 rounded-xl border border-rose-200 bg-white p-5 shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="text-sm font-semibold text-dusk-900">
          {`Megőrzés alatt álló dokumentum: ${fileName}`}
        </p>
        <p className="text-sm text-dusk-700">{serverMessage}</p>
        {/* the server's sentence already says an administrator may delete it with a reason (t-20261205-dokumodell-kepek, 390 px screenshot) */}
        <p className="text-sm text-dusk-500">
          Az indok, a neved és az időpont az audit-naplóba kerül. A törlés nem
          vonható vissza.
        </p>
        <label className="block space-y-1">
          <span className="text-sm font-medium text-dusk-800">
            A törlés indoka
          </span>
          <textarea
            autoFocus
            aria-label="A törlés indoka"
            value={reason}
            maxLength={DELETE_REASON_MAX}
            rows={3}
            onChange={(event) => setReason(event.target.value)}
            className="w-full rounded-md bg-white px-3 py-2 text-sm text-pilot-grey-900 ring-1 ring-pilot-grey-200 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500"
          />
          <span className="block text-xs text-dusk-500">
            {problem ?? `${reason.trim().length}/${DELETE_REASON_MAX}`}
          </span>
        </label>
        <div className="flex gap-2">
          <PilotButton
            variant="danger"
            onClick={submit}
            disabled={busy || problem !== null}
          >
            Törlés indokkal
          </PilotButton>
          <PilotButton variant="secondary" onClick={onCancel} disabled={busy}>
            Mégsem
          </PilotButton>
        </div>
      </div>
    </div>
  );
}
