"use client";

import {
  stockQuantityRefusal,
  type StockCorrectionVariantView,
  type StockCorrectionView,
} from "@acropora/types";
import {
  Alert,
  PilotButton,
  PilotDialog,
  PilotFormField,
  PilotInput,
  PilotSection,
  Skeleton,
} from "@acropora/ui";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { ApiError } from "@/lib/api/client";
import { stockCorrectionApi } from "@/lib/api/stock-corrections";

const quantity = (value: string) =>
  Number(value).toLocaleString("hu-HU", { maximumFractionDigits: 6 });
const signed = (value: string) =>
  `${Number(value) > 0 ? "+" : ""}${quantity(value)}`;
const dateTime = (value: string) =>
  new Intl.DateTimeFormat("hu-HU", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));

/** What the field accepts: a non-negative number, with a comma or a point; `null` otherwise. */
export function parseNewStock(input: string): string | null {
  const text = input.trim().replace(",", ".");
  return /^\d{1,13}(\.\d{1,6})?$/.test(text) ? text : null;
}

/**
 * ONE PRODUCT'S STOCK PUT RIGHT ON ITS PAGE (card f4ee9eb6): after the inventory the OS stock is the truth, and one wrong number
 * must not need a whole count. The server holds every rule; the card shows its refusal word for word, sends the value the user
 * SAW as the guard, and when that moved it reads the new one and lets the user decide again (nothing is sent by itself).
 */
export function ProductStockCorrectionCard({
  token,
  productId,
  canManage,
  onCorrected,
}: {
  token: string;
  productId: string;
  canManage: boolean;
  onCorrected: () => void;
}) {
  const [view, setView] = useState<StockCorrectionView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    variant: "info" | "danger";
    text: string;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await stockCorrectionApi.view(token, productId));
      setLoadError(null);
    } catch (cause) {
      // the old values must not stay on screen: a correction would be guarded by them
      setView(null);
      setLoadError(
        cause instanceof Error
          ? cause.message
          : "A készlet betöltése nem sikerült.",
      );
    }
  }, [token, productId]);

  useEffect(() => {
    void load();
  }, [load]);

  const variant =
    view?.variants.find((item) => item.variantId === editing) ?? null;

  const open = (item: StockCorrectionVariantView) => {
    setEditing(item.variantId);
    setValue("");
    setReason("");
    setError(null);
    setNotice(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !variant) return;
    const onHand = parseNewStock(value);
    if (onHand === null) {
      setError("Az új készlet nem negatív szám legyen (pl. 3 vagy 2,5).");
      return;
    }
    const refusal = stockQuantityRefusal(Number(onHand));
    if (refusal) {
      setError(refusal);
      return;
    }
    if (reason.trim().length < 3) {
      setError("Az indoklás kötelező, legalább 3 karakter.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await stockCorrectionApi.correct(token, {
        variantId: variant.variantId,
        expectedOnHand: variant.onHand,
        onHand,
        reason: reason.trim(),
      });
      setEditing(null);
      setNotice(
        result.movementNumber === null
          ? {
              variant: "info",
              text: `A készlet már ${quantity(result.onHand)} volt, nem történt változás.`,
            }
          : {
              variant: result.belowReserved ? "danger" : "info",
              text: `Készlet javítva: ${quantity(result.previousOnHand)} → ${quantity(result.onHand)}.${
                result.belowReserved
                  ? ` A foglalt mennyiség ${quantity(result.reserved)}, a szabad készlet most negatív.`
                  : ""
              }`,
            },
      );
      await load();
      onCorrected();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A készlet javítása nem sikerült.",
      );
      // the stock moved since the dialog showed it: read it again, the user sends it anew
      if (
        cause instanceof ApiError &&
        cause.code === "STOCK_CORRECTION_STOCK_CHANGED"
      )
        await load();
    } finally {
      setBusy(false);
    }
  };

  if (loadError)
    return (
      <PilotSection title="Készlet javítása">
        <Alert
          variant="danger"
          title="A készlet nem tölthető be"
          description={loadError}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újrapróbálás
            </PilotButton>
          }
        />
      </PilotSection>
    );
  if (!view)
    return (
      <PilotSection title="Készlet javítása">
        <Skeleton className="h-16 w-full rounded-lg" />
      </PilotSection>
    );

  const isPackage = view.packageComponents.length > 0;
  // one reason that holds for every variant is said once, not on each line
  const shared =
    view.variants.length > 0 &&
    view.variants.every(
      (item) => item.refusal?.code === view.variants[0]!.refusal?.code,
    )
      ? view.variants[0]!.refusal
      : null;
  const nameOf = (item: StockCorrectionVariantView) => item.name ?? item.sku;

  return (
    <PilotSection title="Készlet javítása" bodyClassName="space-y-4 px-5 py-5">
      {notice ? <Alert variant={notice.variant} title={notice.text} /> : null}
      {shared ? (
        <p className="text-sm leading-6 text-pilot-grey-600">
          {shared.message}
        </p>
      ) : null}

      {isPackage ? (
        <ul className="space-y-2 text-sm" aria-label="A csomag összetevői">
          {view.packageComponents.map((component) => (
            <li
              key={component.sku}
              className="flex items-baseline justify-between gap-3"
            >
              {component.productId ? (
                <Link
                  href={`/products/${component.productId}`}
                  className="font-semibold text-pilot-aqua-700 hover:underline"
                >
                  {component.name ?? component.sku}
                </Link>
              ) : (
                <span className="text-pilot-grey-700">
                  {component.sku} (nincs ilyen cikkszámú termék)
                </span>
              )}
              <span className="shrink-0 text-pilot-grey-500">
                {quantity(component.qty)} db
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-pilot-grey-200">
          {view.variants.map((item) => (
            <li key={item.variantId} className="py-3 first:pt-0 last:pb-0">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-pilot-grey-900">
                    {nameOf(item)}
                  </p>
                  <p className="text-xs text-pilot-grey-500">
                    Fő raktár: {quantity(item.onHand)} {item.unit}
                    {Number(item.reserved) > 0
                      ? ` · ebből foglalt: ${quantity(item.reserved)}`
                      : ""}
                  </p>
                </div>
                {canManage && !item.refusal ? (
                  <PilotButton
                    variant="secondary"
                    onClick={() => open(item)}
                    aria-label={`Készlet javítása: ${nameOf(item)}`}
                  >
                    Javítás
                  </PilotButton>
                ) : null}
              </div>
              {item.refusal && !shared ? (
                <p className="mt-1 text-xs text-pilot-grey-500">
                  {item.refusal.message}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {view.history.length > 0 ? (
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.05em] text-pilot-grey-500">
            Kézi javítások
          </p>
          <ul
            className="mt-2 space-y-2 text-xs text-pilot-grey-600"
            aria-label="Kézi javítások"
          >
            {view.history.map((row) => (
              <li key={row.movementId}>
                <span className="font-semibold text-pilot-grey-900">
                  {signed(row.delta)}
                </span>{" "}
                · {dateTime(row.occurredAt)} · {row.performedBy ?? "ismeretlen"}
                {view.variants.length > 1 ? ` · ${row.sku}` : ""}
                {row.reason ? (
                  <span className="block">{row.reason}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {variant ? (
        <PilotDialog open onClose={() => (busy ? undefined : setEditing(null))}>
          <form
            role="dialog"
            aria-label="Készlet javítása"
            className="space-y-4 p-5"
            onSubmit={(event) => void submit(event)}
            noValidate
          >
            <div>
              <h2 className="text-base font-semibold text-pilot-grey-900">
                Készlet javítása
              </h2>
              <p className="mt-1 text-sm text-pilot-grey-600">
                {nameOf(variant)} · most: {quantity(variant.onHand)}{" "}
                {variant.unit}
              </p>
            </div>
            <PilotFormField
              label={`Új készlet (${variant.unit})`}
              htmlFor="stock-correction-value"
            >
              <PilotInput
                id="stock-correction-value"
                value={value}
                onChange={setValue}
                inputMode="decimal"
                autoFocus
              />
            </PilotFormField>
            <PilotFormField label="Indoklás" htmlFor="stock-correction-reason">
              <textarea
                id="stock-correction-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={500}
                rows={3}
                placeholder="Például: visszahozott termék, leltárhiba"
                className="w-full rounded-lg border border-pilot-grey-500 bg-white px-3 py-2 text-sm text-pilot-grey-900 placeholder:text-pilot-grey-600 focus:border-pilot-aqua-600 focus:outline-none"
              />
            </PilotFormField>
            {error ? <Alert variant="danger" title={error} /> : null}
            <div className="flex justify-end gap-2">
              <PilotButton
                type="button"
                variant="secondary"
                onClick={() => setEditing(null)}
                disabled={busy}
              >
                Mégse
              </PilotButton>
              <PilotButton type="submit" disabled={busy}>
                Készlet mentése
              </PilotButton>
            </div>
          </form>
        </PilotDialog>
      ) : null}
    </PilotSection>
  );
}
