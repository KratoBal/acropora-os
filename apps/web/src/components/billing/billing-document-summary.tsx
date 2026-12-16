"use client";

import {
  PilotBadge,
  PilotButton,
  PilotSection,
  PilotTotals,
} from "@acropora/ui";
import {
  billingIssueCta,
  getDocumentCapabilities,
  INVOICE_FORMAT_LABELS,
  type BillingDocumentAdvanceDeduction,
  type BillingDocumentType,
  type InvoiceFormat,
} from "@acropora/types";

import {
  formatMoney,
  trimDecimal,
  type BillingPreview,
} from "./billing-editor-state";

/**
 * AZ ÖSSZESÍTŐ KÁRTYA (brief 25-26. pont): a címe, a jelvényei és a fő gombja
 * a típust és a formátumot követi, és a kettő külön jelvény: a "Számla" és az
 * "E-számla" nem mosódik egybe.
 *
 * A KIÁLLÍTÁS GOMBJA a szerkesztő döntése szerint él (`issue`): ahol a
 * kiküldés a kiállítás része (e-számla), ott a kiküldés bekötéséig tiltott, és
 * a gomb alatti mondat megmondja, miért.
 */
export function BillingDocumentSummary({
  documentType,
  format,
  currency,
  paymentMethod,
  preview,
  deduction,
  onSave,
  saving,
  saveDisabledReason,
  savedLabel,
  invoicePreview,
  issue,
}: {
  documentType: BillingDocumentType;
  format: InvoiceFormat | null;
  currency: string;
  paymentMethod: string | null;
  /** Az összeg, ahogy a számlán állni fog (`billingPreview`); `null`: hibás bemenet. */
  preview: BillingPreview | null;
  /**
   * Végszámlán az előleg levonó sorai (a szerver számolja, 2026-12-16): az összesítő a tételek bruttója után a levonást és a
   * FIZETENDŐT mutatja, azt, amit a számla kér. `null`/hiányzik: nincs levonás.
   */
  deduction?: BillingDocumentAdvanceDeduction["lines"] | null;
  onSave: () => void;
  saving: boolean;
  /** Miért nem menthető még; `null`: menthető. */
  saveDisabledReason: string | null;
  /** "Mentve 16:42" vagy `null`, ha még nincs mentve. */
  savedLabel: string | null;
  /**
   * Az Előnézet gombja (a Számlázz.hu számlaképe, szám nélkül); `undefined`:
   * a gomb nem látszik. Ugyanaz a feltétel-szerkezet, mint a kiállításé.
   */
  invoicePreview?: {
    onClick: () => void;
    disabledReason: string | null;
    busy: boolean;
  };
  /** A kiállítás gombja: mikor nyomható, mit csinál, és ha nem, miért nem. */
  issue: { onClick: () => void; disabledReason: string | null; busy: boolean };
}) {
  const capabilities = getDocumentCapabilities(documentType);
  const withDeduction = Boolean(deduction && deduction.length > 0);
  const rows = preview
    ? [
        // levonásos végszámlán ugyanaz az összesítő, mint a részleteken: Tételek bruttó / Előleg levonása / Fizetendő (acrobot 75111)
        ...(withDeduction
          ? []
          : [
              {
                label: "Nettó",
                value: formatMoney(preview.totals.netAmount, currency),
              },
              ...preview.byVatRate.map((rate) => ({
                label: `ÁFA (${trimDecimal(rate.vatRatePercent)}%)`,
                value: formatMoney(rate.vatAmount, currency),
              })),
            ]),
        ...(withDeduction && deduction
          ? [
              {
                label: "Tételek bruttó",
                value: formatMoney(preview.totals.grossAmount, currency),
              },
              ...deduction.map((line) => ({
                label: `Előleg levonása (${trimDecimal(line.vatRatePercent)}%)`,
                value: formatMoney(line.grossAmount, currency),
              })),
              {
                label: "Fizetendő",
                value: formatMoney(
                  deduction
                    .reduce(
                      (sum, line) => sum + Number(line.grossAmount),
                      Number(preview.totals.grossAmount),
                    )
                    .toString(),
                  currency,
                ),
                emphasis: true,
              },
            ]
          : [
              {
                label: "Bruttó",
                value: formatMoney(preview.totals.grossAmount, currency),
                emphasis: true,
              },
            ]),
      ]
    : [];

  return (
    <PilotSection
      title={capabilities.summaryTitle}
      subtitle="Kiállítás előtt ellenőrizd az összegeket."
    >
      {preview ? (
        <>
          <PilotTotals rows={rows} />
          {preview.zeroForintLines.length > 0 ? (
            <p className="mt-3 text-xs text-pilot-accent-warm-text">
              {preview.zeroForintLines
                .map((index) => `${index + 1}.`)
                .join(", ")}{" "}
              tétel a forint-kerekítés után 0 Ft-tal áll a bizonylaton.
            </p>
          ) : null}
        </>
      ) : (
        <p role="alert" className="text-sm text-pilot-red-700">
          Valamelyik tétel száma nem érvényes, ezért az összeg nem számolható.
        </p>
      )}
      <div className="mt-5 flex flex-wrap gap-2 border-t border-pilot-grey-100 pt-4">
        <PilotBadge variant="teal">{capabilities.label}</PilotBadge>
        {format ? (
          <PilotBadge variant="blue">
            {INVOICE_FORMAT_LABELS[format]}
          </PilotBadge>
        ) : null}
        <PilotBadge variant="grey">{currency}</PilotBadge>
        {capabilities.showsPaymentFields && paymentMethod ? (
          <PilotBadge variant="grey">{paymentMethod}</PilotBadge>
        ) : null}
      </div>
      <p className="mt-4 rounded-lg bg-pilot-grey-50 px-4 py-3 text-xs text-pilot-grey-700">
        A bizonylat számát a Számlázz.hu adja a sikeres kiállításkor. Addig ez
        egy belső vázlat.
      </p>
      <div className="mt-4 flex flex-col gap-2">
        <PilotButton
          variant="secondary"
          size="regular"
          onClick={onSave}
          disabled={saving || saveDisabledReason !== null}
          title={saveDisabledReason ?? undefined}
        >
          {saving ? "Mentés…" : "Vázlat mentése"}
        </PilotButton>
        {invoicePreview ? (
          <PilotButton
            variant="secondary"
            size="regular"
            onClick={invoicePreview.onClick}
            disabled={
              invoicePreview.busy ||
              issue.busy ||
              invoicePreview.disabledReason !== null
            }
            title={
              invoicePreview.disabledReason ??
              "Mentés után megnyitja a Számlázz.hu előnézeti PDF-jét; nem állít ki számlát."
            }
          >
            {invoicePreview.busy ? "Előnézet készül…" : "Előnézet"}
          </PilotButton>
        ) : null}
        {invoicePreview ? (
          <p className="text-xs text-pilot-grey-500">
            Az előnézet csak megnézésre való: nem számla, számot nem kap, és nem
            tárolódik.
          </p>
        ) : null}
        <PilotButton
          variant="primary"
          size="regular"
          onClick={issue.onClick}
          disabled={issue.busy || issue.disabledReason !== null}
          title={issue.disabledReason ?? undefined}
        >
          {issue.busy ? "Kiállítás…" : billingIssueCta(documentType, format)}
        </PilotButton>
        <p className="text-xs text-pilot-grey-500">
          {saveDisabledReason
            ? `Mentéshez hiányzik: ${saveDisabledReason}.`
            : (savedLabel ?? "A vázlat még nincs mentve.")}
          {issue.disabledReason ? ` ${issue.disabledReason}` : ""}
        </p>
      </div>
    </PilotSection>
  );
}
