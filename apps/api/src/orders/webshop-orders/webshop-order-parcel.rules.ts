import type {
  WebshopOrderParcel,
  WebshopOrderStatus,
  WebshopParcelSize,
} from "@acropora/types";

import { trackingUrlFor } from "../../integrations/carriers/tracking-url.js";
import type {
  CarrierCode,
  ParcelDestination,
} from "../../integrations/carriers/carrier.types.js";
import type { WebshopParcelView } from "../../integrations/carriers/webshop-parcel.service.js";
import type { MedusaOrderDetailRow } from "../../integrations/medusa/medusa-admin.client.js";
import { shippingOf } from "./webshop-order-detail.rules.js";
import {
  COD_PROVIDER_ID,
  orderPaymentProviderId,
  primaryPaymentCollection,
} from "./webshop-orders.rules.js";

/**
 * A WEBSHOP RENDELÉS CSOMAGJA, hálózat nélkül (Rendelések, 5. PR): mikor
 * adható fel, kinek és hová, és mennyi az utánvét. A létrehozás murena
 * szolgáltatása (`WebshopParcelService`, #1469), a duplikáció-védelemmel.
 */

/** Ezekben az állapotokban adható fel csomag: visszaigazolás után, lezárás előtt. */
const PARCEL_STATUSES: readonly WebshopOrderStatus[] = [
  "confirmed",
  "stocking",
  "out_for_delivery",
];

export function parcelRefusal(input: {
  status: WebshopOrderStatus | null;
  storePickup: boolean;
  carrier: "FOXPOST" | "GLS" | "MPL" | null;
  invoiceIssued: boolean;
  /** Előre utalás: a számla az utalás beérkezése után jön (d31a66a3, S1). */
  bankTransfer: boolean;
}): string | null {
  if (input.storePickup)
    return "Bolti átvételes rendeléshez nem adunk fel csomagot.";
  if (!input.status || !PARCEL_STATUSES.includes(input.status))
    return "Csomag a visszaigazolt, még le nem zárt rendeléshez adható fel.";
  if (!input.invoiceIssued)
    return input.bankTransfer
      ? "Előre utalásnál a számla az utalás beérkezése után állítható ki; a csomag utána adható fel."
      : "Előbb állítsd ki a számlát.";
  if (!input.carrier)
    return "A rendelés szállítási módjából nem derül ki a szállító (Foxpost, GLS vagy MPL).";
  return null;
}

const clean = (value: string | null | undefined) => value?.trim() || null;

/** A név magyar sorrendben, ahogy az adatlapon és a számlán. */
const nameOf = (
  address: MedusaOrderDetailRow["shipping_address"] | undefined,
) =>
  [address?.last_name, address?.first_name]
    .map(clean)
    .filter(Boolean)
    .join(" ") || null;

export type ParcelInput =
  | {
      ok: true;
      carrier: CarrierCode;
      recipient: { name: string; phone: string; email: string };
      destination: ParcelDestination;
      codHuf?: number;
    }
  | { ok: false; message: string };

/**
 * A SZÁLLÍTÓNAK MENŐ ADATOK A RENDELÉSBŐL. A címzett a szállítási cím neve és
 * telefonja (ha nincs, a számlázásié); csomagpontnál a pont azonosítója,
 * házhoz szállításnál a szállítási cím. Ami hiányzik, azt itt mondjuk ki, nem
 * a szállító angol hibájából.
 *
 * AZ UTÁNVÉT a rendelés végösszege egész forintban, csak utánvétes fizetésnél.
 */
export function parcelInputOf(order: MedusaOrderDetailRow): ParcelInput {
  const shipping = shippingOf(order.shipping_methods ?? []);
  if (!shipping.carrier)
    return {
      ok: false,
      message:
        "A rendelés szállítási módjából nem derül ki a szállító (Foxpost, GLS vagy MPL).",
    };
  const delivery = order.shipping_address;
  const billing = order.billing_address;
  const name = nameOf(delivery) ?? nameOf(billing);
  const phone = clean(delivery?.phone) ?? clean(billing?.phone);
  const email = clean(order.email);
  const missing = [
    name ? null : "név",
    phone ? null : "telefonszám",
    email ? null : "e-mail cím",
  ].filter(Boolean);
  if (missing.length)
    return {
      ok: false,
      message: `A címzettből hiányzik: ${missing.join(", ")}. A szállító enélkül nem veszi fel a csomagot.`,
    };

  let destination: ParcelDestination;
  if (shipping.pickupPoint) {
    if (!shipping.pickupPoint.id)
      return {
        ok: false,
        message:
          "A rendelés csomagpontjának nincs azonosítója a webshopban, ezért a csomag nem adható fel.",
      };
    destination =
      shipping.carrier === "MPL"
        ? mplPointDestination(shipping.pickupPoint.id, order)
        : { kind: "point", pointId: shipping.pickupPoint.id };
  } else {
    const zip = clean(delivery?.postal_code);
    const city = clean(delivery?.city);
    const address = [delivery?.address_1, delivery?.address_2]
      .map(clean)
      .filter(Boolean)
      .join(" ");
    if (!zip || !city || !address)
      return {
        ok: false,
        message:
          "A rendelésen nincs teljes szállítási cím (irányítószám, város, utca), ezért a csomag nem adható fel.",
      };
    destination = { kind: "home", zip, city, address };
  }

  // az utánvétnek csak munkamenete van: rekordra várva a csomag utánvét nélkül
  // ment volna fel, és a futár nem szedte volna be a pénzt (stage, 2026-10-06)
  // a teljesen kifizetett (ajándékkártya) rendelésen nincs mit beszedni: a megmaradt utánvét-munkamenet nem tesz rá 0 Ft-os utánvétet
  const cod =
    orderPaymentProviderId(
      primaryPaymentCollection(order.payment_collections),
    ) === COD_PROVIDER_ID && Math.round(Number(order.total)) > 0;
  // MPL with cash on delivery: the shop offers none, and its code is not measured (card 0588e52b); said here, not by the Posta
  if (cod && shipping.carrier === "MPL")
    return {
      ok: false,
      message:
        "MPL-lel utánvétes csomag nem adható fel: az MPL-utánvét nincs bekötve.",
    };
  return {
    ok: true,
    carrier:
      shipping.carrier === "FOXPOST"
        ? "foxpost"
        : shipping.carrier === "MPL"
          ? "mpl"
          : "gls",
    recipient: { name: name!, phone: phone!, email: email! },
    destination,
    ...(cod ? { codHuf: Math.round(Number(order.total)) } : {}),
  };
}

/**
 * Foxpost measures and sorts the parcels at its own depot, so nobody picks a size for it (Balázs, 2027-01-01, card 2d34bba5); its API
 * still refuses a parcel without one, so every parcel goes with this.
 */
export const FOXPOST_PARCEL_SIZE: WebshopParcelSize = "s";

/** The size the carrier gets: Foxpost the fixed one, MPL the one picked, GLS none. */
export const sizeFor = (
  carrier: CarrierCode,
  picked: WebshopParcelSize | undefined,
): WebshopParcelSize | undefined =>
  carrier === "foxpost"
    ? FOXPOST_PARCEL_SIZE
    : carrier === "mpl"
      ? picked
      : undefined;

/**
 * AZ MPL-PONT A WEBSHOP TÁROLT ADATÁBÓL (commerce #978): a pont azonosítója, a fajtája, a Posta-típusa (a kézbesítési mód) és a saját
 * címe, mert a Posta a pontra küldést a pont címével és a pont azonosítójával kéri. Ami hiányzik, azt a kliens mondja ki.
 */
const mplPointDestination = (
  pointId: string,
  order: MedusaOrderDetailRow,
): ParcelDestination => {
  const data = (order.shipping_methods?.[0]?.data ?? {}) as {
    mpl_pickup_point?: Record<string, unknown> | null;
  };
  const point = data.mpl_pickup_point ?? {};
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : null;
  const kind =
    point.kind === "locker" || point.kind === "postapont"
      ? point.kind
      : undefined;
  const type =
    point.service_point_type === "PM" ||
    point.service_point_type === "PP" ||
    point.service_point_type === "CS"
      ? point.service_point_type
      : undefined;
  const zip = text(point.zip);
  const city = text(point.city);
  const street = text(point.street);
  return {
    kind: "point",
    pointId,
    ...(kind ? { pointKind: kind } : {}),
    ...(type ? { postaPointType: type } : {}),
    ...(zip && city && street
      ? { pointAddress: { zip, city, address: street } }
      : {}),
  };
};

/** A csomag az adatlapon. */
export function parcelOf(
  view: WebshopParcelView | undefined,
  env: Record<string, string | undefined> = process.env,
): WebshopOrderParcel | null {
  if (!view) return null;
  return {
    carrier:
      view.carrier === "foxpost"
        ? "FOXPOST"
        : view.carrier === "mpl"
          ? "MPL"
          : "GLS",
    reference: view.reference,
    parcelNumber: view.parcelNumber,
    stub: view.stub,
    size: view.size,
    codHuf: view.codHuf,
    createdAt: view.createdAt.toISOString(),
    trackingUrl: view.stub
      ? null
      : trackingUrlFor(view.carrier, view.parcelNumber, env),
  };
}
