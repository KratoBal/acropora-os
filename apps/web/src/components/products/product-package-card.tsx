"use client";

import {
  Alert,
  PilotBadge,
  PilotButton,
  PilotInput,
  PilotSection,
} from "@acropora/ui";
import type { ProductDetail } from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { productApi } from "@/lib/api/products";

import { MortalitySearchPicker } from "../mortality/mortality-search-picker";

interface Row {
  variantId: string;
  sku: string;
  name: string;
  qty: string;
}

const rowsOf = (product: ProductDetail): Row[] =>
  product.packageComponents.map(({ variantId, sku, name, qty }) => ({
    variantId,
    sku,
    name,
    qty,
  }));

const wholePieces = (qty: string) =>
  /^\d+$/.test(qty.trim()) && Number(qty) >= 1 && Number(qty) <= 10_000;

/**
 * A CSOMAG ÖSSZETÉTELE AZ OS-BEN (kártya 808dbbbe). Csak Acropora-gazdájú terméknél jelenik meg: a UNAS-gazdájúét a UNAS-szinkron írja, és felülírná, amit itt mentenek. A lista egyben mentődik; az üres lista
 * azt jelenti, hogy a termék nem csomag. A tiltásokat (csomag a csomagban, saját készlet) a szerver mondja ki, az üzenete szó szerint kiírva: a felület nem ismétli meg a szabályt.
 */
export function ProductPackageCard({
  token,
  product,
  canManage,
  unasOrderImportOn,
  onChanged,
}: {
  token: string;
  product: ProductDetail;
  canManage: boolean;
  unasOrderImportOn: boolean;
  onChanged: (product: ProductDetail) => void;
}) {
  const stored = JSON.stringify(rowsOf(product));
  const [rows, setRows] = useState<Row[]>(() => rowsOf(product));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // another save replaced the product: show what is stored now
  useEffect(() => setRows(JSON.parse(stored) as Row[]), [stored]);

  const changed = JSON.stringify(rows) !== stored;
  const unresolved =
    product.isPackage && product.packageComponents.length === 0;
  const valid = rows.every((row) => wholePieces(row.qty));

  const search = useCallback(
    async (term: string, signal: AbortSignal) => {
      // the picker asks on focus too: nothing typed, nothing to ask the server
      if (!term.trim()) return [];
      const found = await productApi.packageCandidates(
        token,
        product.id,
        term,
        signal,
      );
      return found.map((candidate) => ({
        id: candidate.variantId,
        title: candidate.name,
        subtitle: candidate.sku,
      }));
    },
    [token, product.id],
  );

  const save = async (list: Row[]) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onChanged(
        await productApi.setPackageComponents(
          token,
          product.id,
          list.map((row) => ({
            variantId: row.variantId,
            quantity: Number(row.qty),
          })),
        ),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Az összetétel mentése nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <PilotSection
      title="Csomag összetétele"
      subtitle="A csomagnak nincs saját készlete: eladáskor az összetevői mozognak"
      action={
        <PilotBadge variant={product.isPackage ? "amber" : "grey"}>
          {product.isPackage ? "Csomagtermék" : "Nem csomag"}
        </PilotBadge>
      }
      bodyClassName="space-y-3 px-5 py-5"
    >
      {unresolved ? (
        <Alert
          title="Az összetétel ismeretlen"
          description="A termék csomagként van jelölve, de nincs összetevője: eladáskor semmi nem mozog. Add meg az összetevőket, vagy jelöld, hogy nem csomag."
        />
      ) : null}

      {rows.length === 0 ? (
        <p className="text-sm leading-6 text-pilot-grey-600">
          {canManage
            ? "Nincs összetevő. Ha ez a termék csomag, keresd ki az elemeit."
            : "Nincs összetevő."}
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li
              key={row.variantId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-2 ring-1 ring-pilot-grey-200"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-pilot-grey-900">
                  {row.name}
                </div>
                <div className="font-mono text-xs text-pilot-grey-500">
                  {row.sku}
                </div>
              </div>
              {canManage ? (
                <>
                  <div className="flex w-28 items-center gap-2">
                    <PilotInput
                      aria-label={`${row.sku} darabszáma`}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      step={1}
                      value={row.qty}
                      onChange={(qty) =>
                        setRows((current) =>
                          current.map((entry) =>
                            entry.variantId === row.variantId
                              ? { ...entry, qty }
                              : entry,
                          ),
                        )
                      }
                    />
                    <span className="text-sm text-pilot-grey-600">db</span>
                  </div>
                  <PilotButton
                    variant="secondary"
                    aria-label={`${row.sku} eltávolítása`}
                    onClick={() =>
                      setRows((current) =>
                        current.filter(
                          (entry) => entry.variantId !== row.variantId,
                        ),
                      )
                    }
                    disabled={busy}
                  >
                    Eltávolítás
                  </PilotButton>
                </>
              ) : (
                <span className="text-sm font-semibold text-pilot-grey-900">
                  {row.qty} db
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        <>
          <MortalitySearchPicker
            // a new list, a fresh field: the typed word does not stay behind a pick
            key={rows.length}
            label="Új összetevő"
            placeholder="Keresés név vagy cikkszám alapján…"
            value={null}
            onChange={(option) => {
              if (!option) return;
              setRows((current) =>
                current.some((row) => row.variantId === option.id)
                  ? current
                  : [
                      ...current,
                      {
                        variantId: option.id,
                        name: option.title,
                        sku: option.subtitle ?? "",
                        qty: "1",
                      },
                    ],
              );
            }}
            search={search}
            emptyText="Írd be a nevét vagy a cikkszámát. Csomag nem lehet összetevő."
          />

          {!valid ? (
            <p className="text-sm text-pilot-red-700">
              A darabszám egész szám, legalább 1.
            </p>
          ) : null}
          {changed && rows.length === 0 && product.isPackage ? (
            <p className="text-sm text-pilot-grey-600">
              Mentés után a termék nem csomag.
            </p>
          ) : null}
          {changed && unasOrderImportOn ? (
            <Alert
              title="A UNAS rendelés-import még fut"
              description="Egy rendelés készletét mindig a mai összetételből számolja: ha most átírod, egy még frissülő régi rendelés készlete is átkönyvelődik."
            />
          ) : null}
          {error ? (
            <Alert
              variant="danger"
              title="Az összetétel nem menthető"
              description={error}
            />
          ) : null}

          <div className="flex flex-wrap gap-2">
            <PilotButton
              onClick={() => void save(rows)}
              disabled={busy || !changed || !valid}
            >
              Összetétel mentése
            </PilotButton>
            {changed ? (
              <PilotButton
                variant="secondary"
                onClick={() => {
                  setRows(rowsOf(product));
                  setError(null);
                }}
                disabled={busy}
              >
                Mégsem
              </PilotButton>
            ) : null}
            {unresolved && !changed ? (
              <PilotButton
                variant="secondary"
                onClick={() => void save([])}
                disabled={busy}
              >
                Nem csomag
              </PilotButton>
            ) : null}
          </div>
        </>
      ) : null}
    </PilotSection>
  );
}
