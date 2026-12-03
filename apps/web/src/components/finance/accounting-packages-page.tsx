"use client";

import { Alert, EmptyState, PilotPageHeader, Skeleton } from "@acropora/ui";
import { hasPermission, PERMISSIONS } from "@acropora/types";
import type {
  MissingInvoiceMonth,
  MissingInvoicePackageCheck,
} from "@acropora/types";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import {
  PilotButton,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import {
  missingInvoicesApi,
  type MissingInvoicesExport,
} from "@/lib/api/missing-invoices";

import { formatMonth } from "./missing-invoices/missing-invoices-model";
import { isPdfLacking } from "./missing-invoices/missing-invoices-package-check";
import { SettlementTabs } from "./settlement-tabs";

export type AccountingPackageKind = "accountant" | "outgoing";

const COPY: Record<
  AccountingPackageKind,
  {
    title: string;
    description: string;
    button: string;
    noRight: string;
    path: string;
  }
> = {
  accountant: {
    title: "Könyvelői csomag",
    description:
      "A hónap bejövő számlái a számla kelte szerint, kifizetve vagy sem, a PDF-jeikkel egyben.",
    button: "Könyvelői csomag letöltése (PDF)",
    noRight: "A könyvelői csomaghoz finance.manage jog kell.",
    path: "/penzugy/konyveloi-csomag",
  },
  outgoing: {
    title: "Kimenő számlák",
    description: "A hónap kimenő számlái egy PDF-ben, a könyvelőnek.",
    button: "Kimenő számlák letöltése (PDF)",
    noRight: "A kimenő számlák csomagjához finance.manage jog kell.",
    path: "/penzugy/kimeno-szamlak",
  },
};

/** `ÉÉÉÉ-HH` alak, ahogy a szerver a hónapot kéri. */
const MONTH_SHAPE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A mai hónaptól visszafelé `count` naptári hónap, legújabb elöl. */
export function recentMonths(now: Date, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`,
    );
  }
  return out;
}

/**
 * A VÁLASZTHATÓ HÓNAPOK. A könyvelői csomag a hónap Megvan-számláit adja, ezért csak olyan hónap kínálkozik, amelyhez van bankkivonat
 * (a Hiányzó számlák havi oldala is ezt kérte, mielőtt a gomb ide költözött: `STATEMENT_MISSING` nélkül). A kimenő számlák csomagja
 * nem kér kivonatot: a hónaplista minden hónapja és az utolsó tizenkét naptári hónap, egyszer-egyszer, legújabb elöl.
 */
export function packageMonths(
  kind: AccountingPackageKind,
  listed: readonly MissingInvoiceMonth[],
  now: Date,
): string[] {
  if (kind === "accountant")
    return listed
      .filter((month) => month.status !== "STATEMENT_MISSING")
      .map((month) => month.month);
  return [
    ...new Set([
      ...listed.map((month) => month.month),
      ...recentMonths(now, 12),
    ]),
  ].sort((a, b) => b.localeCompare(a));
}

const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Az export nem tölthető le.";

/**
 * A KÖNYVELŐI CSOMAG ÉS A KIMENŐ SZÁMLÁK AZ ELSZÁMOLÁSOK KÖZÖTT (kártya 26596047; Balázs, 2026-12-03 12:55 UTC). A két letöltés eddig a
 * Hiányzó számlák havi oldalán állt, két gombként; most egy-egy fül az Elszámolásokban, hónap-választással. A jog ugyanaz, mint a
 * gombé volt: a végpontok `finance.manage`-et kérnek, ezért a fül is annak látszik. A hónap a `?honap=` paraméterből jön (a Hiányzó
 * számlák havi oldalának hivatkozása ezt adja), különben a legújabb választható.
 */
export function AccountingPackagesPage({
  kind,
}: {
  kind: AccountingPackageKind;
}) {
  const copy = COPY[kind];
  const { session } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const token = session?.token ?? "";
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.FINANCE_MANAGE),
  );
  const [listed, setListed] = useState<readonly MissingInvoiceMonth[] | null>(
    null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    missingInvoicesApi
      .months(token, controller.signal)
      .then((answer) => setListed(answer.months))
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(
          cause instanceof Error
            ? cause.message
            : "A hónaplista nem tölthető be.",
        );
        // a kimenő számlák csomagjához a hónaplista nélkül is van választható hónap (az utolsó tizenkettő)
        setListed([]);
      });
    return () => controller.abort();
  }, [canManage, token]);

  const months = useMemo(
    () => (listed ? packageMonths(kind, listed, new Date()) : []),
    [kind, listed],
  );
  const asked = params?.get("honap") ?? "";
  const month =
    MONTH_SHAPE.test(asked) && months.includes(asked)
      ? asked
      : (months[0] ?? "");

  const choose = (next: string) => router.replace(`${copy.path}?honap=${next}`);

  /*
    A CSOMAG SZEME A FÜLÖN IS (barracuda megjegyzése a #3186-on, acrobot 65765): a könyvelői csomag letöltése előtt a fül egy sorban
    megmondja, hány számlának hiányzik a PDF-je, ugyanabból az ellenőrzésből, mint a Hiányzó számlák havi oldalának sávja. `null`:
    töltés, `undefined`: az ellenőrzés nem érhető el (a letöltést nem akadályozza, csak a figyelmeztetés marad el).
  */
  const [check, setCheck] = useState<
    MissingInvoicePackageCheck | null | undefined
  >(null);
  useEffect(() => {
    if (kind !== "accountant" || !canManage || !month) return;
    const controller = new AbortController();
    setCheck(null);
    missingInvoicesApi
      .packageCheck(token, month, controller.signal)
      .then((answer) => setCheck(answer))
      .catch(() => {
        if (!controller.signal.aborted) setCheck(undefined);
      });
    return () => controller.abort();
  }, [kind, canManage, month, token]);
  const unpaidLacking = check
    ? check.unpaid.filter((invoice) => isPdfLacking(invoice.pdf)).length
    : 0;

  const download = async () => {
    setExporting(true);
    setNotice(null);
    try {
      const fetchExport: Promise<MissingInvoicesExport> =
        kind === "accountant"
          ? missingInvoicesApi.accountantPackage(token, month)
          : missingInvoicesApi.outgoingPackage(token, month);
      const { blob, fileName } = await fetchExport;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setNotice(errorText(cause));
    } finally {
      setExporting(false);
    }
  };

  return (
    <PilotThemeRoot className="space-y-6">
      <PilotPageHeader title={copy.title} description={copy.description} />
      <SettlementTabs />
      {!canManage ? (
        <Alert
          variant="danger"
          title="Nincs hozzáférésed"
          description={copy.noRight}
        />
      ) : listed === null ? (
        <Skeleton className="h-24" />
      ) : (
        <section
          aria-label={copy.title}
          className="space-y-4 rounded-2xl border border-pilot-grey-200 bg-white p-5"
        >
          {loadError ? (
            <Alert
              variant="danger"
              title="A hónaplista nem tölthető be"
              description={loadError}
            />
          ) : null}
          {months.length === 0 ? (
            <EmptyState
              title="Nincs választható hónap"
              description="A könyvelői csomaghoz egy hónapnak legalább egy bankkivonatára van szükség: töltsd fel a Hiányzó számlák oldalon."
            />
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              {check && check.lackingCount > 0 ? (
                <div
                  role="status"
                  className="flex w-full flex-wrap items-center justify-between gap-3 rounded-xl bg-pilot-amber-50 px-5 py-3 text-sm ring-1 ring-pilot-grey-200"
                >
                  <p className="text-pilot-grey-800">
                    <span className="font-semibold">
                      A könyvelői csomagból hiányzik {check.lackingCount} számla
                      PDF-je
                    </span>
                    {unpaidLacking > 0
                      ? ` (ebből ${unpaidLacking} még ki nem fizetett számla)`
                      : ""}
                    . A letöltés ettől még megy, de a csomag hiányos lesz.
                  </p>
                  <Link
                    href={`/penzugy/hianyzo-szamlak/${month}?packagePdf=MISSING`}
                    className="text-sm font-medium text-pilot-aqua-700 underline"
                  >
                    A hiányzók a Hiányzó számlák oldalon
                  </Link>
                </div>
              ) : null}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="package-month"
                  className="text-sm font-medium text-pilot-grey-900"
                >
                  Hónap
                </label>
                <PilotSelect
                  id="package-month"
                  value={month}
                  onChange={choose}
                  className="min-w-48"
                >
                  {months.map((value) => (
                    <option key={value} value={value}>
                      {formatMonth(value)}
                    </option>
                  ))}
                </PilotSelect>
              </div>
              <PilotButton
                variant="primary"
                size="regular"
                disabled={exporting || !month}
                onClick={() => void download()}
              >
                {exporting ? "Készül…" : copy.button}
              </PilotButton>
            </div>
          )}
          {notice ? (
            <Alert
              variant="danger"
              title="Az export nem sikerült"
              description={notice}
            />
          ) : null}
        </section>
      )}
    </PilotThemeRoot>
  );
}
