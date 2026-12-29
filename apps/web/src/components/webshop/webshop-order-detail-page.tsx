"use client";

import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import {
  Alert,
  Badge,
  Button,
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
  type UnasOrderDetail,
  type UnasOrderStockPublishSummary,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { unasOrdersApi } from "@/lib/api/unas-orders";

const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Piszkozat",
  PENDING: "Függőben",
  CONFIRMED: "Visszaigazolva",
  PICKING: "Szedés alatt",
  PACKED: "Csomagolva",
  SHIPPED: "Kiszállítva",
  COMPLETED: "Lezárva",
  CANCELLED: "Törölve",
  ON_HOLD: "Felfüggesztve",
};

// Literal-union-keyed (not Record<string, ...>, unlike STATUS_LABEL above)
// so a future addition to UnasOrderDetail's unasInvoiceStatus/invoices
// syncStatus union that's missed here is a compile error, not a silently
// undefined badge/label at runtime.
type UnasInvoiceStatus = NonNullable<UnasOrderDetail["unasInvoiceStatus"]>;
type UnasInvoiceSyncStatus = UnasOrderDetail["invoices"][number]["syncStatus"];
type BadgeVariant = "neutral" | "success" | "warning" | "danger" | "info";

const INVOICE_STATUS_LABEL: Record<UnasInvoiceStatus, string> = {
  NOT_BILLABLE: "Nem számlázható",
  BILLABLE: "Számlázható",
  BILLED: "Számlázva",
};

const INVOICE_STATUS_BADGE_VARIANT: Record<UnasInvoiceStatus, BadgeVariant> = {
  NOT_BILLABLE: "neutral",
  BILLABLE: "warning",
  BILLED: "success",
};

const INVOICE_SYNC_STATUS_LABEL: Record<UnasInvoiceSyncStatus, string> = {
  PENDING: "Feldolgozás alatt",
  RECEIVED: "Fogadva",
  ERROR: "Hiba",
};

const INVOICE_SYNC_STATUS_BADGE_VARIANT: Record<
  UnasInvoiceSyncStatus,
  BadgeVariant
> = {
  PENDING: "warning",
  RECEIVED: "success",
  ERROR: "danger",
};

/**
 * A RÉGI BOLT NYITOTT BOLTI ÁTVÉTELE (kártya 37232444, acrobot 85709): a beolvasás a készletet már levonta, az OS pénztára pedig nem tud a
 * rendelésről, tehát ott eladva másodszor is levonná. A pénztárgép külön rendszer: abba a boltban fizetett rendelés kell, az előre kifizetett
 * vagy már számlázott nem (második bizonylat lenne).
 */
export function oldPickupTillNote(
  order: Pick<
    UnasOrderDetail,
    | "status"
    | "unasStatusLabel"
    | "unasDeletedAt"
    | "shippingName"
    | "paymentName"
    | "invoices"
  >,
): string | null {
  const ended =
    order.unasDeletedAt !== null ||
    order.status === "COMPLETED" ||
    order.status === "CANCELLED" ||
    /lezár/i.test(order.unasStatusLabel ?? "");
  if (ended || !/személyes átvétel/i.test(order.shippingName ?? ""))
    return null;
  const till =
    "Az OS pénztárában ne add el: a készletet ez a rendelés már levonta, és ott másodszor is csökkenne.";
  return /üzletünkben/i.test(order.paymentName ?? "") &&
    !order.invoices.some((invoice) => invoice.invoiceNumber)
    ? `${till} Átadáskor a pénztárgépbe be kell ütni.`
    : till;
}

export function WebshopOrderDetailPage({ orderId }: { orderId: string }) {
  const { session } = useAuth();
  const backToList = useReturnTo("/webshop");
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_MANAGE),
  );

  const [detail, setDetail] = useState<UnasOrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshSuccessAt, setRefreshSuccessAt] = useState<Date | null>(null);
  const [restoredFalseDeletion, setRestoredFalseDeletion] = useState(false);
  const [stockPublish, setStockPublish] =
    useState<UnasOrderStockPublishSummary | null>(null);

  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  // the tab opens on the click itself: one opened after the download would be a blocked popup on a phone, where the plain link worked
  const openStoredPdf = async (invoiceId: string) => {
    const tab = window.open("", "_blank");
    setPdfBusyId(invoiceId);
    setPdfError(null);
    try {
      const blob = await unasOrdersApi.invoicePdf(token, orderId, invoiceId);
      const url = URL.createObjectURL(blob);
      if (tab) tab.location.href = url;
      else window.open(url, "_blank");
    } catch (cause) {
      tab?.close();
      setPdfError(
        cause instanceof Error ? cause.message : "A PDF nem tölthető le.",
      );
    } finally {
      setPdfBusyId(null);
    }
  };

  const handleRefresh = () => {
    const wasMarkedDeleted = Boolean(detail?.unasDeletedAt);
    setRefreshing(true);
    setRefreshError(null);
    setRefreshSuccessAt(null);
    setRestoredFalseDeletion(false);
    setStockPublish(null);
    void unasOrdersApi
      .refreshOrder(token, orderId)
      .then((refreshed) => {
        // Replaces the on-screen order and invoice data with what the
        // targeted UNAS refresh just returned - see
        // UnasOrderSyncService.refreshOrder(), which re-reads via
        // repository.findById() after applying the fetched order, so this
        // is exactly the same detail shape as the initial GET above.
        // unasDeletedAt non-null means this exact call just confirmed (or
        // had already confirmed) a physical UNAS deletion - see
        // UnasOrderSyncService.refreshOrder()'s NOT_FOUND branch - which
        // gets its own distinct message below instead of the generic
        // "adatai frissültek" one, per business rule 3's explicit
        // requirement for an understandable result either way.
        setDetail(refreshed);
        setRestoredFalseDeletion(
          wasMarkedDeleted && refreshed.unasDeletedAt === null,
        );
        setStockPublish(refreshed.stockPublish);
        setRefreshSuccessAt(new Date());
      })
      .catch((cause: unknown) =>
        setRefreshError(
          cause instanceof Error
            ? cause.message
            : "A rendelés frissítése nem sikerült.",
        ),
      )
      .finally(() => setRefreshing(false));
  };

  useEffect(() => {
    if (!canView) return;
    setLoading(true);
    setError(null);
    void unasOrdersApi
      .getOne(token, orderId)
      .then(setDetail)
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A rendelés betöltése nem sikerült.",
        ),
      )
      .finally(() => setLoading(false));
  }, [canView, orderId, token]);

  if (!canView) {
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed ehhez a rendeléshez"
        description="A megnyitáshoz orders.view jogosultság szükséges."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PilotBackLink href={backToList.href} flush>
        {backLinkLabel(backToList, "Webshop")}
      </PilotBackLink>
      <PageHeader
        title={detail ? detail.orderNumber : "Rendelés"}
        description="Webshop (UNAS) rendelés részletei"
        actions={
          <div className="flex flex-wrap gap-2">
            {canManage && detail ? (
              <Button
                variant="primary"
                onClick={handleRefresh}
                disabled={refreshing}
              >
                {refreshing ? "Frissítés…" : "Rendelés frissítése"}
              </Button>
            ) : null}
          </div>
        }
      />

      {loading ? (
        <Card className="p-5">
          <Skeleton className="h-4 w-1/3" />
        </Card>
      ) : null}

      {error ? (
        <Alert variant="danger" title="Hiba történt" description={error} />
      ) : null}

      {refreshError ? (
        <Alert
          variant="danger"
          title="A rendelés frissítése nem sikerült"
          description={refreshError}
        />
      ) : null}

      {stockPublish?.writeBlockedBy ? (
        <Alert
          variant="info"
          title="A UNAS-ba küldés ezen a szerveren ki van kapcsolva"
          description={`A rendelés frissült, a készlete nem ment a UNAS-ba (${stockPublish.writeBlockedBy}). A sorok várakoznak.`}
        />
      ) : null}

      {stockPublish && stockPublish.succeeded > 0 ? (
        <Alert
          variant="info"
          title="Az UNAS készlet frissült"
          description={`${stockPublish.succeeded} célzott készletpublikálás sikeresen befejeződött. Más rendelések várakozó készletsorai nem kerültek feldolgozásra.`}
        />
      ) : null}

      {stockPublish &&
      (stockPublish.retried > 0 || stockPublish.deadLettered > 0) ? (
        <Alert
          variant="danger"
          title="Az UNAS készletfrissítés nem fejeződött be"
          description={`Újrapróbálásra vár: ${stockPublish.retried}, végleges hibára került: ${stockPublish.deadLettered}. A helyi készletkönyvelés megmaradt; további rendelést ne állíts helyre a hiba kivizsgálásáig.`}
        />
      ) : null}

      {stockPublish &&
      stockPublish.superseded > 0 &&
      stockPublish.succeeded === 0 ? (
        <Alert
          variant="info"
          title="Újabb készletmozgás vár publikálásra"
          description="A rendeléshez tartozó sor időközben elavult, ezért nem írta felül az újabb készletállapotot. A globális készletszinkront továbbra se kapcsold be."
        />
      ) : null}

      {refreshSuccessAt && !refreshError && restoredFalseDeletion ? (
        <Alert
          variant="info"
          title="A téves törlésjelölés helyreállt"
          description="Az UNAS ugyanazzal a stabil rendelésazonosítóval visszaigazolta, hogy a rendelés él. A törlésjelölés megszűnt, és a helyi készletkorrekció auditált készletmozgással megtörtént."
        />
      ) : refreshSuccessAt && !refreshError && detail?.unasDeletedAt ? (
        <Alert
          variant="danger"
          title="A rendelést törölték a UNAS-ban"
          description={`A rendelés a UNAS-ban fizikailag törölve lett - a még ki nem forgatott készlet visszakönyvelésre került. A rendelés és korábbi mozgásai a rendszerben megmaradnak. Felismerve: ${new Date(detail.unasDeletedAt).toLocaleString("hu-HU")}`}
        />
      ) : refreshSuccessAt && !refreshError ? (
        <Alert
          variant="info"
          title="A rendelés adatai frissültek"
          description={`Utolsó UNAS-frissítés: ${refreshSuccessAt.toLocaleString("hu-HU")}`}
        />
      ) : null}

      {detail && oldPickupTillNote(detail) ? (
        <Alert
          variant="info"
          title="Bolti átvétel"
          description={oldPickupTillNote(detail)}
        />
      ) : null}

      {detail ? (
        <>
          <Card>
            <CardHeader>
              <h2 className="text-sm font-semibold text-dusk-900">
                Áttekintés
              </h2>
              <div className="flex items-center gap-2">
                {detail.unasDeletedAt ? (
                  <Badge variant="danger">
                    Törölve a UNAS-ban (
                    {new Date(detail.unasDeletedAt).toLocaleDateString("hu-HU")}
                    )
                  </Badge>
                ) : null}
                {!detail.unasDeletedAt ? (
                  <Badge
                    variant={
                      detail.status === "CANCELLED"
                        ? "danger"
                        : detail.status === "COMPLETED"
                          ? "success"
                          : "neutral"
                    }
                  >
                    {detail.unasStatusLabel ??
                      STATUS_LABEL[detail.status] ??
                      detail.status}
                  </Badge>
                ) : null}
              </div>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <dt className="text-dusk-500">Vevő</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.buyerName ?? "Ismeretlen vevő"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">E-mail</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.buyerEmail ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Fizetés</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.paymentName ?? "—"}
                    {detail.paymentStatus ? ` (${detail.paymentStatus})` : ""}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Szállítás</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.shippingName ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Rendelés időpontja</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.orderedAt
                      ? new Date(detail.orderedAt).toLocaleString("hu-HU")
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Rögzítve</dt>
                  <dd className="mt-1 text-dusk-700">
                    {new Date(detail.createdAt).toLocaleString("hu-HU")}
                  </dd>
                </div>
              </dl>
              <div className="mt-4 flex justify-end gap-6 border-t border-dusk-100 pt-4 text-sm">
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

          <Card>
            <CardHeader>
              <h2 className="text-sm font-semibold text-dusk-900">Számla</h2>
              <Badge
                variant={
                  detail.unasInvoiceStatus
                    ? INVOICE_STATUS_BADGE_VARIANT[detail.unasInvoiceStatus]
                    : "neutral"
                }
              >
                {detail.unasInvoiceStatus
                  ? INVOICE_STATUS_LABEL[detail.unasInvoiceStatus]
                  : "Nincs adat"}
              </Badge>
            </CardHeader>
            <CardContent>
              {pdfError ? (
                <Alert
                  variant="danger"
                  title="A számla nem nyitható meg"
                  description={pdfError}
                />
              ) : null}
              {detail.invoices.length > 0 ? (
                <ul className="divide-y divide-dusk-100">
                  {detail.invoices.map((invoice) => (
                    <li
                      key={invoice.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                    >
                      <div>
                        <p className="text-dusk-500">Számlaszám</p>
                        <p className="mt-1 text-sm font-semibold text-dusk-900">
                          {invoice.invoiceNumber}
                        </p>
                        {invoice.note ? (
                          <p className="mt-1 text-xs text-dusk-500">
                            {invoice.note}
                          </p>
                        ) : null}
                      </div>
                      <Badge
                        variant={
                          INVOICE_SYNC_STATUS_BADGE_VARIANT[invoice.syncStatus]
                        }
                      >
                        {INVOICE_SYNC_STATUS_LABEL[invoice.syncStatus]}
                      </Badge>
                      {invoice.cancelled ? (
                        <Badge variant="danger">Érvénytelenítve</Badge>
                      ) : null}
                      {invoice.pdfAvailable ? (
                        // our own copy: it opens after the cmfx link is gone too (16e1caf1)
                        <Button
                          variant="secondary"
                          disabled={pdfBusyId !== null}
                          onClick={() => void openStoredPdf(invoice.id)}
                        >
                          {pdfBusyId === invoice.id
                            ? "Megnyitás…"
                            : "Számla megnyitása (PDF)"}
                        </Button>
                      ) : invoice.externalUrl ? (
                        <a
                          href={invoice.externalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-semibold text-sky-600 hover:text-sky-700"
                        >
                          Számla megnyitása ↗
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-dusk-500">
                  Ehhez a rendeléshez a UNAS egyelőre nem jelentett kiállított
                  számlát.
                </p>
              )}
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader>
              <h2 className="text-sm font-semibold text-dusk-900">Tételek</h2>
              <span className="text-xs text-dusk-500">
                {detail.lines
                  .filter((line) => !line.unasRemovedAt)
                  .length.toLocaleString("hu-HU")}{" "}
                aktív tétel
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
                    <th className="px-4 py-3 text-right">Bruttó</th>
                    <th className="px-5 py-3">Készletszinkron</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dusk-100 bg-white">
                  {detail.lines.map((line) => (
                    <tr
                      key={line.id}
                      className={line.unasRemovedAt ? "bg-dusk-50/70" : ""}
                    >
                      <td className="px-5 py-3 font-mono text-xs text-dusk-700">
                        {line.sku}
                      </td>
                      <td className="px-4 py-3 text-sm text-dusk-700">
                        {line.description}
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
                      <td className="px-4 py-3 text-right text-sm font-semibold text-dusk-900">
                        {formatMoney(line.lineGross, "HUF", {
                          fractionDigits: 2,
                        })}
                      </td>
                      <td className="px-5 py-3">
                        {line.unasRemovedAt ? (
                          <Badge variant="neutral">
                            Eltávolítva az UNAS-ból
                          </Badge>
                        ) : line.variantId === null &&
                          line.syncStatus === "OK" ? (
                          <Badge variant="neutral">Nem raktárkészlet</Badge>
                        ) : (
                          <Badge
                            variant={
                              line.syncStatus === "OK" ? "success" : "danger"
                            }
                          >
                            {line.syncStatus === "OK" ? "OK" : "Hiba"}
                          </Badge>
                        )}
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
