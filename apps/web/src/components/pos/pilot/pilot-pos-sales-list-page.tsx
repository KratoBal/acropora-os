"use client";

import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import { formatDateTimeHu } from "@/lib/format/date";
import {
  budapestDayBounds,
  isCalendarDay,
  shiftDay,
} from "@/lib/format/pos-sale-range";
import {
  Alert,
  PageHeader,
  Skeleton,
  PilotDateField,
  PAGE_GUTTER_MX,
  PAGE_GUTTER_X,
} from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  PERMISSIONS,
  posReturnBackText,
  type PosPaymentMethod,
  type PosSaleListResponse,
} from "@acropora/types";
import Link from "next/link";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { posApi } from "@/lib/api/pos";
import {
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";

/**
 * A POS ELADÁSLISTA DÁTUMSZŰRŐVEL (Balázs, 2026-12-16 12:32 UTC): a terminál csak a mai 10 eladást mutatta, az Összesítő csak napi összeget.
 * Itt a kezdő naptól a záró napig (budapesti napok, mint az Összesítőn) minden eladás időponttal, végösszeggel, fizetési móddal és vevővel,
 * lapozva; egy sorra kattintva az eladás lapja (`/pos/<id>`).
 */
export const SALES_PAGE_SIZE = 25;

const METHOD_LABEL: Record<PosPaymentMethod, string> = {
  CASH: "Pénztárgép",
  CARD: "Kártya",
  TRANSFER: "Utalás",
  CASH_DESK: "Kassza",
};

const BUDAPEST_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Today in Budapest, `YYYY-MM-DD` (the same split as the summary's). */
function today(now = new Date()): string {
  return BUDAPEST_DAY.format(now);
}

type Preset = "today" | "week";

export function PilotPosSalesListPage({
  initialFrom,
  initialTo,
}: {
  /** the day range the summary page hands on (`?tol=&ig=`); anything that is not a calendar day is today */
  initialFrom?: string;
  initialTo?: string;
}) {
  const { session } = useAuth();
  const backTo = useReturnTo("/pos");
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_VIEW),
  );

  const startFrom = isCalendarDay(initialFrom) ? initialFrom! : today();
  const startTo =
    isCalendarDay(initialTo) && initialTo! >= startFrom
      ? initialTo!
      : startFrom;
  const [from, setFrom] = useState(startFrom);
  const [to, setTo] = useState(startTo);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PosSaleListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const preset: Preset | null =
    from === to && to === today()
      ? "today"
      : to === today() && from === shiftDay(to, -6)
        ? "week"
        : null;

  const choose = (next: Preset) => {
    const end = today();
    setTo(end);
    setFrom(next === "today" ? end : shiftDay(end, -6));
    setPage(1);
  };

  useEffect(() => {
    if (!canView || !isCalendarDay(from) || !isCalendarDay(to) || from > to)
      return;
    // A later request must not be overwritten by a slower earlier one.
    let current = true;
    setLoading(true);
    setError(null);
    void posApi
      .listSales(token, {
        page,
        pageSize: SALES_PAGE_SIZE,
        ...budapestDayBounds(from, to),
      })
      .then((response) => {
        if (current) setData(response);
      })
      .catch((cause: unknown) => {
        if (!current) return;
        setData(null);
        setError(
          cause instanceof Error
            ? cause.message
            : "Az eladások betöltése nem sikerült.",
        );
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [canView, from, to, page, token]);

  const shell =
    "flex min-h-screen flex-col bg-pilot-grey-50 [&_h1]:![font-family:inherit] [&_h2]:![font-family:inherit] [&_h3]:![font-family:inherit]";

  if (!canView) {
    return (
      <PilotThemeRoot bleed className={shell}>
        <div className="p-8">
          <Alert
            variant="danger"
            title="Nincs hozzáférésed az eladásokhoz"
            description="A megnyitáshoz orders.view jogosultság szükséges."
          />
        </div>
      </PilotThemeRoot>
    );
  }

  // a kezdő nap a záró nap UTÁN (a beírt nap a mezők min/max-át megkerülheti): ilyenkor nincs lekérdezés, és a lista nem üres csendben
  const reversed = isCalendarDay(from) && isCalendarDay(to) && from > to;
  const pagination = reversed ? undefined : data?.pagination;
  const totalPages = pagination?.totalPages ?? 1;

  return (
    <PilotThemeRoot bleed className={shell}>
      <div className={`${PAGE_GUTTER_X} pb-5 pt-6`}>
        <PilotBackLink href={backTo.href}>
          {backLinkLabel(backTo, "Pénztár")}
        </PilotBackLink>
        <PageHeader
          title="Eladások"
          description="Az eladások kezdő naptól záró napig, időponttal, végösszeggel, fizetési móddal és vevővel. Egy sorra kattintva az eladás lapja nyílik."
        />
      </div>

      <div className={`${PAGE_GUTTER_MX} mb-5 flex flex-wrap items-end gap-3`}>
        <div className="flex gap-2 text-xs font-semibold">
          <PilotButton
            variant={preset === "today" ? "primary" : "secondary"}
            size="regular"
            onClick={() => choose("today")}
          >
            Ma
          </PilotButton>
          <PilotButton
            variant={preset === "week" ? "primary" : "secondary"}
            size="regular"
            onClick={() => choose("week")}
          >
            Utolsó 7 nap
          </PilotButton>
        </div>
        <label className="flex flex-col gap-1 text-[10px] font-medium text-pilot-grey-500">
          Kezdő nap
          <PilotDateField
            value={from}
            max={to}
            onChange={(next) => {
              setFrom(next);
              setPage(1);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-medium text-pilot-grey-500">
          Záró nap
          <PilotDateField
            value={to}
            min={from}
            onChange={(next) => {
              setTo(next);
              setPage(1);
            }}
          />
        </label>
        <Link
          href={`/pos/osszesito`}
          className="pb-2 text-[13px] font-semibold text-pilot-aqua-700 hover:underline"
        >
          Összesítő fizetési módonként
        </Link>
      </div>

      <div className={`${PAGE_GUTTER_MX} mb-8`}>
        <PilotCard>
          <PilotCardHeader
            title="Eladások"
            action={
              pagination ? (
                <span className="text-[13px] text-pilot-grey-500">
                  {pagination.totalItems} eladás
                </span>
              ) : undefined
            }
          />
          {reversed ? (
            <div className="p-5">
              <Alert
                variant="danger"
                title="A kezdő nap a záró nap után van"
                description="Válassz olyan időszakot, ahol a kezdő nap nem későbbi a záró napnál."
              />
            </div>
          ) : error ? (
            <div className="p-5">
              <Alert
                variant="danger"
                title="Hiba történt"
                description={error}
              />
            </div>
          ) : loading && !data ? (
            <div className="p-5">
              <Skeleton className="h-4 w-1/3" />
            </div>
          ) : data && data.items.length === 0 ? (
            <p className="px-5 py-3 text-[13px] text-pilot-grey-500">
              Ebben az időszakban nem történt eladás.
            </p>
          ) : data ? (
            <div className="px-4" data-testid="pos-sales-list">
              {data.items.map((sale) => (
                <Link
                  key={sale.id}
                  href={`/pos/${sale.id}`}
                  className="grid w-full grid-cols-[minmax(0,1fr)_auto_12px] items-center gap-3 border-b border-pilot-grey-100 py-4 text-left last:border-0 hover:bg-pilot-grey-50"
                >
                  <span className="min-w-0">
                    <span className="block break-all text-[13px] font-semibold text-pilot-grey-900">
                      {sale.orderNumber}
                    </span>
                    <span className="mt-1 block text-[13px] text-pilot-grey-500">
                      {formatDateTimeHu(sale.createdAt)} ·{" "}
                      {sale.paymentMethod
                        ? METHOD_LABEL[sale.paymentMethod]
                        : "Nincs megadva"}{" "}
                      · {sale.lineCount} tétel
                      {sale.customerName ? ` · ${sale.customerName}` : ""}
                    </span>
                    {sale.returnedGross != null ? (
                      <span className="mt-1 block text-[13px] font-medium text-pilot-amber-700">
                        Visszavétel:{" "}
                        {posReturnBackText({
                          money: Number(sale.returnedGross),
                          points: sale.returnedPoints,
                        })}
                      </span>
                    ) : null}
                  </span>
                  <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-pilot-grey-900">
                    {formatMoney(sale.totalGross, "HUF", {
                      fractionDigits: 2,
                    })}
                  </span>
                  <span aria-hidden="true" className="text-pilot-grey-600">
                    ›
                  </span>
                </Link>
              ))}
            </div>
          ) : null}
          {pagination && totalPages > 1 ? (
            <div className="flex items-center justify-between gap-3 border-t border-pilot-grey-100 px-4 py-3">
              <PilotButton
                variant="secondary"
                size="regular"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Előző
              </PilotButton>
              <span className="text-[13px] tabular-nums text-pilot-grey-500">
                {page}. oldal / {totalPages}
              </span>
              <PilotButton
                variant="secondary"
                size="regular"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                Következő
              </PilotButton>
            </div>
          ) : null}
        </PilotCard>
      </div>
    </PilotThemeRoot>
  );
}
