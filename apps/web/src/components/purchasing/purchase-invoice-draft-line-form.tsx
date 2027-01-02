"use client";

import { Alert, PilotButton, PilotCard, PilotCardHeader } from "@acropora/ui";
import {
  currencyLabel,
  stockQuantityRefusal,
  type CreatePurchaseInvoiceLineInput,
  type PurchaseInvoiceDetail,
  type PurchaseProductSearchResult,
} from "@acropora/types";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { purchasingApi } from "@/lib/api/purchasing";
import { createDebouncer } from "@/lib/products/list-state";

import { scannedCode } from "./purchase-invoice-receiving";

const FIELD =
  "mt-1 h-9 w-full rounded-md bg-white px-2 text-sm text-pilot-grey-900 ring-1 ring-pilot-grey-500 focus:outline-none focus:ring-2 focus:ring-pilot-blue-500";

const numberOf = (typed: string): number | null => {
  const value = typed.trim().replace(",", ".");
  return value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
};

/**
 * A LINE ADDED TO A SAVED DRAFT (card 174331a5): a product read while the invoice was being saved, or one left off it. One line at a
 * time; the form stays open for the next. A scanned barcode picks the product; a product that is not in the catalogue goes in with its
 * name. Nothing moves until the receiving is closed.
 */
export function PurchaseInvoiceDraftLineForm({
  token,
  detail,
  onSaved,
  onClose,
}: {
  token: string;
  detail: PurchaseInvoiceDetail;
  onSaved: (detail: PurchaseInvoiceDetail) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PurchaseProductSearchResult[]>([]);
  const [product, setProduct] = useState<PurchaseProductSearchResult | null>(
    null,
  );
  const [description, setDescription] = useState("");
  const [unit, setUnit] = useState("db");
  const [quantity, setQuantity] = useState("1");
  const [unitNet, setUnitNet] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const quantityField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (product || query.trim().length < 2) {
      setResults([]);
      return;
    }
    let current = true;
    const debouncer = createDebouncer((value: string) => {
      void purchasingApi
        .searchProducts(token, value)
        .then((found) => current && setResults(found))
        .catch(() => current && setResults([]));
    }, 300);
    debouncer.schedule(query);
    return () => {
      current = false;
      debouncer.cancel();
    };
  }, [query, product, token]);

  // the product picked: its last price, if it was paid in this invoice's currency
  const pick = (found: PurchaseProductSearchResult) => {
    setProduct(found);
    setError(null);
    setQuery("");
    setResults([]);
    setUnitNet(
      found.lastPurchaseCurrency === detail.currency
        ? (found.lastPurchaseNetPrice ?? "")
        : "",
    );
    quantityField.current?.focus();
    quantityField.current?.select();
  };

  // the hand scanner ends a code with Enter: one product carries it, or the list stays for a person to choose
  const onSearchKeyDown = async (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const code = scannedCode(event.currentTarget.value);
    if (!code) return;
    setError(null);
    try {
      const found = await purchasingApi.searchProducts(token, code);
      const exact = found.filter((hit) => hit.exactBarcode);
      if (exact.length === 1) return pick(exact[0]!);
      setQuery(code);
      setResults(exact.length > 1 ? exact : found);
      setError(
        exact.length > 1
          ? `A beolvasott kód (${code}) ${exact.length} terméken is rajta van: válaszd ki a listából.`
          : `Ismeretlen vonalkód: ${code}.`,
      );
    } catch {
      setError(`A beolvasott kód (${code}) keresése nem sikerült.`);
    }
  };

  const save = async () => {
    const count = numberOf(quantity);
    const price = numberOf(unitNet);
    const name = description.trim();
    const refusal =
      !product && !name
        ? "Válassz terméket, vagy írd be a számlán szereplő megnevezést."
        : !product && !unit.trim()
          ? "Az egység megadása kötelező."
          : count === null || count <= 0
            ? "A mennyiség legyen nullánál nagyobb szám."
            : (stockQuantityRefusal(count) ??
              (price === null || price < 0
                ? "Add meg a nettó egységárat."
                : null));
    if (refusal || count === null || price === null) return setError(refusal);
    const line: CreatePurchaseInvoiceLineInput = {
      ...(product
        ? { variantId: product.variantId, unit: product.unit }
        : { sourceDescription: name, unit: unit.trim() }),
      orderedQuantity: count,
      actualQuantity: count,
      unitNet: price,
    };
    setBusy(true);
    setError(null);
    setAdded(null);
    try {
      const next = await purchasingApi.addLines(token, detail.id, {
        expectedUpdatedAt: detail.updatedAt,
        lines: [line],
      });
      setAdded(product ? `${product.sku} ${product.productName}` : name);
      setProduct(null);
      setDescription("");
      setUnit("db");
      setQuantity("1");
      setUnitNet("");
      onSaved(next);
      search.current?.focus();
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "A sor hozzáadása nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <PilotCard>
      <PilotCardHeader title="Sor hozzáadása a piszkozathoz" />
      <div className="space-y-4 p-5">
        <p className="text-xs text-dusk-500">
          A készlet most sem mozdul: a Bevételezés lezárása az új sort is
          beveszi. Ha a számla a bejövő számlák között már jóvá van hagyva,
          visszakerül az ellenőrzendők közé.
        </p>
        {error ? (
          <Alert variant="danger" title="Nem került be" description={error} />
        ) : null}
        {added ? (
          <Alert variant="info" title="Hozzáadva" description={added} />
        ) : null}
        <div className="text-xs text-dusk-500">
          Termék
          {product ? (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-dusk-900">
              {product.sku} {product.productName}
              <PilotButton
                variant="ghost"
                onClick={() => {
                  setProduct(null);
                  setUnitNet("");
                }}
              >
                Másik termék
              </PilotButton>
            </p>
          ) : null}
          <input
            ref={search}
            className={product ? "sr-only" : FIELD}
            tabIndex={product ? -1 : undefined}
            autoFocus
            aria-label="Termék keresése"
            placeholder="Vonalkód, cikkszám vagy terméknév"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => void onSearchKeyDown(e)}
          />
          <ul className="mt-1 max-h-48 overflow-auto text-sm text-dusk-900">
            {results.map((result) => (
              <li key={result.variantId}>
                <button
                  type="button"
                  className="w-full rounded px-2 py-1 text-left hover:bg-pilot-grey-100"
                  onClick={() => pick(result)}
                >
                  {result.sku} {result.productName}
                </button>
              </li>
            ))}
          </ul>
        </div>
        {!product ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-xs text-dusk-500">
              Megnevezés a számlán (ha nincs ilyen termékünk)
              <input
                className={FIELD}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label className="text-xs text-dusk-500">
              Egység
              <input
                className={FIELD}
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
              />
            </label>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-xs text-dusk-500">
            Mennyiség ({product ? product.unit : unit})
            <input
              ref={quantityField}
              className={FIELD}
              inputMode="decimal"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </label>
          <label className="text-xs text-dusk-500">
            Nettó egységár ({currencyLabel(detail.currency)})
            <input
              className={FIELD}
              inputMode="decimal"
              value={unitNet}
              onChange={(e) => setUnitNet(e.target.value)}
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <PilotButton disabled={busy} onClick={() => void save()}>
            {busy ? "Mentés…" : "Sor mentése"}
          </PilotButton>
          <PilotButton variant="ghost" onClick={onClose}>
            Kész
          </PilotButton>
        </div>
      </div>
    </PilotCard>
  );
}
