"use client";

import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import {
  Alert,
  PilotButton,
  PilotDataGrid,
  PilotDataItem,
  PilotInput,
  PilotSection,
  PilotTotals,
  Skeleton,
  PilotFileInput,
} from "@acropora/ui";
import {
  currencyLabel,
  hasPermission,
  incomingBankMatchLabel,
  INCOMING_NOT_TO_PAIR_REASON_LABELS,
  INCOMING_PAYMENT_STATE_LABELS,
  INVOICE_FORMAT_LABELS,
  PERMISSIONS,
  type IncomingDocumentDetail,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { billingDocumentsApi } from "@/lib/api/billing-documents";
import { BillingDetailHeader } from "./billing-detail-header";
import { BILLING_LIST_PATH, formatDay } from "./billing-document-table";
import { formatMoney, trimDecimal } from "./billing-editor-state";
import { PaymentBadge } from "./billing-payment";
import {
  usePdfNumberConfirm,
  withPdfNumberConfirm,
} from "./pdf-number-confirm";

const vatRateText = (rate: string) =>
  /^\d+(\.\d+)?$/.test(rate) ? `${trimDecimal(rate)}%` : rate;

/** A banki párosítás pirulája (a kifizetésé a közös `PaymentBadge`). */
const bankPillTone = (state: IncomingDocumentDetail["bankMatch"]["state"]) =>
  state === "PAIRED"
    ? "bg-pilot-aqua-50 text-pilot-aqua-700"
    : state === "NOT_TO_PAIR"
      ? "bg-pilot-grey-100 text-pilot-grey-700"
      : "bg-pilot-accent-warm-soft text-pilot-accent-warm-text";

/**
 * A BEJÖVŐ SZÁMLA ADATLAPJA, CSAK OLVASÁSRA (Balázs újraterv-promptja; a
 * kinézet a Figma 330:664 adatlapja, a vevő helyén a szállítóval). A
 * kifizetés és a banki párosítás SZÁRMAZTATOTT (#1367): kifizetés-adat
 * nélkül „Nincs adat” áll, nem „Nincs fizetve”. PDF-gomb csak ott van, ahol
 * a Számlázz.hu valódi PDF-et küldött.
 */
/** A kapcsolódó dokumentum fajtája és állapota magyarul (a beérkezés állapotai: `expected-arrival.intake.ts`). */
const RELATED_KIND_LABELS = {
  PROFORMA: "Díjbekérő",
  INVOICE: "Számla",
  UNKNOWN: "Dokumentum",
} as const;
const RELATED_STATUS_LABELS: Record<string, string> = {
  READ: "Beolvasva",
  DUPLICATE: "Másolat",
  SUPERSEDED: "Javított változat váltotta",
  LATE_CORRECTION: "Késői javítás",
  FAILED: "Nem olvasható",
};

export function BillingIncomingDocumentPage({
  documentId,
}: {
  documentId: string;
}) {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_VIEW),
  );
  const [detail, setDetail] = useState<IncomingDocumentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  // acrobot 34672 (PS2026/01452): where no PDF arrived, a person with finance rights attaches one to the row; the
  // mailbox-only and purchase rows (prefixed ids) have no feed row to attach to
  const canAttach = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.FINANCE_MANAGE) &&
    !documentId.includes(":"),
  );
  const pdfNumber = usePdfNumberConfirm();
  const [attachBusy, setAttachBusy] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  // „Nem könyvelendő” (Balázs, 2026-10-26): ugyanaz a jog és ugyanaz a feltétel, mint a PDF csatolásnál
  const [confirmingMark, setConfirmingMark] = useState(false);
  const [markBusy, setMarkBusy] = useState(false);
  const [markError, setMarkError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  // a jóváhagyott postafiókos sor elírt száma (acrobot 49617): szám és kelt, a sor saját értékével kitöltve
  const [numberForm, setNumberForm] = useState<{
    documentNumber: string;
    issueDate: string;
  } | null>(null);
  const [numberBusy, setNumberBusy] = useState(false);
  const [numberError, setNumberError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setError(null);
      try {
        setDetail(
          await billingDocumentsApi.incomingDetail(token, documentId, signal),
        );
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A számla nem tölthető be.",
          );
      }
    },
    [canView, documentId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openPdf = async () => {
    setPdfBusy(true);
    setPdfError(null);
    try {
      const blob = await billingDocumentsApi.incomingPdf(token, documentId);
      window.open(URL.createObjectURL(blob), "_blank");
    } catch (cause) {
      setPdfError(
        cause instanceof Error ? cause.message : "A PDF nem tölthető le.",
      );
    } finally {
      setPdfBusy(false);
    }
  };

  const setNotBookable = async (notBookable: boolean) => {
    setMarkBusy(true);
    setMarkError(null);
    try {
      setDetail(
        await billingDocumentsApi.setIncomingNotBookable(
          token,
          documentId,
          notBookable,
        ),
      );
      setConfirmingMark(false);
    } catch (cause) {
      setMarkError(
        cause instanceof Error ? cause.message : "A jelölés nem menthető.",
      );
    } finally {
      setMarkBusy(false);
    }
  };

  const openCopy = async (copyId: string) => {
    setCopyError(null);
    try {
      const blob = await billingDocumentsApi.incomingCopyPdf(
        token,
        documentId,
        copyId,
      );
      window.open(URL.createObjectURL(blob), "_blank");
    } catch (cause) {
      setCopyError(
        cause instanceof Error ? cause.message : "A PDF nem tölthető le.",
      );
    }
  };

  const reopenCopy = async (copyId: string) => {
    setMarkBusy(true);
    setCopyError(null);
    try {
      setDetail(
        await billingDocumentsApi.reopenIncomingCopy(token, documentId, copyId),
      );
    } catch (cause) {
      setCopyError(
        cause instanceof Error ? cause.message : "A visszavonás nem sikerült.",
      );
    } finally {
      setMarkBusy(false);
    }
  };

  const setPaperOriginal = async (marked: boolean) => {
    setMarkBusy(true);
    setMarkError(null);
    try {
      setDetail(
        await billingDocumentsApi.setIncomingPaperOriginal(
          token,
          documentId,
          marked,
        ),
      );
    } catch (cause) {
      setMarkError(
        cause instanceof Error ? cause.message : "A jelölés nem menthető.",
      );
    } finally {
      setMarkBusy(false);
    }
  };

  const correctNumber = async () => {
    if (!numberForm) return;
    setNumberBusy(true);
    setNumberError(null);
    try {
      setDetail(
        await billingDocumentsApi.correctIncomingNumber(token, documentId, {
          documentNumber: numberForm.documentNumber.trim(),
          issueDate: numberForm.issueDate,
        }),
      );
      setNumberForm(null);
    } catch (cause) {
      setNumberError(
        cause instanceof Error ? cause.message : "A szám nem javítható.",
      );
    } finally {
      setNumberBusy(false);
    }
  };

  const attachPdf = async (file: File | undefined) => {
    if (!file) return;
    setAttachBusy(true);
    setAttachError(null);
    try {
      const attached = await withPdfNumberConfirm(
        (confirm) =>
          billingDocumentsApi.attachIncomingPdf(
            token,
            documentId,
            file,
            confirm,
          ),
        pdfNumber.ask,
      );
      if (attached) setDetail(attached);
    } catch (cause) {
      setAttachError(
        cause instanceof Error ? cause.message : "A PDF nem csatolható.",
      );
    } finally {
      setAttachBusy(false);
    }
  };

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a számlázáshoz"
        description="billing.view jogosultság szükséges."
      />
    );
  if (error)
    return (
      <Alert
        variant="danger"
        title="A számla nem tölthető be"
        description={error}
        action={
          <PilotButton variant="secondary" onClick={() => void load()}>
            Újrapróbálás
          </PilotButton>
        }
      />
    );
  if (!detail)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <Skeleton className="h-72" />
      </PilotThemeRoot>
    );

  const money = (value: string) => formatMoney(value, detail.currency);
  const bank = detail.bankMatch;
  // a jóváhagyott postafiókos számla (kártya e4c3b0fb): nem a Számlázz.hu küldte
  const mailbox = detail.origin === "MAILBOX" || detail.origin === "PURCHASE";
  // a beszerzésből jött sor (kártya 83f31a95) szövegei a postafiókoséi mellett
  const purchase = detail.origin === "PURCHASE";
  const formatText =
    detail.origin === "PURCHASE"
      ? "Beszerzésből"
      : mailbox
        ? "Postafiókból"
        : INVOICE_FORMAT_LABELS[detail.invoiceFormat];

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotBackLink href={`${BILLING_LIST_PATH}?nezet=bejovo`} flush>
        Bejövő számlák
      </PilotBackLink>

      <BillingDetailHeader
        eyebrow={
          <>
            Bejövő {detail.kindLabel.toLowerCase()} · {formatText}
          </>
        }
        title={detail.documentNumber}
        subtitle={detail.supplier.name}
        status={
          <>
            {detail.notBookable ? (
              <span
                data-testid="not-bookable-pill"
                className="rounded-full bg-pilot-grey-100 px-2.5 py-1 text-xs font-semibold text-pilot-grey-700"
              >
                Nem könyvelendő
              </span>
            ) : (
              <PaymentBadge
                paymentState={detail.paymentState}
                paidAmount={detail.paidAmount}
                lastPaymentDate={detail.lastPaymentDate}
                paymentSource={detail.paymentSource}
                paymentConflict={detail.paymentConflict}
                currency={detail.currency}
              />
            )}
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-semibold ${bankPillTone(bank.state)}`}
            >
              {incomingBankMatchLabel(bank)}
            </span>
            {detail.cancelled ? (
              <span className="rounded-full bg-pilot-red-50 px-2.5 py-1 text-xs font-semibold text-pilot-red-700">
                Sztornózott
              </span>
            ) : null}
            {detail.paperOriginal ? (
              <span
                data-testid="paper-original-pill"
                title={
                  detail.paperOriginalMarkedHere
                    ? undefined
                    : "A jelölés a párosított terhelésen áll: a Hiányzó számlák között vonható vissza."
                }
                className="rounded-full bg-pilot-grey-100 px-2.5 py-1 text-xs font-semibold text-pilot-grey-700"
              >
                Papíron megvan
              </span>
            ) : null}
          </>
        }
        actions={
          canAttach ? (
            <>
              {detail.origin === "MAILBOX" ? (
                <PilotButton
                  size="regular"
                  variant="secondary"
                  disabled={numberBusy}
                  onClick={() => {
                    setNumberError(null);
                    setNumberForm({
                      documentNumber: detail.documentNumber,
                      issueDate: detail.issueDate,
                    });
                  }}
                >
                  Számlaszám javítása
                </PilotButton>
              ) : null}
              {canAttach &&
              (detail.paperOriginalMarkedHere || !detail.paperOriginal) ? (
                <PilotButton
                  size="regular"
                  variant="secondary"
                  disabled={markBusy}
                  onClick={() =>
                    void setPaperOriginal(!detail.paperOriginalMarkedHere)
                  }
                >
                  {detail.paperOriginalMarkedHere
                    ? "Mégsem papíron"
                    : "Papíron megvan"}
                </PilotButton>
              ) : null}
              {canAttach ? (
                <PilotButton
                  size="regular"
                  variant="secondary"
                  disabled={markBusy}
                  onClick={() =>
                    detail.notBookable
                      ? void setNotBookable(false)
                      : setConfirmingMark(true)
                  }
                >
                  {detail.notBookable ? "Mégis könyvelendő" : "Nem könyvelendő"}
                </PilotButton>
              ) : null}
            </>
          ) : null
        }
      />

      {numberForm ? (
        <div
          role="group"
          aria-label="Számlaszám javítása"
          className="space-y-3 rounded-lg bg-white p-4 text-sm ring-1 ring-pilot-grey-200"
        >
          <p className="text-pilot-grey-800">
            Ha a postafiókból jóváhagyott számla száma vagy kelte elírás, itt
            javítható. A régi és az új érték a naplóba kerül. Ha a szám ennél a
            szállítónál már egy másik bent lévő számláé, a javítás nem megy át.
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <PilotInput
              aria-label="Számlaszám"
              maxLength={100}
              value={numberForm.documentNumber}
              onChange={(value) =>
                setNumberForm({ ...numberForm, documentNumber: value })
              }
            />
            <PilotInput
              aria-label="Kelte"
              type="date"
              value={numberForm.issueDate}
              onChange={(value) =>
                setNumberForm({ ...numberForm, issueDate: value })
              }
            />
          </div>
          {numberError ? (
            <Alert
              variant="danger"
              title="A javítás nem sikerült"
              description={numberError}
            />
          ) : null}
          <div className="flex flex-wrap gap-2">
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={
                numberBusy ||
                !numberForm.documentNumber.trim() ||
                !numberForm.issueDate
              }
              onClick={() => void correctNumber()}
            >
              Javítás mentése
            </PilotButton>
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={numberBusy}
              onClick={() => setNumberForm(null)}
            >
              Mégsem
            </PilotButton>
          </div>
        </div>
      ) : null}
      {confirmingMark && !detail.notBookable ? (
        <div
          role="group"
          aria-label="Nem könyvelendő megerősítése"
          className="space-y-3 rounded-lg bg-white p-4 text-sm ring-1 ring-pilot-grey-200"
        >
          <p className="text-pilot-grey-800">
            A számla nem kerül a könyvelői anyagba, a hiányzó számlák
            számításába és a kimutatásokba. A jelölés bármikor visszavonható.
            {bank.state === "PAIRED" && bank.debits.length > 0
              ? ` A hozzá párosított ${bank.debits.length} banki terhelés újra hiányzóként jelenik meg a Hiányzó számlák között.`
              : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={markBusy}
              onClick={() => void setNotBookable(true)}
            >
              Megerősítem
            </PilotButton>
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={markBusy}
              onClick={() => setConfirmingMark(false)}
            >
              Mégsem
            </PilotButton>
          </div>
        </div>
      ) : null}
      {markError ? (
        <Alert
          variant="danger"
          title="A jelölés nem sikerült"
          description={markError}
        />
      ) : null}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-6">
          <PilotSection
            title="Szállító"
            subtitle="A számlán szereplő szállítói adatok."
          >
            <div className="space-y-1 text-sm">
              <p className="font-semibold text-pilot-grey-900">
                {detail.supplier.name}
              </p>
              <p className="text-pilot-grey-700">
                {detail.supplier.address ?? "Nincs cím"}
              </p>
              <p className="text-xs text-pilot-grey-500">
                {[
                  detail.supplier.taxNumber
                    ? `Adószám: ${detail.supplier.taxNumber}`
                    : "Nincs adószám",
                  detail.supplier.euTaxNumber
                    ? `EU adószám: ${detail.supplier.euTaxNumber}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="text-xs text-pilot-grey-500">
                Bankszámla: {detail.supplier.bankAccount ?? "nincs megadva"}
              </p>
            </div>
          </PilotSection>

          <PilotSection title="Bizonylat adatai">
            <PilotDataGrid columns={4}>
              <PilotDataItem label="Dokumentumtípus">
                {detail.kindLabel}
              </PilotDataItem>
              <PilotDataItem label="Formátum">{formatText}</PilotDataItem>
              <PilotDataItem label="Kelt">
                {formatDay(detail.issueDate)}
              </PilotDataItem>
              <PilotDataItem label="Teljesítés">
                {formatDay(detail.fulfillmentDate)}
              </PilotDataItem>
              <PilotDataItem label="Fizetési mód">
                {detail.paymentMethod ?? "—"}
              </PilotDataItem>
              <PilotDataItem label="Határidő">
                {formatDay(detail.dueDate)}
              </PilotDataItem>
              <PilotDataItem label="Pénznem">
                {currencyLabel(detail.currency)}
              </PilotDataItem>
              <PilotDataItem label="Árfolyam">
                {detail.exchangeRate
                  ? `${trimDecimal(detail.exchangeRate)}${detail.exchangeBank ? ` (${detail.exchangeBank})` : ""}`
                  : "—"}
              </PilotDataItem>
              <PilotDataItem label="Vevő">{detail.buyer.name}</PilotDataItem>
              <PilotDataItem label="Rendelésszám">
                {detail.orderNumber ?? "—"}
              </PilotDataItem>
              <PilotDataItem label="Hivatkozott számla">
                {detail.referencedInvoiceNumber ?? "—"}
              </PilotDataItem>
              <PilotDataItem label="Hivatkozott díjbekérő">
                {detail.referencedProformaNumber ?? "—"}
              </PilotDataItem>
            </PilotDataGrid>
            {detail.note ? (
              <p className="mt-4 text-sm text-pilot-grey-700">
                Megjegyzés: {detail.note}
              </p>
            ) : null}
          </PilotSection>

          <PilotSection title="Tételek" subtitle="A számla tételei.">
            {detail.lines.length ? (
              <ul className="divide-y divide-pilot-grey-100">
                {detail.lines.map((line, index) => (
                  <li
                    key={`${index}-${line.name}`}
                    className="flex items-start justify-between gap-4 py-3"
                  >
                    <div className="min-w-0 text-sm">
                      <p className="font-medium text-pilot-grey-900">
                        {line.name}
                      </p>
                      <p className="text-xs text-pilot-grey-500">
                        {trimDecimal(line.quantity)} {line.unit} ×{" "}
                        {money(line.unitNet)} · ÁFA {vatRateText(line.vatRate)}
                      </p>
                    </div>
                    <p className="shrink-0 text-sm font-semibold tabular-nums text-pilot-grey-900">
                      {money(line.grossAmount)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-pilot-grey-500">
                {mailbox
                  ? purchase
                    ? "A tételek a beszerzési számlán állnak, itt a PDF-ben láthatók."
                    : "A postafiókos számla tételei nincsenek rögzítve, a PDF-ben láthatók."
                  : "A Számlázz.hu nem küldött tételt."}
              </p>
            )}
          </PilotSection>

          {detail.relatedDocuments.length ? (
            <PilotSection
              title="Kapcsolódó bizonylatok"
              subtitle="Ugyanazzal a rendeléssel érkezett, a Várható beérkezések kötötte dokumentumok: a díjbekérő, a korábbi vagy a javított számla."
            >
              <ul
                aria-label="Kapcsolódó bizonylatok"
                className="divide-y divide-pilot-grey-100 text-sm"
              >
                {detail.relatedDocuments.map((related) => (
                  <li
                    key={related.id}
                    className="flex items-start justify-between gap-4 py-3"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-pilot-grey-900">
                        {RELATED_KIND_LABELS[related.kind ?? "UNKNOWN"]}
                        {related.invoiceNumber
                          ? ` · ${related.invoiceNumber}`
                          : ""}
                      </p>
                      <p className="truncate text-xs text-pilot-grey-500">
                        {[
                          related.fileName,
                          related.orderReference
                            ? `rendelés ${related.orderReference}`
                            : null,
                          related.receivedAt
                            ? formatDay(related.receivedAt.slice(0, 10))
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    <p className="shrink-0 text-xs text-pilot-grey-600">
                      {RELATED_STATUS_LABELS[related.status] ?? related.status}
                    </p>
                  </li>
                ))}
              </ul>
            </PilotSection>
          ) : null}

          {detail.closedCopies ? (
            <PilotSection
              title="Lezárt másolatok"
              subtitle="Ugyanez a számla még egyszer megérkezett, és átnézéskor másolatként zárták le. Külön számla nem lett belőlük."
            >
              {copyError ? <Alert variant="danger" title={copyError} /> : null}
              <ul
                aria-label="Lezárt másolatok"
                className="divide-y divide-pilot-grey-100 text-sm"
              >
                {detail.closedCopies.map((copy) => (
                  <li
                    key={copy.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0">
                      <p className="break-words font-medium text-pilot-grey-900">
                        {copy.fileName}
                      </p>
                      <p className="break-words text-xs text-pilot-grey-500">
                        {[
                          copy.sender,
                          copy.receivedAt
                            ? `érkezett ${formatDay(copy.receivedAt.slice(0, 10))}`
                            : null,
                          copy.closedAt
                            ? `lezárva ${formatDay(copy.closedAt.slice(0, 10))}${copy.closedBy ? `, ${copy.closedBy}` : ""}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <PilotButton
                        size="regular"
                        variant="secondary"
                        onClick={() => void openCopy(copy.id)}
                      >
                        Másolat megnyitása
                      </PilotButton>
                      {canAttach ? (
                        <PilotButton
                          size="regular"
                          variant="secondary"
                          disabled={markBusy}
                          onClick={() => void reopenCopy(copy.id)}
                        >
                          Lezárás visszavonása
                        </PilotButton>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </PilotSection>
          ) : null}

          <PilotSection title="ÁFA-összesítő" subtitle="Kulcsonként.">
            <ul className="divide-y divide-pilot-grey-100 text-sm">
              {detail.vatSummary.map((row) => (
                <li
                  key={row.vatRate}
                  className="grid grid-cols-4 gap-3 py-2 tabular-nums"
                >
                  <span className="font-medium text-pilot-grey-900">
                    {vatRateText(row.vatRate)}
                  </span>
                  <span className="text-right">
                    Nettó {money(row.netAmount)}
                  </span>
                  <span className="text-right">ÁFA {money(row.vatAmount)}</span>
                  <span className="text-right font-semibold">
                    {money(row.grossAmount)}
                  </span>
                </li>
              ))}
            </ul>
          </PilotSection>
        </div>

        <aside className="flex flex-col gap-6">
          <PilotSection
            title="Összesítés"
            subtitle={
              mailbox
                ? purchase
                  ? "A rögzített beszerzési számláról, ellenőrizve jóváhagyva."
                  : "A postafiókos számláról, ellenőrizve jóváhagyva."
                : "Ahogy a Számlázz.hu továbbította."
            }
          >
            <PilotTotals
              rows={[
                { label: "Nettó", value: money(detail.netAmount) },
                { label: "ÁFA", value: money(detail.vatAmount) },
                {
                  label: "Bruttó",
                  value: money(detail.grossAmount),
                  emphasis: true,
                },
              ]}
            />
          </PilotSection>

          <PilotSection
            title="Fizetés"
            subtitle={
              mailbox
                ? "A banki párosításból."
                : "A Számlázz.hu kifizetés-adata."
            }
          >
            {detail.paymentsKnown ? (
              <div className="space-y-3 text-sm">
                <p className="text-pilot-grey-700">
                  {INCOMING_PAYMENT_STATE_LABELS[detail.paymentState]}:{" "}
                  <span className="font-semibold tabular-nums text-pilot-grey-900">
                    {money(detail.paidAmount)}
                  </span>{" "}
                  / {money(detail.grossAmount)}
                </p>
                <ul className="divide-y divide-pilot-grey-100">
                  {detail.payments.map((payment, index) => (
                    <li
                      key={`${index}-${payment.date}`}
                      className="flex items-start justify-between gap-3 py-2"
                    >
                      <span className="min-w-0">
                        <span className="block text-pilot-grey-900">
                          {formatDay(payment.date)} · {payment.title}
                        </span>
                        {payment.note ? (
                          <span className="block text-xs text-pilot-grey-500">
                            {payment.note}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">
                        {money(payment.amount)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-sm text-pilot-grey-600">
                {mailbox
                  ? purchase
                    ? "Beszerzésből jött számla: a fizetés a banki párosításból ismert (a terhelések lent), ha a képe párosodott."
                    : "Postafiókos számla: a fizetés a banki párosításból ismert (a terhelések lent)."
                  : detail.paymentSource === "ISSUER_PAID"
                    ? "A számlán a fizetési mód „Fizetve”: a kiállító állítása szerint a számla rendezett, a kifizetés napja nem ismert, ezért banki terhelés nincs."
                    : detail.paymentSource === "CARRIER_SETOFF"
                      ? "A futár a díjszámlát levonta az utánvét-utalásból (a jóváírás napja a fizetés napja), ezért nincs hozzá banki terhelés."
                      : detail.paymentSource === "BANK_PAIRING"
                        ? "A Számlázz.hu ehhez a számlához nem küldött kifizetési adatot; nálunk fizetett a banki párosítás alapján (a terhelések lent)."
                        : "Nincs adat: a Számlázz.hu ehhez a számlához nem küldött kifizetési adatot. Ez nem azt jelenti, hogy nincs kifizetve."}
              </p>
            )}
          </PilotSection>

          <PilotSection
            title="Banki párosítás"
            subtitle="A Hiányzó számlák párosítása szerint."
          >
            <div className="space-y-2 text-sm">
              <p className="font-semibold text-pilot-grey-900">
                {incomingBankMatchLabel(bank)}
              </p>
              {bank.reason ? (
                <p className="text-pilot-grey-600">
                  {INCOMING_NOT_TO_PAIR_REASON_LABELS[bank.reason]}
                </p>
              ) : null}
              {bank.debits.length ? (
                <ul className="divide-y divide-pilot-grey-100">
                  {bank.debits.map((debit, index) => (
                    <li
                      key={`${index}-${debit.bookingDate}`}
                      className="flex justify-between gap-3 py-2"
                    >
                      <span>Terhelés {formatDay(debit.bookingDate)}</span>
                      <span className="font-semibold tabular-nums">
                        {formatMoney(debit.amount, debit.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </PilotSection>

          <PilotSection
            title={
              purchase ? "Beszerzés" : mailbox ? "Postafiók" : "Számlázz.hu"
            }
            subtitle={
              mailbox
                ? purchase
                  ? "A számla a rögzített beszerzésből jött, és ellenőrizve lett."
                  : "A számla a postafiókból jött, és ellenőrizve lett."
                : "A továbbítás adatai."
            }
          >
            <PilotDataGrid>
              <PilotDataItem label="Típuskód">{detail.kindCode}</PilotDataItem>
              <PilotDataItem label="Változat">
                {detail.versionCount > 1
                  ? `a legutóbbi a ${detail.versionCount} közül`
                  : "egy"}
              </PilotDataItem>
              <PilotDataItem label="PDF">
                {detail.hasPdf ? "Elérhető" : "Ehhez a számlához nem érkezett"}
              </PilotDataItem>
            </PilotDataGrid>
            {detail.hasPdf ? (
              <div className="mt-4 space-y-2">
                <PilotButton
                  size="regular"
                  variant="secondary"
                  onClick={() => void openPdf()}
                  disabled={pdfBusy}
                >
                  PDF megnyitása
                </PilotButton>
                {pdfError ? (
                  <p role="alert" className="text-xs text-pilot-red-700">
                    {pdfError}
                  </p>
                ) : null}
              </div>
            ) : canAttach ? (
              <div className="mt-4 space-y-2">
                <label className="block text-xs text-pilot-grey-600">
                  PDF csatolása, ha a számlát máshonnan megkaptad
                  <PilotFileInput
                    accept="application/pdf,.pdf"
                    className="mt-1 block text-xs"
                    disabled={attachBusy}
                    aria-label="PDF csatolása"
                    onChange={(event) =>
                      void attachPdf(event.target.files?.[0])
                    }
                  />
                </label>
                {attachError ? (
                  <p role="alert" className="text-xs text-pilot-red-700">
                    {attachError}
                  </p>
                ) : null}
              </div>
            ) : null}
          </PilotSection>
        </aside>
      </div>
      {pdfNumber.dialog}
    </PilotThemeRoot>
  );
}
