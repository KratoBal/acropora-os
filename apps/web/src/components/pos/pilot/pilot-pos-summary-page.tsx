"use client";

import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import { formatDayHu } from "@/lib/format/date";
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
  type PosPaymentMethod,
  type PosPaymentSummaryCell,
  type PosPaymentSummaryDay,
  type PosPaymentSummaryKey,
  type PosPaymentSummaryResponse,
  type PosReturnLoyaltyIssue,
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
import { POS_PAYMENT_METHOD_LABEL } from "./pilot-pos-shared";

/** Összesítő: napi bontás fizetési módonként (Kassza külön oszlopon). */

const METHOD_LABEL: Record<PosPaymentSummaryKey, string> = {
  ...POS_PAYMENT_METHOD_LABEL,
  UNKNOWN: "Nincs megadva",
};

const BUDAPEST_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Today in Budapest, `YYYY-MM-DD` (the server splits days the same way). */
function today(now = new Date()): string {
  return BUDAPEST_DAY.format(now);
}

function shiftDay(day: string, delta: number): string {
  const shifted = new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

/*
  A NAPI ÖSSZESÍTŐ KERESZTTÁBLA (nap x fizetési mód), ezért telefonon vízszintesen görgethető marad
  (UI-áttekintés, 3. csomag, 2026-11-03): a kártya-forma egy kereszttáblánál az oszlopok összevetését
  venné el. A "Nap" oszlop görgetés közben a helyén marad (`sticky`), és egy sor szöveg jelzi, hogy van
  még oldalra tartalom (csak telefonon, `md:hidden`).
*/
export const SCROLL_HINT = "Görgess oldalra a további fizetési módokért.";
export const STICKY_FIRST_CELL = "sticky left-0 z-10 bg-white";

function Cell({ cell }: { cell: PosPaymentSummaryCell | undefined }) {
  if (!cell || cell.count === 0) {
    return <span className="text-pilot-grey-400">–</span>;
  }
  return (
    <span className="block">
      <span className="block font-semibold tabular-nums text-pilot-grey-900">
        {formatMoney(cell.totalGross, "HUF")}
      </span>
      <span className="block text-[10px] tabular-nums text-pilot-grey-500">
        {cell.count} db
      </span>
    </span>
  );
}

/** The money given back on the day, with how it was given back; it is not taken off the sales next to it. */
function ReturnedCell({
  returned,
}: {
  returned: PosPaymentSummaryDay["returned"];
}) {
  // not the table's columns: those are the ways of the SALES, and money may go back in a way nothing was sold with
  const used = (
    Object.keys(POS_PAYMENT_METHOD_LABEL) as PosPaymentMethod[]
  ).filter((method) => returned.byMethod[method]?.count);
  return (
    <>
      <Cell cell={returned.total} />
      {used.map((method) => (
        <span
          key={method}
          className="block whitespace-nowrap text-[10px] tabular-nums text-pilot-grey-500"
        >
          {POS_PAYMENT_METHOD_LABEL[method]}:{" "}
          {formatMoney(returned.byMethod[method]!.totalGross, "HUF")}
        </span>
      ))}
    </>
  );
}

/**
 * RETURNS WHOSE POINTS HAVE NOT GOT BACK (card 3b24c63d): we owe them to the customer, so they stand here whatever days are chosen,
 * until they are settled on the sale's page. An unreadable list says so: silence would read as "nothing is owed".
 */
function ReturnLoyaltyIssues({ token }: { token: string }) {
  const [issues, setIssues] = useState<PosReturnLoyaltyIssue[] | null>([]);
  useEffect(() => {
    let current = true;
    posApi
      .returnLoyaltyIssues(token)
      .then((next) => {
        if (current) setIssues(next);
      })
      .catch(() => {
        if (current) setIssues(null);
      });
    return () => {
      current = false;
    };
  }, [token]);
  if (issues?.length === 0) return null;
  return (
    <div className={`${PAGE_GUTTER_MX} mb-5`}>
      {issues ? (
        <Alert
          variant="danger"
          title={`${issues.length} visszavétel pontjának visszaírása nincs kész`}
        >
          <ul className="flex flex-col gap-1">
            {issues.map((issue) => (
              <li key={issue.returnId}>
                <Link
                  href={`/pos/${encodeURIComponent(issue.saleId)}`}
                  className="font-semibold underline"
                >
                  {issue.orderNumber}
                </Link>
                : {issue.number}, {issue.points} pont,{" "}
                {issue.state === "DIVERGED"
                  ? "elakadt"
                  : "több mint egy órája vár"}
              </li>
            ))}
          </ul>
        </Alert>
      ) : (
        <Alert
          variant="danger"
          title="Nem tudni, van-e visszavétel, amelynek a pontja nem ment vissza"
          description="A lista most nem olvasható. Töltsd újra a lapot."
        />
      )}
    </div>
  );
}

type Preset = "today" | "week";

export function PilotPosSummaryPage() {
  const { session } = useAuth();
  const backTo = useReturnTo("/pos");
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_VIEW),
  );

  const [from, setFrom] = useState(() => today());
  const [to, setTo] = useState(() => today());
  const [data, setData] = useState<PosPaymentSummaryResponse | null>(null);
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
  };

  useEffect(() => {
    if (!canView || !from || !to) return;
    // A later request must not be overwritten by a slower earlier one.
    let current = true;
    setLoading(true);
    setError(null);
    void posApi
      .paymentSummary(token, { from, to })
      .then((response) => {
        if (current) setData(response);
      })
      .catch((cause: unknown) => {
        if (!current) return;
        setData(null);
        setError(
          cause instanceof Error
            ? cause.message
            : "Az összesítő betöltése nem sikerült.",
        );
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [canView, from, to, token]);

  const shell =
    "flex min-h-screen flex-col bg-pilot-grey-50 [&_h1]:![font-family:inherit] [&_h2]:![font-family:inherit] [&_h3]:![font-family:inherit]";

  if (!canView) {
    return (
      <PilotThemeRoot bleed className={shell}>
        <div className="p-8">
          <Alert
            variant="danger"
            title="Nincs hozzáférésed az összesítőhöz"
            description="A megnyitáshoz orders.view jogosultság szükséges."
          />
        </div>
      </PilotThemeRoot>
    );
  }

  return (
    <PilotThemeRoot bleed className={shell}>
      <div className={`${PAGE_GUTTER_X} pb-5 pt-6`}>
        <PilotBackLink href={backTo.href}>
          {backLinkLabel(backTo, "Pénztár")}
        </PilotBackLink>
        <PageHeader
          title="Eladások összesítője"
          description="Napi bontás fizetési módonként. Csak a lezárt eladások számítanak, a bruttó végösszeggel. A visszavételek külön oszlopban állnak, az eladásokból nincsenek levonva."
        />
        <Link
          href={`/pos/eladasok?tol=${from}&ig=${to}`}
          className="mt-2 inline-block text-[13px] font-semibold text-pilot-aqua-700 hover:underline"
        >
          Eladások listája ebben az időszakban
        </Link>
      </div>

      <ReturnLoyaltyIssues token={token} />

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
            onChange={(nextValue) => setFrom(nextValue)}
          />
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-medium text-pilot-grey-500">
          Záró nap
          <PilotDateField
            value={to}
            min={from}
            onChange={(nextValue) => setTo(nextValue)}
          />
        </label>
      </div>

      <div className={`${PAGE_GUTTER_MX} mb-8`}>
        <PilotCard>
          <PilotCardHeader title="Fizetési módok" />
          {error ? (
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
          ) : data ? (
            <div className="px-4 pb-4">
              <p className="pb-2 text-[11px] text-pilot-grey-500 md:hidden">
                {SCROLL_HINT}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-pilot-grey-100 text-[10px] uppercase tracking-wide text-pilot-grey-500">
                      <th
                        className={`py-3 pr-3 font-semibold ${STICKY_FIRST_CELL}`}
                      >
                        Nap
                      </th>
                      {data.methods.map((method) => (
                        <th
                          key={method}
                          className="px-3 py-3 text-right font-semibold"
                        >
                          {METHOD_LABEL[method]}
                        </th>
                      ))}
                      <th className="py-3 pl-3 text-right font-semibold">
                        Összesen
                      </th>
                      <th className="py-3 pl-6 text-right font-semibold">
                        Visszavétel
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...data.days].reverse().map((day) => (
                      <tr
                        key={day.date}
                        className="border-b border-pilot-grey-100 last:border-0"
                      >
                        <td
                          className={`py-3 pr-3 tabular-nums text-pilot-grey-900 ${STICKY_FIRST_CELL}`}
                        >
                          {formatDayHu(day.date)}
                        </td>
                        {data.methods.map((method) => (
                          <td key={method} className="px-3 py-3 text-right">
                            <Cell cell={day.byMethod[method]} />
                          </td>
                        ))}
                        <td className="py-3 pl-3 text-right">
                          <Cell cell={day.total} />
                        </td>
                        <td className="py-3 pl-6 text-right">
                          <ReturnedCell returned={day.returned} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-pilot-grey-200">
                      <th
                        scope="row"
                        className={`py-3 pr-3 font-semibold ${STICKY_FIRST_CELL}`}
                      >
                        Összesen
                      </th>
                      {data.methods.map((method) => (
                        <td key={method} className="px-3 py-3 text-right">
                          <Cell cell={data.totals.byMethod[method]} />
                        </td>
                      ))}
                      <td className="py-3 pl-3 text-right">
                        <Cell cell={data.totals.total} />
                      </td>
                      <td className="py-3 pl-6 text-right">
                        <ReturnedCell returned={data.totals.returned} />
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          ) : null}
        </PilotCard>
      </div>
    </PilotThemeRoot>
  );
}
