"use client";

import {
  Alert,
  PilotCard,
  PilotCardHeader,
  PilotDateField,
  PilotButton,
} from "@acropora/ui";
import type {
  PurchaseInvoiceDetail,
  SupplierSummary,
  UpdatePurchaseInvoiceInput,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { purchasingApi } from "@/lib/api/purchasing";
import { suppliersApi } from "@/lib/api/suppliers";
import { createDebouncer } from "@/lib/products/list-state";

const FIELD =
  "mt-1 h-9 w-full rounded-md bg-white px-2 text-sm text-pilot-grey-900 ring-1 ring-pilot-grey-200 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500";

const dayOf = (value?: string) => (value ? value.slice(0, 10) : "");

/**
 * A RÖGZÍTETT SZÁMLA JAVÍTÁSA (Luca, 2026-10-08), csak ami nem hat a készletre:
 * számlaszám, dátumok, fizetés, megjegyzés és a sorok neve a számlán. A
 * mennyiség, az ár és a termék itt nem javítható: azokhoz a rögzítés
 * visszavonása kellene, ami külön döntés. Devizás számla kelte sem: az
 * árfolyam és a forintos költségek abból készültek.
 */
export function PurchaseInvoiceEditForm({
  token,
  detail,
  onSaved,
  onCancel,
}: {
  token: string;
  detail: PurchaseInvoiceDetail;
  onSaved: (detail: PurchaseInvoiceDetail) => void;
  onCancel: () => void;
}) {
  const foreign = detail.currency !== "HUF";
  const [number, setNumber] = useState(detail.supplierInvoiceNumber);
  const [invoiceDate, setInvoiceDate] = useState(dayOf(detail.invoiceDate));
  const [dueDate, setDueDate] = useState(dayOf(detail.dueDate));
  const [isPaid, setIsPaid] = useState(detail.isPaid);
  const [paidAt, setPaidAt] = useState(dayOf(detail.paidAt));
  const [note, setNote] = useState(detail.note ?? "");
  const [names, setNames] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      detail.lines.map((l) => [l.id, l.sourceDescription ?? ""]),
    ),
  );
  // a DRAFT has moved no stock, so its supplier may change too (a supplier of the invoice's own kind)
  const draft = detail.status === "DRAFT";
  const [supplier, setSupplier] = useState<SupplierSummary | null>(null);
  const [changingSupplier, setChangingSupplier] = useState(false);
  const [supplierSearch, setSupplierSearch] = useState("");
  const [supplierResults, setSupplierResults] = useState<SupplierSummary[]>([]);
  useEffect(() => {
    if (!draft || !changingSupplier || !supplierSearch.trim()) {
      setSupplierResults([]);
      return;
    }
    const domestic = detail.source !== "EU";
    const debouncer = createDebouncer((value: string) => {
      void suppliersApi
        .search(token, value, domestic ? "DOMESTIC" : "EU")
        .then((response) =>
          setSupplierResults(
            response.items.filter(
              (s) => (s.country.trim().toUpperCase() === "HU") === domestic,
            ),
          ),
        )
        .catch(() => setSupplierResults([]));
    }, 300);
    debouncer.schedule(supplierSearch);
    return () => debouncer.cancel();
  }, [draft, changingSupplier, supplierSearch, detail.source, token]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    const input: UpdatePurchaseInvoiceInput = {
      // az állapot, amit betöltöttünk: ha közben valaki mentett, a szerver 409-et ad (STALE_WRITE),
      // és nem írja felül az ő módosítását (kártya 0d73f1b8)
      expectedUpdatedAt: detail.updatedAt,
      supplierInvoiceNumber: number.trim(),
      ...(draft && supplier && supplier.id !== detail.supplierId
        ? { supplierId: supplier.id }
        : {}),
      ...(foreign ? {} : { invoiceDate }),
      dueDate: dueDate || null,
      isPaid,
      ...(isPaid ? { paidAt: paidAt || null } : {}),
      note: note.trim() || null,
      lines: detail.lines
        .filter((l) => (names[l.id] ?? "") !== (l.sourceDescription ?? ""))
        .map((l) => ({ id: l.id, sourceDescription: names[l.id] || null })),
    };
    try {
      onSaved(await purchasingApi.update(token, detail.id, input));
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "A javítás nem menthető.",
      );
      setBusy(false);
    }
  };

  return (
    <PilotCard>
      <PilotCardHeader title="Adatok javítása" />
      <div className="space-y-4 p-5">
        <p className="text-xs text-dusk-500">
          A rögzített számlán ezek javíthatók, mert nem hatnak a készletre. A
          mennyiség, az ár és a termék nem.
        </p>
        {error ? (
          <Alert variant="danger" title="Hiba történt" description={error} />
        ) : null}
        {draft ? (
          <div className="text-xs text-dusk-500">
            Beszállító
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-dusk-900">
              {supplier?.name ?? detail.supplierName}
              <PilotButton
                variant="ghost"
                onClick={() => setChangingSupplier((open) => !open)}
              >
                {changingSupplier ? "Mégse" : "Beszállító cseréje"}
              </PilotButton>
            </p>
            {changingSupplier ? (
              <>
                <input
                  className={FIELD}
                  aria-label="Új beszállító keresése"
                  placeholder="Beszállító neve, adószáma…"
                  value={supplierSearch}
                  onChange={(e) => setSupplierSearch(e.target.value)}
                />
                <ul className="mt-1 max-h-48 overflow-auto text-sm text-dusk-900">
                  {supplierResults.map((result) => (
                    <li key={result.id}>
                      <button
                        type="button"
                        className="w-full rounded px-2 py-1 text-left hover:bg-pilot-grey-100"
                        onClick={() => {
                          setSupplier(result);
                          setChangingSupplier(false);
                          setSupplierSearch("");
                        }}
                      >
                        {result.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-xs text-dusk-500">
            Szállítói számlaszám
            <input
              className={FIELD}
              value={number}
              onChange={(e) => setNumber(e.target.value)}
            />
          </label>
          <label className="text-xs text-dusk-500">
            Kelte
            <PilotDateField
              aria-label="Kelte"
              value={invoiceDate}
              disabled={foreign}
              title={
                foreign
                  ? "Devizás számla kelte nem módosítható: az árfolyam ebből készült."
                  : undefined
              }
              onChange={(nextValue) => setInvoiceDate(nextValue)}
            />
            {!foreign && invoiceDate !== dayOf(detail.invoiceDate) ? (
              <span className="mt-1 block text-amber-700">
                A kelte az árajánlatok beszerzési-ár dátumát és a havi könyvelői
                csomag hónapját is mozgatja.
              </span>
            ) : null}
          </label>
          <label className="text-xs text-dusk-500">
            Fizetési határidő
            <PilotDateField
              value={dueDate}
              onChange={(nextValue) => setDueDate(nextValue)}
            />
          </label>
          <div className="flex items-end gap-3">
            <label className="flex items-center gap-2 text-sm text-dusk-900">
              <input
                type="checkbox"
                checked={isPaid}
                onChange={(e) => setIsPaid(e.target.checked)}
              />
              Kifizetve
            </label>
            {isPaid ? (
              <label className="flex-1 text-xs text-dusk-500">
                Fizetés napja
                <PilotDateField
                  value={paidAt}
                  onChange={(nextValue) => setPaidAt(nextValue)}
                />
              </label>
            ) : null}
          </div>
          <label className="text-xs text-dusk-500 sm:col-span-2">
            Megjegyzés
            <input
              className={FIELD}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        </div>
        <div className="space-y-2">
          <p className="text-xs font-semibold text-dusk-500">
            A tételek neve a számlán
          </p>
          {detail.lines.map((line, index) => (
            <label key={line.id} className="block text-xs text-dusk-500">
              {index + 1}. {line.productName ?? "Kézi tétel"}
              <input
                className={FIELD}
                aria-label={`${index + 1}. tétel neve a számlán`}
                value={names[line.id] ?? ""}
                onChange={(e) =>
                  setNames({ ...names, [line.id]: e.target.value })
                }
              />
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <PilotButton variant="ghost" onClick={onCancel}>
            Mégse
          </PilotButton>
          <PilotButton
            disabled={busy || !number.trim()}
            onClick={() => void save()}
          >
            Javítás mentése
          </PilotButton>
        </div>
      </div>
    </PilotCard>
  );
}
