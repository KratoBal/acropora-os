"use client";

import {
  Icon,
  PilotButton,
  PilotCallout,
  PilotInput,
  PilotSection,
  PilotSelect,
} from "@acropora/ui";
import { billingProductPrice, type ProductListItem } from "@acropora/types";
import { useEffect, useRef, useState } from "react";

import { productApi } from "@/lib/api/products";
import {
  emptyLine,
  formatMoney,
  grossInputMismatch,
  unitGrossOf,
  trimDecimal,
  variantOptionsOf,
  withGrossInput,
  withProductPrice,
  type BillingPreview,
  type EditorLine,
} from "./billing-editor-state";

type LineField =
  | "description"
  | "quantity"
  | "unit"
  | "unitNet"
  | "vatRatePercent"
  | "discountPercent"
  | "comment";

/**
 * A TETELSOROK TELEFONON KARTYAKENT (UI-attekintes, acrobot kepe 2026-11-03: a
 * 760 px-es tabla a kartyaban levagva jelent meg). A tabla `md` alatt `block`
 * elemekke alakul, a fo sor ketoszlopos racs, es a mezo-cimkek CSS-bol jonnek
 * (`data-label`), igy a DOM-ban nincs duplikalt szoveg es a bemenetek cimkei
 * (`aria-label`) valtozatlanok.
 */
const LINE_FIELD_LABELS = {
  quantity: "Mennyiség",
  unit: "Egység",
  unitNet: "Nettó egységár",
  vatRatePercent: "ÁFA",
  discountPercent: "Kedvezmény (%)",
} as const;
const PHONE_LABEL =
  "max-md:before:mb-1 max-md:before:block max-md:before:text-xs max-md:before:text-pilot-grey-500 max-md:before:content-[attr(data-label)]";

/**
 * A TÉTELEK (brief 13-14. pont): termék és egyedi tétel ugyanabban a
 * szerkesztőben, minden tétel alatt saját megjegyzéssel.
 *
 * A KEDVEZMÉNY A TÉTEL "Kedv." MEZŐJE, de a bizonylaton KÜLÖN NEGATÍV SOR lesz,
 * közvetlenül a tétel alatt (Balázs döntése, 2026-09-30). A szerkesztő ezt a
 * sort meg is mutatja, ugyanazzal az összeggel, amit a szerver tárolni fog.
 *
 * A TERMÉK-SOR ÁRA A TERMÉKBŐL JÖN (Balázs a stage-en, 2026-09-30): a
 * választás után a szerkesztő lekéri a termék részleteit, és a gazda szerinti
 * árat írja be (`billingProductPrice`, `withProductPrice`). Ár nélkül az
 * egységár üres marad, és a sor alatt kiírja, mi hiányzik. Kézzel utána is
 * átírható.
 */
export function BillingDocumentLineEditor({
  token,
  lines,
  amounts,
  currency,
  onChange,
  onLineUpdate,
  disabled,
  trailingLines = [],
}: {
  token: string;
  lines: EditorLine[];
  /**
   * Az élő számítás soronként, a `lines` sorrendjében, a Számlázz.hu
   * szabályával (`billingPreview`); `null`: hibás bemenet.
   */
  amounts: BillingPreview["lines"] | null;
  currency: string;
  onChange: (lines: EditorLine[]) => void;
  /**
   * EGY SOR FRISSÍTÉSE A LEGFRISSEBB ÁLLAPOTON. Az aszinkron termék-ár ezt
   * használja: a `lines` a lekérés indulásakor készült pillanatkép, és rá írva
   * a közben gépelt változásokat eldobná.
   */
  onLineUpdate: (key: string, update: (line: EditorLine) => EditorLine) => void;
  disabled?: boolean;
  /**
   * A TÁBLÁZAT ZÁRÓ, CSAK OLVASHATÓ SORAI (2026-12-16, acrobot 75111): végszámlán az előleg levonó sorai, a tételek UTÁN, ahogy a
   * számlán állnak. A szerver számolja őket (`advanceDeduction`), itt nem szerkeszthetők és nem törölhetők.
   */
  trailingLines?: {
    key: string;
    description: string;
    vatRatePercent: string;
    grossAmount: string;
  }[];
}) {
  const [productSearch, setProductSearch] = useState<string | null>(null);
  /** A sorok, amelyek termék-változatait már kértük (soronként egyszer). */
  const variantsRequested = useRef(new Set<string>());

  /*
    A TERMÉK VÁLTOZATAI (kártya 705768fc): a megnyitott vázlat termék-sorainál
    is, nem csak az új termékénél, mert a változat-választó enélkül nem látszik,
    és a sor készlete nem csökkenne.
  */
  useEffect(() => {
    for (const line of lines) {
      if (
        !line.productId ||
        line.variantOptions !== undefined ||
        variantsRequested.current.has(line.key)
      )
        continue;
      variantsRequested.current.add(line.key);
      productApi
        .detail(token, line.productId)
        .then((detail) =>
          onLineUpdate(line.key, (current) => ({
            ...current,
            variantOptions: variantOptionsOf(detail.variants),
          })),
        )
        .catch(() =>
          onLineUpdate(line.key, (current) => ({
            ...current,
            variantOptions: [],
          })),
        );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, token]);

  const update = (key: string, field: LineField, value: string) =>
    onChange(
      lines.map((line) => {
        if (line.key !== key) return line;
        const next: EditorLine = { ...line, [field]: value };
        if (field === "unitNet") delete next.priceNote;
        // ami az egy darab bruttóját meghatározza, az a beírt bruttó egységárat elengedi; a mennyiség nem (az a sor összesent szorozza)
        if (field === "unitNet" || field === "vatRatePercent")
          delete next.grossInput;
        return next;
      }),
    );
  const updateGross = (key: string, value: string) =>
    onChange(
      lines.map((line) => {
        if (line.key !== key) return line;
        const next = withGrossInput(line, value, currency);
        delete next.priceNote;
        return next;
      }),
    );
  const remove = (key: string) =>
    onChange(lines.filter((line) => line.key !== key));
  const addCustom = () => onChange([...lines, emptyLine()]);
  const addProduct = (product: ProductListItem) => {
    const line = emptyLine({
      productId: product.id,
      productLabel: product.primarySku
        ? `${product.primarySku} · termék`
        : "termék",
      description: product.name,
    });
    variantsRequested.current.add(line.key);
    onChange([...lines, line]);
    setProductSearch(null);
    productApi
      .detail(token, product.id)
      .then((detail) =>
        onLineUpdate(line.key, (current) => ({
          ...withProductPrice(
            current,
            billingProductPrice(detail, currency),
            currency,
          ),
          variantOptions: variantOptionsOf(detail.variants),
        })),
      )
      .catch((cause: unknown) =>
        onLineUpdate(line.key, (current) =>
          withProductPrice(
            { ...current, variantOptions: [] },
            {
              kind: "NONE",
              reason:
                cause instanceof Error && cause.message
                  ? `A termék ára nem tölthető be: ${cause.message}`
                  : "A termék ára nem tölthető be.",
            },
            currency,
          ),
        ),
      );
  };

  return (
    <PilotSection
      title="Tételek"
      subtitle="Termék és egyedi tétel is hozzáadható."
      action={
        <div className="flex flex-wrap gap-2">
          <PilotButton
            variant="secondary"
            size="action"
            disabled={disabled}
            onClick={() => setProductSearch("")}
          >
            <Icon name="plus" size={12} />
            Termék hozzáadása
          </PilotButton>
          <PilotButton
            variant="secondary"
            size="action"
            disabled={disabled}
            onClick={addCustom}
          >
            <Icon name="plus" size={12} />
            Egyedi tétel
          </PilotButton>
        </div>
      }
    >
      {productSearch !== null ? (
        <ProductSearch
          token={token}
          search={productSearch}
          onSearch={setProductSearch}
          onPick={addProduct}
          onCancel={() => setProductSearch(null)}
        />
      ) : null}

      {lines.length === 0 ? (
        <p className="py-6 text-center text-sm text-pilot-grey-500">
          Még nincs tétel. Adj hozzá terméket vagy egyedi tételt.
        </p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-sm max-md:block md:min-w-[760px]">
            <thead className="max-md:sr-only">
              <tr className="bg-pilot-grey-50 text-left text-[11px] font-semibold uppercase tracking-[0.05em] text-pilot-grey-500">
                <th className="px-3 py-2">Tétel</th>
                <th className="w-20 px-2 py-2">Menny.</th>
                <th className="w-20 px-2 py-2">Egység</th>
                <th className="w-32 px-2 py-2">Nettó egységár</th>
                <th className="w-20 px-2 py-2">ÁFA</th>
                <th className="w-20 px-2 py-2">Kedv.</th>
                <th className="w-32 px-3 py-2 text-right">Bruttó egységár</th>
                <th className="w-10 px-2 py-2">
                  <span className="sr-only">Művelet</span>
                </th>
              </tr>
            </thead>
            {lines.map((line, index) => {
              const computed = amounts?.[index] ?? null;
              const label = line.description || `${index + 1}. tétel`;
              const mismatch = grossInputMismatch(line, currency);
              return (
                <tbody
                  key={line.key}
                  className="border-b border-pilot-grey-100 max-md:block"
                >
                  <tr className="align-top max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:gap-y-2 max-md:p-3">
                    <td className="px-3 py-2 max-md:col-span-2 max-md:p-0">
                      <PilotInput
                        aria-label={`${index + 1}. tétel megnevezése`}
                        placeholder="Megnevezés"
                        value={line.description}
                        onChange={(value) =>
                          update(line.key, "description", value)
                        }
                        disabled={disabled}
                      />
                      <p className="mt-1 text-xs text-pilot-grey-500">
                        {line.productLabel ??
                          (line.productId ? "termék" : "Egyedi tétel")}
                      </p>
                      {line.variantOptions && line.variantOptions.length > 0 ? (
                        <div className="mt-1">
                          <PilotSelect
                            chevron
                            aria-label={`${label} változata`}
                            value={line.variantId ?? ""}
                            onChange={(value) =>
                              onChange(
                                lines.map((current) =>
                                  current.key === line.key
                                    ? { ...current, variantId: value || null }
                                    : current,
                                ),
                              )
                            }
                            disabled={disabled}
                          >
                            <option value="">Válassz változatot</option>
                            {line.variantOptions.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.label}
                              </option>
                            ))}
                          </PilotSelect>
                          {line.variantId ? null : (
                            <p className="mt-1 text-xs text-pilot-amber-700">
                              Változat nélkül a készlet nem csökken.
                            </p>
                          )}
                        </div>
                      ) : null}
                    </td>
                    {(
                      [
                        ["quantity", "mennyisége", "decimal"],
                        ["unit", "egysége", "text"],
                        ["unitNet", "nettó egységára", "decimal"],
                        ["vatRatePercent", "ÁFA-kulcsa", "decimal"],
                        ["discountPercent", "kedvezménye (%)", "decimal"],
                      ] as const
                    ).map(([field, noun, mode]) => (
                      <td
                        key={field}
                        data-label={LINE_FIELD_LABELS[field]}
                        className={`px-2 py-2 max-md:p-0 ${PHONE_LABEL}`}
                      >
                        <PilotInput
                          aria-label={`${label} ${noun}`}
                          inputMode={mode === "decimal" ? "decimal" : "text"}
                          placeholder={field === "discountPercent" ? "—" : ""}
                          value={line[field]}
                          onChange={(value) => update(line.key, field, value)}
                          disabled={disabled}
                        />
                      </td>
                    ))}
                    <td
                      data-label="Bruttó egységár"
                      className={`px-2 py-2 max-md:p-0 ${PHONE_LABEL}`}
                    >
                      {/* A BRUTTÓ EGYSÉGÁR IS BEÍRHATÓ (Balázs a stage-en, 2026-09-30; 2026-12-16: EGY DARAB bruttója, nem a sor összesen):
                          a nettó egységár ebből számolódik vissza, két tizedesen; a sor összesen alatta. */}
                      <PilotInput
                        aria-label={`${label} bruttó egységára`}
                        inputMode="decimal"
                        placeholder="—"
                        value={
                          line.grossInput ??
                          trimDecimal(unitGrossOf(line, currency) ?? "")
                        }
                        onChange={(value) => updateGross(line.key, value)}
                        disabled={disabled}
                      />
                      {computed && line.unitNet.trim() ? (
                        <p
                          className="mt-1 text-right text-xs tabular-nums text-pilot-grey-600"
                          data-testid="billing-line-total"
                        >
                          Sor összesen:{" "}
                          <span className="font-semibold text-pilot-grey-900">
                            {formatMoney(computed.item.grossAmount, currency, {
                              fractionDigits: 2,
                            })}
                          </span>
                        </p>
                      ) : null}
                    </td>
                    <td className="px-2 py-2 max-md:col-span-2 max-md:p-0 max-md:text-right">
                      <button
                        type="button"
                        aria-label={`${label} törlése`}
                        disabled={disabled}
                        onClick={() => remove(line.key)}
                        className="cursor-pointer rounded-md p-2 text-pilot-grey-400 hover:bg-pilot-grey-100 hover:text-pilot-grey-700 disabled:cursor-not-allowed"
                      >
                        <Icon name="x" size={14} />
                      </button>
                    </td>
                  </tr>
                  {line.priceNote ? (
                    <tr className="max-md:block">
                      <td
                        className="px-3 pb-2 pl-6 text-xs text-pilot-grey-600 max-md:block"
                        colSpan={8}
                      >
                        <span role="status">
                          Az egységár nem töltődött ki: {line.priceNote}
                        </span>
                      </td>
                    </tr>
                  ) : null}
                  {mismatch ? (
                    <tr className="max-md:block">
                      <td
                        className="px-3 pb-2 pl-6 text-xs text-pilot-amber-700 max-md:block"
                        colSpan={8}
                      >
                        <span role="status">
                          A beírt bruttó egységár (
                          {formatMoney(
                            line.grossInput!.trim().replace(",", "."),
                            currency,
                            { fractionDigits: 2, exact: true },
                          )}
                          ) ennél az ÁFA-kulcsnál pontosan nem jön ki: a számlán
                          {mismatch.scope === "line"
                            ? " a sor bruttója "
                            : " egy darab bruttója "}
                          {mismatch.scope === "line"
                            ? formatMoney(mismatch.amount, currency)
                            : formatMoney(mismatch.amount, currency, {
                                fractionDigits: 2,
                                exact: true,
                              })}{" "}
                          lesz.
                        </span>
                      </td>
                    </tr>
                  ) : null}
                  {computed?.discount ? (
                    <tr className="text-pilot-grey-600 max-md:flex max-md:items-baseline max-md:justify-between">
                      <td
                        className="px-3 pb-2 pl-6 text-xs max-md:block"
                        colSpan={6}
                      >
                        Kedvezmény (
                        {trimDecimal(
                          line.discountPercent.trim().replace(",", "."),
                        )}
                        %), külön negatív sorként a bizonylaton
                      </td>
                      <td className="px-3 pb-2 text-right text-xs font-semibold tabular-nums max-md:block">
                        {formatMoney(computed.discount.grossAmount, currency)}
                      </td>
                      <td />
                    </tr>
                  ) : null}
                  <tr className="bg-pilot-grey-50 max-md:block">
                    <td className="px-3 py-2 max-md:block" colSpan={8}>
                      <div className="flex items-center gap-3">
                        <span className="shrink-0 text-xs text-pilot-grey-500">
                          Megjegyzés
                        </span>
                        <PilotInput
                          aria-label={`${label} megjegyzése`}
                          placeholder="Megjegyzés a tételhez…"
                          value={line.comment}
                          onChange={(value) =>
                            update(line.key, "comment", value)
                          }
                          disabled={disabled}
                        />
                      </div>
                    </td>
                  </tr>
                </tbody>
              );
            })}
            {trailingLines.length > 0 ? (
              <tbody className="max-md:block">
                {trailingLines.map((line) => (
                  <tr
                    key={line.key}
                    className="border-b border-pilot-grey-100 max-md:block"
                    data-testid="billing-advance-deduction-line"
                  >
                    <td
                      className="px-3 py-3 font-medium text-pilot-grey-900 max-md:block"
                      colSpan={4}
                    >
                      {line.description}
                    </td>
                    <td className="px-2 py-3 text-pilot-grey-600 max-md:inline-block">
                      {trimDecimal(line.vatRatePercent)}%
                    </td>
                    <td className="px-2 py-3 max-md:hidden" />
                    <td className="px-3 py-3 text-right font-semibold tabular-nums text-pilot-grey-900 max-md:inline-block">
                      {formatMoney(line.grossAmount, currency, {
                        fractionDigits: 2,
                      })}
                    </td>
                    <td className="px-2 py-3 max-md:hidden" />
                  </tr>
                ))}
              </tbody>
            ) : null}
          </table>
        </div>
      )}

      <div className="mt-4">
        <PilotCallout
          tone="aqua"
          title="A sorösszegek automatikusan számolódnak"
          description="A Számlázz.hu a végleges, a szerveren újraszámolt összegeket és tételadatokat kapja meg."
        />
      </div>
      <div className="mt-4">
        <PilotButton
          variant="secondary"
          size="regular"
          disabled={disabled}
          onClick={addCustom}
        >
          <Icon name="plus" size={12} />
          Új sor
        </PilotButton>
      </div>
    </PilotSection>
  );
}

function ProductSearch({
  token,
  search,
  onSearch,
  onPick,
  onCancel,
}: {
  token: string;
  search: string;
  onSearch: (value: string) => void;
  onPick: (product: ProductListItem) => void;
  onCancel: () => void;
}) {
  const [results, setResults] = useState<ProductListItem[]>([]);
  useEffect(() => {
    if (search.trim().length < 2) {
      setResults([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      productApi
        .list(token, { search, page: 1, pageSize: 8, active: true })
        .then((response) => {
          if (active) setResults(response.items);
        })
        .catch(() => {
          if (active) setResults([]);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [search, token]);

  return (
    <div className="mb-4 space-y-2 rounded-xl bg-pilot-aqua-50 p-4">
      <div className="flex gap-2">
        <PilotInput
          aria-label="Termék keresése"
          placeholder="Terméknév vagy cikkszám"
          value={search}
          onChange={onSearch}
        />
        <PilotButton variant="ghost" size="regular" onClick={onCancel}>
          Mégse
        </PilotButton>
      </div>
      {results.length > 0 ? (
        <ul className="divide-y divide-pilot-grey-100 rounded-lg bg-white ring-1 ring-pilot-grey-200">
          {results.map((product) => (
            <li key={product.id}>
              <button
                type="button"
                onClick={() => onPick(product)}
                className="flex w-full cursor-pointer flex-col items-start px-4 py-2 text-left hover:bg-pilot-aqua-50"
              >
                <span className="text-sm font-medium text-pilot-grey-900">
                  {product.name}
                </span>
                {product.primarySku ? (
                  <span className="text-xs text-pilot-grey-500">
                    {product.primarySku}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : search.trim().length >= 2 ? (
        <p className="text-xs text-pilot-grey-500">Nincs találat.</p>
      ) : null}
    </div>
  );
}
