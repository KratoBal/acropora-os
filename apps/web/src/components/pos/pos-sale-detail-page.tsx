"use client";

import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardHeader,
  PageHeader,
  Skeleton,
} from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  PERMISSIONS,
  type PosPaymentMethod,
  type PosSaleDetail,
  type PosSaleLineSyncStatus,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { posApi } from "@/lib/api/pos";

const PAYMENT_METHOD_LABEL: Record<PosPaymentMethod, string> = {
  CASH: "Pénztárgép",
  CARD: "Kártya",
  TRANSFER: "Utalás",
  CASH_DESK: "Kassza",
};

const SYNC_LABEL: Record<PosSaleLineSyncStatus, string> = {
  OK: "OK",
  FAILED: "Hiba",
  PENDING: "Függőben",
  NOT_APPLICABLE: "Nincs küldendő",
  UNKNOWN: "Nem ismert",
};

export function PosSaleDetailPage({ saleId }: { saleId: string }) {
  const { session } = useAuth();
  const backTo = useReturnTo("/pos");
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_VIEW),
  );

  const [detail, setDetail] = useState<PosSaleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) return;
    setLoading(true);
    setError(null);
    void posApi
      .getSale(token, saleId)
      .then(setDetail)
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "Az eladás betöltése nem sikerült.",
        ),
      )
      .finally(() => setLoading(false));
  }, [canView, saleId, token]);

  if (!canView) {
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed ehhez az eladáshoz"
        description="A megnyitáshoz orders.view jogosultság szükséges."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PilotBackLink href={backTo.href} flush>
        {backLinkLabel(backTo, "Pénztár")}
      </PilotBackLink>
      <PageHeader
        title={detail ? detail.orderNumber : "Eladás"}
        description="POS eladás részletei"
      />

      {loading ? (
        <Card className="p-5">
          <Skeleton className="h-4 w-1/3" />
        </Card>
      ) : null}

      {error ? (
        <Alert variant="danger" title="Hiba történt" description={error} />
      ) : null}

      {detail ? (
        <>
          <Card>
            <CardHeader>
              <h2 className="text-sm font-semibold text-dusk-900">
                Áttekintés
              </h2>
              <Badge variant="success">{detail.status}</Badge>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-4">
                <div>
                  <dt className="text-dusk-500">Fizetési mód</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.paymentMethod
                      ? PAYMENT_METHOD_LABEL[detail.paymentMethod]
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Vevő</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.customerName ?? "Anonim vásárló"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Pénztáros</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.soldByName ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Időpont</dt>
                  <dd className="mt-1 text-dusk-700">
                    {new Date(detail.createdAt).toLocaleString("hu-HU")}
                  </dd>
                </div>
              </dl>
              <div className="mt-4 flex justify-end gap-6 border-t border-dusk-100 pt-4 text-sm">
                {detail.discountPercent ? (
                  <div className="text-right">
                    <p className="text-dusk-500">Végösszeg kedvezmény</p>
                    <p className="font-semibold text-dusk-700">
                      {detail.discountPercent}%
                    </p>
                  </div>
                ) : null}
                <div className="text-right">
                  <p className="text-dusk-500">Nettó</p>
                  <p className="font-semibold text-dusk-700">
                    {formatMoney(detail.totalNet, "HUF", { fractionDigits: 2 })}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-dusk-500">ÁFA</p>
                  <p className="font-semibold text-dusk-700">
                    {formatMoney(detail.totalTax, "HUF", { fractionDigits: 2 })}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-dusk-500">Bruttó</p>
                  <p className="text-lg font-bold text-dusk-900">
                    {formatMoney(detail.totalGross, "HUF", {
                      fractionDigits: 2,
                    })}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader>
              <h2 className="text-sm font-semibold text-dusk-900">Tételek</h2>
              <span className="text-xs text-dusk-500">
                {detail.lines.length.toLocaleString("hu-HU")} tétel
              </span>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left">
                <thead className="bg-dusk-50 text-[11px] font-bold uppercase tracking-wide text-dusk-500">
                  <tr>
                    <th className="px-5 py-3">Cikkszám</th>
                    <th className="px-4 py-3">Termék</th>
                    <th className="px-4 py-3 text-right">Menny.</th>
                    <th className="px-4 py-3 text-right">Nettó egységár</th>
                    <th className="px-4 py-3 text-right">ÁFA</th>
                    <th className="px-4 py-3 text-right">Kedvezmény</th>
                    <th className="px-4 py-3 text-right">Bruttó</th>
                    <th className="px-5 py-3">UNAS szinkron</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dusk-100 bg-white">
                  {detail.lines.map((line) => (
                    <tr key={line.id}>
                      <td className="px-5 py-3 font-mono text-xs text-dusk-700">
                        {line.sku}
                      </td>
                      <td className="px-4 py-3 text-sm text-dusk-700">
                        {line.productName}
                      </td>
                      <td className="px-4 py-3 text-right text-sm text-dusk-700">
                        {line.quantity} {line.unit}
                      </td>
                      <td className="px-4 py-3 text-right text-sm text-dusk-700">
                        {formatMoney(line.unitNet, "HUF", {
                          fractionDigits: 2,
                        })}
                      </td>
                      <td className="px-4 py-3 text-right text-sm text-dusk-700">
                        {line.taxRate}%
                      </td>
                      <td className="px-4 py-3 text-right text-sm text-dusk-700">
                        {line.discountPercent
                          ? `${line.discountPercent}%`
                          : "—"}
                      </td>
                      <td className="px-4 py-3 text-right text-sm font-semibold text-dusk-900">
                        {formatMoney(line.lineGross, "HUF", {
                          fractionDigits: 2,
                        })}
                      </td>
                      <td className="px-5 py-3">
                        <Badge
                          variant={
                            line.syncStatus === "OK"
                              ? "success"
                              : line.syncStatus === "FAILED"
                                ? "danger"
                                : "neutral"
                          }
                        >
                          {SYNC_LABEL[line.syncStatus]}
                        </Badge>
                        {line.syncError ? (
                          <p className="mt-1 text-xs text-rose-600">
                            {line.syncError}
                          </p>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      ) : null}
    </div>
  );
}
