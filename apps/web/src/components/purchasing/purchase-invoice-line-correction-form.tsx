"use client";

import { Alert, PilotButton, PilotCard, PilotCardHeader } from "@acropora/ui";
import type {
  PurchaseInvoiceDetail,
  PurchaseInvoiceLineCorrection,
  PurchaseProductSearchResult,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { purchasingApi } from "@/lib/api/purchasing";
import { createDebouncer } from "@/lib/products/list-state";

import {
  ArrivalAfterCountDialog,
  arrivalQuestionOf,
} from "./arrival-after-count-dialog";

const FIELD =
  "mt-1 h-9 w-full rounded-md bg-white px-2 text-sm text-pilot-grey-900 ring-1 ring-pilot-grey-500 focus:outline-none focus:ring-2 focus:ring-pilot-blue-500";

type Line = PurchaseInvoiceDetail["lines"][number];

/** The correction the form has for one line, or null when nothing is changed there. */
export function lineCorrectionOf(
  line: Line,
  linked: PurchaseProductSearchResult | null,
  quantity: string,
): PurchaseInvoiceLineCorrection | null {
  const trimmed = quantity.trim().replace(",", ".");
  const changed =
    trimmed !== "" && Number(trimmed) !== Number(line.actualQuantity);
  if (!linked && !changed) return null;
  return {
    lineId: line.id,
    ...(linked ? { variantId: linked.variantId } : {}),
    ...(changed ? { actualQuantity: Number(trimmed) } : {}),
  };
}

/**
 * A RÖGZÍTETT SZÁMLA TÉTELEINEK UTÓLAGOS JAVÍTÁSA (2026-12-10, Luca fél számlája). Egy nem kötött tételhez utólag termék kereshető, és a beérkezett mennyiség javítható; a
 * különbség korrekciós készletmozgásként megy a készletbe (a számla rögzítése érintetlen marad, a sztornó az egészet visszaveszi). A termék cseréje és a projektfoglalású
 * tétel mennyisége itt nem javítható.
 */
export function PurchaseInvoiceLineCorrectionForm({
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
  const [linked, setLinked] = useState<
    Record<string, PurchaseProductSearchResult>
  >({});
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(detail.lines.map((l) => [l.id, l.actualQuantity])),
  );
  const [searching, setSearching] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PurchaseProductSearchResult[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<string | null>(null);

  useEffect(() => {
    if (!searching || query.trim().length < 2) {
      setResults([]);
      return;
    }
    const debouncer = createDebouncer((value: string) => {
      void purchasingApi
        .searchProducts(token, value)
        .then(setResults)
        .catch(() => setResults([]));
    }, 300);
    debouncer.schedule(query);
    return () => debouncer.cancel();
  }, [query, searching, token]);

  const corrections = detail.lines
    .map((line) =>
      lineCorrectionOf(
        line,
        linked[line.id] ?? null,
        quantities[line.id] ?? "",
      ),
    )
    .filter((c): c is PurchaseInvoiceLineCorrection => c !== null);
  const unlinkedCount = detail.lines.filter((l) => !l.variantId).length;
  // a draft has moved no stock: its lines are edited freely, a linked line's product may be swapped, and the close takes the final lines
  const draft = detail.status === "DRAFT";

  const save = async (arrivedAfterCount?: true) => {
    setQuestion(null);
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await purchasingApi.correctLines(token, detail.id, {
          // az állapot, amit betöltöttünk: ha közben valaki mentett, a szerver 409-et ad (STALE_WRITE)
          expectedUpdatedAt: detail.updatedAt,
          lines: corrections,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(arrivedAfterCount ? { arrivedAfterCount } : {}),
        }),
      );
    } catch (cause) {
      const asked = arrivalQuestionOf(cause);
      setBusy(false);
      if (asked) return setQuestion(asked);
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "A tételek javítása nem sikerült.",
      );
    }
  };

  return (
    <PilotCard>
      <PilotCardHeader
        title={
          draft
            ? "Piszkozat tételeinek szerkesztése"
            : "Tételek utólagos kötése és mennyiség"
        }
      />
      <div className="space-y-4 p-5">
        <p className="text-xs text-dusk-500">
          {draft
            ? "A piszkozat tételei szabadon szerkeszthetők: a mennyiség javítható, a termék kiválasztható vagy cserélhető. A készlet nem mozdul: a Bevételezés lezárása a végső tételeket veszi be."
            : "A termékhez kötött tétel mennyisége és a nem kötött tételek termék-kötése itt javítható. A különbség korrekciós készletmozgásként kerül a készletbe, a termék utolsó beszerzési ára és a UNAS-küldés a rögzítésnek megfelelően áll. A kötött tétel terméke nem cserélhető, a projektfoglalású tétel mennyisége sem: azokhoz sztornó és új rögzítés kell."}
          {unlinkedCount > 0
            ? ` Nem kötött tétel: ${unlinkedCount.toLocaleString("hu-HU")} db.`
            : ""}
        </p>
        {error ? (
          <Alert variant="danger" title="Hiba történt" description={error} />
        ) : null}
        <div className="space-y-3">
          {detail.lines.map((line, index) => {
            const reserved = line.projectAllocations.length > 0;
            const pick = linked[line.id];
            return (
              <div
                key={line.id}
                className="rounded-md p-3 ring-1 ring-pilot-grey-200"
              >
                <p className="text-sm text-dusk-900">
                  {index + 1}.{" "}
                  {line.variantId
                    ? `${line.sku ?? ""} ${line.productName ?? ""}`.trim()
                    : (line.sourceDescription ?? "Nem kötött tétel")}
                </p>
                <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="text-xs text-dusk-500">
                    Beérkezett mennyiség ({line.unit})
                    <input
                      className={FIELD}
                      inputMode="decimal"
                      aria-label={`${index + 1}. tétel beérkezett mennyisége`}
                      disabled={reserved && !draft}
                      title={
                        reserved && !draft
                          ? "Projektfoglalású tétel mennyisége nem javítható."
                          : undefined
                      }
                      value={quantities[line.id] ?? ""}
                      onChange={(e) =>
                        setQuantities({
                          ...quantities,
                          [line.id]: e.target.value,
                        })
                      }
                    />
                  </label>
                  {!line.variantId || draft ? (
                    <div className="text-xs text-dusk-500">
                      Termék
                      {pick ? (
                        <p className="mt-1 flex items-center gap-2 text-sm text-dusk-900">
                          {pick.sku} {pick.productName}
                          <PilotButton
                            variant="ghost"
                            onClick={() => {
                              const next = { ...linked };
                              delete next[line.id];
                              setLinked(next);
                            }}
                          >
                            Kötés törlése
                          </PilotButton>
                        </p>
                      ) : searching === line.id ? (
                        <>
                          <input
                            className={FIELD}
                            autoFocus
                            aria-label={`${index + 1}. tétel termékkeresése`}
                            placeholder="Cikkszám vagy terméknév"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                          />
                          <ul className="mt-1 max-h-48 overflow-auto text-sm text-dusk-900">
                            {results.map((result) => (
                              <li key={result.variantId}>
                                <button
                                  type="button"
                                  className="w-full rounded px-2 py-1 text-left hover:bg-pilot-grey-100"
                                  onClick={() => {
                                    setLinked({
                                      ...linked,
                                      [line.id]: result,
                                    });
                                    setSearching(null);
                                    setQuery("");
                                  }}
                                >
                                  {result.sku} {result.productName}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </>
                      ) : (
                        <p className="mt-1">
                          <PilotButton
                            variant="secondary"
                            onClick={() => {
                              setSearching(line.id);
                              setQuery("");
                            }}
                          >
                            {line.variantId
                              ? "Termék cseréje"
                              : "Termék kiválasztása"}
                          </PilotButton>
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
        <label className="block text-xs text-dusk-500">
          Miért (a naplóba kerül)
          <input
            className={FIELD}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <div className="flex justify-end gap-2">
          <PilotButton variant="ghost" onClick={onClose}>
            Mégse
          </PilotButton>
          <PilotButton
            disabled={busy || corrections.length === 0}
            onClick={() => void save()}
          >
            {`Javítás mentése (${corrections.length.toLocaleString("hu-HU")} tétel)`}
          </PilotButton>
        </div>
      </div>
      <ArrivalAfterCountDialog
        question={question}
        countedHint="Ha megszámoltátok, a javítás nem mentődik: a készlet a leltár óta jó. Az eltérést a termék lapján, a Készlet javításánál lehet rendezni."
        onCounted={() => setQuestion(null)}
        onNotCounted={() => void save(true)}
        onClose={() => setQuestion(null)}
      />
    </PilotCard>
  );
}
