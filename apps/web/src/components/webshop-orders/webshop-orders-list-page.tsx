"use client";
import { formatDateTimeHu } from "@/lib/format/date";
import Link from "next/link";
import {
  Alert,
  ConfirmDialog,
  EmptyState,
  Icon,
  Pagination,
  PilotDataTable,
  PilotPageHeader,
  Skeleton,
  type PilotTableColumn,
} from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  PERMISSIONS,
  WEBSHOP_ORDER_PAYMENT_STATE_LABELS,
  WEBSHOP_ORDER_STAGES,
  WEBSHOP_ORDER_STAGE_LABELS,
  WEBSHOP_ORDER_STATUSES,
  WEBSHOP_ORDER_STATUS_LABELS,
  type WebshopOrderListItem,
  type WebshopOrderListResponse,
  type WebshopOrderPaymentState,
  type WebshopOrderSortField,
  type WebshopOrderStatus,
  glsDeliveryLabel,
} from "@acropora/types";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import {
  PilotButton,
  PilotInput,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { formatStatusAge } from "@/components/webshop/webshop-orders-page";
import { webshopOrdersApi } from "@/lib/api/webshop-orders";
import { MplDayCloses } from "./mpl-day-closes";
import { WebshopOrderAttention } from "./webshop-order-attention";

/**
 * WEBSHOP / RENDELÉSEK (Balázs, 2026-10-05; Figma 493:3, 493:232, 493:337,
 * 493:499): az új webshop rendeléseinek napi feldolgozó listája. A „UNAS
 * Megrendelések” oldal (`/webshop`) érintetlen mellette.
 *
 * Ebben a körben olvasó lista. A sorok jelölőnégyzete a prompt szerint
 * megvan, de tömeges művelet nincs (acrobot 26310, 3. döntés), ezért a
 * Figma lábléc-gombjai sem.
 */

/** A státusz-csempe: a Figma jele és színe, a Pilot tokenekből (sötét módban is). */
export const STATUS_TILE: Record<
  WebshopOrderStatus,
  { glyph: string; className: string }
> = {
  pending_processing: {
    glyph: "…",
    className: "bg-pilot-amber-100 text-pilot-amber-700",
  },
  confirmed: { glyph: "✓", className: "bg-pilot-blue-50 text-pilot-blue-700" },
  stocking: {
    glyph: "□",
    className: "bg-pilot-violet-50 text-pilot-violet-700",
  },
  out_for_delivery: {
    glyph: "→",
    className: "bg-pilot-accent-warm-soft text-pilot-accent-warm-text",
  },
  ready_for_pickup: {
    glyph: "•",
    className: "bg-pilot-green-50 text-pilot-green-700",
  },
  closed: { glyph: "✓", className: "bg-pilot-green-50 text-pilot-green-700" },
  closed_unsuccessfully: {
    glyph: "✕",
    className: "bg-pilot-red-50 text-pilot-red-700",
  },
};

/** A webshop sorszáma; egyedi rendelésszám (ACR-…) még nincs döntve. */
export const orderNumber = (displayId: number) => `#${displayId}`;

/** A rendelés ideje a közös lista-alakban: `2026. 11. 03. 14:20` (lib/format/date). */
export const formatOrderDate = (iso: string) => formatDateTimeHu(iso);

export function paymentText(item: WebshopOrderListItem): string {
  const state = item.payment.state
    ? WEBSHOP_ORDER_PAYMENT_STATE_LABELS[item.payment.state]
    : null;
  // „Fizetés átvételkor · Átvételkor fizet” would say one thing twice
  if (
    item.payment.state === "ON_RECEIPT" &&
    item.payment.method === "Fizetés átvételkor"
  )
    return state!;
  return [item.payment.method, state].filter(Boolean).join(" · ") || "—";
}

/** A szállítás a listán; GLS-nél a fajtája (ParcelShop, automata, házhoz), a GLS prompt 11. pontja szerint. */
export const shippingText = (item: WebshopOrderListItem) =>
  [
    glsDeliveryLabel({
      method: item.shipping.method,
      pointKind: item.shipping.pointKind,
      hasPoint: !!item.shipping.pickupPoint,
      storePickup: item.shipping.storePickup,
    }) ?? item.shipping.method,
    item.shipping.pickupPoint,
  ]
    .filter(Boolean)
    .join(" · ") || "—";

/** A vásárlói jelek (Balázs, 2026-09-02): ★ új, + másik nyitott, ↓N sikertelen, ⊘ vendég. */
function CustomerMarkers({ item }: { item: WebshopOrderListItem }) {
  const markers: { text: string; title: string }[] = [];
  if (item.customer.isNew) markers.push({ text: "★", title: "Új vásárló" });
  if (item.customer.hasOtherOpenOrder)
    markers.push({ text: "+", title: "Van másik nyitott rendelése" });
  if (item.customer.unsuccessfulOrderCount > 0)
    markers.push({
      text: `↓${item.customer.unsuccessfulOrderCount}`,
      title: `${item.customer.unsuccessfulOrderCount} sikertelenül lezárt rendelése van`,
    });
  if (item.customer.guest)
    markers.push({ text: "⊘", title: "Regisztráció nélkül vásárolt" });
  if (!markers.length) return null;
  return (
    <span className="mt-0.5 flex gap-1.5 text-xs text-pilot-accent-warm-text">
      {markers.map((marker) => (
        <span key={marker.title} title={marker.title} aria-label={marker.title}>
          {marker.text}
        </span>
      ))}
    </span>
  );
}

/**
 * SZÉLES-E A KÉPERNYŐ A TÁBLÁZATHOZ (1280 px fölött). A táblázat a menüsávval
 * együtt kb. 1300 px-et kér; alatta a Figma tablet-kerete (493:232)
 * kártyalistát mutat. Ahol nincs `matchMedia` (szerver, tesztkörnyezet), a
 * táblázat áll: az a teljes nézet.
 */
const WIDE_QUERY = "(min-width: 1280px)";
function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const query = window.matchMedia(WIDE_QUERY);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () =>
      typeof window === "undefined" || !window.matchMedia
        ? true
        : window.matchMedia(WIDE_QUERY).matches,
    () => true,
  );
}

/** What stands under the payment method, in the table's cell and on the phone card alike. */
function PaymentMarks({ item }: { item: WebshopOrderListItem }) {
  // a canceled order's total reads 0: the amount to send back stands with the mark
  const refundAmount = item.transferRefundAmount
    ? `: ${formatMoney(item.transferRefundAmount, item.currency)}`
    : "";
  return (
    <>
      {item.payment.holdWarning ? (
        <span
          className={`block text-xs font-medium ${item.payment.holdWarning === "expired" ? "text-pilot-red-700" : "text-pilot-amber-700"}`}
        >
          {item.payment.holdWarning === "expired"
            ? "A zárolás lejárt"
            : "A zárolás 2 napon belül lejár"}
        </span>
      ) : null}
      {item.transferRefund === "due" ? (
        <span className="block text-xs font-medium text-pilot-red-700">
          Visszautalandó{refundAmount}
        </span>
      ) : item.transferRefund === "sent" ? (
        <span className="block text-xs font-medium text-pilot-grey-700">
          Visszautaltuk{refundAmount}
        </span>
      ) : item.transferReceived ? (
        <span className="block text-xs font-medium text-pilot-green-700">
          Kifizetve
        </span>
      ) : item.proformaExpired ? (
        <span className="block text-xs font-medium text-pilot-red-700">
          Lejárt díjbekérő
        </span>
      ) : item.proformaMissing ? (
        <span
          className="block text-xs font-medium text-pilot-amber-700"
          data-testid="nincs-dijbekero"
        >
          Nincs díjbekérő
        </span>
      ) : null}
    </>
  );
}

/** Handed over and not invoiced (card 5f3248f4), in the table's cell and on the phone card alike. */
const InvoiceOwedMark = () => (
  <span
    className="text-xs font-medium text-pilot-red-700"
    data-testid="szamla-hianyzik"
  >
    Számla hiányzik
  </span>
);

/** Egy rendelés kártyaként (tablet, Figma 493:232): ugyanazok az adatok, mint a sorban. */
function OrderCard({
  item,
  now,
  onOpen,
}: {
  item: WebshopOrderListItem;
  now: number;
  onOpen: (item: WebshopOrderListItem) => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-label={`${orderNumber(item.displayId)} megnyitása${markSuffix(item)}`}
        onClick={() => onOpen(item)}
        className="block w-full rounded-xl border border-pilot-grey-200 bg-white p-4 text-left transition-colors hover:border-pilot-accent-warm"
      >
        <span className="flex items-start justify-between gap-3">
          <span className="font-semibold text-pilot-grey-900">
            {orderNumber(item.displayId)}
          </span>
          <StatusCell item={item} now={now} />
        </span>
        <span className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          <span className="min-w-0">
            <span
              title={item.customer.name ?? item.customer.email}
              className="line-clamp-2 break-words font-medium text-pilot-grey-900"
            >
              {item.customer.name ?? item.customer.email}
            </span>
            <CustomerMarkers item={item} />
          </span>
          <span className="font-semibold text-pilot-grey-900">
            {formatMoney(item.total, item.currency, { fractionDigits: 2 })}
          </span>
          <span className="text-[13px] text-pilot-grey-700">
            {shippingText(item)}
          </span>
          <span className="text-[13px] text-pilot-grey-700">
            {paymentText(item)}
            <PaymentMarks item={item} />
          </span>
          <span className="text-xs">
            {item.invoiceNumber ? (
              <span className="text-pilot-grey-600">{item.invoiceNumber}</span>
            ) : item.invoiceOwed ? (
              <InvoiceOwedMark />
            ) : item.stage === "invoice" ? (
              <span className="text-pilot-accent-warm-text">Számlára vár</span>
            ) : null}
          </span>
          {item.relatedOrder ? (
            <span className="text-xs text-pilot-accent-warm-text">
              {item.relatedOrder.role === "pickup"
                ? "Van bolti átvételes része"
                : "Bolti átvételes rész"}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

/** What the row's name adds for a screen reader: its marks. */
const markSuffix = (item: WebshopOrderListItem) =>
  `${item.confirmationMissing ? ", nincs visszaigazolva" : ""}${item.invoiceOwed ? ", számla hiányzik" : ""}${item.status.stale ? ", elavult" : ""}`;

function StatusCell({
  item,
  now,
}: {
  item: WebshopOrderListItem;
  now: number;
}) {
  if (!item.status.code && !item.cancelled)
    return (
      <span className="block">
        <span className="text-pilot-grey-500">Nincs státusz</span>
        <ShortageFlag item={item} />
      </span>
    );
  // canceled in the shop: the unsuccessful tile, and no status age (the stored status did not change then)
  // a canceled order may have no business status at all
  const tile =
    STATUS_TILE[item.cancelled ? "closed_unsuccessfully" : item.status.code!];
  return (
    <span className="flex items-start gap-2">
      <span
        aria-hidden="true"
        className={`flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold ${tile.className}`}
      >
        {tile.glyph}
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold text-pilot-grey-900">
          {item.status.label}
        </span>
        {item.confirmationMissing ? (
          <span
            className="block text-xs font-medium text-pilot-red-700"
            data-testid="nincs-visszaigazolva"
          >
            {item.confirmationMissing === "status"
              ? `${formatStatusAge(item.createdAt, now)} nincs visszaigazolva`
              : "Nem ment visszaigazoló levél"}
          </span>
        ) : null}
        {item.cancelled || item.confirmationMissing === "status" ? null : (
          <span
            className={`block text-xs ${item.status.stale ? "font-medium text-pilot-amber-700" : "text-pilot-grey-500"}`}
          >
            {formatStatusAge(item.status.changedAt, now)}
            {item.status.stale ? " · elavult" : ""}
          </span>
        )}
        <ShortageFlag item={item} />
      </span>
    </span>
  );
}

/**
 * AZ AKTÍV KÉSZLETHIÁNY JELZÉSE A RENDELÉS SORÁN (card ac167fc2, harmadik szelet): a rendelés oldalán rögzített hiány a listán is
 * látsszon, különben ott elbújik. A nyitott (a vevő még nem döntött) és a megállapodott (a végrehajtás hátra van) darabszám külön áll;
 * a nulla nem íródik ki.
 */
function ShortageFlag({ item }: { item: WebshopOrderListItem }) {
  const shortage = item.stockShortage;
  if (!shortage) return null;
  const parts = [
    shortage.open > 0 ? `${shortage.open} nyitott` : null,
    shortage.agreed > 0 ? `${shortage.agreed} megállapodott` : null,
  ].filter((part): part is string => part !== null);
  return (
    <span
      data-testid="keszlethiany-jelzes"
      className="mt-1 block text-xs font-medium text-pilot-amber-700"
    >
      Készlethiány: {parts.join(" · ")}
    </span>
  );
}

const SORTABLE: Partial<Record<string, WebshopOrderSortField>> = {
  number: "displayId",
  date: "createdAt",
  customer: "customer",
  total: "total",
  status: "status",
};

const FILTER_KEYS = [
  "stage",
  "q",
  "from",
  "to",
  "status",
  "shippingMethod",
  "paymentMethod",
  "paymentState",
  "invoice",
  "customerType",
  "newCustomer",
  "shortage",
  "transferRefund",
  "invoiceOwed",
] as const;
const MORE_FILTER_KEYS = [
  "paymentMethod",
  "paymentState",
  "invoice",
  "customerType",
  "newCustomer",
] as const;

/** The choices are of the orders read: the chosen one stays among them, or the filter would work unseen as "Minden…". */
const withChosen = (choices: string[] = [], chosen: string | null) =>
  chosen && !choices.includes(chosen) ? [chosen, ...choices] : choices;

/**
 * WHICH ORDERS THE PAGE READS (card 20ee0dde; Luca at the first live trial could not find a closed order): the open ones are the default
 * and a choice of the status filter, not a view beside it. A status or a search reaches every order; „Nyitottak” picked over a search
 * narrows it. Saved links with `view=all` read as before.
 */
export function orderScope(params: URLSearchParams): "open" | "all" {
  if (params.get("status")) return "all";
  const view = params.get("view");
  if (view === "all" || view === "open") return view;
  return params.get("q")?.trim() ? "all" : "open";
}

export function WebshopOrdersListPage() {
  const { session } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [data, setData] = useState<WebshopOrderListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [moreOpen, setMoreOpen] = useState(
    MORE_FILTER_KEYS.some((key) => params.get(key)),
  );
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());
  const wide = useWide();
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_VIEW),
  );
  const token = session?.token ?? "";
  const paramsKey = params.toString();
  // card 0588e52b, d2: the MPL day's close, pressed by a person (Balázs: "mi megnyomjuk"); only with orders.manage
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_MANAGE),
  );
  const [dayCloseOpen, setDayCloseOpen] = useState(false);
  const [dayCloseBusy, setDayCloseBusy] = useState(false);
  const [dayCloseNote, setDayCloseNote] = useState<string | null>(null);
  const [dayCloseError, setDayCloseError] = useState<string | null>(null);
  // the lists stay here as links: a blocked popup would lose them, and a closed day gives no second one
  const [dayCloseLists, setDayCloseLists] = useState<
    { url: string; saved: boolean }[]
  >([]);
  // the close happened, its saving did not (or not all of it): these links are then the only copy
  const [dayCloseSaveError, setDayCloseSaveError] = useState<string | null>(
    null,
  );
  const [dayClosesOpen, setDayClosesOpen] = useState(false);
  const closeMplDay = async () => {
    setDayCloseBusy(true);
    setDayCloseError(null);
    setDayCloseNote(null);
    try {
      const closed = await webshopOrdersApi.closeMplDay(token);
      // every handover list opens as a PDF, to be printed and taken to the post office
      const lists = closed.manifests.map((manifest) => {
        const bytes = Uint8Array.from(atob(manifest), (c) => c.charCodeAt(0));
        return URL.createObjectURL(
          new Blob([bytes], { type: "application/pdf" }),
        );
      });
      const saved = !closed.saveError;
      setDayCloseLists((earlier) => [
        ...earlier,
        ...lists.map((url) => ({ url, saved })),
      ]);
      // never cleared by a later press: the unsaved list's only copy is the link that is still on the page
      if (closed.saveError) setDayCloseSaveError(closed.saveError);
      // an open list of the earlier closes does not hold this one
      setDayClosesOpen(false);
      for (const url of lists) window.open(url, "_blank");
      setDayCloseNote(
        closed.refused
          ? `Az MPL-zárás csak részben ment át: ${closed.parcels.length} csomag lezárva, ${closed.manifests.length} feladójegyzék, a Posta ${closed.refused} hibát jelzett. Nézd meg, melyik csomag maradt ki.`
          : `MPL-zárás kész: ${closed.parcels.length} csomag, ${closed.manifests.length} feladójegyzék.`,
      );
      setDayCloseOpen(false);
    } catch (cause) {
      setDayCloseError(
        cause instanceof Error
          ? cause.message
          : "Az MPL napi zárása nem sikerült.",
      );
      setDayCloseOpen(false);
    } finally {
      setDayCloseBusy(false);
    }
  };

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      setError(null);
      try {
        const query = new URLSearchParams(paramsKey);
        query.set("view", orderScope(query));
        setData(await webshopOrdersApi.list(token, query, signal));
        setNow(Date.now());
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A rendelések nem tölthetők be.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canView, paramsKey, token],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const replace = useCallback(
    (change: (next: URLSearchParams) => void, resetPage = true) => {
      const next = new URLSearchParams(paramsKey);
      change(next);
      if (resetPage) next.delete("page");
      router.replace(next.size ? `${pathname}?${next}` : pathname);
    },
    [paramsKey, pathname, router],
  );
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (search === (new URLSearchParams(paramsKey).get("q") ?? "")) return;
      replace((next) => {
        if (search) next.set("q", search);
        else next.delete("q");
        // a new search reaches every order, whatever the last one was narrowed to
        if (next.get("view") === "open") next.delete("view");
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [paramsKey, replace, search]);

  const setParam = (name: string, value: string) =>
    replace((next) => (value ? next.set(name, value) : next.delete(name)));
  const hasFilters = FILTER_KEYS.some((key) => params.get(key));
  const clearFilters = () => {
    setSearch("");
    replace((next) => FILTER_KEYS.forEach((key) => next.delete(key)));
  };
  const view = orderScope(params);
  const sort =
    (params.get("sort") as WebshopOrderSortField | null) ?? "createdAt";
  const direction = params.get("direction") === "asc" ? "asc" : "desc";
  const toggleSort = (field: WebshopOrderSortField) =>
    replace((next) => {
      next.set("sort", field);
      next.set(
        "direction",
        sort === field && direction === "desc" ? "asc" : "desc",
      );
    }, false);
  const openOrder = (item: WebshopOrderListItem) =>
    router.push(`/webshop/rendelesek/${encodeURIComponent(item.id)}`);
  const toggleSelected = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const sortHeader = (id: string, label: string) => {
    const field = SORTABLE[id];
    if (!field) return label;
    const active = sort === field;
    return (
      <button
        type="button"
        onClick={() => toggleSort(field)}
        aria-label={`Rendezés: ${label}`}
        aria-sort={
          active
            ? direction === "asc"
              ? "ascending"
              : "descending"
            : undefined
        }
        className="inline-flex items-center gap-1 bg-transparent uppercase hover:text-pilot-grey-700"
      >
        {label}
        <span aria-hidden="true" className={active ? "" : "opacity-0"}>
          {direction === "asc" ? "↑" : "↓"}
        </span>
      </button>
    );
  };

  const columns: PilotTableColumn<WebshopOrderListItem>[] = [
    {
      id: "select",
      header: <span className="sr-only">Kijelölés</span>,
      width: "48px",
      cell: (item) => (
        <input
          type="checkbox"
          aria-label={`Kijelölés: ${orderNumber(item.displayId)}`}
          checked={selected.has(item.id)}
          onClick={(event) => event.stopPropagation()}
          onChange={() => toggleSelected(item.id)}
          className="size-4 accent-pilot-accent-warm"
        />
      ),
    },
    {
      id: "number",
      header: sortHeader("number", "Rendelésszám"),
      width: "120px",
      cell: (item) => (
        <span className="block">
          <span className="font-semibold text-pilot-grey-900">
            {orderNumber(item.displayId)}
          </span>
          {item.relatedOrder ? (
            /*
              A KAPCSOLT RENDELÉS LINK (a prompt 15. pontja): a sor maga is
              megnyitja a saját rendelést, ezért a kattintás itt nem megy tovább.
            */
            <Link
              href={`/webshop/rendelesek/${encodeURIComponent(item.relatedOrder.id)}`}
              onClick={(event) => event.stopPropagation()}
              className="mt-0.5 block text-[11px] text-pilot-accent-warm-text underline-offset-2 hover:underline"
            >
              {item.relatedOrder.role === "pickup"
                ? "Van bolti átvételes része"
                : "Bolti átvételes rész"}
            </Link>
          ) : null}
        </span>
      ),
    },
    {
      id: "date",
      header: sortHeader("date", "Dátum"),
      width: "112px",
      cell: (item) => (
        <span className="text-[13px] text-pilot-grey-600">
          {formatOrderDate(item.createdAt)}
        </span>
      ),
    },
    {
      id: "customer",
      header: sortHeader("customer", "Vevő"),
      width: "190px",
      cell: (item) => (
        <span className="block min-w-0">
          <span
            title={item.customer.name ?? item.customer.email}
            className="line-clamp-2 break-words font-semibold text-pilot-grey-900"
          >
            {item.customer.name ?? item.customer.email}
          </span>
          <CustomerMarkers item={item} />
        </span>
      ),
    },
    {
      id: "total",
      header: sortHeader("total", "Összeg"),
      width: "104px",
      cell: (item) => (
        <span className="font-semibold text-pilot-grey-900">
          {formatMoney(item.total, item.currency, { fractionDigits: 2 })}
        </span>
      ),
    },
    {
      id: "shipping",
      header: "Szállítás",
      cell: (item) => (
        <span className="line-clamp-2 text-[13px] text-pilot-grey-700">
          {shippingText(item)}
        </span>
      ),
    },
    {
      id: "payment",
      header: "Fizetés",
      width: "160px",
      cell: (item) => (
        <span className="text-[13px] text-pilot-grey-700">
          {paymentText(item)}
          <PaymentMarks item={item} />
        </span>
      ),
    },
    {
      id: "invoice",
      header: "Számla",
      width: "120px",
      cell: (item) =>
        item.invoiceNumber ? (
          <span className="text-xs text-pilot-grey-600">
            {item.invoiceNumber}
          </span>
        ) : item.invoiceOwed ? (
          <InvoiceOwedMark />
        ) : item.stage === "invoice" ? (
          <span className="text-xs text-pilot-accent-warm-text">
            Számlára vár
          </span>
        ) : (
          <span className="text-xs text-pilot-grey-400">—</span>
        ),
    },
    {
      id: "status",
      header: sortHeader("status", "Státusz"),
      width: "170px",
      cell: (item) => <StatusCell item={item} now={now} />,
    },
  ];

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a rendelésekhez"
        description="A megtekintéshez orders.view jogosultság szükséges."
      />
    );

  const stage = params.get("stage") ?? "";
  const shortageFilter = params.get("shortage") === "active";
  const refundFilter = params.get("transferRefund") === "due";
  const owedFilter = params.get("invoiceOwed") === "due";
  const totalPages = data
    ? Math.max(1, Math.ceil(data.total / data.pageSize))
    : 1;

  return (
    <PilotThemeRoot className="space-y-6">
      <PilotPageHeader
        eyebrow="Webshop / Rendelések"
        title="Rendelések"
        description="Új webshop rendelések feldolgozása, számlázása és feladása egy helyen."
        actions={
          canManage ? (
            <div className="flex flex-wrap gap-2">
              <PilotButton
                size="regular"
                variant="secondary"
                onClick={() => router.push("/webshop/telefonos-rendeles")}
              >
                Telefonos rendelés
              </PilotButton>
              <PilotButton
                size="regular"
                variant="secondary"
                aria-expanded={dayClosesOpen}
                onClick={() => setDayClosesOpen((open) => !open)}
              >
                Korábbi MPL-zárások
              </PilotButton>
              <PilotButton
                size="regular"
                variant="secondary"
                onClick={() => setDayCloseOpen(true)}
              >
                MPL napi zárás
              </PilotButton>
            </div>
          ) : undefined
        }
      />

      {dayCloseNote ? (
        <p role="status" className="text-sm text-pilot-grey-700">
          {dayCloseNote}
        </p>
      ) : null}
      {dayCloseLists.length > 0 ? (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-pilot-grey-700">
          {dayCloseLists.map(({ url, saved }, i) => (
            <a
              key={url}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center font-medium underline"
            >
              {`Feladójegyzék ${i + 1} (PDF)${saved ? "" : ": mentsd el"}`}
            </a>
          ))}
          {dayCloseSaveError ? null : (
            <span>Később a Korábbi MPL-zárások között is megtalálod.</span>
          )}
        </p>
      ) : null}
      {dayCloseSaveError ? (
        <Alert
          variant="danger"
          title="A zárás megtörtént, de a mentése nem sikerült"
          description={`${dayCloseSaveError} A „mentsd el” jelű feladójegyzéket most nyomtasd ki vagy mentsd el: az oldal elhagyása után nem kérhető le újra.`}
        />
      ) : null}
      {dayCloseError ? (
        <Alert
          variant="danger"
          title="Az MPL napi zárása nem sikerült"
          description={dayCloseError}
        />
      ) : null}
      <ConfirmDialog
        open={dayCloseOpen}
        title="Lezárod a mai MPL-csomagokat?"
        consequence="A Posta lezárja a nap összes MPL-csomagját, és megadja a feladójegyzéket: ezt a csomagokkal együtt kell a postára vinni. Lezárás után a csomagok már nem törölhetők."
        recovery="Egy lezárt csomag nem nyitható újra: ha hibás, a Postán kell rendezni."
        confirmLabel="Lezárás"
        busy={dayCloseBusy}
        onConfirm={() => void closeMplDay()}
        onCancel={() => setDayCloseOpen(false)}
      />

      {canManage && dayClosesOpen ? <MplDayCloses token={token} /> : null}

      <WebshopOrderAttention token={token} />

      <div
        role="group"
        aria-label="Feldolgozási számlálók"
        className="grid grid-cols-2 gap-2 md:grid-cols-4 2xl:grid-cols-8"
      >
        {WEBSHOP_ORDER_STAGES.map((key) => {
          const active = stage === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() =>
                // called-off and closed orders have no stage: their filters left on would show an empty list
                replace((next) => {
                  if (active) return next.delete("stage");
                  next.set("stage", key);
                  next.delete("transferRefund");
                  next.delete("invoiceOwed");
                })
              }
              className={`flex items-baseline justify-between gap-2 rounded-lg border bg-white px-3 py-2 text-left transition-colors hover:border-pilot-accent-warm ${active ? "border-pilot-accent-warm" : "border-pilot-grey-200"}`}
            >
              <span
                className={`text-xs font-semibold ${key === "stale" ? "text-pilot-accent-warm-text" : "text-pilot-grey-700"}`}
              >
                {WEBSHOP_ORDER_STAGE_LABELS[key]}
              </span>
              <span className="text-lg font-semibold leading-6 text-pilot-grey-900">
                {data ? data.counters[key] : "–"}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          aria-pressed={shortageFilter}
          onClick={() => setParam("shortage", shortageFilter ? "" : "active")}
          className={`flex items-baseline justify-between gap-2 rounded-lg border bg-white px-3 py-2 text-left transition-colors hover:border-pilot-accent-warm ${shortageFilter ? "border-pilot-accent-warm" : "border-pilot-grey-200"}`}
        >
          <span className="text-xs font-semibold text-pilot-amber-700">
            Készlethiány
          </span>
          <span className="text-lg font-semibold leading-6 text-pilot-grey-900">
            {data ? data.shortageOrders : "–"}
          </span>
        </button>
        {/* handed over and not invoiced, the closed ones too; unknown is a dash, never a zero (card 5f3248f4) */}
        <button
          type="button"
          aria-pressed={owedFilter}
          disabled={data?.invoiceOwed == null && !owedFilter}
          title={
            data && data.invoiceOwed == null
              ? "Most nem tudjuk: a webshop nem adta meg az átadott rendeléseket."
              : "Kiszállított vagy lezárt rendelések, amelyekhez nincs számla. A korábban nyugtával lezárt bolti átvétel nem számít ide."
          }
          onClick={() =>
            replace((next) => {
              if (owedFilter) return next.delete("invoiceOwed");
              next.set("invoiceOwed", "due");
              next.delete("stage");
              next.delete("transferRefund");
            })
          }
          className={`flex items-baseline justify-between gap-2 rounded-lg border bg-white px-3 py-2 text-left transition-colors enabled:hover:border-pilot-accent-warm ${owedFilter ? "border-pilot-accent-warm" : "border-pilot-grey-200"}`}
        >
          <span className="text-xs font-semibold text-pilot-red-700">
            Számla hiányzik
          </span>
          <span className="text-lg font-semibold leading-6 text-pilot-grey-900">
            {data?.invoiceOwed ?? "–"}
          </span>
        </button>
        <button
          type="button"
          aria-pressed={refundFilter}
          onClick={() =>
            // a canceled order has no stage: a stage filter left on would show an empty list beside the count
            replace((next) => {
              if (refundFilter) return next.delete("transferRefund");
              next.set("transferRefund", "due");
              next.delete("stage");
              next.delete("invoiceOwed");
            })
          }
          className={`flex items-baseline justify-between gap-2 rounded-lg border bg-white px-3 py-2 text-left transition-colors hover:border-pilot-accent-warm ${refundFilter ? "border-pilot-accent-warm" : "border-pilot-grey-200"}`}
        >
          <span className="text-xs font-semibold text-pilot-red-700">
            Visszautalandó
          </span>
          <span className="text-lg font-semibold leading-6 text-pilot-grey-900">
            {data ? data.transferRefundDue : "–"}
          </span>
        </button>
      </div>

      <section className="rounded-2xl border border-pilot-grey-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[240px] flex-[2_1_320px]">
            <PilotInput
              aria-label="Keresés"
              value={search}
              onChange={setSearch}
              leadingIcon={<Icon name="search" size={17} />}
              placeholder="Keresés rendelés, vevő, e-mail, telefon vagy számla alapján"
              className="h-10"
            />
          </div>
          {/* A két dátumszűrőnek látható felirata van: a "tól" és az "ig" mező egymás mellett máskülönben nem megkülönböztethető. */}
          <label className="flex items-center gap-2 text-xs text-pilot-grey-500">
            <span>Tól</span>
            <PilotInput
              aria-label="Dátum -tól"
              type="date"
              value={params.get("from") ?? ""}
              onChange={(value) => setParam("from", value)}
              className="h-10 w-[150px]"
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-pilot-grey-500">
            <span>Ig</span>
            <PilotInput
              aria-label="Dátum -ig"
              type="date"
              value={params.get("to") ?? ""}
              onChange={(value) => setParam("to", value)}
              className="h-10 w-[150px]"
            />
          </label>
          <PilotSelect
            chevron
            aria-label="Státusz"
            value={params.get("status") ?? view}
            onChange={(value) =>
              replace((next) => {
                if (value === "open" || value === "all") {
                  next.delete("status");
                  next.set("view", value);
                  // the default: no parameter, unless a search would reach further
                  if (value === "open" && !next.get("q")) next.delete("view");
                } else {
                  next.set("status", value);
                  // the status cleared later leaves every order, not the open ones
                  next.set("view", "all");
                }
              })
            }
            className="min-w-[180px] flex-[1_1_180px] [&_select]:h-10"
          >
            <option value="open">Nyitottak</option>
            <option value="all">Minden státusz</option>
            {WEBSHOP_ORDER_STATUSES.map((status) => (
              <option key={status} value={status}>
                {WEBSHOP_ORDER_STATUS_LABELS[status]}
              </option>
            ))}
            <option value="cancelled">Lemondva</option>
          </PilotSelect>
          <PilotSelect
            chevron
            aria-label="Szállítási mód"
            value={params.get("shippingMethod") ?? ""}
            onChange={(value) => setParam("shippingMethod", value)}
            className="min-w-[180px] flex-[1_1_180px] [&_select]:h-10"
          >
            <option value="">Minden szállítási mód</option>
            {withChosen(
              data?.shippingMethods,
              params.get("shippingMethod"),
            ).map((method) => (
              <option key={method} value={method}>
                {method}
              </option>
            ))}
          </PilotSelect>
          <PilotButton
            size="regular"
            variant="secondary"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            További szűrők
          </PilotButton>
          {hasFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="whitespace-nowrap bg-transparent text-xs text-pilot-accent-warm-text hover:underline"
            >
              Szűrők törlése
            </button>
          ) : null}
        </div>
        {/* these two tiles reach the closed and cancelled orders too, whatever the view */}
        {view === "open" && !owedFilter && !refundFilter ? (
          <p className="mt-3 text-xs text-pilot-grey-600">
            Csak a nyitott rendelések látszanak, a lezárt és a lemondott nem.{" "}
            <button
              type="button"
              onClick={() => replace((next) => next.set("view", "all"))}
              className="bg-transparent text-pilot-accent-warm-text underline-offset-2 hover:underline"
            >
              Minden rendelés mutatása
            </button>
          </p>
        ) : null}
        {moreOpen ? (
          <div className="mt-3 flex flex-wrap gap-3 border-t border-pilot-grey-200 pt-3">
            <PilotSelect
              chevron
              aria-label="Fizetési mód"
              value={params.get("paymentMethod") ?? ""}
              onChange={(value) => setParam("paymentMethod", value)}
              className="min-w-[180px] [&_select]:h-10"
            >
              <option value="">Minden fizetési mód</option>
              {withChosen(
                data?.paymentMethods,
                params.get("paymentMethod"),
              ).map((method) => (
                <option key={method} value={method}>
                  {method}
                </option>
              ))}
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Fizetési állapot"
              value={params.get("paymentState") ?? ""}
              onChange={(value) => setParam("paymentState", value)}
              className="min-w-[180px] [&_select]:h-10"
            >
              <option value="">Minden fizetési állapot</option>
              {(
                Object.keys(
                  WEBSHOP_ORDER_PAYMENT_STATE_LABELS,
                ) as WebshopOrderPaymentState[]
              ).map((state) => (
                <option key={state} value={state}>
                  {WEBSHOP_ORDER_PAYMENT_STATE_LABELS[state]}
                </option>
              ))}
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Számlaállapot"
              value={params.get("invoice") ?? ""}
              onChange={(value) => setParam("invoice", value)}
              className="min-w-[180px] [&_select]:h-10"
            >
              <option value="">Minden számlaállapot</option>
              <option value="missing">Nincs számla</option>
              <option value="issued">Kiállítva</option>
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Vásárló"
              value={params.get("customerType") ?? ""}
              onChange={(value) => setParam("customerType", value)}
              className="min-w-[180px] [&_select]:h-10"
            >
              <option value="">Regisztrált és vendég</option>
              <option value="registered">Regisztrált</option>
              <option value="guest">Vendég</option>
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Új vásárló"
              value={params.get("newCustomer") ?? ""}
              onChange={(value) => setParam("newCustomer", value)}
              className="min-w-[180px] [&_select]:h-10"
            >
              <option value="">Új és visszatérő</option>
              <option value="true">Csak új vásárló</option>
              <option value="false">Csak visszatérő</option>
            </PilotSelect>
          </div>
        ) : null}
      </section>

      {error ? (
        <Alert
          variant="danger"
          title="A rendelések nem töltődtek be"
          description={error}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újra
            </PilotButton>
          }
        />
      ) : null}
      {loading && !data ? (
        <div aria-label="Rendelések betöltése" className="space-y-3">
          <Skeleton className="h-16" />
          <Skeleton className="h-64" />
        </div>
      ) : null}
      {data?.truncated ? (
        <Alert
          variant="info"
          title="A lista nem teljes"
          description="A webshop több rendelést tart, mint amennyit az OS egy körben beolvas: a legrégebbiek nem látszanak."
        />
      ) : null}
      {data && !error ? (
        data.items.length ? (
          <section className="relative overflow-hidden rounded-2xl border border-pilot-grey-200 bg-white">
            {wide ? (
              <PilotDataTable
                columns={columns}
                rows={data.items}
                rowKey={(item) => item.id}
                rowLabel={(item) =>
                  `${orderNumber(item.displayId)} megnyitása${markSuffix(item)}`
                }
                dense
                onRowActivate={openOrder}
                minWidth={1080}
              />
            ) : (
              <ul aria-label="Rendelések" className="space-y-3 p-4">
                {data.items.map((item) => (
                  <OrderCard
                    key={item.id}
                    item={item}
                    now={now}
                    onOpen={openOrder}
                  />
                ))}
              </ul>
            )}
            <div className="flex flex-col gap-3 border-t border-pilot-grey-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-pilot-grey-500">
                {data.total.toLocaleString("hu-HU")} rendelés
                {selected.size ? ` · ${selected.size} kijelölve` : ""}
              </p>
              {totalPages > 1 ? (
                <Pagination
                  variant="directionF"
                  position="bottom"
                  page={data.page}
                  totalPages={totalPages}
                  onPageChange={(page) =>
                    replace((next) => next.set("page", String(page)), false)
                  }
                />
              ) : null}
            </div>
          </section>
        ) : hasFilters ? (
          <EmptyState
            title="Nincs találat"
            description="A szűrésnek egyetlen rendelés sem felel meg."
            action={
              <PilotButton
                size="regular"
                variant="secondary"
                onClick={clearFilters}
              >
                Szűrés törlése
              </PilotButton>
            }
          />
        ) : (
          <EmptyState
            title={
              view === "open"
                ? "Nincs nyitott webshop rendelés"
                : "Még nincs webshop rendelés"
            }
            description={
              view === "open"
                ? "Minden rendelés feldolgozva. A „Minden státusz” a lezártakat is mutatja."
                : "Az új webshop első rendelése itt jelenik meg."
            }
          />
        )
      ) : null}
    </PilotThemeRoot>
  );
}
