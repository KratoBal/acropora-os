"use client";

import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import {
  Alert,
  PageHeader,
  PilotButton,
  PilotInput,
  PilotSection,
  Skeleton,
} from "@acropora/ui";
import {
  incomingDocumentPath,
  hasPermission,
  INCOMING_BANK_MATCH_LABELS,
  INCOMING_READING_FIELD_LABELS,
  INCOMING_READING_REQUIRED,
  INCOMING_READING_SOURCE_LABELS,
  INCOMING_REVIEW_LABELS,
  PERMISSIONS,
  POSSIBLE_DUPLICATE_CODE,
  SAME_INVOICE_CODE,
  type IncomingClosedAsCopy,
  type IncomingDocumentReview,
  type IncomingReadingField,
  type IncomingReadingValues,
} from "@acropora/types";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { billingDocumentsApi } from "@/lib/api/billing-documents";
import { BILLING_LIST_PATH, formatDay } from "./billing-document-table";
import { formatMoney } from "./billing-editor-state";

/**
 * Az ellenőrizendő sor lapja; az azonosító a lista soráé: `mailbox:<id>` a
 * postafiókos, `purchase:<id>` a beszerzésből jött sornál (kártya 83f31a95).
 */
export const incomingReviewHref = (id: string) =>
  `${BILLING_LIST_PATH}/bejovo/ellenorzes/${encodeURIComponent(id)}`;

type Form = Record<IncomingReadingField, string>;

const GROUPS: { title: string; fields: IncomingReadingField[] }[] = [
  {
    title: "Szállító",
    fields: ["supplierName", "supplierTaxNumber", "supplierEuTaxNumber"],
  },
  {
    title: "Bizonylat",
    fields: [
      "documentNumber",
      "issueDate",
      "fulfillmentDate",
      "dueDate",
      "currency",
    ],
  },
  { title: "Összegek", fields: ["netAmount", "vatAmount", "grossAmount"] },
];

const DATE_FIELDS = new Set<IncomingReadingField>([
  "issueDate",
  "fulfillmentDate",
  "dueDate",
]);
const AMOUNT_FIELDS = new Set<IncomingReadingField>([
  "netAmount",
  "vatAmount",
  "grossAmount",
]);
const REQUIRED = new Set<IncomingReadingField>(INCOMING_READING_REQUIRED);

const toForm = (values: IncomingReadingValues): Form =>
  Object.fromEntries(
    Object.entries(values).map(([field, value]) => [field, value ?? ""]),
  ) as Form;

/** Az üres mező `null`: a szerver így tudja, hogy nincs érték. */
const toValues = (form: Form): IncomingReadingValues =>
  Object.fromEntries(
    Object.entries(form).map(([field, value]) => [
      field,
      value.trim() === "" ? null : value.trim(),
    ]),
  ) as unknown as IncomingReadingValues;

/**
 * A POSTAFIÓKOS (KÜLFÖLDI) SZÁMLA ELLENŐRZÉSE (kártya e4c3b0fb). A PDF-ből
 * kinyert mezők a forrásukkal; a kezelő javít, ment, és jóváhagy. A
 * könyvelőhöz csak a jóváhagyott szám megy, ezért a jóváhagyásig a sor
 * „Ellenőrizendő”. Írni a Pénzügy írási joga (`finance.manage`) enged;
 * nélküle a lap csak olvasható.
 */
export function BillingIncomingReviewPage({ itemId }: { itemId: string }) {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_VIEW),
  );
  // UGYANAZ A KULCS, AMIT A VÉGPONT KÉR: `finance.manage`, nem `billing.create`
  // (az a kimenő számláé, és az értékesítő is megkapja, 2026-10-08).
  const canEdit = Boolean(
    session && hasPermission(session.user, PERMISSIONS.FINANCE_MANAGE),
  );
  const [review, setReview] = useState<IncomingDocumentReview | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** a szerver kérdése: bent van-e már ez a számla más szállító-azonosítóval */
  const [duplicateQuestion, setDuplicateQuestion] = useState<{
    text: string;
    /** a szállító is egyezik: nincs miben dönteni, csak a lezárás marad */
    certain: boolean;
  } | null>(null);
  /** lezárva: melyik bent lévő számla másolataként */
  const [closedAs, setClosedAs] = useState<IncomingClosedAsCopy | null>(null);
  const [busy, setBusy] = useState(false);

  const accept = (next: IncomingDocumentReview) => {
    setReview(next);
    setForm(toForm(next.values));
  };

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setError(null);
      try {
        accept(await billingDocumentsApi.incomingReview(token, itemId, signal));
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A számla nem tölthető be.",
          );
      }
    },
    [canView, itemId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const run = async (kind: "save" | "approve" | "approve-other") => {
    if (!form) return;
    setBusy(true);
    setActionError(null);
    setDuplicateQuestion(null);
    setNotice(null);
    try {
      const values = toValues(form);
      accept(
        kind === "save"
          ? await billingDocumentsApi.saveIncomingReview(token, itemId, values)
          : await billingDocumentsApi.approveIncomingReview(
              token,
              itemId,
              kind === "approve-other"
                ? { ...values, confirmedNotDuplicate: true }
                : values,
            ),
      );
      setNotice(
        kind === "save"
          ? "A javítás elmentve. A számla továbbra is ellenőrizendő."
          : "Jóváhagyva. A számla adata mostantól a könyvelői csomagba is bekerül.",
      );
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        (cause.code === POSSIBLE_DUPLICATE_CODE ||
          cause.code === SAME_INVOICE_CODE)
      )
        setDuplicateQuestion({
          text: cause.message,
          certain: cause.code === SAME_INVOICE_CODE,
        });
      else
        setActionError(
          cause instanceof Error ? cause.message : "A művelet nem sikerült.",
        );
    } finally {
      setBusy(false);
    }
  };

  const closeAsCopy = async () => {
    setBusy(true);
    setActionError(null);
    try {
      setClosedAs(
        await billingDocumentsApi.closeIncomingReviewAsCopy(token, itemId),
      );
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "A lezárás nem sikerült.",
      );
    } finally {
      setDuplicateQuestion(null);
      setBusy(false);
    }
  };

  const openPdf = async () => {
    setActionError(null);
    try {
      const blob = await billingDocumentsApi.incomingPdf(token, itemId);
      window.open(URL.createObjectURL(blob), "_blank");
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "A PDF nem tölthető le.",
      );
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
  if (!review || !form)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <Skeleton className="h-72" />
      </PilotThemeRoot>
    );

  if (closedAs)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <PilotBackLink href={`${BILLING_LIST_PATH}?nezet=bejovo`} flush>
          Bejövő számlák
        </PilotBackLink>
        <Alert
          title="Lezárva másolatként"
          description={`Ez a számla már bent van: ${closedAs.supplierName}, ${closedAs.documentNumber}. A másolatból nem lett külön számla, és a listáról lekerült. A lezárást a bent lévő számla lapján vonhatod vissza.`}
          action={
            <Link
              href={incomingDocumentPath(closedAs.invoiceId)}
              className="text-sm font-semibold text-pilot-aqua-700 underline"
            >
              A bent lévő számla megnyitása
            </Link>
          }
        />
      </PilotThemeRoot>
    );

  const verified = review.state === "VERIFIED";
  const editable = canEdit && !verified;
  const item = review.item;

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotBackLink href={`${BILLING_LIST_PATH}?nezet=bejovo`} flush>
        Bejövő számlák
      </PilotBackLink>

      <PageHeader
        eyebrow={`Bejövő számla · ${
          item.origin === "PURCHASE" ? "Beszerzésből" : "Postafiókból"
        }`}
        title={review.values.documentNumber ?? item.documentNumber}
        description={
          review.values.supplierName ?? (item.supplierName || "(név nélkül)")
        }
        actions={
          <>
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                verified
                  ? "bg-pilot-aqua-50 text-pilot-aqua-700"
                  : "bg-pilot-accent-warm-soft text-pilot-accent-warm-text"
              }`}
            >
              {INCOMING_REVIEW_LABELS[review.state]}
            </span>
            <PilotButton
              size="regular"
              variant="secondary"
              onClick={() => void openPdf()}
            >
              PDF megnyitása
            </PilotButton>
          </>
        }
      />

      {review.warnings.length ? (
        <Alert
          title="Ellenőrizd ezeket"
          description={review.warnings.join("\n")}
        />
      ) : null}
      {actionError ? (
        <Alert
          variant="danger"
          title="Nem sikerült"
          description={actionError}
        />
      ) : null}
      {notice ? <Alert title={notice} /> : null}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-6">
          {GROUPS.map((group) => (
            <PilotSection
              key={group.title}
              title={group.title}
              subtitle={
                group.title === "Összegek"
                  ? `A számla devizájában. A nettó és az ÁFA együtt adja ki a bruttót.`
                  : undefined
              }
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {group.fields.map((field) => {
                  const label = `${INCOMING_READING_FIELD_LABELS[field]}${
                    REQUIRED.has(field) ? " *" : ""
                  }`;
                  const source = review.sources[field];
                  return (
                    <label key={field} className="flex flex-col gap-1 text-sm">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-pilot-grey-800">
                          {label}
                        </span>
                        <span className="text-xs text-pilot-grey-500">
                          {source
                            ? INCOMING_READING_SOURCE_LABELS[source]
                            : "nincs adat"}
                        </span>
                      </span>
                      <PilotInput
                        aria-label={INCOMING_READING_FIELD_LABELS[field]}
                        type={DATE_FIELDS.has(field) ? "date" : "text"}
                        inputMode={
                          AMOUNT_FIELDS.has(field) ? "decimal" : undefined
                        }
                        value={form[field]}
                        readOnly={!editable}
                        onChange={(value) => {
                          // the answer was about the values the question named
                          setDuplicateQuestion(null);
                          setForm((current) =>
                            current ? { ...current, [field]: value } : current,
                          );
                        }}
                        className="h-10"
                      />
                    </label>
                  );
                })}
              </div>
            </PilotSection>
          ))}
        </div>

        <aside className="flex flex-col gap-6">
          <PilotSection
            title="Jóváhagyás"
            subtitle="A könyvelőhöz csak jóváhagyott adat megy."
          >
            {verified ? (
              <p className="text-sm text-pilot-grey-700">
                Ez a számla ellenőrizve, jóváhagyva. A listán rendes bejövő
                számlaként áll, „
                {item.origin === "PURCHASE" ? "Beszerzésből" : "Postafiókból"}”
                jelöléssel.
              </p>
            ) : editable ? (
              <div className="flex flex-col gap-2">
                {duplicateQuestion ? (
                  <div
                    role="alert"
                    className="space-y-3 rounded-lg bg-pilot-accent-warm-soft p-3 text-sm text-pilot-accent-warm-text"
                  >
                    <p className="font-semibold">
                      {duplicateQuestion.certain
                        ? "Ez a számla már bent van"
                        : "Bent van már ez a számla?"}
                    </p>
                    <p>{duplicateQuestion.text}</p>
                    {item.origin === "PURCHASE" ? (
                      <p>
                        Ha ugyanaz, ne hagyd jóvá még egyszer. A beszerzésből
                        jött sor itt nem zárható le.
                      </p>
                    ) : (
                      <>
                        <p>
                          {duplicateQuestion.certain
                            ? "Lezáráskor"
                            : "Ha ugyanaz, zárd le másolatként:"}{" "}
                          a bent lévő számla marad, ez a listáról lekerül.
                          {item.bankMatch.debits.length
                            ? " A hozzá párosított banki terhelés a bent lévő számlához kerül; ha nem köthető hozzá, a Hiányzó számlák között lesz."
                            : ""}
                        </p>
                        <PilotButton
                          size="regular"
                          onClick={() => void closeAsCopy()}
                          disabled={busy}
                        >
                          Ugyanaz a számla, lezárom
                        </PilotButton>
                      </>
                    )}
                    {duplicateQuestion.certain ? null : (
                      <PilotButton
                        size="regular"
                        variant="secondary"
                        onClick={() => void run("approve-other")}
                        disabled={busy}
                      >
                        Két külön számla, jóváhagyom
                      </PilotButton>
                    )}
                  </div>
                ) : (
                  <PilotButton
                    size="regular"
                    onClick={() => void run("approve")}
                    disabled={busy}
                  >
                    Jóváhagyás
                  </PilotButton>
                )}
                <PilotButton
                  size="regular"
                  variant="secondary"
                  onClick={() => void run("save")}
                  disabled={busy}
                >
                  Mentés jóváhagyás nélkül
                </PilotButton>
                <p className="text-xs text-pilot-grey-500">
                  A csillagos mezők kellenek a jóváhagyáshoz.
                </p>
              </div>
            ) : (
              <p className="text-sm text-pilot-grey-600">
                A jóváhagyáshoz pénzügyi írási jog (finance.manage) kell.
              </p>
            )}
            {!review.hasText ? (
              <p className="mt-3 text-xs text-pilot-grey-500">
                A PDF-nek nincs szövegrétege (szkennelt): a mezőket a PDF
                alapján kézzel kell kitölteni.
              </p>
            ) : null}
          </PilotSection>

          <PilotSection
            title="Banki párosítás"
            subtitle="A Hiányzó számlák párosítása szerint."
          >
            <div className="space-y-2 text-sm">
              <p className="font-semibold text-pilot-grey-900">
                {INCOMING_BANK_MATCH_LABELS[item.bankMatch.state]}
              </p>
              <ul className="divide-y divide-pilot-grey-100">
                {item.bankMatch.debits.map((debit, index) => (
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
            </div>
          </PilotSection>
        </aside>
      </div>
    </PilotThemeRoot>
  );
}
