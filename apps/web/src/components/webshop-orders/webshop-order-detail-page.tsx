"use client";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { OrderTaxCheck } from "./webshop-order-tax-check";
import { Alert, ConfirmDialog, Icon, PageHeader, Skeleton } from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  PERMISSIONS,
  PICKUP_INVOICE_SENTENCE_PREFIX,
  PICKUP_UNPAID_SENTENCE_PREFIX,
  pickupUnpaidSentence,
  SHIPPING_GATE_SENTENCE_PREFIX,
  SHIPPING_OVERRIDE_REASON_MAX,
  SHIPPING_OVERRIDE_REASON_MIN,
  WEBSHOP_ORDER_PAYMENT_STATE_LABELS,
  WEBSHOP_PROFORMA_DUE_DAYS,
  WEBSHOP_MPL_PARCEL_SIZES,
  WEBSHOP_MPL_WEIGHT_MAX_KG,
  WEBSHOP_MPL_WEIGHT_MIN_KG,
  webshopCardPaymentLabel,
  glsDeliveryLabel,
  type WebshopOrderAddress,
  type WebshopOrderDetail,
  type WebshopOrderHistoryEntry,
  type WebshopOrderCustomLineAdd,
  type WebshopOrderLineAdd,
  type WebshopOrderLineEdit,
  type WebshopOrderCardPayment,
  type WebshopOrderAddressInput,
  type WebshopVariantOption,
  type WebshopOrderStatus,
  type WebshopOrderStatusChangeResult,
  type WebshopOrderStep,
  type WebshopParcelSize,
  type WebshopShippingNoticeOutcome,
  type WebshopStatusMailOutcome,
  WEBSHOP_CARRIER_NOTE_MAX,
  WEBSHOP_CUSTOMER_NOTE_MAX,
  WEBSHOP_MANUAL_REFUND_NOTE_MAX,
  type WebshopOrderMethodInput,
  type WebshopOrderMethodResult,
  type WebshopOrderNotesInput,
  type WebshopOrderSplitInput,
  type WebshopOrderSplitResult,
  type WebshopShippingOptions,
  type WebshopPickupCloseChoice,
  type WebshopPickupPointSearch,
  type WebshopParcelTracking,
  type WebshopTransferReceiptInput,
  type WebshopTransferRefundInput,
  type WebshopSentBackRef,
  type WebshopSentBackSettleInput,
  type WebshopSignalRef,
  type WebshopSignalSettleInput,
  type BillingIssueConfirmation,
  type WebshopInvoiceConfirmation,
  type WebshopInvoiceIssueResult,
  type WebshopInvoiceSummary,
  type WebshopProformaAdvance,
  type WebshopProformaSummary,
  WEBSHOP_INVOICE_BUYER_MISMATCH_PREFIX,
  webshopConfirmsFirst,
  webshopNegativeTotalRefusal,
  billingEmailModeFor,
  BILLING_MAIL_OUTCOME_UNKNOWN,
  type BillingEmailMode,
  type BillingEmailStatus,
} from "@acropora/types";
import Link from "next/link";
import {
  Fragment,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
  useRef,
} from "react";
import { useAuth } from "@/components/auth/auth-provider";
import {
  PilotButton,
  PilotDialog,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { formatStatusAge } from "@/components/webshop/webshop-orders-page";
import { billingDocumentsApi } from "@/lib/api/billing-documents";
import { ApiError } from "@/lib/api/client";
import { formatDateTimeHu, formatDayHu } from "@/lib/format/date";
import {
  type PickupCloseInput,
  webshopOrdersApi,
} from "@/lib/api/webshop-orders";
import { BillingIssueConfirmDialog } from "@/components/billing/billing-issue-confirm-dialog";
import { useBillingTestIssuer } from "@/components/billing/use-billing-test-issuer";
import { useLineSelection } from "./line-selection";
import {
  AddressDialog,
  EditPencil,
  MethodDialog,
  NoteDialog,
  PointDialog,
  TransferReceivedDialog,
  TransferRefundDialog,
} from "./webshop-order-edits";
import { SentBackRefunds } from "./webshop-order-sent-back";
import { SignalsSection, settledSignal } from "./webshop-order-signals";
import {
  WebshopOrderLoyalty,
  type LoyaltyCardApi,
} from "./webshop-order-loyalty";
import {
  OrderLinesTable,
  ScissorsIcon,
  SplitDialog,
} from "./webshop-order-lines";
import { ShortagesCard } from "./webshop-order-shortages";
import { STATUS_TILE, orderNumber } from "./webshop-orders-list-page";

/**
 * A WEBSHOP RENDELÉS ADATLAPJA (Balázs, 2026-10-05; Figma 494:386, 494:649,
 * 494:802, 494:996). Ebben a körben OLVASÓ: a műveletek (státuszmódosítás,
 * számla, csomagfeladás, tételműveletek, szerkesztő ceruzák) a következő
 * PR-okban jönnek, és addig nem állnak ott gombként, ami semmit nem csinál.
 */

const LONG_DATE = new Intl.DateTimeFormat("hu-HU", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const TIME = new Intl.DateTimeFormat("hu-HU", {
  timeZone: "Europe/Budapest",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Másolás gomb: a sikerét a saját felirata mondja ki (toast még nincs az OS-ben). */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={copied ? "Másolva" : label}
      aria-label={copied ? "Másolva" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="inline-flex size-7 items-center justify-center rounded-md bg-transparent text-pilot-grey-500 hover:text-pilot-accent-warm"
    >
      <Icon name="copy" size={16} />
    </button>
  );
}

function Card({
  title,
  children,
  className = "",
  action,
}: {
  title: string;
  children: ReactNode;
  className?: string;
  /** A cím mellett álló művelet (a Tételeknél a „Szétbontás”). */
  action?: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={`rounded-2xl border border-pilot-grey-200 bg-white p-5 ${className}`}
    >
      <div className="mb-4 flex items-center gap-3">
        <h2 className="text-base font-semibold text-pilot-grey-900">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  action,
  children,
}: {
  label: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-xs text-pilot-grey-500">
        {label}
        {action}
      </p>
      <div className="mt-1 text-sm text-pilot-grey-900">{children}</div>
    </div>
  );
}

const STEP_STYLE: Record<
  WebshopOrderStep["state"],
  { circle: string; detail: string }
> = {
  done: {
    circle: "bg-pilot-green-50 text-pilot-green-700",
    detail: "text-pilot-grey-500",
  },
  current: {
    circle: "bg-pilot-blue-50 text-pilot-blue-700",
    detail: "text-pilot-grey-700",
  },
  blocked: {
    circle: "bg-pilot-grey-100 text-pilot-grey-500",
    detail: "text-pilot-accent-warm-text",
  },
  todo: {
    circle: "bg-pilot-grey-100 text-pilot-grey-500",
    detail: "text-pilot-grey-500",
  },
};

const STEP_STATE_LABEL: Record<WebshopOrderStep["state"], string> = {
  done: "kész",
  current: "folyamatban",
  blocked: "várakozik",
  todo: "még nem",
};

/** A sikertelen vég (lemondva, sikertelenül lezárva): elért lépés, de sem pipa, sem „kész” (kártya cc4a8ccb). */
const UNSUCCESSFUL_STEP = {
  mark: "✕",
  label: "végállapot",
  circle: "bg-pilot-grey-100 text-pilot-grey-700",
  detail: "text-pilot-grey-500",
};

function Address({ address }: { address: WebshopOrderAddress | null }) {
  if (!address) return <span className="text-pilot-grey-500">—</span>;
  return (
    <>
      {address.company ? (
        <span className="block">{address.company}</span>
      ) : null}
      <span className="block">{address.line ?? "—"}</span>
    </>
  );
}

/** A két végállapot: nincs „Státusz módosítása”, csak a végállapot szövege (a prompt 9. pontja). */
const TERMINAL: readonly WebshopOrderStatus[] = [
  "closed",
  "closed_unsuccessfully",
];

/** Amit a „Sikertelenül lezárt” a még el nem készült bolti rendeléssel tesz (kártya c550937d). */
function pickupMissingText({
  cardHeld,
  closeCancels,
}: NonNullable<WebshopOrderDetail["pickupMissing"]>): string {
  const first =
    "A vásárlás bolti (élő állatos) rendelése még nem készült el. A lezárás azt is megszünteti: bolti rendelés nem lesz.";
  if (!cardHeld) return first;
  return closeCancels
    ? `${first} A teljes kártyás zárolás is feloldódik, a bolti rész összege is.`
    : `${first} A kártyás zárolás viszont megmarad: a feloldása kézi teendő.`;
}

/**
 * STÁTUSZ MÓDOSÍTÁSA (a prompt 9. pontja): csak a webshop átmenet-táblája
 * szerinti következő státuszok. A hiba (például a Kiszállításkori levonás
 * elutasítása) a párbeszédben marad, a kezelő a konkrét okot látja.
 *
 * A „Vevő értesítése” jelölő a webshop statuszlevele (C4, murena) után kerül
 * ide: addig nem lenne mit kapcsolnia.
 */
function StatusDialog({
  order,
  open,
  canOverrideShipping,
  canIssue,
  onClose,
  onIssueInvoice,
  onSubmit,
}: {
  order: WebshopOrderDetail;
  open: boolean;
  canOverrideShipping: boolean;
  canIssue: boolean;
  onClose: () => void;
  /** Closes this window and opens the invoice's own (a store pickup closed without one). */
  onIssueInvoice: () => void;
  onSubmit: (
    status: WebshopOrderStatus,
    notifyCustomer: boolean,
    overrideReason?: string,
    personalDelivery?: boolean,
    pickup?: PickupCloseInput,
  ) => Promise<void>;
}) {
  const [next, setNext] = useState<string>("");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A KISZÁLLÍTÁSI KAPU FELÜLBÍRÁLÁSA (kártya 33a0d3c7): csak akkor jelenik meg, ha a szerver a kapu mondatával utasította el a váltást,
  // és a kérőnek van joga; a kötelező indok a naplóba kerül
  const [gateHeld, setGateHeld] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  // A SZEMÉLYES KISZÁLLÍTÁS (Luca, 2026-11-20): külön, kimondott választás a Kiszállításnál (nem rejtett felülbírálás): a kolléga viszi ki, csomag nélkül;
  // számla ilyenkor is kell, és a lépés naplózódik (ki, mikor). Csak a Kiszállítás lépésnél látszik.
  const [personal, setPersonal] = useState(false);
  const personalOffered =
    next === "out_for_delivery" && !order.shipping.storePickup;
  // A BOLTI ÁTVÉTEL LEZÁRÁSA SZÁMLA VAGY PÉNZ NÉLKÜL (acrobot 85698, 85963): az ablak rákérdez; a számla az elsődleges, a többi kimondott
  // választás, a hiányzó pénz külön. Egy elavult lapról is megjelenik, ha a szerver ezzel a mondattal állt meg
  const [invoiceAsked, setInvoiceAsked] = useState(false);
  const [unpaidAsked, setUnpaidAsked] = useState(false);
  const [choice, setChoice] = useState<WebshopPickupCloseChoice | null>(null);
  const [unpaidSaid, setUnpaidSaid] = useState(false);
  const closing = next === "closed";
  const missing = order.pickupInvoiceMissing;
  const invoiceQuestion = closing && (!!missing || invoiceAsked);
  const unpaidQuestion = closing && (!!order.pickupUnpaid || unpaidAsked);
  // an invoice on its way is looked at, not issued again
  const invoiceOffered = canIssue || !!missing?.issuing;
  const reason = overrideReason.trim();
  const reasonValid =
    reason.length >= SHIPPING_OVERRIDE_REASON_MIN &&
    reason.length <= SHIPPING_OVERRIDE_REASON_MAX;
  useEffect(() => {
    if (open) {
      setNext(order.nextStatuses[0]?.status ?? "");
      setNotify(true);
      setError(null);
      setGateHeld(false);
      setOverrideReason("");
      setPersonal(false);
      setInvoiceAsked(false);
      setUnpaidAsked(false);
      setChoice(null);
      setUnpaidSaid(false);
    }
  }, [open, order.nextStatuses]);
  const submit = async (withOverride: boolean) => {
    if (!next) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(
        next as WebshopOrderStatus,
        notify || next === "confirmed",
        withOverride && !personal ? reason : undefined,
        personalOffered && personal ? true : undefined,
        invoiceQuestion || unpaidQuestion
          ? {
              ...(invoiceQuestion && choice && { withoutInvoice: choice }),
              ...(unpaidQuestion && unpaidSaid && { closeUnpaid: true }),
            }
          : undefined,
      );
      onClose();
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : "A státusz nem változott.";
      setGateHeld(message.startsWith(SHIPPING_GATE_SENTENCE_PREFIX));
      // the two may come in one refusal, the money first
      if (message.includes(PICKUP_INVOICE_SENTENCE_PREFIX))
        setInvoiceAsked(true);
      if (message.includes(PICKUP_UNPAID_SENTENCE_PREFIX)) setUnpaidAsked(true);
      setError(message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <PilotDialog open={open} onClose={busy ? () => undefined : onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="status-dialog-title"
        className="space-y-4 p-5"
      >
        <h2
          id="status-dialog-title"
          className="text-base font-semibold text-pilot-grey-900"
        >
          Státusz módosítása
        </h2>
        <p className="text-sm text-pilot-grey-600">
          Jelenlegi státusz:{" "}
          <span className="font-medium text-pilot-grey-900">
            {order.status.label ?? "—"}
          </span>
        </p>
        <label className="block text-xs text-pilot-grey-500">
          Következő státusz
          <PilotSelect
            chevron
            aria-label="Következő státusz"
            value={next}
            onChange={(value) => {
              setNext(value);
              // the refusal spoke about the other step
              setError(null);
              setGateHeld(false);
            }}
            className="mt-1 [&_select]:h-10"
          >
            {order.nextStatuses.map((option) => (
              <option key={option.status} value={option.status}>
                {option.label}
              </option>
            ))}
          </PilotSelect>
        </label>
        <label className="flex items-center gap-2 text-sm text-pilot-grey-700">
          <input
            type="checkbox"
            // the letter that makes the contract goes with this step (b0720d6d)
            checked={notify || next === "confirmed"}
            disabled={next === "confirmed"}
            onChange={(event) => setNotify(event.target.checked)}
          />
          Vevő értesítése
        </label>
        {next &&
        webshopConfirmsFirst(order.status.code, next as WebshopOrderStatus) ? (
          <p
            data-testid="visszaigazolas-elobb"
            className="text-sm text-pilot-grey-700"
          >
            A vevő most megkapja a visszaigazoló levelet is.
          </p>
        ) : null}
        {next === "closed_unsuccessfully" && order.pickupMissing ? (
          <p
            role="alert"
            data-testid="lezaras-bolti-hianyzik"
            className="rounded-lg border border-pilot-amber-100 bg-pilot-amber-50 p-3 text-sm text-pilot-grey-800"
          >
            {pickupMissingText(order.pickupMissing)}
          </p>
        ) : null}
        {next === "closed_unsuccessfully" &&
        order.parcel?.parcelNumber &&
        !order.parcel.dayClosedAt ? (
          // the close cancels the order in the shop, and a cancelled order no longer takes the emptied parcel number (card 16852913)
          <p
            role="alert"
            data-testid="lezaras-elobb-a-csomag"
            className="rounded-lg border border-pilot-amber-100 bg-pilot-amber-50 p-3 text-sm text-pilot-grey-800"
          >
            A rendelésnek van még nem törölt{" "}
            {PARCEL_CARRIER[order.parcel.carrier].name}-csomagja (
            {order.parcel.parcelNumber}). Ha az sem megy el, előbb a csomagot
            töröld, és csak utána zárd le a rendelést. Fordított sorrendben a
            vevő a rendelése lapján továbbra is a törölt csomagszámot látja.
          </p>
        ) : null}
        {personalOffered ? (
          <div className="space-y-1 rounded-lg border border-pilot-grey-200 p-3">
            <label className="flex items-center gap-2 text-sm text-pilot-grey-800">
              <input
                type="checkbox"
                checked={personal}
                onChange={(event) => setPersonal(event.target.checked)}
              />
              Személyes kiszállítás: a kolléga viszi ki, csomag nélkül
            </label>
            <p className="text-xs text-pilot-grey-600">
              Számla ilyenkor is kell. A választás naplózódik: ki és mikor vitte
              ki személyesen.
            </p>
          </div>
        ) : null}
        {/* the refusal is always said, above the questions: a choice already made can be refused too (barracuda 85973) */}
        {error ? (
          <p
            role="alert"
            className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
          >
            {error}
          </p>
        ) : null}
        {unpaidQuestion ? (
          <div
            data-testid="lezaras-penz-nelkul"
            className="space-y-3 rounded-lg border border-pilot-red-100 bg-pilot-red-50 p-3 text-sm text-pilot-grey-800"
          >
            {/* a stale page does not know why: the server's own sentence stands above */}
            {order.pickupUnpaid ? (
              <p>{pickupUnpaidSentence(order.pickupUnpaid)}</p>
            ) : null}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={unpaidSaid}
                onChange={(event) => setUnpaidSaid(event.target.checked)}
              />
              Tudom, hogy a pénz nincs meg, így is lezárom
            </label>
          </div>
        ) : null}
        {invoiceQuestion ? (
          <fieldset
            data-testid="lezaras-szamla-nelkul"
            className="space-y-3 rounded-lg border border-pilot-amber-100 bg-pilot-amber-50 p-3 text-sm text-pilot-grey-800"
          >
            <p>
              {missing?.issuing
                ? "A rendelés számlája most készül, vagy a kiállítás eredménye bizonytalan. Nézd meg a számlát, mielőtt lezárod a rendelést."
                : `${PICKUP_INVOICE_SENTENCE_PREFIX} Boltban átvett rendeléshez mindig számla kell, a nyugta nem elég.`}
            </p>
            {invoiceOffered ? null : (
              <p>A számlát az állíthatja ki, akinek van hozzá joga.</p>
            )}
            {(
              [
                [
                  null,
                  missing?.issuing
                    ? "Megnézem a számlát"
                    : "Most állítom ki a számlát",
                  invoiceOffered,
                ],
                ["later", "Számla nélkül zárom, a számla később készül", true],
              ] as const
            ).map(([value, label, offered]) =>
              offered ? (
                <label key={label} className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="lezaras-szamla"
                    className="mt-0.5"
                    checked={choice === value}
                    onChange={() => setChoice(value)}
                  />
                  {label}
                </label>
              ) : null,
            )}
            {missing?.stockByInvoice ? (
              <p data-testid="lezaras-keszlet">
                A készletet a számla vonja le. Az OS pénztárába ne üsd be a
                rendelést, mert akkor a készlet kétszer csökken.
              </p>
            ) : null}
            {choice ? <p>A választás a rendelésen marad, a neveddel.</p> : null}
          </fieldset>
        ) : null}
        {gateHeld && canOverrideShipping && !(personalOffered && personal) ? (
          <div className="space-y-2 rounded-lg border border-pilot-amber-100 bg-pilot-amber-50 p-3">
            <p className="text-sm text-pilot-grey-800">
              Felülbírálhatod a kaput, de a kártyás levonás számla és csomag
              nélkül indul. Az indok és a te neved a naplóba kerül.
            </p>
            <label className="block text-xs text-pilot-grey-600">
              Indoklás a felülbíráláshoz
              <textarea
                aria-label="Indoklás a felülbíráláshoz"
                value={overrideReason}
                onChange={(event) => setOverrideReason(event.target.value)}
                maxLength={SHIPPING_OVERRIDE_REASON_MAX}
                rows={3}
                className="mt-1 w-full rounded-lg border border-pilot-grey-500 p-2 text-sm"
              />
              <span className="mt-1 block">
                {reason.length}/{SHIPPING_OVERRIDE_REASON_MAX} karakter,
                legalább {SHIPPING_OVERRIDE_REASON_MIN}
              </span>
            </label>
            <PilotButton
              size="regular"
              variant="secondary"
              onClick={() => void submit(true)}
              disabled={busy || !reasonValid}
            >
              {busy ? "Folyamatban…" : "Mentés felülbírálással"}
            </PilotButton>
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <PilotButton
            size="regular"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            Mégse
          </PilotButton>
          {invoiceQuestion && (choice || !invoiceOffered) ? (
            <PilotButton
              size="regular"
              onClick={() => void submit(false)}
              disabled={busy || !choice || (unpaidQuestion && !unpaidSaid)}
            >
              {busy ? "Folyamatban…" : "Lezárás számla nélkül"}
            </PilotButton>
          ) : invoiceQuestion ? (
            <PilotButton
              size="regular"
              onClick={onIssueInvoice}
              disabled={busy}
            >
              {missing?.issuing ? "Számla megnézése" : "Számla kiállítása"}
            </PilotButton>
          ) : (
            <PilotButton
              size="regular"
              onClick={() => void submit(false)}
              disabled={busy || !next || (unpaidQuestion && !unpaidSaid)}
            >
              {busy ? "Folyamatban…" : "Státusz módosítása"}
            </PilotButton>
          )}
        </div>
      </div>
    </PilotDialog>
  );
}

/** The GLS logo for the parcel's kind: home, point or locker (commerce #489). */
function glsLogoOf(point: WebshopOrderDetail["shipping"]["pickupPoint"]): {
  src: string;
  alt: string;
} {
  if (!point) return { src: "/images/gls.png", alt: "GLS" };
  return point.kind === "parcel-locker"
    ? { src: "/images/gls-automata.png", alt: "GLS Automata" }
    : { src: "/images/gls-csomagpont.png", alt: "GLS Csomagpont" };
}

export function WebshopOrderDetailPage({ id }: { id: string }) {
  const { session } = useAuth();
  const [order, setOrder] = useState<WebshopOrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_MANAGE),
  );
  // a számla kiállítása a rendelés kezelése ÉS a kiállítás joga (a szerver is mindkettőt kéri)
  const canIssue = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.ORDERS_MANAGE) &&
    hasPermission(session.user, PERMISSIONS.BILLING_ISSUE),
  );
  // a díjbekérő kiállítás ÉS kiküldés (a szerver a BILLING_RESEND-et is kéri)
  const canSendProforma =
    canIssue &&
    Boolean(session && hasPermission(session.user, PERMISSIONS.BILLING_RESEND));
  // A BEÉRKEZETT UTALÁS RÖGZÍTÉSE FIZETÉS, NEM KIÁLLÍTÁS: a Pénzügy írási joga
  // (a szerver is ezt kéri). Az értékesítő kiállíthat (2026-10-08), de
  // fizetést nem rögzít.
  const canRecordTransfer = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.ORDERS_MANAGE) &&
    hasPermission(session.user, PERMISSIONS.FINANCE_MANAGE),
  );
  // a kiszállítási kapu felülbírálása külön jog (kártya 33a0d3c7): számla és csomag nélkül indít kártyás levonást
  const canOverrideShipping = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.ORDERS_SHIPPING_OVERRIDE),
  );
  const token = session?.token ?? "";
  const testIssuer = useBillingTestIssuer(token, canIssue || canSendProforma);
  const [mailNotice, setMailNotice] = useState<string | null>(null);
  // the order was confirmed, the asked step did not happen: said under the header until the next step
  const [stoppedStep, setStoppedStep] = useState<string | null>(null);
  const changeStatus = async (
    status: WebshopOrderStatus,
    notifyCustomer: boolean,
    overrideReason?: string,
    personalDelivery?: boolean,
    pickup?: PickupCloseInput,
  ) => {
    // only what is set goes (the plain call stays the four arguments it always was)
    const result = pickup
      ? await webshopOrdersApi.changeStatus(
          token,
          id,
          status,
          notifyCustomer,
          undefined,
          undefined,
          pickup,
        )
      : personalDelivery
        ? await webshopOrdersApi.changeStatus(
            token,
            id,
            status,
            notifyCustomer,
            overrideReason,
            true,
          )
        : overrideReason
          ? await webshopOrdersApi.changeStatus(
              token,
              id,
              status,
              notifyCustomer,
              overrideReason,
            )
          : await webshopOrdersApi.changeStatus(
              token,
              id,
              status,
              notifyCustomer,
            );
    setOrder(result.order);
    setMailNotice(statusChangeText(result));
    setStoppedStep(result.stopped ?? null);
    setNow(Date.now());
  };
  const resendStatusMail = async () => {
    const result = await webshopOrdersApi.resendStatusMail(token, id);
    setOrder(result.order);
    setMailNotice(statusMailText(result.mail));
    setNow(Date.now());
  };
  // the sending's outcome next to the issued invoice (card 7ba97e0d, S2): a failed send is not a failed issue
  const [invoiceMail, setInvoiceMail] =
    useState<WebshopInvoiceIssueResult<WebshopOrderDetail>["mail"]>(null);
  const issueInvoice = async (confirmation: WebshopInvoiceConfirmation) => {
    const result = await webshopOrdersApi.issueInvoice(token, id, confirmation);
    setOrder(result.order);
    setInvoiceMail(result.mail);
    setNow(Date.now());
  };
  const syncInvoiceBuyer = async () => {
    await webshopOrdersApi.syncInvoiceBuyer(token, id);
  };
  const invoiceSummary = (paymentMethod?: string | null) =>
    paymentMethod
      ? webshopOrdersApi.invoiceSummary(token, id, paymentMethod)
      : webshopOrdersApi.invoiceSummary(token, id);
  const issueAdvanceInvoice = async (
    confirmation: WebshopInvoiceConfirmation,
  ) => {
    const result = await webshopOrdersApi.issueAdvanceInvoice(
      token,
      id,
      confirmation,
    );
    setOrder(result.order);
    setInvoiceMail(result.mail);
    setNow(Date.now());
  };
  const advanceInvoiceSummary = () =>
    webshopOrdersApi.advanceInvoiceSummary(token, id);
  const issueFinalInvoice = async (
    confirmation: WebshopInvoiceConfirmation,
  ) => {
    const result = await webshopOrdersApi.issueFinalInvoice(
      token,
      id,
      confirmation,
    );
    setOrder(result.order);
    setInvoiceMail(result.mail);
    setNow(Date.now());
  };
  const finalInvoiceSummary = () =>
    webshopOrdersApi.finalInvoiceSummary(token, id);
  const issueDeliveryNote = async () => {
    setOrder(await webshopOrdersApi.issueDeliveryNote(token, id));
    setNow(Date.now());
  };
  const sendProforma = async (
    confirmation: BillingIssueConfirmation | undefined,
    advance: ProformaAdvanceSend | undefined,
    press: ProformaPress,
  ) => {
    try {
      setOrder(
        await webshopOrdersApi.sendProforma(
          token,
          id,
          confirmation,
          advance,
          press,
        ),
      );
    } catch (cause) {
      // the server may have issued the proforma, or failed the letter: the card shows what stands before the next press
      await webshopOrdersApi
        .detail(token, id)
        .then(setOrder)
        .catch(() => undefined);
      throw cause;
    }
    setNow(Date.now());
  };
  const proformaSummary = (advance?: WebshopProformaAdvance) =>
    advance
      ? webshopOrdersApi.proformaSummary(token, id, advance)
      : webshopOrdersApi.proformaSummary(token, id);
  const recordTransfer = async (input: WebshopTransferReceiptInput) => {
    setOrder(await webshopOrdersApi.recordTransferReceived(token, id, input));
    setNow(Date.now());
  };
  const recordBalance = async (input: WebshopTransferReceiptInput) => {
    setOrder(await webshopOrdersApi.recordBalanceReceived(token, id, input));
  };
  const syncTransferToShop = async () => {
    setOrder(await webshopOrdersApi.syncTransferToShop(token, id));
    setNow(Date.now());
  };
  const editLine = async (itemId: string, edit: WebshopOrderLineEdit) => {
    setOrder(await webshopOrdersApi.editLine(token, id, itemId, edit));
    setNow(Date.now());
  };
  const addLine = async (line: WebshopOrderLineAdd) => {
    setOrder(await webshopOrdersApi.addLine(token, id, line));
    setNow(Date.now());
  };
  const addCustomLine = async (line: WebshopOrderCustomLineAdd) => {
    setOrder(await webshopOrdersApi.addCustomLine(token, id, line));
    setNow(Date.now());
  };
  const updateAddress = async (input: WebshopOrderAddressInput) => {
    setOrder(await webshopOrdersApi.updateAddress(token, id, input));
    setNow(Date.now());
  };
  const saveNote = async (text: string) => {
    setOrder(await webshopOrdersApi.saveInternalNote(token, id, text));
    setNow(Date.now());
  };
  const changePoint = async (pointId: string) => {
    setOrder(await webshopOrdersApi.changePoint(token, id, pointId));
    setNow(Date.now());
  };
  const split = async (input: WebshopOrderSplitInput) => {
    const result = await webshopOrdersApi.split(token, id, input);
    setOrder(result.order);
    setNow(Date.now());
    return result.created;
  };
  const saveNotes = async (input: WebshopOrderNotesInput) => {
    setOrder(await webshopOrdersApi.saveNotes(token, id, input));
    setNow(Date.now());
  };
  const loyaltyApi: LoyaltyCardApi = {
    load: () => webshopOrdersApi.loyalty(token, id),
    adjust: (input) => webshopOrdersApi.adjustLoyalty(token, id, input),
    takeBack: (points, taken) =>
      webshopOrdersApi.takeBackLoyalty(token, id, points, taken),
  };
  const searchPoints = (query: string) =>
    webshopOrdersApi.pickupPoints(token, id, query);
  // állandó azonosság: a követés mezője erre indít lekérést
  const loadShippingOptions = useCallback(
    () => webshopOrdersApi.shippingOptions(token, id),
    [token, id],
  );
  const searchMethodPoints = (optionId: string, query: string) =>
    webshopOrdersApi.shippingOptionPoints(token, id, optionId, query);
  const changeMethod = async (input: WebshopOrderMethodInput) => {
    const result = await webshopOrdersApi.changeShippingMethod(
      token,
      id,
      input,
    );
    setOrder(result.order);
    setMailNotice(methodChangeText(result.change));
    setNow(Date.now());
  };
  const parcelTracking = useCallback(
    () => webshopOrdersApi.parcelTracking(token, id),
    [token, id],
  );
  const releaseHold = async (notifyCustomer: boolean) => {
    const result = await webshopOrdersApi.releaseHold(
      token,
      id,
      notifyCustomer,
    );
    setOrder(result.order);
    setNow(Date.now());
    return statusMailText(result.mail);
  };
  const switchToTransfer = async () => {
    const result = await webshopOrdersApi.switchToTransfer(token, id);
    setOrder(result.order);
    setNow(Date.now());
    setMailNotice(
      result.switched
        ? `Átállítva előre utalásra${result.removedCodFee ? ", az utánvét-díj lekerült" : ""}. Most küldheted a díjbekérőt.`
        : "A rendelés már előre utalásos volt.",
    );
  };
  const settleManualRefund = async (note: string) => {
    const result = await webshopOrdersApi.settleManualRefund(token, id, note);
    setOrder(result);
    setNow(Date.now());
  };
  const settleSignal = async (input: WebshopSignalSettleInput) => {
    setOrder(await webshopOrdersApi.settleSignal(token, id, input));
    setNow(Date.now());
  };
  const reopenSignal = async (input: WebshopSignalRef) => {
    setOrder(await webshopOrdersApi.reopenSignal(token, id, input));
    setNow(Date.now());
  };
  const settleSentBackRefund = async (input: WebshopSentBackSettleInput) => {
    setOrder(await webshopOrdersApi.settleSentBackRefund(token, id, input));
    setNow(Date.now());
  };
  const reopenSentBackRefund = async (input: WebshopSentBackRef) => {
    setOrder(await webshopOrdersApi.reopenSentBackRefund(token, id, input));
    setNow(Date.now());
  };
  const recordTransferRefund = async (input: WebshopTransferRefundInput) => {
    setOrder(await webshopOrdersApi.recordTransferRefund(token, id, input));
    setNow(Date.now());
  };
  const sendPaymentLink = async (notifyCustomer: boolean) => {
    const result = await webshopOrdersApi.sendPaymentLink(
      token,
      id,
      notifyCustomer,
    );
    setOrder(result.order);
    setNow(Date.now());
    return statusMailText(result.mail);
  };
  const searchVariants = (query: string) =>
    webshopOrdersApi.replacementVariants(token, id, query);
  const createParcel = async (
    size: WebshopParcelSize | undefined,
    weightKg?: number,
  ) => {
    // the weight only for MPL: the other carriers' call keeps its three arguments
    const result =
      weightKg === undefined
        ? await webshopOrdersApi.createParcel(token, id, size)
        : await webshopOrdersApi.createParcel(token, id, size, weightKg);
    setOrder(result.order);
    setNow(Date.now());
    return result.notice;
  };
  const parcelLabel = async () => {
    const blob = await webshopOrdersApi.parcelLabel(token, id);
    window.open(URL.createObjectURL(blob), "_blank");
  };
  const cancelParcel = async (parcelNumber: string, atCarrier: boolean) => {
    const { order: next, trackingLeft } = await (
      atCarrier
        ? webshopOrdersApi.parcelCancelledAtCarrier
        : webshopOrdersApi.cancelParcel
    )(token, id, { parcelNumber });
    setOrder(next);
    setNow(Date.now());
    return !!trackingLeft;
  };
  const releaseParcel = async () => {
    setOrder(await webshopOrdersApi.releaseParcel(token, id));
    setNow(Date.now());
  };
  const openPdf = async (documentId: string) => {
    const blob = await billingDocumentsApi.pdf(token, documentId);
    window.open(URL.createObjectURL(blob), "_blank");
  };

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      setError(null);
      try {
        setOrder(await webshopOrdersApi.detail(token, id, signal));
        setNow(Date.now());
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A rendelés nem tölthető be.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canView, id, token],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a rendelésekhez"
        description="A megtekintéshez orders.view jogosultság szükséges."
      />
    );

  return (
    <PilotThemeRoot className="space-y-6">
      <PilotBackLink href="/webshop/rendelesek" flush>
        Rendelések
      </PilotBackLink>
      {error ? (
        <Alert
          variant="danger"
          title="A rendelés nem töltődött be"
          description={error}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újra
            </PilotButton>
          }
        />
      ) : null}
      {loading && !order ? (
        <div aria-label="Rendelés betöltése" className="space-y-3">
          <Skeleton className="h-16" />
          <Skeleton className="h-40" />
          <Skeleton className="h-64" />
        </div>
      ) : null}
      {order && !error ? (
        <OrderBody
          order={order}
          now={now}
          canManage={canManage}
          canOverrideShipping={canOverrideShipping}
          canIssue={canIssue}
          testIssuer={testIssuer}
          canSendProforma={canSendProforma}
          canRecordTransfer={canRecordTransfer}
          onSendProforma={sendProforma}
          onSwitchToTransfer={switchToTransfer}
          onProformaSummary={proformaSummary}
          onRecordTransfer={recordTransfer}
          onRecordBalance={recordBalance}
          onSyncTransferToShop={syncTransferToShop}
          onChangeStatus={changeStatus}
          mailNotice={mailNotice}
          stoppedStep={stoppedStep}
          onResendStatusMail={resendStatusMail}
          onIssueInvoice={issueInvoice}
          invoiceMail={invoiceMail}
          onInvoiceSummary={invoiceSummary}
          onSyncBuyer={syncInvoiceBuyer}
          onIssueAdvanceInvoice={issueAdvanceInvoice}
          onAdvanceInvoiceSummary={advanceInvoiceSummary}
          onIssueFinalInvoice={issueFinalInvoice}
          onFinalInvoiceSummary={finalInvoiceSummary}
          onIssueDeliveryNote={issueDeliveryNote}
          onOpenPdf={openPdf}
          onCreateParcel={createParcel}
          onParcelLabel={parcelLabel}
          onCancelParcel={cancelParcel}
          onReleaseParcel={releaseParcel}
          onParcelTracking={parcelTracking}
          onEditLine={editLine}
          onAddLine={addLine}
          onAddCustomLine={addCustomLine}
          onSearchVariants={searchVariants}
          onReleaseHold={releaseHold}
          onSettleManualRefund={settleManualRefund}
          onSettleSignal={settleSignal}
          onReopenSignal={reopenSignal}
          onSettleSentBack={settleSentBackRefund}
          onReopenSentBack={reopenSentBackRefund}
          onRecordTransferRefund={recordTransferRefund}
          onSendPaymentLink={sendPaymentLink}
          onUpdateAddress={updateAddress}
          onSaveNote={saveNote}
          onChangePoint={changePoint}
          onSplit={split}
          onLoadShippingOptions={loadShippingOptions}
          onSearchMethodPoints={searchMethodPoints}
          onChangeMethod={changeMethod}
          onSaveNotes={saveNotes}
          loyaltyApi={loyaltyApi}
          onSearchPoints={searchPoints}
        />
      ) : null}
    </PilotThemeRoot>
  );
}

/** Ezekben az állapotokban nincs számla-kiállítás (a szerver is így dönt). */
const NOT_INVOICEABLE: readonly (WebshopOrderStatus | null)[] = [
  null,
  "pending_processing",
  "closed_unsuccessfully",
];

/** A closed store pickup without its invoice or its money: what is missing, and who closed it so. */
function PickupClosedNote({ order }: { order: WebshopOrderDetail }) {
  const closed = order.status.code === "closed";
  const said = order.pickupClosed;
  // what was settled by hand is said in the signals' own section
  const unpaid =
    closed && !settledSignal(order, "pickup_unpaid") && order.pickupUnpaid;
  const invoice =
    closed &&
    !settledSignal(order, "invoice") &&
    order.pickupInvoiceMissing &&
    said?.invoice;
  if (!unpaid && !invoice) return null;
  return (
    <p
      data-testid="szamla-nelkul-zarva"
      className={`text-sm ${unpaid ? "text-pilot-red-700" : "text-pilot-grey-700"}`}
    >
      {[
        unpaid ? `Lezárva. ${pickupUnpaidSentence(unpaid)}` : null,
        invoice === "receipt"
          ? `Számla nélkül zárva: a vevő nyugtát kapott${said?.receiptNumber ? ` (${said.receiptNumber})` : ""}.`
          : invoice === "later"
            ? "Számla nélkül zárva: a számla még hátravan."
            : null,
        said
          ? `${said.by ?? "Ismeretlen kezelő"}, ${formatDateTimeHu(said.at)}.`
          : null,
      ]
        .filter(Boolean)
        .join(" ")}
    </p>
  );
}

/**
 * A SZÁMLA KÁRTYA (Rendelések, 4. PR). A kiállítás a Számlázás kiállítása:
 * ugyanaz a zár és ugyanaz a Számlázz.hu-hívás, ezért a bizonylat a
 * Számlázásban is megnyitható. A kiállítás alatti és az elutasított állapot
 * nem kap új gombot: ott a Számlázásban kell megnézni, mi történt.
 */
function InvoiceCard({
  order,
  canIssue,
  testIssuer,
  onIssue,
  mail,
  onSummary,
  onSyncBuyer,
  onIssueAdvance,
  onAdvanceSummary,
  onIssueFinal,
  onFinalSummary,
  onIssueDeliveryNote,
  onOpenPdf,
  asked,
}: {
  order: WebshopOrderDetail;
  canIssue: boolean;
  /** Grows when the closing window asks for the invoice: its window opens, or the card is shown if no invoice can be issued now. */
  asked: number;
  testIssuer: boolean;
  /** What happened to the sending of the invoice just issued; null: no sending was asked. */
  mail: WebshopInvoiceIssueResult<WebshopOrderDetail>["mail"];
  onIssue: (confirmation: WebshopInvoiceConfirmation) => Promise<void>;
  /** The pay-at-store order's payment method pick (Készpénz or Bankkártya) asks for the summary with it. */
  onSummary: (paymentMethod?: string | null) => Promise<WebshopInvoiceSummary>;
  /** "Partner frissítése a rendelés adataival" (75969): the partner takes the order's billing data; the window then asks again. */
  onSyncBuyer: () => Promise<void>;
  /** The advance invoice of an advance transfer (card d31a66a3, S2): the same window, its own draft. */
  onIssueAdvance: (confirmation: WebshopInvoiceConfirmation) => Promise<void>;
  onAdvanceSummary: () => Promise<WebshopInvoiceSummary>;
  /** The final invoice on the balance (d31a66a3, S4). */
  onIssueFinal: (confirmation: WebshopInvoiceConfirmation) => Promise<void>;
  onFinalSummary: () => Promise<WebshopInvoiceSummary>;
  onIssueDeliveryNote: () => Promise<void>;
  onOpenPdf: (documentId: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A KIÁLLÍTÁS MEGERŐSÍTÉSSEL (acrobot 26827, biztonsági korlát): a gomb
  // valódi Számlázz.hu-bizonylatot állít ki, tehát egy kattintás nem elég
  const [confirming, setConfirming] = useState<
    "invoice" | "advance" | "final" | "deliveryNote" | null
  >(null);
  /*
    A SZÁMLA MEGERŐSÍTŐ ABLAKA (kártya 7ba97e0d, S2; Balázs 2026-11-11 11:12-11:20): a vevő, a három (javítható)
    dátum, a fizetési mód és a küldési cím, ahogy a kiállítás küldené; „Elküldöm e-mailben” a vevő címére küld. A
    szállítólevél nem számla: annál a régi megerősítés marad.
  */
  const [summary, setSummary] = useState<WebshopInvoiceSummary | null>(null);
  const [syncingBuyer, setSyncingBuyer] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [send, setSend] = useState(false);
  // the invoice's payment method pick, when the summary offers one (a pay-at-store order); null: the order's own
  const [paymentMethod, setPaymentMethod] = useState<string | null>(null);
  const pickPaymentMethod = async (method: string) => {
    setPaymentMethod(method);
    setSummary(null);
    setSummaryError(null);
    try {
      setSummary(await onSummary(method));
    } catch (cause) {
      setSummaryError(
        cause instanceof Error
          ? cause.message
          : "A számla adatai nem tölthetők be.",
      );
    }
  };
  // "Partner frissítése a rendelés adataival" (75969): the partner takes the order's billing data, then the window asks again
  const syncBuyer = async () => {
    setSyncingBuyer(true);
    try {
      await onSyncBuyer();
      setSummaryError(null);
      setSummary(await onSummary(paymentMethod));
    } catch (cause) {
      setSummaryError(
        cause instanceof Error
          ? cause.message
          : "A partner frissítése nem sikerült.",
      );
    } finally {
      setSyncingBuyer(false);
    }
  };
  const openInvoiceConfirm = async (
    target: "invoice" | "advance" | "final" = "invoice",
  ) => {
    setError(null);
    setSummary(null);
    setSummaryError(null);
    setSend(false);
    setPaymentMethod(null);
    setConfirming(target);
    try {
      setSummary(
        await (target === "advance"
          ? onAdvanceSummary()
          : target === "final"
            ? onFinalSummary()
            : onSummary()),
      );
    } catch (cause) {
      setSummaryError(
        cause instanceof Error
          ? cause.message
          : "A számla adatai nem tölthetők be.",
      );
    }
  };
  const invoice = order.invoice;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A művelet nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };
  const link = invoice ? (
    <Link
      href={`/penzugy/szamlazas/${encodeURIComponent(invoice.id)}`}
      className="text-sm font-medium text-pilot-aqua-700 underline"
    >
      Megnyitás a Számlázásban
    </Link>
  ) : null;
  const waiting =
    !!order.cancelled || NOT_INVOICEABLE.includes(order.status.code);
  const external = order.externalInvoice;
  // a prepaid order covered in full after its pro forma waits for no transfer: nothing is left to pay, and no money came in by one
  const nothingDue =
    !order.transferReceipt && Math.round(order.totals.total) <= 0;
  // more credit than the order costs: no invoice is issued, and the card says why instead of the button (card d305e78a)
  const negative = webshopNegativeTotalRefusal(
    order.totals.total,
    order.currency,
  );
  const transferWait =
    !invoice && order.bankTransfer && !external && !nothingDue
      ? transferInvoiceWait(order.transferReceipt)
      : null;
  const issuable =
    canIssue &&
    !invoice &&
    !transferWait &&
    !(order.bankTransfer && external) &&
    !waiting &&
    !negative;
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!asked) return;
    card.current?.scrollIntoView?.({ block: "center" });
    if (issuable) void openInvoiceConfirm();
    // only a new asking opens it, never a refreshed order
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  return (
    <Card title="Számla">
      <div className="space-y-3" ref={card}>
        <PickupClosedNote order={order} />
        {order.stockWarnings?.length ? (
          <ul
            className="space-y-1 rounded-lg border border-pilot-accent-warm bg-pilot-accent-warm-soft px-3 py-2 text-sm text-pilot-grey-900"
            data-testid="webshop-stock-warnings"
          >
            {order.stockWarnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        ) : null}
        {order.cancelledInvoice && !invoice ? (
          <p
            className="text-sm text-pilot-grey-700"
            data-testid="webshop-cancelled-invoice"
          >
            A(z){" "}
            <Link
              href={`/penzugy/szamlazas/${encodeURIComponent(order.cancelledInvoice.id)}`}
              className="font-medium text-pilot-aqua-700 underline"
            >
              {order.cancelledInvoice.number ?? "korábbi"}
            </Link>{" "}
            számlát sztornózták: a rendelés most nincs számlázva.
          </p>
        ) : null}
        {!invoice && order.bankTransfer && external ? (
          <ExternalInvoiceField external={external} />
        ) : transferWait ? (
          <>
            <p className="text-sm text-pilot-grey-700">{transferWait}</p>
            {order.transferReceipt?.advance ? (
              <AdvanceInvoiceField
                advance={order.advanceInvoice}
                canIssue={canIssue}
                busy={busy}
                onIssue={() => void openInvoiceConfirm("advance")}
                onOpenPdf={(documentId) =>
                  void run(() => onOpenPdf(documentId))
                }
              />
            ) : null}
            {order.transferReceipt?.advance &&
            order.advanceInvoice?.status === "ISSUED" &&
            (order.balanceReceipt || order.finalInvoice) ? (
              <FinalInvoiceField
                final={order.finalInvoice}
                canIssue={canIssue}
                busy={busy}
                onIssue={() => void openInvoiceConfirm("final")}
              />
            ) : null}
          </>
        ) : invoice?.status === "ISSUED" ? (
          <>
            <Field
              label="Számlaszám"
              action={
                invoice.number ? (
                  <CopyButton
                    value={invoice.number}
                    label="Számlaszám másolása"
                  />
                ) : null
              }
            >
              {invoice.number ?? "—"}
            </Field>
            <div className="flex flex-wrap items-center gap-3">
              <PilotButton
                size="regular"
                variant="secondary"
                disabled={busy}
                onClick={() => void run(() => onOpenPdf(invoice.id))}
              >
                PDF megnyitása
              </PilotButton>
              {link}
            </div>
            <DeliveryNoteField
              note={order.deliveryNote}
              canIssue={
                canIssue &&
                !order.cancelled &&
                order.status.code !== "closed_unsuccessfully"
              }
              busy={busy}
              onIssue={() => setConfirming("deliveryNote")}
              onOpenPdf={(documentId) => void run(() => onOpenPdf(documentId))}
            />
          </>
        ) : invoice?.status === "ISSUING" ? (
          <>
            <p className="text-sm text-pilot-amber-700">
              A kiállítás elindult, és ellenőrzésre vár: nézd meg a
              Számlázz.hu-n, elkészült-e.
            </p>
            {link}
          </>
        ) : invoice?.status === "ISSUE_FAILED" ? (
          <>
            <p className="text-sm text-pilot-red-700">
              A kiállítás elutasítva maradt. Az okát a bizonylatnál látod.
            </p>
            {link}
          </>
        ) : (
          <>
            <p className="text-sm text-pilot-grey-700">
              Még nincs kiállított számla.
            </p>
            {waiting ? (
              <p className="text-xs text-pilot-grey-500">
                {!order.cancelled && order.status.code === "pending_processing"
                  ? "A számla a visszaigazolás után állítható ki."
                  : "Erre a rendelésre nem állítunk ki számlát."}
              </p>
            ) : negative ? (
              <p
                role="alert"
                data-testid="webshop-negative-total"
                className="rounded-lg bg-pilot-amber-50 p-3 text-sm text-pilot-amber-700"
              >
                {negative}
              </p>
            ) : canIssue ? (
              <PilotButton
                size="regular"
                variant="primary"
                disabled={busy}
                onClick={() => void openInvoiceConfirm()}
              >
                {busy ? "Kiállítás…" : "Számla kiállítása"}
              </PilotButton>
            ) : null}
          </>
        )}
        {error ? (
          <p
            role="alert"
            className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
          >
            {error}
          </p>
        ) : null}
        {mail ? (
          <p
            role="status"
            data-testid="invoice-mail"
            className={
              mail.sent
                ? "text-sm text-pilot-grey-700"
                : "rounded-lg bg-pilot-amber-50 p-3 text-sm text-pilot-amber-700"
            }
          >
            {mail.sent
              ? `A számla elment: ${mail.to}.`
              : mail.unanswered
                ? `A számla elkészült, de nem tudni, kiment-e a levél (${mail.to}): ${mail.error}`
                : `A számla elkészült, de a levél nem ment ki (${mail.to}): ${mail.error} A bizonylatnál újra elküldhető.`}
          </p>
        ) : null}
      </div>
      {/* a szállítólevél megerősítése, ugyanaz, mint eddig */}
      <ConfirmDialog
        open={confirming === "deliveryNote"}
        title="Szállítólevél kiállítása"
        consequence="A kiállítással valódi szállítólevél készül a Számlázz.hu-n, saját számmal, a kiállított számla tételeiből."
        recovery="Egy kiállított bizonylat nem vonható vissza; javítani csak sztornóval vagy helyesbítő bizonylattal lehet."
        confirmLabel="Szállítólevél kiállítása"
        busy={busy}
        onConfirm={() =>
          void run(onIssueDeliveryNote).finally(() => setConfirming(null))
        }
        onCancel={() => setConfirming(null)}
      />
      <BillingIssueConfirmDialog
        open={
          confirming === "invoice" ||
          confirming === "advance" ||
          confirming === "final"
        }
        title={
          confirming === "advance"
            ? "Biztos, hogy kiállítod az előlegszámlát?"
            : confirming === "final"
              ? "Biztos, hogy kiállítod a végszámlát?"
              : "Biztos, hogy kiállítod a számlát?"
        }
        consequence={
          confirming === "advance"
            ? "A kiállítással valódi előlegszámla készül a Számlázz.hu-n, saját számmal, az előleg-díjbekérő tételeiből, kifizetettként. Az előlegszámla ezután nem szerkeszthető."
            : confirming === "final"
              ? "A kiállítással valódi végszámla készül a Számlázz.hu-n, saját számmal, a rendelés teljes tételeiből, az előlegszámlát levonva, kifizetettként (a hátralék beérkezett). A végszámla ezután nem szerkeszthető."
              : "A kiállítással valódi számla készül a Számlázz.hu-n, saját számmal, a rendelés tételeiből. A számla ezután nem szerkeszthető."
        }
        confirmLabel="Kiállítom"
        summary={summary}
        loadError={summaryError}
        testIssuer={testIssuer}
        recipients={summary?.buyerEmail ? [summary.buyerEmail] : []}
        delivery="OPTIONAL"
        send={send}
        onSendChange={setSend}
        busy={busy}
        paymentMethodChoices={
          confirming === "invoice" ? summary?.paymentMethodChoices : null
        }
        customerHref={
          confirming === "invoice" && order.osCustomer
            ? `/vevok?search=${encodeURIComponent(order.osCustomer.customerNumber)}`
            : undefined
        }
        loadErrorAction={
          confirming === "invoice" &&
          summaryError?.startsWith(WEBSHOP_INVOICE_BUYER_MISMATCH_PREFIX)
            ? {
                label: "Partner frissítése a rendelés adataival",
                onClick: () => void syncBuyer(),
                busy: syncingBuyer,
              }
            : undefined
        }
        onPaymentMethodChange={(method) => void pickPaymentMethod(method)}
        onConfirm={(confirmation, sendIt) =>
          void run(() =>
            (confirming === "advance"
              ? onIssueAdvance
              : confirming === "final"
                ? onIssueFinal
                : onIssue)({
              ...confirmation,
              send: sendIt,
              ...(confirming === "invoice" && paymentMethod
                ? { paymentMethod }
                : {}),
            }),
          ).finally(() => setConfirming(null))
        }
        onCancel={() => setConfirming(null)}
      />
    </Card>
  );
}

/** ÉÉÉÉ-HH-NN, budapesti fali óra szerint (a kézi rögzítés napja). */
const BUDAPEST_DAY = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Budapest",
});

/** A díjbekérő levelének állapota (`BillingEmailStatus`). */
const PROFORMA_MAIL: Record<string, string> = {
  SENT: "Kiküldve",
  SENDING: "Küldés alatt",
  FAILED: "Nem ment ki",
};

/**
 * A DÍJBEKÉRŐ (kártya bb3a6bd5; Balázs, 2026-10-06: „Leadja a rendelest es
 * mi kuldjuk neki gombbal a dijbekerot”, 8 napos határidő). Az első gomb a
 * Számlázz.hu-n kiállítja és elküldi a vevőnek, a további csak újraküldi.
 * Lejárat után semmi automatikus: „Lejárt díjbekérő”, és újraküldhető. A
 * kiállítás alatti és az elutasított díjbekérő nem kap gombot: ott a
 * Számlázásban kell megnézni, mi történt.
 */
/**
 * ÁTÁLLÍTÁS ELŐRE UTALÁSRA (kártya d31a66a3; Balázs, 2026-11-25 10:19 UTC): a vevő bármilyen móddal rendelt; nagy értékű
 * terméknél felhívjuk, és ha beleegyezik az előlegbe, itt állítjuk át, utána a díjbekérő a szokott helyén jelenik meg. A
 * megerősítés megmondja, mi történik a mostani fizetéssel. Ha most nem állítható át, az ok áll a gomb helyén.
 */
function TransferSwitchSection({
  order,
  onSwitch,
}: {
  order: WebshopOrderDetail;
  onSwitch: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const method = order.payment?.method ?? null;
  const effect =
    method === "Stripe"
      ? "A kártyán zárolt összeget feloldjuk, kártyáról nem vonunk le semmit."
      : method === "Utánvét"
        ? "Az utánvét kezelési díja lekerül a rendelésről."
        : "A mostani fizetési mód megszűnik.";
  if (!order.transferSwitch.allowed)
    // money that already came in by transfer (card 30372fb9): there is nothing to switch, and the refusal would tell the
    // operator to send back by hand what the box above records as sent
    return order.transferSwitch.reason && !order.transferRefund ? (
      <p
        className="mt-3 text-xs text-pilot-grey-500"
        data-testid="transfer-switch-reason"
      >
        Előre utalásra átállítás: {order.transferSwitch.reason}
      </p>
    ) : null;
  return (
    <div className="mt-3 space-y-2" data-testid="transfer-switch">
      <p className="text-sm text-pilot-grey-700">
        Előleget kérünk? Ha a vevő beleegyezett, a rendelés átállítható előre
        utalásra, és utána díjbekérő küldhető.
      </p>
      <PilotButton
        size="regular"
        variant="secondary"
        onClick={() => setOpen(true)}
      >
        Átállítás előre utalásra
      </PilotButton>
      {open ? (
        <PilotDialog
          open
          onClose={busy ? () => undefined : () => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Átállítás előre utalásra"
            className="space-y-4 p-5"
          >
            <h2 className="text-base font-semibold text-pilot-grey-900">
              Átállítás előre utalásra
            </h2>
            <p className="text-sm text-pilot-grey-700">
              {effect} A rendelés végösszegére előre utalásos fizetés nyílik; a
              díjbekérőt utána te küldöd. A vevő most nem kap levelet.
            </p>
            {error ? (
              <p
                role="alert"
                className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
              >
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <PilotButton
                size="regular"
                variant="secondary"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Mégse
              </PilotButton>
              <PilotButton
                size="regular"
                variant="primary"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError(null);
                  void onSwitch()
                    .then(() => setOpen(false))
                    .catch((cause: unknown) =>
                      setError(
                        cause instanceof Error
                          ? cause.message
                          : "Az átállítás nem sikerült.",
                      ),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                Átállítás
              </PilotButton>
            </div>
          </div>
        </PilotDialog>
      ) : null}
    </div>
  );
}

type ProformaPress = { requestId: string; mode: BillingEmailMode };

function ProformaSection({
  order,
  now,
  canSend,
  testIssuer,
  canRecord,
  onSend,
  onSummary,
  onRecord,
  onRecordBalance,
  onSyncShop,
}: {
  order: WebshopOrderDetail;
  now: number;
  canSend: boolean;
  testIssuer: boolean;
  /** Az „Utalás beérkezett” joga (a rendelés kezelése és a kiállítás joga). */
  canRecord: boolean;
  onSend: (
    confirmation: BillingIssueConfirmation | undefined,
    advance: ProformaAdvanceSend | undefined,
    press: ProformaPress,
  ) => Promise<void>;
  /** The first send's confirmation window (card 7ba97e0d follow-up), for the whole order or an advance (d31a66a3, 2a). */
  onSummary: (
    advance?: WebshopProformaAdvance,
  ) => Promise<WebshopProformaSummary>;
  onRecord: (input: WebshopTransferReceiptInput) => Promise<void>;
  /** „Hátralék beérkezett” (d31a66a3, S3): az előleg utáni maradék. */
  onRecordBalance: (input: WebshopTransferReceiptInput) => Promise<void>;
  /** A rögzített beérkezés újraküldése a webshopnak (commerce #509). */
  onSyncShop: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // VALÓDI BIZONYLAT ÉS VALÓDI LEVÉL (acrobot 26827): egy kattintás nem elég
  const [confirming, setConfirming] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingBalance, setRecordingBalance] = useState(false);
  const proforma = order.proforma;
  const receipt = order.transferReceipt;
  // a Számlázz.hu számlája a saját kifizetései szerint is mondhatja (bb3a6bd5)
  const paidByInvoice = !receipt && !!order.externalInvoice?.paid;
  const issued = proforma?.status === "ISSUED";
  const sentBefore = issued && proforma.emailStatus !== null;
  const stuck =
    proforma?.status === "ISSUING" || proforma?.status === "ISSUE_FAILED";
  const sending = proforma?.emailStatus === "SENDING";
  // canceled in the shop (card cc4a8ccb): nothing is asked or recorded here, and money already in goes back by hand
  const closed =
    order.status.code === "closed_unsuccessfully" || !!order.cancelled;
  const today = BUDAPEST_DAY.format(new Date(now));
  const label = sentBefore ? "Díjbekérő újraküldése" : "Díjbekérő kiküldése";
  const runShop = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSyncShop();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A művelet nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };
  /*
    ONE PRESS, ONE KEY (card 67fea282): the key stays until the send is answered with success, so the press after a lost answer is the
    same request and the server sends once. The mode is what this card shows; when it changes (the order was read again), the next press
    is a new send, not a repeat.
  */
  const pressed = useRef<(ProformaPress & { orderId: string }) | null>(null);
  const send = async (confirmation?: BillingIssueConfirmation) => {
    setBusy(true);
    setError(null);
    const mode = issued
      ? (billingEmailModeFor(
          "ISSUED",
          proforma.emailStatus as BillingEmailStatus | null,
        ) ?? "RESEND")
      : "SEND";
    if (pressed.current?.mode !== mode || pressed.current.orderId !== order.id)
      pressed.current = {
        orderId: order.id,
        mode,
        requestId: crypto.randomUUID(),
      };
    const { requestId } = pressed.current;
    try {
      // every first send carries the amount its window showed, and the advance it was opened with (barracuda on #2837)
      await onSend(
        confirmation,
        confirmation && summary
          ? {
              ...(windowAdvance ? { advance: windowAdvance } : {}),
              grossAmount: summary.grossAmount,
            }
          : undefined,
        { requestId, mode },
      );
      pressed.current = null;
    } catch (cause) {
      // "we do not know" (abe56bac): the same key would only be answered, so the meant next press is a new send
      if (
        cause instanceof ApiError &&
        cause.code === BILLING_MAIL_OUTCOME_UNKNOWN
      )
        pressed.current = null;
      setError(
        cause instanceof Error ? cause.message : "A művelet nem sikerült.",
      );
    } finally {
      setBusy(false);
      setConfirming(false);
      setWindowOpen(false);
    }
  };
  /*
    THE FIRST SEND MAKES A DOCUMENT, SO IT GOES THROUGH THE CONFIRMATION WINDOW (card 7ba97e0d follow-up): the buyer,
    the three (editable) dates, the payment method and the address, the order's e-mail, where the proforma goes. The
    send is the point of the button, so "Elküldöm e-mailben" is checked and fixed. A resend makes nothing new and
    keeps the plain confirmation.
  */
  const [windowOpen, setWindowOpen] = useState(false);
  const [summary, setSummary] = useState<WebshopProformaSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  /*
    AN ADVANCE PROFORMA (card d31a66a3, 2a; Balázs 2026-11-25 10:19 UTC): for a high-value product the proforma asks for a deposit,
    not the whole total. The person picks the kind and types the forints or the percentage; the window shows what the proforma
    asks for, and the send carries the same advance back.
  */
  const [advanceKind, setAdvanceKind] = useState<"FULL" | "AMOUNT" | "PERCENT">(
    "FULL",
  );
  const [advanceText, setAdvanceText] = useState("");
  const [windowAdvance, setWindowAdvance] = useState<
    WebshopProformaAdvance | undefined
  >(undefined);
  const typedAdvance = (): WebshopProformaAdvance | undefined =>
    advanceKind === "AMOUNT"
      ? { amount: advanceText }
      : advanceKind === "PERCENT"
        ? { percent: advanceText }
        : undefined;
  const openWindow = async () => {
    const advance = typedAdvance();
    setError(null);
    setSummary(null);
    setSummaryError(null);
    setWindowAdvance(advance);
    setWindowOpen(true);
    try {
      setSummary(await onSummary(advance));
    } catch (cause) {
      setSummaryError(
        cause instanceof Error
          ? cause.message
          : "A díjbekérő adatai nem tölthetők be.",
      );
    }
  };
  return (
    <div className="mt-4 space-y-3 border-t border-pilot-grey-100 pt-4">
      {order.payment?.state === "PARTIALLY_CAPTURED" ? (
        // an advance arrived, the balance not yet (card d31a66a3, 2b): not "Kifizetve"
        <span className="inline-block rounded-full bg-pilot-amber-50 px-3 py-1 text-xs font-medium text-pilot-amber-700">
          Előleg beérkezett
        </span>
      ) : receipt || paidByInvoice ? (
        <span className="inline-block rounded-full bg-pilot-green-50 px-3 py-1 text-xs font-medium text-pilot-green-700">
          Kifizetve
        </span>
      ) : proforma?.expired ? (
        <span className="inline-block rounded-full bg-pilot-red-50 px-3 py-1 text-xs font-medium text-pilot-red-700">
          Lejárt díjbekérő
        </span>
      ) : order.payment?.state === "AWAITING" ? (
        <span className="inline-block rounded-full bg-pilot-amber-50 px-3 py-1 text-xs font-medium text-pilot-amber-700">
          Utalásra vár
        </span>
      ) : null}
      {issued ? (
        <div className="grid grid-cols-2 gap-4">
          <Field label="Díjbekérő">{proforma.number ?? "—"}</Field>
          <Field label="Fizetési határidő">{proforma.dueDate ?? "—"}</Field>
          {proforma.grossAmount ? (
            <Field label="Összeg">
              <span data-testid="proforma-amount">
                {formatMoney(Number(proforma.grossAmount), order.currency, {
                  fractionDigits: 0,
                })}
                {Number(proforma.grossAmount) < order.totals.total
                  ? " (előleg)"
                  : ""}
              </span>
            </Field>
          ) : null}
          <Field label="Levél">
            {proforma.emailUnanswered
              ? "Nem tudni, kiment-e: kérdezd meg a címzettet, mielőtt újra küldöd."
              : ((proforma.emailStatus &&
                  PROFORMA_MAIL[proforma.emailStatus]) ??
                "Még nem ment ki")}
          </Field>
        </div>
      ) : stuck ? (
        <p
          className={`text-sm ${proforma.status === "ISSUING" ? "text-pilot-amber-700" : "text-pilot-red-700"}`}
        >
          {proforma.status === "ISSUING"
            ? "A díjbekérő kiállítása elindult, és ellenőrzésre vár: nézd meg a Számlázz.hu-n, elkészült-e."
            : "A díjbekérő kiállítása elutasítva maradt. Az okát a bizonylatnál látod."}
        </p>
      ) : (
        <p className="text-sm text-pilot-grey-700">Még nincs díjbekérő.</p>
      )}
      {receipt ? (
        <div className="grid grid-cols-2 gap-4">
          <Field label="Beérkezett">{receipt.receivedOn}</Field>
          <Field label="Összeg">
            {formatMoney(Number(receipt.amount), receipt.currency, {
              fractionDigits: 2,
            })}
          </Field>
          <Field label="Hivatkozás">
            <span className="break-all">{receipt.reference}</span>
          </Field>
          <Field label="Rögzítette">
            {receipt.source === "BANK_PAIRING"
              ? "Banki párosítás"
              : (receipt.recordedBy ?? "—")}
          </Field>
        </div>
      ) : paidByInvoice ? (
        <p className="text-xs text-pilot-grey-500">
          A Számlázz.hu számlája szerint kifizetve
          {order.externalInvoice?.paidOn
            ? ` (${order.externalInvoice.paidOn})`
            : ""}
          .
        </p>
      ) : null}
      {/* AZ ELŐLEG UTÁNI HÁTRALÉK (d31a66a3, S3): a várt összeg, amíg nem jött meg; utána a beérkezése */}
      {receipt?.advance && (order.balanceReceipt || order.balanceDue) ? (
        <div className="space-y-2" data-testid="balance-section">
          <p className="text-xs font-semibold text-pilot-grey-700">Hátralék</p>
          {order.balanceReceipt ? (
            <div className="grid grid-cols-2 gap-4">
              <Field label="Beérkezett">
                {order.balanceReceipt.receivedOn}
              </Field>
              <Field label="Összeg">
                {formatMoney(
                  Number(order.balanceReceipt.amount),
                  order.balanceReceipt.currency,
                  { fractionDigits: 2 },
                )}
              </Field>
              <Field label="Hivatkozás">
                <span className="break-all">
                  {order.balanceReceipt.reference}
                </span>
              </Field>
              <Field label="Rögzítette">
                {order.balanceReceipt.source === "BANK_PAIRING"
                  ? "Banki párosítás"
                  : (order.balanceReceipt.recordedBy ?? "—")}
              </Field>
            </div>
          ) : (
            <Field label="Várt hátralék">
              <span data-testid="balance-due">
                {formatMoney(Number(order.balanceDue), order.currency, {
                  fractionDigits: 2,
                })}
              </span>
            </Field>
          )}
        </div>
      ) : null}
      {proforma ? (
        <Link
          href={`/penzugy/szamlazas/${encodeURIComponent(proforma.id)}`}
          className="text-sm font-medium text-pilot-aqua-700 underline"
        >
          Megnyitás a Számlázásban
        </Link>
      ) : null}
      {canSend && !issued && !stuck && !closed && !receipt && !paidByInvoice ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-pilot-grey-600">
            A díjbekérő összege
            <PilotSelect
              chevron
              aria-label="A díjbekérő összege"
              value={advanceKind}
              onChange={(value) =>
                setAdvanceKind(value as "FULL" | "AMOUNT" | "PERCENT")
              }
              className="mt-1 [&_select]:h-10"
            >
              <option value="FULL">A teljes rendelés</option>
              <option value="AMOUNT">Előleg forintban</option>
              <option value="PERCENT">Előleg százalékban</option>
            </PilotSelect>
          </label>
          {advanceKind !== "FULL" ? (
            <label className="text-xs text-pilot-grey-600">
              {advanceKind === "AMOUNT" ? "Előleg (Ft)" : "Előleg (%)"}
              <input
                type="text"
                inputMode="decimal"
                value={advanceText}
                onChange={(event) => setAdvanceText(event.target.value)}
                className="mt-1 block h-10 w-32 rounded-lg border border-pilot-grey-500 px-3 text-sm"
                data-testid="proforma-advance-value"
              />
            </label>
          ) : null}
        </div>
      ) : null}
      {canSend && !stuck && !closed && !receipt && !paidByInvoice ? (
        <PilotButton
          size="regular"
          variant={sentBefore ? "secondary" : "primary"}
          disabled={busy || sending}
          onClick={() => (issued ? setConfirming(true) : void openWindow())}
        >
          {busy ? "Küldés…" : label}
        </PilotButton>
      ) : null}
      {canRecord && issued && !receipt && !paidByInvoice && !closed ? (
        <PilotButton
          size="regular"
          variant="secondary"
          disabled={busy}
          onClick={() => setRecording(true)}
        >
          Utalás beérkezett
        </PilotButton>
      ) : null}
      {canRecord && order.balanceDue && !closed ? (
        <PilotButton
          size="regular"
          variant="secondary"
          disabled={busy}
          onClick={() => setRecordingBalance(true)}
        >
          Hátralék beérkezett
        </PilotButton>
      ) : null}
      {order.cancelled &&
      !(order.transferRefund?.available && order.transferRefund.sent) ? (
        <p className="text-sm text-pilot-grey-700">
          Ha már érkezett rá pénz, azt kézzel kell visszautalni.
        </p>
      ) : null}
      {canRecord &&
      receipt &&
      !order.cancelled &&
      (order.payment?.state === "AWAITING" ||
        // the balance is in the OS, the shop still reads the advance only (its close failed): the same button repeats it
        (order.balanceReceipt &&
          order.payment?.state === "PARTIALLY_CAPTURED")) ? (
        <div className="space-y-2">
          <p className="text-xs text-pilot-amber-700">
            A beérkezés az OS-ben rögzítve van, de a webshopban a rendelés még
            fizetésre vár.
          </p>
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={busy}
            onClick={() => void runShop()}
          >
            {busy ? "Küldés…" : "Webshop fizetés lezárása"}
          </PilotButton>
        </div>
      ) : null}
      {recordingBalance && order.balanceDue ? (
        <TransferReceivedDialog
          title="Hátralék beérkezett"
          today={today}
          earliest={receipt?.receivedOn}
          amount={formatMoney(Number(order.balanceDue), order.currency, {
            fractionDigits: 2,
          })}
          consequence={`A ${formatMoney(Number(order.balanceDue), order.currency, { fractionDigits: 2 })} hátralékkal a rendelés teljesen kifizetett lesz: ez a végösszeg mínusz a beérkezett előleg, a webshop pontosan ezt fogadja el. A befizetés-felelősök értesítést kapnak; a rögzítés a felületről nem vonható vissza.`}
          onClose={() => setRecordingBalance(false)}
          onSave={onRecordBalance}
        />
      ) : null}
      {recording && proforma ? (
        <TransferReceivedDialog
          today={today}
          amount={
            proforma.grossAmount
              ? formatMoney(Number(proforma.grossAmount), order.currency, {
                  fractionDigits: 2,
                })
              : "—"
          }
          onClose={() => setRecording(false)}
          onSave={onRecord}
        />
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
        >
          {error}
        </p>
      ) : null}
      <BillingIssueConfirmDialog
        open={windowOpen}
        title={label}
        consequence={`A kiküldéssel valódi díjbekérő készül a Számlázz.hu-n, saját számmal, alapból ${WEBSHOP_PROFORMA_DUE_DAYS} napos fizetési határidővel, és a vevő e-mailben megkapja.${summary ? ` Összege: ${formatMoney(Number(summary.grossAmount), order.currency, { fractionDigits: 0 })}${summary.advance ? " (előleg)" : ""}.` : ""} A kiment levél nem vonható vissza.`}
        confirmLabel={label}
        summary={summary}
        loadError={summaryError}
        testIssuer={testIssuer}
        recipients={summary?.buyerEmail ? [summary.buyerEmail] : []}
        delivery="REQUIRED"
        send
        onSendChange={() => undefined}
        busy={busy}
        onConfirm={(confirmation) => void send(confirmation)}
        onCancel={() => setWindowOpen(false)}
      />
      <ConfirmDialog
        open={confirming}
        title={label}
        consequence={`A vevő (${order.customer.email}) e-mailben újra megkapja a meglévő díjbekérőt. Új díjbekérő nem készül, a határidő nem változik.`}
        recovery="A kiment levél nem vonható vissza."
        confirmLabel={label}
        busy={busy}
        onConfirm={() => void send()}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}

/** A proforma's first send: the advance the window was opened with (card d31a66a3, 2a), if any, and the amount it showed. */
type ProformaAdvanceSend = {
  advance?: WebshopProformaAdvance;
  grossAmount: string;
};

/** Miből tudjuk, hogy a Számlázz.hu számlája ehhez a rendeléshez tartozik. */
const EXTERNAL_LINK_TEXT: Record<
  NonNullable<WebshopOrderDetail["externalInvoice"]>["link"],
  string
> = {
  ORDER_NUMBER: "A számla rendelésszáma szerint.",
  PROFORMA_NUMBER: "A számla a díjbekérő számára hivatkozik.",
  BUYER_AMOUNT:
    "Csak a vevő és az összeg egyezik: nézd meg, tényleg ehhez a rendeléshez tartozik-e.",
};

/**
 * ELŐRE UTALÁSNÁL A SZÁMLÁT A SZÁMLÁZZ.HU ÁLLÍTJA KI (bb3a6bd5; Balázs,
 * 2026-10-06 18:22 UTC: „be van kapcsolva az automatikus szamlazas ha
 * kifizetik a dijbekerot”). Ezért itt nincs kiállítás-gomb: a kifizetett
 * díjbekérőből készült számla a kimenő továbbítással jön be, és ide kötődik.
 */
/**
 * WHY A PREPAID ORDER HAS NO INVOICE BUTTON YET (card d31a66a3, S1): the OS issues it once the transfer is recorded, for the
 * whole order only. `null`: the transfer is in and was not an advance, so the card offers the invoice as on any order.
 */
function transferInvoiceWait(
  receipt: WebshopOrderDetail["transferReceipt"],
): string | null {
  if (!receipt)
    return "A számla az utalás beérkezése után állítható ki: előbb rögzítsd a beérkezést a Fizetés kártyán.";
  if (receipt.advance)
    return "Előleg érkezett: az előlegre előlegszámla jár, a hátralékra később végszámla, nem egy teljes számla.";
  return null;
}

/**
 * THE ADVANCE INVOICE OF AN ADVANCE TRANSFER (card d31a66a3, S2): issued by the OS from the advance proforma, through the same
 * confirmation window as the invoice. Issued: its number and PDF; issuing or refused: where to look, no new button.
 */
/**
 * THE FINAL INVOICE ON THE BALANCE (card d31a66a3, S4): after the advance invoice, once the balance came in. Before it is issued
 * this field offers it; issued, the card shows it as the order's invoice (`settlingInvoices`), so here only the way there.
 */
function FinalInvoiceField({
  final,
  canIssue,
  busy,
  onIssue,
}: {
  final: WebshopOrderDetail["finalInvoice"];
  canIssue: boolean;
  busy: boolean;
  onIssue: () => void;
}) {
  const link = final ? (
    <Link
      href={`/penzugy/szamlazas/${encodeURIComponent(final.id)}`}
      className="text-sm font-medium text-pilot-aqua-700 underline"
    >
      Megnyitás a Számlázásban
    </Link>
  ) : null;
  if (final?.status === "ISSUING")
    return (
      <>
        <p className="text-sm text-pilot-amber-700">
          A végszámla kiállítása elindult, és ellenőrzésre vár: nézd meg a
          Számlázz.hu-n, elkészült-e.
        </p>
        {link}
      </>
    );
  if (final?.status === "ISSUE_FAILED")
    return (
      <>
        <p className="text-sm text-pilot-red-700">
          A végszámla kiállítása elutasítva maradt. Az okát a bizonylatnál
          látod.
        </p>
        {link}
      </>
    );
  if (final?.status === "ISSUED") return link;
  return canIssue ? (
    <PilotButton
      size="regular"
      variant="primary"
      disabled={busy}
      onClick={onIssue}
    >
      {busy ? "Kiállítás…" : "Végszámla kiállítása"}
    </PilotButton>
  ) : null;
}

function AdvanceInvoiceField({
  advance,
  canIssue,
  busy,
  onIssue,
  onOpenPdf,
}: {
  advance: WebshopOrderDetail["advanceInvoice"];
  canIssue: boolean;
  busy: boolean;
  onIssue: () => void;
  onOpenPdf: (documentId: string) => void;
}) {
  const link = advance ? (
    <Link
      href={`/penzugy/szamlazas/${encodeURIComponent(advance.id)}`}
      className="text-sm font-medium text-pilot-aqua-700 underline"
    >
      Megnyitás a Számlázásban
    </Link>
  ) : null;
  if (advance?.status === "ISSUED")
    return (
      <>
        <Field
          label="Előlegszámla"
          action={
            advance.number ? (
              <CopyButton
                value={advance.number}
                label="Előlegszámla számának másolása"
              />
            ) : null
          }
        >
          {advance.number ?? "—"}
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={busy}
            onClick={() => onOpenPdf(advance.id)}
          >
            Előlegszámla PDF
          </PilotButton>
          {link}
        </div>
      </>
    );
  if (advance?.status === "ISSUING")
    return (
      <>
        <p className="text-sm text-pilot-amber-700">
          Az előlegszámla kiállítása elindult, és ellenőrzésre vár: nézd meg a
          Számlázz.hu-n, elkészült-e.
        </p>
        {link}
      </>
    );
  if (advance?.status === "ISSUE_FAILED")
    return (
      <>
        <p className="text-sm text-pilot-red-700">
          Az előlegszámla kiállítása elutasítva maradt. Az okát a bizonylatnál
          látod.
        </p>
        {link}
      </>
    );
  return canIssue ? (
    <PilotButton
      size="regular"
      variant="primary"
      disabled={busy}
      onClick={onIssue}
    >
      {busy ? "Kiállítás…" : "Előlegszámla kiállítása"}
    </PilotButton>
  ) : null;
}

function ExternalInvoiceField({
  external,
}: {
  external: NonNullable<WebshopOrderDetail["externalInvoice"]>;
}) {
  return (
    <>
      <Field
        label="Számlaszám"
        action={
          <CopyButton value={external.number} label="Számlaszám másolása" />
        }
      >
        {external.number}
      </Field>
      <p
        className={`text-xs ${external.link === "BUYER_AMOUNT" ? "font-medium text-pilot-amber-700" : "text-pilot-grey-500"}`}
      >
        A Számlázz.hu állította ki. {EXTERNAL_LINK_TEXT[external.link]}
      </p>
      <Link
        href={`/penzugy/szamlazas/kulso/${encodeURIComponent(external.id)}`}
        className="text-sm font-medium text-pilot-aqua-700 underline"
      >
        Megnyitás a Számlázásban
      </Link>
    </>
  );
}

/**
 * A SZÁLLÍTÓLEVÉL (kártya 0a14f739 C/1): a Számlázz.hu szállítólevele, a
 * kiállított számla tételeiből. Ezért a számla kártyáján áll, és csak a
 * kiállított számla alatt. A kiállítás alatti és az elutasított állapot itt
 * sem kap új gombot: a Számlázásban kell megnézni, mi történt.
 */
function DeliveryNoteField({
  note,
  canIssue,
  busy,
  onIssue,
  onOpenPdf,
}: {
  note: WebshopOrderDetail["deliveryNote"];
  canIssue: boolean;
  busy: boolean;
  onIssue: () => void;
  onOpenPdf: (documentId: string) => void;
}) {
  const link = note ? (
    <Link
      href={`/penzugy/szamlazas/${encodeURIComponent(note.id)}`}
      className="text-sm font-medium text-pilot-aqua-700 underline"
    >
      Megnyitás a Számlázásban
    </Link>
  ) : null;
  return (
    <div className="space-y-2 border-t border-pilot-grey-100 pt-3">
      {note?.status === "ISSUED" ? (
        <>
          <Field label="Szállítólevél">{note.number ?? "—"}</Field>
          <div className="flex flex-wrap items-center gap-3">
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={busy}
              onClick={() => onOpenPdf(note.id)}
            >
              Szállítólevél PDF
            </PilotButton>
            {link}
          </div>
        </>
      ) : note?.status === "ISSUING" ? (
        <>
          <p className="text-sm text-pilot-amber-700">
            A szállítólevél kiállítása elindult, és ellenőrzésre vár: nézd meg a
            Számlázz.hu-n, elkészült-e.
          </p>
          {link}
        </>
      ) : note?.status === "ISSUE_FAILED" ? (
        <>
          <p className="text-sm text-pilot-red-700">
            A szállítólevél kiállítása elutasítva maradt. Az okát a bizonylatnál
            látod.
          </p>
          {link}
        </>
      ) : canIssue ? (
        <PilotButton
          size="regular"
          variant="secondary"
          disabled={busy}
          onClick={onIssue}
        >
          {busy ? "Kiállítás…" : "Szállítólevél kiállítása"}
        </PilotButton>
      ) : (
        <p className="text-sm text-pilot-grey-700">Nincs szállítólevél.</p>
      )}
    </div>
  );
}

/** Egy előzmény-sor levelének állapota. */
const MAIL_STATE: Record<
  NonNullable<WebshopOrderHistoryEntry["mail"]>["status"],
  { label: string; className: string }
> = {
  sent: { label: "Értesítő elküldve", className: "text-pilot-green-700" },
  failed: { label: "Értesítő nem ment ki", className: "text-pilot-red-700" },
  pending: { label: "Értesítő küldés alatt", className: "text-pilot-grey-500" },
  // a collecting test shop kept it (task teszt-levelgyujto-commerce): it went to nobody, the customer did NOT get it
  collected: {
    label: "Értesítő a teszt-gyűjtőbe került, senkinek nem ment ki",
    className: "text-pilot-amber-700",
  },
};

/**
 * A state the commerce sends but this page does not know yet (a newer shop than the OS) shows as "pending" instead of breaking the
 * page: `MAIL_STATE[unknown]` was undefined, and reading its `className` threw (task teszt-levelgyujto-commerce).
 */
export function mailStateOf(status: string): {
  label: string;
  className: string;
} {
  return (
    (MAIL_STATE as Record<string, { label: string; className: string }>)[
      status
    ] ?? MAIL_STATE.pending
  );
}

/** What to do about the missing confirmation (`WebshopConfirmationMissing`): the letter can be sent again only from its own status. */
export function confirmationMissingText(
  order: Pick<WebshopOrderDetail, "confirmationMissing" | "status">,
): string {
  if (order.confirmationMissing === "status")
    return "Több mint 24 órája nincs visszaigazolva. A szerződés a visszaigazoló levéllel jön létre, addig a rendelés nincs elfogadva.";
  // the queue sends it from any status; a resend would be a second letter
  if (order.confirmationMissing === "queue")
    return "A visszaigazoló levél elakadt a webshop sorában, a vevő nem kapta meg, pedig a szerződés azzal jön létre. A Levélsablonok lapon, az „Elakadt webshop levelek” között tedd újra sorba.";
  return order.status.code === "confirmed"
    ? "A vevő nem kapott visszaigazoló levelet, pedig a szerződés azzal jön létre. Küldd újra az értesítőt az előzményeknél, mielőtt továbblépteted."
    : "A vevő nem kapott visszaigazoló levelet, pedig a szerződés azzal jön létre. Ebből az állapotból már nem küldhető, írj neki külön. Ez a jel a kiszállításig vagy az átvehető állapotig marad.";
}

/** What to do about the letter that did not go when the order was placed (`WebshopPlacementLetterMissing`, card fbc6ccc7). */
export function placementLetterText(
  order: Pick<WebshopOrderDetail, "placementLetterMissing" | "status">,
): string {
  const fact =
    "A rendelés leadásakor menő levél nem ment ki, ezért az ÁSZF és az elállási tájékoztató nincs a vevőnél.";
  // the queue sends it from any status; a resend would be a second letter
  if (order.placementLetterMissing === "queue")
    return `${fact} A Levélsablonok lapon, az „Elakadt webshop levelek” között tedd újra sorba.`;
  if (order.placementLetterMissing === "unknown")
    return `${fact} Előbb nézd meg a Levélsablonok lapon, az „Elakadt webshop levelek” között: ha ott van, tedd újra sorba, ha nincs ott, küldd el neki külön.`;
  return order.status.code === "pending_processing"
    ? `${fact} Küldd újra az értesítőt az előzményeknél, mielőtt továbblépteted.`
    : `${fact} Ebből az állapotból már nem küldhető újra, küldd el neki külön.`;
}

/** A státuszváltás levele; ha az OS előbb visszaigazolta a rendelést (`webshopConfirmsFirst`), a két levél sorsa külön mondat. */
export function statusChangeText(
  result: Pick<
    WebshopOrderStatusChangeResult,
    "mail" | "confirmation" | "stopped"
  >,
): string {
  if (!result.confirmation) return statusMailText(result.mail);
  const confirmation = `Visszaigazoló levél: ${statusMailText(result.confirmation)}`;
  return result.stopped
    ? confirmation
    : `${confirmation} A mostani állapot levele: ${statusMailText(result.mail)}`;
}

/** A státuszlevél sorsa egy mondatban (commerce #479 okai). */
export function statusMailText(mail: WebshopStatusMailOutcome): string {
  if (mail.sent) return "A vevő megkapta a státuszlevelet.";
  switch (mail.reason) {
    case "not_requested":
      return "A vevő nem kapott levelet (nem kérted).";
    case "mail_off":
      return "A webshop levélküldése ki van kapcsolva, a vevő nem kapott levelet.";
    case "no_mail_for_status":
      return "Ehhez az állapothoz nem tartozik levél.";
    case "no_email":
      return "A rendelésen nincs e-mail cím, a vevő nem kapott levelet.";
    case "already_sent":
      return "Ez a levél már korábban kiment.";
    case "shipped_mail_sent":
      return "A „Feladtuk” levél már kiment, ezért státuszlevél nem ment.";
    case "event_off":
      return "Ez a levél a beállításokban ki van kapcsolva, a vevő nem kapta meg.";
    case "queued":
      // no promise that it still goes: a lasting failure stands in the queue too, until somebody puts it back (barracuda 85608)
      return "A levél még nem ment ki, a webshop sorában áll. Ha elakadt, a Levélsablonok lapon, az „Elakadt webshop levelek” között látod, onnan tedd újra sorba.";
    case "failed":
      return "A levél küldése nem sikerült. Az „Értesítő újraküldése” gombbal megismételheted.";
    default:
      return `A levél nem ment ki (${mail.reason}).`;
  }
}

/** A szállítási mód cseréjének eredménye egy mondatban (kártya 0a14f739 C/2). */
export function methodChangeText(
  change: WebshopOrderMethodResult["change"],
): string {
  if (!change.changed) return "A szállítási mód nem változott.";
  const amount = formatMoney(Math.abs(change.difference), "HUF", {
    fractionDigits: 2,
  });
  if (change.difference <= 0)
    return change.difference < 0
      ? `A szállítási mód cserélve, a végösszeg ${amount} összeggel csökkent. Új fizetés nem kell.`
      : "A szállítási mód cserélve, a végösszeg nem változott.";
  if (!change.link)
    return `A szállítási mód cserélve, a végösszeg ${amount} összeggel nőtt.`;
  return change.link.sent
    ? `A szállítási mód cserélve, a végösszeg ${amount} összeggel nőtt. A vevő fizetési linket kapott a különbözetről.`
    : `A szállítási mód cserélve, a végösszeg ${amount} összeggel nőtt, de a fizetési link nem ment ki: a Fizetési link küldése gombbal küldheted.`;
}

/** Az „Értesítő újraküldése”: a legutóbbi státusz levelét küldi újra. */
function ResendStatusMail({ onResend }: { onResend: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mt-3 space-y-2">
      <PilotButton
        size="regular"
        variant="secondary"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          void onResend()
            .catch((cause: unknown) =>
              setError(
                cause instanceof Error
                  ? cause.message
                  : "Az újraküldés nem sikerült.",
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        Értesítő újraküldése
      </PilotButton>
      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The bank transfer of a canceled order (card 30372fb9): still to be sent back, or recorded as sent. */
function TransferRefundNotice({
  refund,
  money,
  today,
  canRecord,
  onSave,
}: {
  refund: NonNullable<WebshopOrderDetail["transferRefund"]>;
  money: (value: number) => string;
  today: string;
  canRecord: boolean;
  onSave: (refundedOn: string) => Promise<void>;
}) {
  const [recording, setRecording] = useState(false);
  if (!refund.available)
    return (
      <p className="text-sm text-pilot-amber-700">
        A visszautalás rögzítését a webshop még nem ismeri, ezért itt most nem
        jelölhető.
      </p>
    );
  if (refund.sent)
    return (
      <p className="text-sm text-pilot-green-700">
        Visszautaltuk: {money(refund.amount)} ·{" "}
        {formatDayHu(refund.sent.refundedOn)} · {refund.sent.by}
      </p>
    );
  return (
    <div className="space-y-2">
      <p className="text-sm text-pilot-amber-700">
        Visszautalandó: {money(refund.amount)}. Az utalást a bankban kell
        elindítani; itt azt rögzíted, hogy megtörtént.
      </p>
      {canRecord ? (
        <PilotButton
          size="regular"
          variant="secondary"
          onClick={() => setRecording(true)}
        >
          Visszautaltuk
        </PilotButton>
      ) : null}
      {recording ? (
        <TransferRefundDialog
          today={today}
          amount={money(refund.amount)}
          onClose={() => setRecording(false)}
          onSave={onSave}
        />
      ) : null}
    </div>
  );
}

/** A called-off order's sold gift cards that leave something to do (card b9a62a5c). Showing only: the card is switched off on its own page. */
function SoldGiftCardNotice({
  sold,
  money,
}: {
  sold: NonNullable<WebshopOrderDetail["soldGiftCards"]>;
  money: (value: number) => string;
}) {
  const spent = sold.cards.some((card) => card.spent > 0);
  const live = sold.cards.some((card) => card.live > 0);
  return (
    <div
      role="alert"
      data-testid="eladott-ajandekkartya"
      className="mb-3 space-y-1 rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
    >
      {sold.cards.map((card) => (
        <p key={card.last4}>
          {`A rendelésen eladott ajándékkártyával (…${card.last4}) `}
          {[
            card.spent > 0
              ? `már fizettek ${money(card.spent)} összeget`
              : null,
            card.live > 0
              ? `még lehet fizetni, ${money(card.live)} van rajta`
              : null,
          ]
            .filter(Boolean)
            .join(", és ")}
          .
        </p>
      ))}
      {spent ? (
        <p>
          A rendelés nem él, ezért az elköltött összeget kézzel kell rendezni a
          vevővel. Ha megtörtént, írd be a belső megjegyzésbe: ez a jel itt
          marad.
        </p>
      ) : null}
      {live ? (
        <p>
          Az élő kártyát ki kell kapcsolni az{" "}
          <Link href="/webshop/ajandekkartyak" className="underline">
            Ajándékkártyák
          </Link>{" "}
          lapon. Ha neked nem nyílik meg, szólj annak, aki a beállításokat
          kezeli.
        </p>
      ) : null}
      {sold.unknown === "unreadable" ? (
        <p>
          Ez a rendelés ajándékkártyát adott el, és a webshopból most nem
          olvasható, hogy él-e még, vagy fizettek-e vele. Nyisd meg később újra.
        </p>
      ) : null}
      {sold.unknown === "unlisted" ? (
        <p>
          Ez a rendelés ajándékkártyát adott el, de a webshop már csak az újabb
          kártyákat listázza, ezért itt nem látszik mindegyik állapota.
        </p>
      ) : null}
    </div>
  );
}

/**
 * A KÉZI VISSZATÉRÍTÉS TEENDŐJE (kártya de520d71). Ha a rendelés NINCS lemondva a webshopban (`shopCancelled === false`: a feladott
 * csomag miatt nem lehetett), a webshop adminja visszatérít. Ha LE VAN mondva, a webshop elutasítja a visszatérítést, ezért oda nem
 * küldünk senkit; ugyanez az út megy, ha nem tudjuk, mert az mindkét esetben járható. Vegyes kosárnál (két rendelés, egy fizetés) a
 * Stripe irányítópultját nem ajánljuk: onnan a webshop nem tudja, melyik rendelésé a pénz.
 */
function manualRefundAdvice(
  refund: NonNullable<WebshopOrderDetail["manualRefund"]>,
  mixed: boolean,
): string {
  const inShop = refund.shopCancelled === false;
  const cancelled = refund.shopCancelled
    ? "A rendelés le van mondva a webshopban, ezért a webshop adminjából nem téríthető vissza."
    : null;
  const happened = refund.refundReturned
    ? ["A visszatérítést a bank visszaküldte, a pénz nálunk van.", cancelled]
    : inShop
      ? [
          "A sikertelen lezáráskor a pont és az ajándékkártya visszajárt, de a kártyán rögzített összeget a rendszer nem térítette vissza (a feladott csomag miatt a rendelés nem mondható le).",
        ]
      : [cancelled, "A kártyán rögzített összeg nem ment vissza a vevőnek."];
  // a refund the bank sent back is not tried again from the shop's admin, canceled or not
  const todo =
    inShop && !refund.refundReturned
      ? [
          "Térítsd vissza a kártyás összeget a webshop adminjában: onnan megy a Stripe-ba, és a jelzés is onnan tűnik el.",
          mixed
            ? "Ez a rendelés egy közös fizetés egyik fele, ezért a Stripe irányítópultján ne téríts vissza: onnan a webshop nem tudja, melyik rendelésé a pénz. Ha az adminból nem megy, utald vissza, és rögzítsd a „Visszatérítve” gombbal."
            : "Ha a Stripe irányítópultján térítetted vissza, azt a webshop nem látja: rögzítsd a „Visszatérítve” gombbal.",
        ]
      : [
          mixed
            ? "Térítsd vissza átutalással (két rendelés közös fizetése: a Stripe-ban indított visszatérítésből a webshop nem tudja, melyik rendelésé a pénz), utána rögzítsd a „Visszatérítve” gombbal."
            : "Térítsd vissza a Stripe irányítópultján vagy átutalással, utána rögzítsd a „Visszatérítve” gombbal.",
        ];
  return [
    ...happened,
    refund.notedBefore
      ? "Ezt korábban már jeleztük: előbb nézd meg, nem ment-e vissza azóta átutalással. Ha visszament, elég rögzítened a „Visszatérítve” gombbal."
      : null,
    ...todo,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * A KÉZI KÁRTYA-VISSZATÉRÍTÉS JELZÉSE ÉS RENDEZÉSE (kártyák 527ba41e, abf3f8f4). A jelzés eltűnik, ha a visszatérítés a webshopon át
 * megtörtént; a Stripe irányítópultján indítottat a webshop nem látja, ezért a „Visszatérítve” gombbal rögzíti valaki, hogy elvégezte
 * (a webshop a nevét és az időt a rendelés nyomára írja). Rendezve: ki és mikor áll a jelzés helyén, a nyom megmarad.
 */
function ManualRefundNotice({
  refund,
  money,
  mixed,
  canManage,
  onSettle,
}: {
  refund: NonNullable<WebshopOrderDetail["manualRefund"]>;
  mixed: boolean;
  money: (value: number) => string;
  canManage: boolean;
  onSettle: (note: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const inShop = refund.shopCancelled === false;
  if (refund.settled) {
    return (
      <p
        data-testid="manual-refund-settled"
        className="rounded-lg bg-pilot-grey-50 p-3 text-sm text-pilot-grey-700"
      >
        Kézi visszatérítés rendezve ({money(refund.amount)}):{" "}
        {refund.settled.by || "ismeretlen"},{" "}
        {LONG_DATE.format(new Date(refund.settled.at))}
        {refund.settled.note ? ` (${refund.settled.note})` : ""}.{" "}
        {inShop ? "A sikertelen lezárás nyoma megmarad." : "A nyoma megmarad."}
      </p>
    );
  }
  const settle = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await onSettle(note);
      setOpen(false);
      setNote("");
    } catch (error) {
      setFailure(
        error instanceof Error && error.message
          ? error.message
          : "A rendezés nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <p
        role="alert"
        data-testid="manual-refund-notice"
        className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
      >
        Kézi visszatérítés kell: {money(refund.amount)}.{" "}
        {manualRefundAdvice(refund, mixed)}
      </p>
      {canManage && !open ? (
        <PilotButton
          size="regular"
          variant="secondary"
          onClick={() => setOpen(true)}
        >
          Visszatérítve
        </PilotButton>
      ) : null}
      {canManage && open ? (
        <div className="space-y-2 rounded-lg border border-pilot-grey-200 p-3">
          <p className="text-sm text-pilot-grey-700">
            Biztosan elvégezted a {inShop ? "kártyás " : ""}visszatérítést? A
            rögzítés a jelzést lezárja, és a nevedet meg az időt a rendelés
            nyomára írja.
          </p>
          <label className="block text-sm">
            Megjegyzés (nem kötelező)
            <input
              type="text"
              value={note}
              maxLength={WEBSHOP_MANUAL_REFUND_NOTE_MAX}
              onChange={(event) => setNote(event.target.value)}
              className="mt-1 w-full rounded-lg border border-pilot-grey-500 px-3 py-2"
              data-testid="manual-refund-note"
            />
          </label>
          {failure ? (
            <p
              role="alert"
              data-testid="manual-refund-failure"
              className="text-sm text-pilot-red-700"
            >
              {failure}
            </p>
          ) : null}
          <div className="flex gap-2">
            <PilotButton
              size="regular"
              disabled={busy}
              onClick={() => void settle()}
            >
              {busy ? "Folyamatban…" : "Rögzítem"}
            </PilotButton>
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setFailure(null);
              }}
            >
              Mégse
            </PilotButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A KÁRTYÁS FIZETÉS ÚTJA A FIZETÉS KÁRTYÁN (lejáró zárolás, Balázs döntése
 * 2026-10-05): az állapot, a zárolás lejáratának jelzése az 5. naptól, a
 * „Csúszik a szállítás” (a zárolás feloldása) és a „Fizetési link küldése”.
 * Mindkét gomb párbeszédet nyit, a „Vevő értesítése” jelölővel.
 */
function CardPaymentSection({
  order,
  card,
  canManage,
  money,
  onRelease,
  onSendLink,
}: {
  order: WebshopOrderDetail;
  card: WebshopOrderCardPayment;
  canManage: boolean;
  money: (value: number) => string;
  onRelease: (notifyCustomer: boolean) => Promise<string>;
  onSendLink: (notifyCustomer: boolean) => Promise<string>;
}) {
  const [open, setOpen] = useState<"release" | "link" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const when = (iso: string) => LONG_DATE.format(new Date(iso));
  return (
    <div className="space-y-3 border-t border-pilot-grey-100 pt-3">
      <Field label="Kártyás fizetés">
        {webshopCardPaymentLabel(card, order.payment?.state)}
      </Field>
      {card.holdWarning && card.holdExpiresAt ? (
        <p
          role="alert"
          className={`rounded-lg p-3 text-sm ${card.holdWarning === "expired" ? "bg-pilot-red-50 text-pilot-red-700" : "bg-pilot-amber-50 text-pilot-amber-700"}`}
        >
          {card.holdWarning === "expired"
            ? `A kártyás zárolás lejárt (${when(card.holdExpiresAt)}). Küldj fizetési linket, ha az áru megérkezett.`
            : `A kártyás zárolás 2 napon belül lejár (${when(card.holdExpiresAt)}). Ha a szállítás csúszik, oldd fel, és áruérkezéskor küldj fizetési linket.`}
        </p>
      ) : card.holdExpiresAt ? (
        <Field label="Zárolás lejár">{when(card.holdExpiresAt)}</Field>
      ) : null}
      {card.link ? (
        <div className="grid grid-cols-2 gap-4">
          <Field label="Link elküldve">{when(card.link.sentAt)}</Field>
          <Field label="Link lejár">{when(card.link.expiresAt)}</Field>
          <Field label="Link összege">{money(card.link.amount)}</Field>
          {card.link.remindedAt ? (
            <Field label="Emlékeztető">{when(card.link.remindedAt)}</Field>
          ) : null}
          <Field
            label="Fizetési link"
            action={
              <CopyButton
                value={card.link.url}
                label="Fizetési link másolása"
              />
            }
          >
            <span className="break-all text-xs text-pilot-grey-600">
              {card.link.url}
            </span>
          </Field>
        </div>
      ) : null}
      {card.due ? (
        <Field
          label={
            card.due.reason === "difference"
              ? "Különbözet, fizetendő"
              : "Fizetendő linken"
          }
        >
          {money(card.due.amount)}
        </Field>
      ) : null}
      {card.paidAt ? (
        <Field label="Kifizetve">{when(card.paidAt)}</Field>
      ) : null}
      {canManage && (card.canRelease || card.canSendLink) ? (
        <div className="flex flex-wrap gap-2">
          {card.canRelease ? (
            <PilotButton
              size="regular"
              variant="secondary"
              onClick={() => setOpen("release")}
            >
              Csúszik a szállítás
            </PilotButton>
          ) : null}
          {card.canSendLink ? (
            <PilotButton
              size="regular"
              variant="primary"
              onClick={() => setOpen("link")}
            >
              Fizetési link küldése
            </PilotButton>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-pilot-grey-700">
          {notice}
        </p>
      ) : null}
      {open ? (
        <PaymentActionDialog
          title={
            open === "release" ? "Csúszik a szállítás" : "Fizetési link küldése"
          }
          confirmLabel={
            open === "release" ? "Zárolás feloldása" : "Link küldése"
          }
          danger={open === "release"}
          text={
            open === "release"
              ? `A kártyás zárolás (${payment(order, money)}) feloldódik, a vevő kártyáját nem terheljük. Áruérkezéskor fizetési linket küldünk.`
              : card.due?.reason === "difference"
                ? `A link az utólag hozzáadott tétel különbözetére szól: ${money(card.due.amount)}. A kártyás zárolás megmarad, a Kiszállításkor vonódik le.`
                : `A link a rendelés mostani végösszegére szól: ${money(card.due?.amount ?? order.totals.total)}. Ha tétel kiesett, előbb azt módosítsd.`
          }
          onClose={() => setOpen(null)}
          onConfirm={async (notify) => {
            setNotice(
              await (open === "release"
                ? onRelease(notify)
                : onSendLink(notify)),
            );
          }}
        />
      ) : null}
    </div>
  );
}

const payment = (
  order: WebshopOrderDetail,
  money: (value: number) => string,
) =>
  order.payment?.authorized != null
    ? money(order.payment.authorized)
    : "a zárolt összeg";

function PaymentActionDialog({
  title,
  confirmLabel,
  danger,
  text,
  onClose,
  onConfirm,
}: {
  title: string;
  confirmLabel: string;
  danger: boolean;
  text: string;
  onClose: () => void;
  onConfirm: (notifyCustomer: boolean) => Promise<void>;
}) {
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <PilotDialog open onClose={busy ? () => undefined : onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="space-y-4 p-5"
      >
        <h2 className="text-base font-semibold text-pilot-grey-900">{title}</h2>
        <p className="text-sm text-pilot-grey-700">{text}</p>
        <label className="flex items-center gap-2 text-sm text-pilot-grey-700">
          <input
            type="checkbox"
            checked={notify}
            onChange={(event) => setNotify(event.target.checked)}
          />
          Vevő értesítése
        </label>
        {error ? (
          <p
            role="alert"
            className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
          >
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Mégse
          </PilotButton>
          <PilotButton
            size="regular"
            variant={danger ? "danger" : "primary"}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              void onConfirm(notify)
                .then(onClose)
                .catch((cause: unknown) =>
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "A művelet nem sikerült.",
                  ),
                )
                .finally(() => setBusy(false));
            }}
          >
            {confirmLabel}
          </PilotButton>
        </div>
      </div>
    </PilotDialog>
  );
}

const EMPTY_ADDRESS: Omit<WebshopOrderAddressInput, "kind"> = {
  lastName: "",
  firstName: "",
  company: null,
  taxNumber: null,
  postalCode: "",
  city: "",
  line1: "",
  line2: null,
  phone: null,
  countryCode: "HU",
};

/** The parcel's carrier in the page's sentences. */
const PARCEL_CARRIER: Record<
  "FOXPOST" | "GLS" | "MPL",
  { name: string; title: string; who: string; where: string; page: string }
> = {
  MPL: {
    name: "MPL",
    title: "az MPL",
    who: "A Posta",
    where: "a Postánál",
    page: "a Posta felületén",
  },
  GLS: {
    name: "GLS",
    title: "a GLS",
    who: "A GLS",
    where: "a GLS-nél",
    page: "a GLS felületén",
  },
  FOXPOST: {
    name: "Foxpost",
    title: "a Foxpost",
    who: "A Foxpost",
    where: "a Foxpostnál",
    page: "a Foxpost felületén",
  },
};

/** Ezekben az állapotokban adható fel csomag (a szerver is így dönt). */
const PARCEL_STATUSES: readonly (WebshopOrderStatus | null)[] = [
  "confirmed",
  "stocking",
  "out_for_delivery",
];

/** A „Feladtuk” levél sorsa egy mondatban. */
export function noticeText(notice: WebshopShippingNoticeOutcome): string {
  if (notice.sent) return "A vevő megkapta a „Feladtuk a csomagodat” levelet.";
  switch (notice.reason) {
    case "stub":
      return "Teszt-csomag: a vevő nem kap levelet róla.";
    case "mail_off":
      return "A webshop levélküldése ki van kapcsolva, a vevő nem kapott levelet.";
    case "no_email":
      return "A rendelésen nincs e-mail cím, a vevő nem kapott levelet.";
    case "already_sent":
      return "A „Feladtuk” levél már korábban kiment.";
    case "failed":
      return "A csomag létrejött, de a webshop nem volt elérhető, a levél nem ment ki.";
    case "carrier_not_supported":
      return "A csomag létrejött. A webshop „Feladtuk” levele ezt a szállítót még nem ismeri, a vevő nem kapott levelet.";
    default:
      return `A levél nem ment ki (${notice.reason}).`;
  }
}

/**
 * A CSOMAG A SZÁLLÍTÁS KÁRTYÁN (Rendelések, 5. PR). Előbb a számla; utána
 * „Csomag feladása” (Foxpostnál mérettel), majd a csomagszám és a címke. Ha a
 * létrehozás kimenete bizonytalan, új csomag csak kifejezett feloldás után
 * indítható, és a gomb megmondja, mit kell előtte megnézni.
 */
/**
 * A CSOMAGKÖVETÉS (a prompt 7. pontja): a szállító utolsó állapota, frissítés,
 * és ha a nyilvános követő oldal címe be van állítva, egy link oda. A cím nincs
 * kitalálva (acrobot 26620): beállítás nélkül nincs link.
 */
function ParcelTrackingField({
  trackingUrl,
  load,
}: {
  trackingUrl: string | null;
  load: () => Promise<WebshopParcelTracking>;
}) {
  const [tracking, setTracking] = useState<WebshopParcelTracking | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    setBusy(true);
    setError(null);
    void load()
      .then(setTracking)
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A szállító állapota most nem kérdezhető le.",
        ),
      )
      .finally(() => setBusy(false));
  }, [load]);
  useEffect(() => {
    refresh();
  }, [refresh]);
  const last = tracking?.events[0] ?? null;
  return (
    <Field
      label="Csomagkövetés"
      action={
        <span className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Csomagkövetés frissítése"
            title="Csomagkövetés frissítése"
            disabled={busy}
            onClick={refresh}
            className="rounded-md p-1 text-pilot-grey-500 transition-colors hover:text-pilot-accent-warm-text disabled:opacity-40"
          >
            <Icon name="refresh" size={16} />
          </button>
          {trackingUrl ? (
            <a
              href={trackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Követés a szállító oldalán"
              title="Követés a szállító oldalán"
              className="rounded-md p-1 text-pilot-grey-500 transition-colors hover:text-pilot-accent-warm-text"
            >
              <Icon name="external-link" size={16} />
            </a>
          ) : null}
        </span>
      }
    >
      {error ? (
        <span className="text-pilot-red-700">{error}</span>
      ) : busy && !tracking ? (
        <span className="text-pilot-grey-500">Lekérdezés…</span>
      ) : last ? (
        <span>
          {last.text || last.status}
          {last.at ? (
            <span className="block text-xs text-pilot-grey-500">
              {TIME.format(new Date(last.at))}
            </span>
          ) : null}
        </span>
      ) : (
        <span className="text-pilot-grey-500">
          A szállítónál még nincs állapot.
        </span>
      )}
    </Field>
  );
}

function ParcelSection({
  order,
  canManage,
  onCreate,
  onLabel,
  onCancel,
  onRelease,
  onTracking,
}: {
  order: WebshopOrderDetail;
  canManage: boolean;
  onTracking: () => Promise<WebshopParcelTracking>;
  onCreate: (
    size: WebshopParcelSize | undefined,
    weightKg?: number,
  ) => Promise<WebshopShippingNoticeOutcome>;
  onLabel: () => Promise<void>;
  /**
   * The parcel with this number, cancelled at the carrier, or (`atCarrier`) already deleted on the carrier's own page.
   * `true`: the customer still sees the cancelled number.
   */
  onCancel: (parcelNumber: string, atCarrier: boolean) => Promise<boolean>;
  onRelease: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // the question's own parcel: a page refreshed behind it must not turn the answer onto another one
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [deletedThere, setDeletedThere] = useState<string | null>(null);
  const [checkedThere, setCheckedThere] = useState(false);
  const [size, setSize] = useState("");
  // MPL (card 0588e52b): the Posta needs the weight and an MPL size, both before the parcel goes
  const [weight, setWeight] = useState("");
  // the order is over: no new parcel is made for it, and none is promised
  const orderOver =
    !!order.cancelled || order.status.code === "closed_unsuccessfully";
  // the customer has it: a GLS or Foxpost parcel is not cancelled any more (the server refuses it too)
  const finished = !order.cancelled && order.status.code === "closed";
  const mpl = order.shipping.carrier === "MPL";
  const weightKg = Number(weight.replace(",", "."));
  const mplReady =
    !mpl ||
    (!!size &&
      Number.isFinite(weightKg) &&
      weightKg >= WEBSHOP_MPL_WEIGHT_MIN_KG &&
      weightKg <= WEBSHOP_MPL_WEIGHT_MAX_KG);
  const parcel = order.parcel;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A művelet nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };
  const cancelled = (what: string, numberLeft: boolean) =>
    setNotice(
      [
        what,
        orderOver ? "" : "Új csomag adható fel.",
        numberLeft
          ? "A webshop ezt nem vette át, ezért a vevő a rendelése lapján még a törölt csomagszámot látja."
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
  const canCreate =
    canManage &&
    !order.cancelled &&
    !parcel &&
    !!order.invoiceNumber &&
    PARCEL_STATUSES.includes(order.status.code) &&
    order.dispatchPreview?.ready !== false;
  const codDue = order.dispatchPreview?.codHuf ?? null;
  return (
    <div className="space-y-3">
      {parcel?.parcelNumber ? (
        <>
          <Field
            label="Csomagszám"
            action={
              <CopyButton
                value={parcel.parcelNumber}
                label="Csomagszám másolása"
              />
            }
          >
            {parcel.parcelNumber}
            {parcel.stub ? (
              <span className="ml-2 rounded-full bg-pilot-amber-50 px-2 py-0.5 text-xs font-medium text-pilot-amber-700">
                Teszt-csomag
              </span>
            ) : null}
          </Field>
          {parcel.codHuf ? (
            <Field label="Utánvét">
              {formatMoney(parcel.codHuf, "HUF", { fractionDigits: 2 })}
            </Field>
          ) : null}
          <ParcelTrackingField
            trackingUrl={parcel.trackingUrl}
            load={onTracking}
          />
          {canManage ? (
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={busy}
              onClick={() => void run(onLabel)}
            >
              Címke nyomtatása
            </PilotButton>
          ) : null}
          {parcel.dayClosedAt ? (
            <p className="text-xs text-pilot-grey-500">
              Az MPL napi zárása lezárta ({formatDateTimeHu(parcel.dayClosedAt)}
              ): már nem törölhető.
            </p>
          ) : canManage && (parcel.carrier === "MPL" || !finished) ? (
            // MPL until the day's close (card 0588e52b), GLS and Foxpost until the parcel moves: the server asks the carrier (c66f0758)
            <div className="flex flex-wrap gap-2">
              <PilotButton
                size="regular"
                variant="secondary"
                disabled={busy}
                onClick={() => setCancelling(parcel.parcelNumber)}
              >
                Csomag törlése
              </PilotButton>
              {parcel.carrier === "MPL" ? null : (
                <PilotButton
                  size="regular"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setCheckedThere(false);
                    setDeletedThere(parcel.parcelNumber);
                  }}
                >
                  Már törölték a szállítónál
                </PilotButton>
              )}
            </div>
          ) : null}
          <ConfirmDialog
            open={cancelling !== null}
            title={`Törlöd ${PARCEL_CARRIER[parcel.carrier].title}-csomagot?`}
            consequence={`${PARCEL_CARRIER[parcel.carrier].who} törli a(z) ${cancelling} számú csomagot, a címkéje nem használható tovább. ${
              parcel.carrier === "MPL"
                ? ""
                : "Ha a csomag már elindult, nem törlődik. "
            }Ha a vevő már megkapta a „Feladtuk” levelet, abban ez a szám áll.`}
            recovery={
              orderOver
                ? "A törlés nem vonható vissza. A rendelés nem teljesül, új csomag nem adható fel hozzá."
                : "A törlés nem vonható vissza, de a rendeléshez új csomag adható fel, új számmal; arról a vevő új levelet kap."
            }
            confirmLabel="Csomag törlése"
            busy={busy}
            onConfirm={() =>
              void run(async () => {
                const number = cancelling!;
                setCancelling(null);
                cancelled(
                  "A csomagot töröltük.",
                  await onCancel(number, false),
                );
              })
            }
            onCancel={() => setCancelling(null)}
          />
          <ConfirmDialog
            open={deletedThere !== null}
            title={`Már törölték ${PARCEL_CARRIER[parcel.carrier].where}?`}
            consequence={`A(z) ${deletedThere} számú csomag itt is töröltnek számít, a szállítónál most semmi nem törlődik. Ha ott mégis él, két csomag mehet ugyanarra a rendelésre.`}
            recovery="A jelzés nem vonható vissza. Előbb megkérdezzük a szállítót: ha szerinte a csomag még megvan, nem történik semmi."
            confirmLabel="Törölve van a szállítónál"
            busy={busy}
            confirmDisabled={!checkedThere}
            initialFocus="cancel"
            beforeActions={
              <label className="flex items-start gap-2 text-sm text-pilot-grey-800">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={checkedThere}
                  onChange={(event) => setCheckedThere(event.target.checked)}
                />
                Megnéztem {PARCEL_CARRIER[parcel.carrier].page}, és ez a
                csomagszám ott törölt.
              </label>
            }
            onConfirm={() =>
              void run(async () => {
                const number = deletedThere!;
                setDeletedThere(null);
                cancelled(
                  "A csomag itt is töröltnek számít.",
                  await onCancel(number, true),
                );
              })
            }
            onCancel={() => setDeletedThere(null)}
          />
        </>
      ) : parcel ? (
        <>
          <p className="text-sm text-pilot-amber-700">
            A csomag létrehozása folyamatban van, vagy az eredménye bizonytalan:
            a szállítónál létrejöhetett. Frissítsd az oldalt egy perc múlva.
          </p>
          {canManage ? (
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={busy}
              onClick={() => void run(onRelease)}
            >
              Létrehozás újraengedése
            </PilotButton>
          ) : null}
          {canManage ? (
            <p className="text-xs text-pilot-grey-500">
              Csak akkor engedd újra, ha a szállító felületén megnézted, hogy
              nem jött létre csomag.
            </p>
          ) : null}
        </>
      ) : orderOver ? (
        // no parcel for an order that is over, so no button and no „issue the invoice first” (card cc4a8ccb)
        <p className="text-xs text-pilot-grey-500">
          A rendelés nem teljesül, csomag nem adható fel.
        </p>
      ) : !order.invoiceNumber || order.dispatchPreview?.ready === false ? (
        /*
          A GOMB OTT ÁLL, LETILTVA, ÉS MEGMONDJA, MIÉRT (a prompt 6. pontja):
          előbb számla, és a feladáshoz kellő adat (név, telefon, cím, pont)
          a feladás előtt kiderül, nem a szállító hibájából.
        */
        <div className="space-y-2">
          {canManage ? (
            <PilotButton
              size="regular"
              variant="primary"
              disabled
              title={
                !order.invoiceNumber
                  ? "Előbb állítsd ki a számlát"
                  : (order.dispatchPreview?.reason ?? undefined)
              }
            >
              Csomag feladása
            </PilotButton>
          ) : null}
          <p className="text-xs text-pilot-grey-500">
            {!order.invoiceNumber
              ? "Előbb állítsd ki a számlát, utána adható fel a csomag."
              : order.dispatchPreview?.reason}
          </p>
        </div>
      ) : canCreate ? (
        <div className="flex flex-wrap items-end gap-2">
          {mpl ? (
            <>
              <label className="text-xs text-pilot-grey-600">
                Méret
                <PilotSelect
                  chevron
                  aria-label="Csomagméret"
                  value={size}
                  onChange={setSize}
                  className="mt-1 [&_select]:h-10"
                >
                  <option value="">Válassz</option>
                  {WEBSHOP_MPL_PARCEL_SIZES.map((option) => (
                    <option key={option} value={option}>
                      {option.toUpperCase()}
                    </option>
                  ))}
                </PilotSelect>
              </label>
              <label className="text-xs text-pilot-grey-600">
                Súly (kg)
                <input
                  aria-label="Csomag súlya kilogrammban"
                  inputMode="decimal"
                  value={weight}
                  onChange={(event) => setWeight(event.target.value)}
                  className="mt-1 block h-10 w-24 rounded-lg border border-pilot-grey-500 px-3 text-sm"
                />
              </label>
            </>
          ) : null}
          {codDue !== null ? (
            <p className="w-full text-sm text-pilot-grey-700">
              Utánvét a csomagon:{" "}
              <span className="font-semibold">
                {formatMoney(codDue, "HUF", { fractionDigits: 2 })}
              </span>
            </p>
          ) : null}
          <PilotButton
            size="regular"
            variant="primary"
            disabled={busy || !mplReady}
            title={
              mplReady
                ? undefined
                : `Add meg a méretet és a súlyt (${WEBSHOP_MPL_WEIGHT_MIN_KG}–${WEBSHOP_MPL_WEIGHT_MAX_KG} kg)`
            }
            onClick={() =>
              void run(async () => {
                const outcome = await onCreate(
                  (size || undefined) as WebshopParcelSize | undefined,
                  mpl ? weightKg : undefined,
                );
                setNotice(noticeText(outcome));
              })
            }
          >
            {busy ? "Feladás…" : "Csomag feladása"}
          </PilotButton>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-pilot-grey-700">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

function OrderBody({
  order,
  now,
  canManage,
  canOverrideShipping,
  canIssue,
  testIssuer,
  canSendProforma,
  canRecordTransfer,
  onSendProforma,
  onSwitchToTransfer,
  onProformaSummary,
  onRecordTransfer,
  onRecordBalance,
  onSyncTransferToShop,
  onChangeStatus,
  mailNotice,
  stoppedStep,
  onResendStatusMail,
  onIssueInvoice,
  invoiceMail,
  onInvoiceSummary,
  onSyncBuyer,
  onIssueAdvanceInvoice,
  onIssueFinalInvoice,
  onFinalInvoiceSummary,
  onAdvanceInvoiceSummary,
  onIssueDeliveryNote,
  onOpenPdf,
  onCreateParcel,
  onParcelLabel,
  onCancelParcel,
  onReleaseParcel,
  onParcelTracking,
  onEditLine,
  onAddLine,
  onAddCustomLine,
  onSearchVariants,
  onReleaseHold,
  onSettleManualRefund,
  onSettleSignal,
  onReopenSignal,
  onSettleSentBack,
  onReopenSentBack,
  onRecordTransferRefund,
  onSendPaymentLink,
  onUpdateAddress,
  onSaveNote,
  onChangePoint,
  onSplit,
  onLoadShippingOptions,
  onSearchMethodPoints,
  onChangeMethod,
  onSaveNotes,
  loyaltyApi,
  onSearchPoints,
}: {
  order: WebshopOrderDetail;
  now: number;
  canManage: boolean;
  canOverrideShipping: boolean;
  canIssue: boolean;
  /** The server issues through the stub: the confirm windows say so in every state (barracuda 76010). */
  testIssuer: boolean;
  canSendProforma: boolean;
  canRecordTransfer: boolean;
  onSendProforma: (
    confirmation: BillingIssueConfirmation | undefined,
    advance: ProformaAdvanceSend | undefined,
    press: ProformaPress,
  ) => Promise<void>;
  /** Átállítás előre utalásra (kártya d31a66a3). */
  onSwitchToTransfer: () => Promise<void>;
  onProformaSummary: (
    advance?: WebshopProformaAdvance,
  ) => Promise<WebshopProformaSummary>;
  onRecordTransfer: (input: WebshopTransferReceiptInput) => Promise<void>;
  /** „Hátralék beérkezett” (d31a66a3, S3). */
  onRecordBalance: (input: WebshopTransferReceiptInput) => Promise<void>;
  onSyncTransferToShop: () => Promise<void>;
  onChangeStatus: (
    status: WebshopOrderStatus,
    notifyCustomer: boolean,
    overrideReason?: string,
    personalDelivery?: boolean,
    pickup?: PickupCloseInput,
  ) => Promise<void>;
  mailNotice: string | null;
  stoppedStep: string | null;
  onResendStatusMail: () => Promise<void>;
  onIssueInvoice: (confirmation: WebshopInvoiceConfirmation) => Promise<void>;
  invoiceMail: WebshopInvoiceIssueResult<WebshopOrderDetail>["mail"];
  onInvoiceSummary: (
    paymentMethod?: string | null,
  ) => Promise<WebshopInvoiceSummary>;
  /** "Partner frissítése a rendelés adataival" (75969). */
  onSyncBuyer: () => Promise<void>;
  onIssueAdvanceInvoice: (
    confirmation: WebshopInvoiceConfirmation,
  ) => Promise<void>;
  /** The final invoice on the balance (d31a66a3, S4): the same window, its own draft. */
  onIssueFinalInvoice: (
    confirmation: WebshopInvoiceConfirmation,
  ) => Promise<void>;
  onFinalInvoiceSummary: () => Promise<WebshopInvoiceSummary>;
  onAdvanceInvoiceSummary: () => Promise<WebshopInvoiceSummary>;
  onIssueDeliveryNote: () => Promise<void>;
  onOpenPdf: (documentId: string) => Promise<void>;
  onCreateParcel: (
    size: WebshopParcelSize | undefined,
  ) => Promise<WebshopShippingNoticeOutcome>;
  onParcelLabel: () => Promise<void>;
  onCancelParcel: (
    parcelNumber: string,
    atCarrier: boolean,
  ) => Promise<boolean>;
  onReleaseParcel: () => Promise<void>;
  onParcelTracking: () => Promise<WebshopParcelTracking>;
  onEditLine: (itemId: string, edit: WebshopOrderLineEdit) => Promise<void>;
  onAddLine: (line: WebshopOrderLineAdd) => Promise<void>;
  onAddCustomLine: (line: WebshopOrderCustomLineAdd) => Promise<void>;
  onSearchVariants: (query: string) => Promise<WebshopVariantOption[]>;
  onReleaseHold: (notifyCustomer: boolean) => Promise<string>;
  /** „Visszatérítve” (kártya abf3f8f4): a kézi kártya-visszatérítés rendezése; a „ki” a szerveren a bejelentkezett felhasználó. */
  onSettleManualRefund: (note: string) => Promise<void>;
  onSettleSignal: (input: WebshopSignalSettleInput) => Promise<void>;
  onReopenSignal: (input: WebshopSignalRef) => Promise<void>;
  onSettleSentBack: (input: WebshopSentBackSettleInput) => Promise<void>;
  onReopenSentBack: (input: WebshopSentBackRef) => Promise<void>;
  onRecordTransferRefund: (input: WebshopTransferRefundInput) => Promise<void>;
  onSendPaymentLink: (notifyCustomer: boolean) => Promise<string>;
  onUpdateAddress: (input: WebshopOrderAddressInput) => Promise<void>;
  onSaveNote: (text: string) => Promise<void>;
  onChangePoint: (pointId: string) => Promise<void>;
  onSplit: (
    input: WebshopOrderSplitInput,
  ) => Promise<WebshopOrderSplitResult["created"]>;
  onLoadShippingOptions: () => Promise<WebshopShippingOptions>;
  onSearchMethodPoints: (
    optionId: string,
    query: string,
  ) => Promise<WebshopPickupPointSearch>;
  onChangeMethod: (input: WebshopOrderMethodInput) => Promise<void>;
  onSaveNotes: (input: WebshopOrderNotesInput) => Promise<void>;
  loyaltyApi: LoyaltyCardApi;
  onSearchPoints: (query: string) => Promise<WebshopPickupPointSearch>;
}) {
  const [statusOpen, setStatusOpen] = useState(false);
  const [invoiceAsked, setInvoiceAsked] = useState(0);
  const [splitOpen, setSplitOpen] = useState(false);
  // a sikeres bontás után a kijelölés is kiürül, a megszakított után marad
  const [splitDone, setSplitDone] = useState(false);
  const [editing, setEditing] = useState<
    | "billing"
    | "shipping"
    | "note"
    | "point"
    | "method"
    | "customerNote"
    | "carrierNote"
    | null
  >(null);
  const selection = useLineSelection(order.lines.map((line) => line.id));
  // nothing is captured on an order that was called off (card cc4a8ccb)
  const calledOff =
    !!order.cancelled || order.status.code === "closed_unsuccessfully";
  // the shop books a refund on cancel for a bank transfer too, though no money moved (card 30372fb9): until a person has
  // recorded it sent, the payment box does not say it was refunded
  const transferUnsent =
    !!order.transferRefund &&
    !(order.transferRefund.available && order.transferRefund.sent);
  // a webshopban lemondott rendelés is végállapot, akármit mond a tárolt státusza
  const terminal =
    !!order.cancelled ||
    (!!order.status.code && TERMINAL.includes(order.status.code));
  const tile = order.cancelled
    ? STATUS_TILE.closed_unsuccessfully
    : order.status.code
      ? STATUS_TILE[order.status.code]
      : null;
  const money = (value: number) =>
    formatMoney(value, order.currency, { fractionDigits: 2 });
  const payment = order.payment;
  return (
    <>
      <PageHeader
        title={orderNumber(order.displayId)}
        meta={
          <>
            <CopyButton
              value={String(order.displayId)}
              label="Rendelésszám másolása"
            />
            {order.status.label ? (
              <span
                className={`rounded-full px-3 py-1 text-xs font-semibold ${tile?.className ?? ""}`}
              >
                {order.status.label}
              </span>
            ) : (
              <span className="text-xs text-pilot-grey-500">Nincs státusz</span>
            )}
            {/* a teljes szélesség új sorba tördeli a leadás idejét a jelvények alá */}
            <p className="w-full text-sm text-pilot-grey-600">
              Leadva: {LONG_DATE.format(new Date(order.createdAt))}
              {order.status.changedAt ? (
                <>
                  {" · "}
                  <span
                    className={
                      order.status.stale
                        ? "font-medium text-pilot-amber-700"
                        : ""
                    }
                  >
                    ebben a státuszban:{" "}
                    {formatStatusAge(order.status.changedAt, now)}
                    {order.status.stale ? " (elavult)" : ""}
                  </span>
                </>
              ) : null}
              {order.confirmationMissing ? (
                <span
                  className="block font-medium text-pilot-red-700"
                  data-testid="nincs-visszaigazolva"
                >
                  {confirmationMissingText(order)}
                </span>
              ) : null}
              {order.placementLetterMissing &&
              !settledSignal(order, "placement_letter") ? (
                <span
                  className="block font-medium text-pilot-red-700"
                  data-testid="leadaskori-level"
                >
                  {placementLetterText(order)}
                </span>
              ) : null}
            </p>
          </>
        }
        actions={
          terminal ? (
            <span className="text-sm font-medium text-pilot-grey-600">
              Végállapot
            </span>
          ) : canManage && order.nextStatuses.length ? (
            <PilotButton
              size="regular"
              variant="secondary"
              onClick={() => setStatusOpen(true)}
            >
              Státusz módosítása
            </PilotButton>
          ) : null
        }
      />
      {/* csak nyitva van a DOM-ban: a PilotDialog zárva is renderel, és egy
          láthatatlan párbeszéd a képernyőolvasónak ott maradna */}
      {canManage && !terminal && statusOpen ? (
        <StatusDialog
          order={order}
          open={statusOpen}
          canOverrideShipping={canOverrideShipping}
          canIssue={canIssue && !order.cancelled}
          onIssueInvoice={() => {
            setStatusOpen(false);
            setInvoiceAsked((count) => count + 1);
          }}
          onClose={() => setStatusOpen(false)}
          onSubmit={onChangeStatus}
        />
      ) : null}

      {order.sentBackRefunds ? (
        <SentBackRefunds
          refunds={order.sentBackRefunds}
          money={money}
          canManage={canManage}
          onSettle={onSettleSentBack}
          onReopen={onReopenSentBack}
        />
      ) : null}

      {order.signals ? (
        <SignalsSection
          signals={order.signals}
          canManage={canManage}
          onSettle={onSettleSignal}
          onReopen={onReopenSignal}
        />
      ) : null}

      {stoppedStep ? (
        <p
          role="alert"
          data-testid="lepes-elmaradt"
          className="rounded-2xl border border-pilot-amber-100 bg-pilot-amber-50 px-5 py-3 text-sm text-pilot-grey-800"
        >
          {stoppedStep}
        </p>
      ) : null}

      <Card title="Feldolgozás">
        <ol
          className="grid grid-cols-1 gap-3 md:grid-cols-5"
          aria-label="Feldolgozási lépések"
        >
          {order.steps.map((step, index) => {
            const style = step.unsuccessful
              ? UNSUCCESSFUL_STEP
              : STEP_STYLE[step.state];
            const said = step.unsuccessful
              ? UNSUCCESSFUL_STEP.label
              : STEP_STATE_LABEL[step.state];
            const mark = step.unsuccessful
              ? UNSUCCESSFUL_STEP.mark
              : step.state === "done"
                ? "✓"
                : index + 1;
            return (
              <li
                key={step.key}
                aria-label={`${index + 1}. ${step.label}: ${said}`}
                className="rounded-xl border border-pilot-grey-200 p-3"
              >
                <span className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${style.circle}`}
                  >
                    {mark}
                  </span>
                  <span className="text-sm font-semibold text-pilot-grey-900">
                    {step.label}
                  </span>
                </span>
                <span className={`mt-2 block text-xs ${style.detail}`}>
                  {step.detail}
                </span>
              </li>
            );
          })}
        </ol>
      </Card>

      {order.relatedOrder ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-pilot-accent-warm-soft px-5 py-3">
          <p className="text-sm font-medium text-pilot-accent-warm-text">
            Kapcsolódó rendelés:{" "}
            {order.relatedOrder.displayId !== null
              ? orderNumber(order.relatedOrder.displayId)
              : "a pár"}{" "}
            ·{" "}
            {order.relatedOrder.role === "pickup"
              ? "bolti átvétel"
              : "a kiszállítandó fő rendelés"}
          </p>
          <Link
            href={`/webshop/rendelesek/${encodeURIComponent(order.relatedOrder.id)}`}
            className="rounded-lg border border-pilot-grey-200 bg-white px-3 py-1.5 text-sm font-medium text-pilot-grey-900 hover:border-pilot-accent-warm"
          >
            Megnyitás
          </Link>
        </div>
      ) : null}

      {order.split.unfinished ? (
        <UnfinishedSplitNotice
          unfinished={order.split.unfinished}
          allowed={order.splitEdit.allowed}
          onFinish={(unfinished) =>
            onSplit({
              requestId: unfinished.requestId,
              lines: unfinished.lines.map(({ itemId, quantity }) => ({
                itemId,
                quantity,
              })),
            })
          }
        />
      ) : null}

      {order.split.from || order.split.into.length ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl bg-pilot-accent-warm-soft px-5 py-3 text-sm font-medium text-pilot-accent-warm-text">
          {order.split.from ? (
            <span>
              Szétbontva ebből:{" "}
              <Link
                href={`/webshop/rendelesek/${encodeURIComponent(order.split.from.id)}`}
                className="underline"
              >
                {order.split.from.displayId !== null
                  ? orderNumber(order.split.from.displayId)
                  : "az eredeti rendelés"}
              </Link>
            </span>
          ) : null}
          {order.split.into.length ? (
            <span>
              Kibontott rendelés:{" "}
              {order.split.into.map((part, index) => (
                <span key={part.id}>
                  {index ? ", " : null}
                  <Link
                    href={`/webshop/rendelesek/${encodeURIComponent(part.id)}`}
                    className="underline"
                  >
                    {part.displayId !== null
                      ? orderNumber(part.displayId)
                      : "kapcsolt rendelés"}
                  </Link>
                </span>
              ))}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <Card title="Vevő">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field
                label="Név"
                action={
                  canManage ? (
                    <EditPencil
                      label="Név szerkesztése"
                      reason={order.addressEdit.shipping.reason}
                      onClick={() => setEditing("shipping")}
                    />
                  ) : null
                }
              >
                {order.customer.name ?? "—"}
              </Field>
              <Field
                label="E-mail"
                action={
                  order.customer.email ? (
                    <a
                      href={`mailto:${order.customer.email}`}
                      title="E-mail küldése"
                      aria-label="E-mail küldése"
                      className="text-pilot-grey-500 hover:text-pilot-accent-warm"
                    >
                      <Icon name="mail" size={16} />
                    </a>
                  ) : null
                }
              >
                <span className="break-all">{order.customer.email || "—"}</span>
              </Field>
              <Field
                label="Telefon"
                action={
                  order.customer.phone ? (
                    <a
                      href={`tel:${order.customer.phone.replace(/\s/g, "")}`}
                      title="Hívás"
                      aria-label="Hívás"
                      className="text-pilot-grey-500 hover:text-pilot-accent-warm"
                    >
                      <Icon name="phone" size={16} />
                    </a>
                  ) : null
                }
              >
                {order.customer.phone ?? "—"}
              </Field>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              {order.customer.isNew ? (
                <span className="rounded-full bg-pilot-accent-warm-soft px-3 py-1 text-xs font-medium text-pilot-accent-warm-text">
                  ★ új vásárló
                </span>
              ) : null}
              {order.customer.guest ? (
                <span className="rounded-full bg-pilot-grey-100 px-3 py-1 text-xs font-medium text-pilot-grey-700">
                  ⊘ regisztráció nélkül
                </span>
              ) : null}
              {order.customer.unsuccessfulOrderCount ? (
                <span className="rounded-full bg-pilot-red-50 px-3 py-1 text-xs font-medium text-pilot-red-700">
                  ↓{order.customer.unsuccessfulOrderCount} korábbi sikertelen
                  rendelés
                </span>
              ) : null}
              {order.customer.hasOtherOpenOrder ? (
                <span className="rounded-full bg-pilot-blue-50 px-3 py-1 text-xs font-medium text-pilot-blue-700">
                  + van másik nyitott rendelése
                </span>
              ) : null}
              {order.osCustomer ? (
                <Link
                  href={`/vevok?search=${encodeURIComponent(order.osCustomer.customerNumber)}`}
                  className="ml-auto rounded-lg border border-pilot-grey-200 bg-white px-3 py-1.5 text-sm font-medium text-pilot-grey-900 hover:border-pilot-accent-warm"
                >
                  Vevő adatlapja
                </Link>
              ) : null}
            </div>
          </Card>

          <Card title="Számlázási és szállítási adatok">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                label="Számlázási cím"
                action={
                  canManage ? (
                    <EditPencil
                      label="Számlázási cím szerkesztése"
                      reason={order.addressEdit.billing.reason}
                      onClick={() => setEditing("billing")}
                    />
                  ) : null
                }
              >
                <Address address={order.billingAddress} />
                <OrderTaxCheck
                  orderId={order.id}
                  taxNumber={order.billingAddress?.fields?.taxNumber ?? null}
                  company={order.billingAddress?.company ?? null}
                />
              </Field>
              <Field
                label="Szállítás"
                action={
                  canManage && !order.shipping.storePickup ? (
                    <EditPencil
                      label="Szállítási mód cseréje"
                      reason={order.methodEdit.reason}
                      onClick={() => setEditing("method")}
                    />
                  ) : null
                }
              >
                {glsDeliveryLabel({
                  method: order.shipping.method,
                  pointKind: order.shipping.pickupPoint?.kind ?? null,
                  hasPoint: !!order.shipping.pickupPoint,
                  storePickup: order.shipping.storePickup,
                }) ??
                  order.shipping.method ??
                  "—"}
                {order.shipping.pickupPoint?.type ? (
                  <span className="block text-pilot-grey-600">
                    {order.shipping.pickupPoint.type}
                  </span>
                ) : null}
              </Field>
              {order.shipping.pickupPoint ? (
                <>
                  <Field
                    label="Pont azonosító"
                    action={
                      order.shipping.pickupPoint.id ? (
                        <CopyButton
                          value={order.shipping.pickupPoint.id}
                          label="Pont azonosító másolása"
                        />
                      ) : null
                    }
                  >
                    {order.shipping.pickupPoint.id ?? "—"}
                  </Field>
                  <Field
                    label="Pont címe"
                    action={
                      canManage ? (
                        <EditPencil
                          label="Csomagpont cseréje"
                          reason={order.pointEdit.reason}
                          onClick={() => setEditing("point")}
                        />
                      ) : null
                    }
                  >
                    {order.shipping.pickupPoint.name}
                    {order.shipping.pickupPoint.address ? (
                      <span className="block text-pilot-grey-600">
                        {order.shipping.pickupPoint.address}
                      </span>
                    ) : null}
                  </Field>
                </>
              ) : !order.shipping.storePickup ? (
                <Field
                  label="Szállítási cím"
                  action={
                    canManage ? (
                      <EditPencil
                        label="Szállítási cím szerkesztése"
                        reason={order.addressEdit.shipping.reason}
                        onClick={() => setEditing("shipping")}
                      />
                    ) : null
                  }
                >
                  <Address address={order.shippingAddress} />
                </Field>
              ) : null}
            </div>
          </Card>

          <Card
            title="Tételek"
            action={
              selection.selectedIds.length ? (
                <button
                  type="button"
                  onClick={() => setSplitOpen(true)}
                  className="flex items-center gap-2 rounded-lg border border-pilot-accent-warm px-3 py-1 text-sm font-medium text-pilot-accent-warm-text"
                >
                  <ScissorsIcon />
                  Szétbontás
                </button>
              ) : null
            }
          >
            <OrderLinesTable
              order={order}
              money={money}
              canManage={canManage}
              selection={selection}
              onEdit={onEditLine}
              onAdd={onAddLine}
              onAddCustom={onAddCustomLine}
              onSearchVariants={onSearchVariants}
            />
            {splitOpen ? (
              <SplitDialog
                lines={order.lines.filter((line) =>
                  selection.selectedIds.includes(line.id),
                )}
                allLines={order.lines}
                reason={order.splitEdit.reason}
                onSplit={async (input) => {
                  const created = await onSplit(input);
                  setSplitDone(true);
                  return created;
                }}
                onClose={() => {
                  setSplitOpen(false);
                  if (splitDone) selection.clear();
                  setSplitDone(false);
                }}
              />
            ) : null}
            <div className="mt-4 flex flex-col-reverse gap-4 border-t border-pilot-grey-200 pt-4 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex flex-wrap gap-2">
                {!calledOff &&
                payment?.authorized != null &&
                payment.state === "AUTHORIZED" ? (
                  <>
                    <span className="rounded-full bg-pilot-blue-50 px-3 py-1 text-xs font-medium text-pilot-blue-700">
                      Zárolva: {money(payment.authorized)}
                    </span>
                    <span className="rounded-full bg-pilot-green-50 px-3 py-1 text-xs font-medium text-pilot-green-700">
                      Levonásra kerül: {money(payment.toCapture)}
                    </span>
                  </>
                ) : null}
              </div>
              <dl className="grid min-w-[240px] grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1 text-sm">
                <dt className="text-pilot-grey-500">Részösszeg</dt>
                <dd className="text-right">{money(order.totals.subtotal)}</dd>
                <dt className="text-pilot-grey-500">Kedvezmény</dt>
                <dd className="text-right">
                  {order.totals.discount > 0
                    ? `−${money(order.totals.discount)}`
                    : money(order.totals.discount)}
                </dd>
                <dt className="text-pilot-grey-500">Szállítási díj</dt>
                <dd className="text-right">{money(order.totals.shipping)}</dd>
                <dt className="text-pilot-grey-500">Utánvét kezelési díj</dt>
                <dd className="text-right">{money(order.totals.codFee)}</dd>
                {/* A JÓVÁÍRÁSOK (kártya e62a1a64): a beváltott pont és az ajándékkártya a végösszeget csökkenti, enélkül a sorok nem adják ki */}
                {order.totals.credits.map((credit) => (
                  <Fragment key={credit.id}>
                    <dt
                      className="text-pilot-grey-500"
                      data-testid="order-credit-label"
                    >
                      {credit.points
                        ? `${credit.label} (${credit.points} pont${credit.returned ? `, ${money(credit.returned)} pontként visszaírva` : ""})`
                        : credit.returned
                          ? `${credit.label} (${money(credit.returned)} ${credit.kind === "loyalty" ? "pontként visszaírva" : "visszaírva a kártyára"})`
                          : credit.label}
                    </dt>
                    <dd
                      className="text-right"
                      data-testid="order-credit-amount"
                    >
                      {`−${money(credit.amount)}`}
                    </dd>
                  </Fragment>
                ))}
                <dt className="pt-2 font-semibold text-pilot-grey-900">
                  Végösszeg
                </dt>
                <dd className="pt-2 text-right text-lg font-semibold text-pilot-grey-900">
                  {money(order.totals.total)}
                </dd>
              </dl>
            </div>
          </Card>

          <ShortagesCard
            order={order}
            canManage={canManage}
            calledOff={calledOff}
            onSearchVariants={onSearchVariants}
          />
        </div>

        <div className="min-w-0 space-y-6">
          <Card title="Fizetés">
            {order.soldGiftCards ? (
              <SoldGiftCardNotice sold={order.soldGiftCards} money={money} />
            ) : null}
            {payment ? (
              <div className="space-y-4">
                <Field label="Mód">{payment.method ?? "—"}</Field>
                {payment.state &&
                !(
                  transferUnsent &&
                  (payment.state === "REFUNDED" ||
                    payment.state === "PARTIALLY_REFUNDED")
                ) ? (
                  <span className="inline-block rounded-full bg-pilot-blue-50 px-3 py-1 text-xs font-medium text-pilot-blue-700">
                    {WEBSHOP_ORDER_PAYMENT_STATE_LABELS[payment.state]}
                  </span>
                ) : null}
                {payment.paidByCredits != null ? (
                  // fedezet a jóváírásokból: itt nincs zárolás és nincs levonandó
                  <Field label="Jóváírásból fizetve">
                    {money(payment.paidByCredits)}
                  </Field>
                ) : payment.state === "ON_RECEIPT" ? (
                  // nothing is held and nothing will be taken from a card: the customer pays when the goods are handed over; once closed, they have
                  calledOff || order.status.code === "closed" ? null : (
                    <Field label="Átvételkor fizetendő">
                      {money(payment.toCapture)}
                    </Field>
                  )
                ) : (
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Zárolt összeg">
                      {payment.authorized != null
                        ? money(payment.authorized)
                        : "—"}
                    </Field>
                    {calledOff ? null : (
                      <Field label="Levonandó">
                        {money(payment.toCapture)}
                      </Field>
                    )}
                    {payment.captured ? (
                      <Field label="Levonva">{money(payment.captured)}</Field>
                    ) : null}
                    {payment.refunded && !transferUnsent ? (
                      <Field label="Visszatérítve">
                        {money(payment.refunded)}
                      </Field>
                    ) : null}
                  </div>
                )}
                {payment.stripePaymentIntentId ? (
                  <Field
                    label="Stripe ID"
                    action={
                      <CopyButton
                        value={payment.stripePaymentIntentId}
                        label="Stripe ID másolása"
                      />
                    }
                  >
                    <span className="break-all text-xs text-pilot-grey-600">
                      {payment.stripePaymentIntentId}
                    </span>
                  </Field>
                ) : null}
                {order.manualRefund ? (
                  <ManualRefundNotice
                    refund={order.manualRefund}
                    mixed={Boolean(order.relatedOrder)}
                    money={money}
                    canManage={canManage}
                    onSettle={onSettleManualRefund}
                  />
                ) : null}
                {order.transferRefund ? (
                  <TransferRefundNotice
                    refund={order.transferRefund}
                    money={money}
                    today={BUDAPEST_DAY.format(new Date(now))}
                    canRecord={canManage}
                    onSave={(refundedOn) =>
                      onRecordTransferRefund({
                        refundedOn,
                        // the button exists only on an available one
                        amount: order.transferRefund!.available
                          ? order.transferRefund!.amount
                          : 0,
                      })
                    }
                  />
                ) : null}
                {order.cardPayment ? (
                  <CardPaymentSection
                    order={order}
                    card={order.cardPayment}
                    canManage={canManage}
                    money={money}
                    onRelease={onReleaseHold}
                    onSendLink={onSendPaymentLink}
                  />
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-pilot-grey-500">
                A webshop nem rögzített fizetést ehhez a rendeléshez.
              </p>
            )}
            {!order.bankTransfer && canManage ? (
              <TransferSwitchSection
                order={order}
                onSwitch={onSwitchToTransfer}
              />
            ) : null}
            {order.bankTransfer ? (
              <ProformaSection
                order={order}
                now={now}
                canSend={canSendProforma}
                testIssuer={testIssuer}
                canRecord={canRecordTransfer}
                onSend={onSendProforma}
                onSummary={onProformaSummary}
                onRecord={onRecordTransfer}
                onRecordBalance={onRecordBalance}
                onSyncShop={onSyncTransferToShop}
              />
            ) : null}
          </Card>

          <Card title="Szállítás">
            <div className="space-y-4">
              <Field label="Fuvarozó">
                {order.shipping.carrier === "FOXPOST" ? (
                  // a hivatalos logó (FOXPOST - Packeta Group, Balázs döntése 2081), a kirakatéval azonos fájl
                  // eslint-disable-next-line @next/next/no-img-element -- static PNG
                  <img
                    src="/images/foxpost-packeta-group.png"
                    alt="FOXPOST"
                    height={28}
                    className="h-7 w-auto"
                  />
                ) : order.shipping.carrier === "GLS" ? (
                  // a GLS hivatalos logói a csomag fajtájához, a kirakatéval azonos fájlok (commerce #489)
                  // eslint-disable-next-line @next/next/no-img-element -- static PNG
                  <img
                    src={glsLogoOf(order.shipping.pickupPoint).src}
                    alt={glsLogoOf(order.shipping.pickupPoint).alt}
                    height={28}
                    className="h-7 w-auto"
                  />
                ) : order.shipping.carrier === "MPL" ? (
                  // no official MPL logo in the OS yet: the name, and the point's kind when it has one
                  ["MPL", order.shipping.pickupPoint?.type ?? null]
                    .filter(Boolean)
                    .join(" · ")
                ) : order.shipping.storePickup ? (
                  "Bolti átvétel"
                ) : (
                  (order.shipping.carrier ?? order.shipping.method ?? "—")
                )}
              </Field>
              {order.shipping.storePickup ? null : (
                <ParcelSection
                  order={order}
                  canManage={canManage}
                  onCreate={onCreateParcel}
                  onLabel={onParcelLabel}
                  onCancel={onCancelParcel}
                  onRelease={onReleaseParcel}
                  onTracking={onParcelTracking}
                />
              )}
            </div>
          </Card>

          <InvoiceCard
            order={order}
            canIssue={canIssue && !order.cancelled}
            asked={invoiceAsked}
            testIssuer={testIssuer}
            onIssue={onIssueInvoice}
            mail={invoiceMail}
            onSummary={onInvoiceSummary}
            onSyncBuyer={onSyncBuyer}
            onIssueAdvance={onIssueAdvanceInvoice}
            onIssueFinal={onIssueFinalInvoice}
            onFinalSummary={onFinalInvoiceSummary}
            onAdvanceSummary={onAdvanceInvoiceSummary}
            onIssueDeliveryNote={onIssueDeliveryNote}
            onOpenPdf={onOpenPdf}
          />

          <Card title="Megjegyzések">
            <div className="space-y-4">
              <Field
                label="Vevő megjegyzése"
                action={
                  canManage ? (
                    <EditPencil
                      label="Vevő megjegyzésének szerkesztése"
                      reason={order.notesEdit.customer.reason}
                      onClick={() => setEditing("customerNote")}
                    />
                  ) : null
                }
              >
                {order.notes.customer ? (
                  <span className="whitespace-pre-wrap">
                    {order.notes.customer}
                  </span>
                ) : (
                  <span className="text-pilot-grey-500">Nincs.</span>
                )}
              </Field>
              <Field
                label="Szállítónak"
                action={
                  canManage ? (
                    <EditPencil
                      label="A szállítónak szóló üzenet szerkesztése"
                      reason={order.notesEdit.carrier.reason}
                      onClick={() => setEditing("carrierNote")}
                    />
                  ) : null
                }
              >
                {order.notes.carrier ? (
                  <span className="whitespace-pre-wrap">
                    {order.notes.carrier}
                  </span>
                ) : (
                  <span className="text-pilot-grey-500">Nincs.</span>
                )}
              </Field>
              <Field
                label="Belső megjegyzés"
                action={
                  canManage ? (
                    <EditPencil
                      label="Belső megjegyzés szerkesztése"
                      reason={null}
                      onClick={() => setEditing("note")}
                    />
                  ) : null
                }
              >
                {order.internalNote ? (
                  <span className="whitespace-pre-wrap">
                    {order.internalNote.text}
                  </span>
                ) : (
                  <span className="text-pilot-grey-500">Nincs.</span>
                )}
              </Field>
            </div>
          </Card>
          {editing === "billing" || editing === "shipping" ? (
            <AddressDialog
              kind={editing}
              initial={
                (editing === "billing"
                  ? order.billingAddress
                  : order.shippingAddress
                )?.fields ??
                (editing === "shipping"
                  ? order.billingAddress?.fields
                  : null) ??
                EMPTY_ADDRESS
              }
              onClose={() => setEditing(null)}
              onSave={onUpdateAddress}
            />
          ) : null}
          {editing === "note" ? (
            <NoteDialog
              initial={order.internalNote?.text ?? ""}
              onClose={() => setEditing(null)}
              onSave={onSaveNote}
            />
          ) : null}
          {editing === "customerNote" ? (
            <NoteDialog
              title="Vevő megjegyzése"
              maxLength={WEBSHOP_CUSTOMER_NOTE_MAX}
              hint="A vevő a pénztárban írta; a webshop rendelésén áll. Üresen mentve törlődik."
              initial={order.notes.customer ?? ""}
              onClose={() => setEditing(null)}
              onSave={(text) => onSaveNotes({ customerNote: text })}
            />
          ) : null}
          {editing === "carrierNote" ? (
            <NoteDialog
              title="Szállítónak"
              maxLength={WEBSHOP_CARRIER_NOTE_MAX}
              hint="A csomag feladásakor a futár megkapja (GLS: a címkén, Foxpost: a házhoz szállító futárnak). Üresen mentve törlődik."
              initial={order.notes.carrier ?? ""}
              onClose={() => setEditing(null)}
              onSave={(text) => onSaveNotes({ carrierNote: text })}
            />
          ) : null}
          {editing === "method" ? (
            <MethodDialog
              currentPointId={order.shipping.pickupPoint?.id ?? null}
              loadOptions={onLoadShippingOptions}
              searchPoints={onSearchMethodPoints}
              onClose={() => setEditing(null)}
              onSave={onChangeMethod}
            />
          ) : null}
          {editing === "point" ? (
            <PointDialog
              currentPointId={order.shipping.pickupPoint?.id ?? null}
              search={onSearchPoints}
              onClose={() => setEditing(null)}
              onSave={onChangePoint}
            />
          ) : null}

          <Card title="Hűségpontok">
            <WebshopOrderLoyalty api={loyaltyApi} canManage={canManage} />
          </Card>
        </div>
      </div>

      <Card title="Előzmények">
        {order.history.length ? (
          <ol className="space-y-3">
            {order.history.map((entry) => (
              <li
                key={`${entry.at}-${entry.text}`}
                className="flex flex-wrap gap-3 text-sm"
              >
                <span className="shrink-0 rounded-md bg-pilot-grey-100 px-2 py-0.5 text-xs text-pilot-grey-600">
                  {TIME.format(new Date(entry.at))}
                </span>
                <span className="text-pilot-grey-800">{entry.text}</span>
                {entry.mail ? (
                  <span
                    className={`text-xs ${mailStateOf(entry.mail.status).className}`}
                  >
                    {mailStateOf(entry.mail.status).label}
                    {entry.mail.at
                      ? ` · ${TIME.format(new Date(entry.mail.at))}`
                      : ""}
                    {entry.mail.resent
                      ? ` (újraküldve ${entry.mail.resent}×)`
                      : ""}
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-pilot-grey-500">
            Nincs rögzített előzmény.
          </p>
        )}
        {mailNotice ? (
          <p role="status" className="mt-3 text-sm text-pilot-grey-700">
            {mailNotice}
          </p>
        ) : null}
        {canManage && order.history.length && !order.cancelled ? (
          <ResendStatusMail onResend={onResendStatusMail} />
        ) : null}
      </Card>
    </>
  );
}

/**
 * FÉLBEMARADT SZÉTBONTÁS (acrobot 26807, commerce #504): a tételek már
 * kikerültek ebből a rendelésből, az új rendelés még nem jött létre. Amíg ez
 * nem látszik, senki nem tudja, hogy a tétel hiányzik. A gomb a félbemaradt
 * szétbontást fejezi be a rekordjából; új bontást nem indít.
 */
function UnfinishedSplitNotice({
  unfinished,
  allowed,
  onFinish,
}: {
  unfinished: NonNullable<WebshopOrderDetail["split"]["unfinished"]>;
  allowed: boolean;
  onFinish: (
    unfinished: NonNullable<WebshopOrderDetail["split"]["unfinished"]>,
  ) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      await onFinish(unfinished);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A szétbontás befejezése nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      role="alert"
      data-testid="unfinished-split"
      className="space-y-2 rounded-2xl border border-pilot-red-700 bg-pilot-red-50 px-5 py-3 text-sm text-pilot-red-700"
    >
      <p className="font-semibold">Félbemaradt szétbontás</p>
      <p>
        Ezek a tételek már kikerültek ebből a rendelésből, de az új rendelés még
        nem jött létre:{" "}
        {unfinished.lines
          .map((line) => `${line.title} (${line.quantity} db)`)
          .join(", ")}
        . A befejezés létrehozza az új rendelést, a tételek nem vesznek el.
      </p>
      {error ? <p className="font-medium">{error}</p> : null}
      {allowed ? (
        <PilotButton
          size="regular"
          variant="primary"
          disabled={busy}
          onClick={() => void finish()}
        >
          {busy ? "Befejezés…" : "Szétbontás befejezése"}
        </PilotButton>
      ) : null}
    </div>
  );
}
