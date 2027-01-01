"use client";
import { Alert, Card } from "@acropora/ui";
import {
  formatMoney,
  posReturnBackText,
  type CustomerOrderListItem,
  type CustomerOrderListResponse,
} from "@acropora/types";
import Link from "next/link";
import { useEffect, useState } from "react";

import { customersApi } from "@/lib/api/customers";
import { formatReadAt } from "./customer-points-format";

/** A csatorna a felületen: a UNAS a webshop, a POS a bolt. */
const CHANNEL_LABELS: Record<string, string> = {
  UNAS: "Webshop",
  POS: "Bolt",
  MANUAL: "Kézi",
  SERVICE: "Szerviz",
  API: "API",
  MEDUSA: "Új webshop",
};

/** A webshop-rendelés üzleti állapota, ahogy a vevő is látja (a kirakat rendelés-állapot szavai). */
const BUSINESS_STATUS_LABELS: Record<string, string> = {
  PENDING_FULFILLMENT: "Feldolgozásra vár",
  CONFIRMED: "Visszaigazolva",
  STOCKING: "Készletezés alatt",
  SHIPPING: "Kiszállítás alatt",
  READY_FOR_PICKUP: "Átvehető",
  CLOSED: "Lezárva",
  CLOSED_UNSUCCESSFULLY: "Sikertelenül lezárva",
};

/** Az állapot oszlop: a webshop-rendelésnél az üzleti állapot, a bolti eladásnál nincs ilyen (az eladás kész). */
export const customerOrderState = (order: CustomerOrderListItem): string =>
  order.channel === "UNAS" && order.businessStatus
    ? (BUSINESS_STATUS_LABELS[order.businessStatus] ?? order.businessStatus)
    : order.channel === "POS"
      ? order.returnedGross == null
        ? "Eladva"
        : `Eladva, visszavétel: ${posReturnBackText({ money: Number(order.returnedGross), points: order.returnedPoints })}`
      : order.status;

/**
 * A VEVŐ RENDELÉSEI (kártya 5cb844bf; acrobot 65361): a legújabb elöl, a rendelésszám a csatorna saját adatlapjára visz (a webshop
 * rendelés a webshop adatlapjára, a bolti eladás a POS adatlapjára). Ha több rendelése van, mint a lista, a lista ezt kimondja.
 */
export function CustomerOrdersPanel({
  token,
  customerId,
}: {
  token: string;
  customerId: string;
}) {
  const [orders, setOrders] = useState<CustomerOrderListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    customersApi
      .orders(token, customerId, controller.signal)
      .then(setOrders)
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "A rendelések betöltése nem sikerült.",
        );
      });
    return () => controller.abort();
  }, [customerId, token]);

  return (
    <Card className="p-6" data-testid="customer-orders">
      <h2 className="font-semibold">Rendelések</h2>
      {error ? (
        <Alert
          className="mt-4"
          variant="danger"
          title="A rendelések nem töltődtek be"
          description={error}
        />
      ) : null}
      {orders && orders.items.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Még nincs rendelése.</p>
      ) : null}
      {orders && orders.items.length > 0 ? (
        <>
          <ul className="mt-4 divide-y divide-border">
            {orders.items.map((order) => (
              <li
                key={order.id}
                className="grid grid-cols-1 gap-1 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-4"
              >
                <div className="min-w-0">
                  {order.href ? (
                    <Link
                      href={order.href}
                      className="font-medium text-primary underline-offset-2 hover:underline"
                    >
                      {order.orderNumber}
                    </Link>
                  ) : (
                    <span className="font-medium">{order.orderNumber}</span>
                  )}
                  <span className="ml-2 text-muted">
                    {CHANNEL_LABELS[order.channel] ?? order.channel} ·{" "}
                    {formatReadAt(order.orderedAt)}
                  </span>
                </div>
                <span className="text-muted">{customerOrderState(order)}</span>
                <span className="font-medium tabular-nums sm:text-right">
                  {formatMoney(order.totalGross, order.currency)}
                </span>
              </li>
            ))}
          </ul>
          {orders.total > orders.items.length ? (
            <p className="mt-2 text-sm text-muted">
              Összesen {orders.total} rendelés; a legújabb {orders.items.length}{" "}
              látszik.
            </p>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}
