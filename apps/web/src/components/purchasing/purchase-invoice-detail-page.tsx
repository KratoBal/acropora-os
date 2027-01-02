"use client";
import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import { useAssistantEntity } from "../assistant/page-context";

import {
  Alert,
  PageHeader,
  PilotDataTable,
  Skeleton,
  type PilotTableColumn,
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
} from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  PERMISSIONS,
  type PurchaseInvoiceDetail,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { purchasingApi } from "@/lib/api/purchasing";
import { currencyLabel } from "@/lib/format/currency";

import { PurchaseInvoiceScans } from "./purchase-invoice-scans";
import { PurchaseInvoiceLineCorrectionForm } from "./purchase-invoice-line-correction-form";
import { PurchaseInvoiceDraftBanner } from "./purchase-invoice-draft-banner";
import { PurchaseInvoiceDraftLineForm } from "./purchase-invoice-draft-line-form";
import { PurchaseInvoiceEditForm } from "./purchase-invoice-edit-form";
import { PurchaseInvoiceCancelForm } from "./purchase-invoice-cancel-form";

type PurchaseLine = PurchaseInvoiceDetail["lines"][number];

export const PURCHASE_LINE_TABLE_MIN_WIDTH = 1120;

/** The UNAS sync badge text of a line. */
export function purchaseSyncLabel(status: PurchaseLine["syncStatus"]): string {
  if (status === "OK") return "OK";
  if (status === "FAILED") return "Hiba";
  if (status === "NOT_LINKED") return "Nincs szinkronizálva";
  if (status === "NOT_APPLICABLE") return "Nem UNAS-termék";
  return "Függőben";
}

/*
  A SZÁMLA TÉTELEI A KÖZÖS TÁBLÁN (UI-áttekintés, 3. csomag, 2026-11-03). Telefonon a tábla
  kártyalistává alakul: a cikkszám a kártya címe, a többi oszlop a felirata mellett áll. A
  pénznem a számláról jön, ezért az oszlopok függvényből épülnek. A "Termék" az egyetlen
  rugalmas oszlop, a minimum a többi összege + 200 px.
*/
export function purchaseLineColumns(
  currency: string,
  invoiceStatus?: PurchaseInvoiceDetail["status"],
): PilotTableColumn<PurchaseLine>[] {
  return [
    {
      id: "sku",
      header: "Cikkszám",
      width: "110px",
      cell: (line) => (
        <span className="font-mono text-xs text-dusk-700">
          {line.sku ?? "—"}
        </span>
      ),
    },
    {
      id: "product",
      header: "Termék",
      cell: (line) =>
        line.variantId ? (
          <span className="break-words text-sm text-dusk-700">
            {line.productName}
            {line.sourceDescription ? (
              <span className="block text-xs text-dusk-500">
                Számlán: {line.sourceDescription}
              </span>
            ) : null}
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-2 text-sm text-dusk-700">
            <span>{line.sourceDescription ?? "—"}</span>
            <PilotBadge variant="amber">Nincs terméktörzsben</PilotBadge>
          </span>
        ),
    },
    {
      id: "ordered",
      header: "Rendelt",
      width: "90px",
      align: "right",
      cell: (line) => `${line.orderedQuantity} ${line.unit}`,
    },
    {
      id: "actual",
      header: "Tényleges",
      width: "90px",
      align: "right",
      cell: (line) => `${line.actualQuantity} ${line.unit}`,
    },
    {
      id: "allocations",
      header: "Projektkészlet",
      width: "190px",
      cell: (line) =>
        // a line with no product moved no stock: saying "Raktári: N" for it hid that nothing arrived (Luca's half-recorded invoice, 2026-12-10)
        !line.variantId ? (
          <span className="text-dusk-500">
            Nincs készlethatás: nincs termékhez kötve
          </span>
        ) : invoiceStatus === "DRAFT" ? (
          // a draft has moved no stock yet: the quantity arrives at "Bevételezés lezárása" (barracuda, #3407 review)
          <span className="text-dusk-500">
            Lezáráskor: {line.warehouseQuantity} {line.unit}
          </span>
        ) : line.projectAllocations.length > 0 ? (
          <div className="space-y-1 text-sm text-dusk-700">
            {line.projectAllocations.map((allocation) => (
              <div key={allocation.id}>
                <span className="font-medium text-dusk-900">
                  {allocation.projectNumber} · {allocation.projectName}
                </span>
                <span className="ml-1 text-xs text-dusk-500">
                  {allocation.quantity} {line.unit}
                </span>
              </div>
            ))}
            <p className="text-xs text-dusk-500">
              Raktári: {line.warehouseQuantity} {line.unit}
            </p>
          </div>
        ) : (
          <span className="text-dusk-500">
            Raktári: {line.warehouseQuantity} {line.unit}
          </span>
        ),
    },
    {
      id: "unitNet",
      header: "Egységár",
      width: "100px",
      align: "right",
      nowrap: true,
      cell: (line) =>
        formatMoney(line.unitNet, currency, { fractionDigits: 2 }),
    },
    {
      id: "discount",
      header: "Kedvezmény",
      width: "90px",
      align: "right",
      cell: (line) => (line.discountPercent ? `${line.discountPercent}%` : "—"),
    },
    {
      id: "lineNet",
      header: "Nettó sorérték",
      width: "110px",
      align: "right",
      nowrap: true,
      cell: (line) => (
        <span className="font-semibold text-dusk-900">
          {formatMoney(line.lineNet, currency, { fractionDigits: 2 })}
        </span>
      ),
    },
    {
      id: "sync",
      header: "UNAS szinkron",
      width: "140px",
      cell: (line) => (
        <div>
          <PilotBadge
            variant={
              line.syncStatus === "OK"
                ? "success"
                : line.syncStatus === "FAILED"
                  ? "danger"
                  : "grey"
            }
          >
            {purchaseSyncLabel(line.syncStatus)}
          </PilotBadge>
          {line.syncError ? (
            <p className="mt-1 text-xs text-rose-600">{line.syncError}</p>
          ) : null}
        </div>
      ),
    },
  ];
}

export function PurchaseInvoiceDetailPage({
  invoiceId,
}: {
  invoiceId: string;
}) {
  const { session } = useAuth();
  const backToList = useReturnTo("/beszerzes");
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PURCHASING_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PURCHASING_MANAGE),
  );
  const [editing, setEditing] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [addingLine, setAddingLine] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const [detail, setDetail] = useState<PurchaseInvoiceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  useAssistantEntity("Beszerzési számla", detail?.id, detail?.documentNumber);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) return;
    setLoading(true);
    setError(null);
    void purchasingApi
      .detail(token, invoiceId)
      .then(setDetail)
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A számla betöltése nem sikerült.",
        ),
      )
      .finally(() => setLoading(false));
  }, [canView, invoiceId, token]);

  if (!canView) {
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed ehhez a számlához"
        description="A megnyitáshoz purchasing.view jogosultság szükséges."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PilotBackLink href={backToList.href} flush>
        {backLinkLabel(backToList, "Beszerzés")}
      </PilotBackLink>
      <PageHeader
        title={detail ? detail.documentNumber : "Beszerzési számla"}
        description="Beérkezett beszállítói számla részletei"
        actions={
          <div className="flex flex-wrap gap-2">
            {detail && canManage && detail.status !== "CANCELLED" ? (
              <>
                {detail.status === "DRAFT" ? (
                  <PilotButton
                    variant="secondary"
                    onClick={() => {
                      setCancelling(false);
                      setEditing(false);
                      setCorrecting(false);
                      setAddingLine(true);
                    }}
                  >
                    Sor hozzáadása
                  </PilotButton>
                ) : null}
                {detail.status === "POSTED" || detail.status === "DRAFT" ? (
                  <PilotButton
                    variant="secondary"
                    onClick={() => {
                      setCancelling(false);
                      setCorrecting(false);
                      setEditing(true);
                      setAddingLine(false);
                    }}
                  >
                    Adatok javítása
                  </PilotButton>
                ) : null}
                {detail.status === "POSTED" || detail.status === "DRAFT" ? (
                  <PilotButton
                    variant="secondary"
                    onClick={() => {
                      setCancelling(false);
                      setEditing(false);
                      setCorrecting(true);
                      setAddingLine(false);
                    }}
                  >
                    Tételek javítása
                  </PilotButton>
                ) : null}
                <PilotButton
                  variant="secondary"
                  onClick={() => {
                    setEditing(false);
                    setCorrecting(false);
                    setCancelling(true);
                    setAddingLine(false);
                  }}
                >
                  Sztornó
                </PilotButton>
              </>
            ) : null}
          </div>
        }
      />

      {loading ? (
        <PilotCard className="p-5">
          <Skeleton className="h-4 w-1/3" />
        </PilotCard>
      ) : null}

      {error ? (
        <Alert variant="danger" title="Hiba történt" description={error} />
      ) : null}

      {detail && cancelling ? (
        <PurchaseInvoiceCancelForm
          token={token}
          detail={detail}
          onCancelled={(next) => {
            setDetail(next);
            setCancelling(false);
          }}
          onClose={() => setCancelling(false)}
        />
      ) : null}

      {detail?.status === "DRAFT" ? (
        <PurchaseInvoiceDraftBanner
          token={token}
          detail={detail}
          canManage={canManage}
          onClosed={setDetail}
        />
      ) : null}

      {detail?.status === "CANCELLED" ? (
        <Alert
          variant="info"
          title="Sztornózott számla"
          description={cancelledNote(detail)}
        />
      ) : null}

      {detail && correcting ? (
        <PurchaseInvoiceLineCorrectionForm
          token={token}
          detail={detail}
          onSaved={(next) => {
            setDetail(next);
            setCorrecting(false);
          }}
          onClose={() => setCorrecting(false)}
        />
      ) : null}

      {detail?.status === "DRAFT" && addingLine ? (
        <PurchaseInvoiceDraftLineForm
          token={token}
          detail={detail}
          onSaved={setDetail}
          onClose={() => setAddingLine(false)}
        />
      ) : null}

      {detail && editing ? (
        <PurchaseInvoiceEditForm
          token={token}
          detail={detail}
          onSaved={(next) => {
            setDetail(next);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : null}

      {detail ? (
        <>
          <PilotCard>
            <PilotCardHeader
              title="Áttekintés"
              action={
                <PilotBadge variant={detail.source === "EU" ? "blue" : "grey"}>
                  {detail.source === "EU" ? "EU-s beszerzés" : "Belföldi"}
                </PilotBadge>
              }
            />
            <div className="p-5">
              <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-4">
                <div>
                  <dt className="text-dusk-500">Beszállító</dt>
                  <dd className="mt-1 text-dusk-700">{detail.supplierName}</dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Számlaszám</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.supplierInvoiceNumber}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Számla kelte</dt>
                  <dd className="mt-1 text-dusk-700">
                    {new Date(detail.invoiceDate).toLocaleDateString("hu-HU")}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Fizetési határidő</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.dueDate
                      ? new Date(detail.dueDate).toLocaleDateString("hu-HU")
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Pénznem</dt>
                  <dd className="mt-1 text-dusk-700">
                    {currencyLabel(detail.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">MNB árfolyam</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.exchangeRate ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Fizetve</dt>
                  <dd className="mt-1 text-dusk-700">
                    <PilotBadge variant={detail.isPaid ? "success" : "grey"}>
                      {detail.isPaid
                        ? `Igen (${
                            detail.paidAt
                              ? new Date(detail.paidAt).toLocaleDateString(
                                  "hu-HU",
                                )
                              : "—"
                          })`
                        : "Nyitott"}
                    </PilotBadge>
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Rögzítve</dt>
                  <dd className="mt-1 text-dusk-700">
                    {new Date(detail.createdAt).toLocaleString("hu-HU")}
                  </dd>
                </div>
              </dl>
              {detail.note ? (
                <p className="mt-4 border-t border-dusk-100 pt-3 text-sm text-dusk-700">
                  {detail.note}
                </p>
              ) : null}
              <div className="mt-4 flex justify-end border-t border-dusk-100 pt-4 text-sm">
                <div className="text-right">
                  <p className="text-dusk-500">Nettó összeg</p>
                  <p className="text-lg font-bold text-dusk-900">
                    {formatMoney(detail.totalNet, detail.currency, {
                      fractionDigits: 2,
                    })}
                  </p>
                </div>
              </div>
            </div>
          </PilotCard>

          <PilotCard className="overflow-hidden">
            <PilotCardHeader
              title="Tételek"
              action={
                <span className="text-xs text-dusk-500">
                  {detail.lines.length.toLocaleString("hu-HU")} tétel
                </span>
              }
            />
            <PilotDataTable
              columns={purchaseLineColumns(detail.currency, detail.status)}
              rows={detail.lines}
              rowKey={(line) => line.id}
              rowTestId="purchase-line-row"
              minWidth={PURCHASE_LINE_TABLE_MIN_WIDTH}
            />
          </PilotCard>
          <PurchaseInvoiceScans
            token={token}
            invoiceId={detail.id}
            scans={detail.scans ?? []}
            canManage={canManage}
            onChange={(scans) => setDetail({ ...detail, scans })}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * A SZTORNÓZOTT SZÁMLA SZÖVEGE. Ha volt számlaképe, az ezen a számlán marad
 * (2408d6ad, acrobot 28406): a sztornó a bejövő számla jóváhagyását is
 * visszavonja, és az újrarögzített számla kép nélkül nem hagyható jóvá.
 */
export function cancelledNote(
  detail: Pick<PurchaseInvoiceDetail, "cancelledAt" | "cancelReason" | "scans">,
): string {
  const when = detail.cancelledAt
    ? `${new Date(detail.cancelledAt).toLocaleString("hu-HU")}: `
    : "";
  const scan = detail.scans?.length
    ? " A számlaképe ezen a számlán maradt: ha újra rögzíted, ott is csatold, különben bejövő számlaként nem hagyható jóvá."
    : "";
  return `${when}${detail.cancelReason ?? "a rögzítés vissza lett vonva"}. A készlete kiment, a száma újra rögzíthető.${scan}`;
}
