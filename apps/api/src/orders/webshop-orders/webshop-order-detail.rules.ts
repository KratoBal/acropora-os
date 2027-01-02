import { sentBackRefundsOf } from "./webshop-order-sent-back.rules.js";
import {
  WEBSHOP_ORDER_STATUSES,
  WEBSHOP_ORDER_STATUS_LABELS,
  foxpostPointType,
  mplPointType,
  pointKindOf,
  type WebshopOrderAddress,
  type WebshopOrderDetail,
  type WebshopOrderLine,
  type WebshopOrderStatus,
  type WebshopOrderStep,
} from "@acropora/types";
import { Prisma } from "@acropora/database";

import type {
  MedusaOrderAddressRow,
  MedusaOrderBusinessStatus,
  MedusaOrderDetailRow,
  MedusaOrderPayment,
  MedusaOrderOverviewRow,
} from "../../integrations/medusa/medusa-admin.client.js";
import {
  addressEditOf,
  notesEditOf,
  notesOf,
  methodEditOf,
  pointEditOf,
} from "./webshop-order-address.rules.js";
import { cardPaymentOf } from "./webshop-order-card-payment.rules.js";
import {
  cancelledOrderReason,
  CUSTOM_LINE_KIND,
  GIFT_CARD_LINE_KIND,
} from "./webshop-order-invoice.rules.js";
import {
  lineEditRefusal,
  customLineVatRateOf,
  lineTotalLimits,
} from "./webshop-order-lines.rules.js";
import { shippingGateMissing } from "./webshop-order-shipping-gate.rules.js";
import {
  creditCoverOf,
  creditsPaidOf,
  moneyOnOrder,
  nothingToPayOf,
  orderCreditsOf,
} from "./webshop-order-credits.rules.js";
import {
  cancelledInShop,
  confirmationMissingOf,
  isStorePickupMethod,
  storePickupOptionIdFrom,
  BANK_TRANSFER_PROVIDER_ID,
  isStale,
  orderPaymentProviderId,
  paymentMethodLabel,
  paymentStateOf,
  type ConfirmationLetter,
  type WebshopOrderFacts,
  primaryPaymentCollection,
} from "./webshop-orders.rules.js";
import { variantNameOf } from "./webshop-line-variant.js";

/**
 * A WEBSHOP RENDELÉS ADATLAPJÁNAK SZABÁLYAI, hálózat nélkül: a Medusa
 * rendelés-részletéből és a webshop üzleti státuszából az OS adatlapja.
 */

const isStatus = (
  code: string | null | undefined,
): code is WebshopOrderStatus =>
  !!code && (WEBSHOP_ORDER_STATUSES as readonly string[]).includes(code);

/**
 * A NÉV MAGYAR SORRENDBEN: vezetéknév, keresztnév. A kirakat `last_name`
 * mezője a vezetéknév (a címűrlapon „Vezetéknév”, `family-name`), tehát az
 * elöl áll; ugyanez kerül a számlára is (`webshop-order-invoice.rules.ts`).
 */
const nameOf = (address: MedusaOrderAddressRow | null | undefined) =>
  [address?.last_name, address?.first_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ") || null;

export function addressOf(
  address: MedusaOrderAddressRow | null | undefined,
): WebshopOrderAddress | null {
  if (!address) return null;
  const place = [address.postal_code, address.city]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  const street = [address.address_1, address.address_2]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  const line = [place, street].filter(Boolean).join(", ") || null;
  const taxId = address.metadata?.tax_id;
  const result = {
    name: nameOf(address),
    company: address.company?.trim() || null,
    line,
    countryCode: address.country_code?.toUpperCase() ?? null,
    phone: address.phone?.trim() || null,
    fields: {
      lastName: address.last_name?.trim() ?? "",
      firstName: address.first_name?.trim() ?? "",
      company: address.company?.trim() || null,
      taxNumber:
        typeof taxId === "string" && taxId.trim() ? taxId.trim() : null,
      postalCode: address.postal_code?.trim() ?? "",
      city: address.city?.trim() ?? "",
      line1: address.address_1?.trim() ?? "",
      line2: address.address_2?.trim() || null,
      phone: address.phone?.trim() || null,
      countryCode: (address.country_code ?? "hu").toUpperCase(),
    },
  };
  return result.name || result.company || result.line ? result : null;
}

/**
 * A DÍJSOR NEM TERMÉK. Az utánvét kezelési díja a webshopban külön tételsor,
 * a metaadata jelöli (commerce `goods-total.ts`, `cod-fee-line-item.ts`); a
 * címe NEM azonosító. A díjsorok a tételek közül kimaradnak, az összegük
 * külön sor az összesítésben.
 */
const isFee = (item: MedusaOrderDetailRow["items"][number]) =>
  item.metadata?.acropora_line_item_kind === "fee";

export function linesOf(items: MedusaOrderDetailRow["items"]): {
  lines: WebshopOrderLine[];
  feeTotal: number;
} {
  const lines = items
    .filter((item) => !isFee(item))
    .map((item) => ({
      id: item.id,
      title: item.product_title || item.title,
      variantTitle: variantNameOf(item),
      sku: item.variant_sku,
      quantity: Number(item.quantity),
      unitPrice: Number(item.unit_price),
      total: Number(item.total),
      ...(item.metadata?.acropora_line_item_kind === GIFT_CARD_LINE_KIND && {
        giftCard: true as const,
      }),
      ...(item.metadata?.acropora_line_item_kind === CUSTOM_LINE_KIND && {
        custom: true as const,
      }),
    }));
  const feeTotal = items
    .filter(isFee)
    .reduce((sum, item) => sum + Number(item.total), 0);
  return { lines, feeTotal };
}

type PickupPointData = {
  id?: string;
  name?: string;
  address?: string;
  type?: string;
  /** Foxpost: a pont típusa a Foxpost saját címkéjével („FOXPOST Z-BOX”). */
  variant?: string;
  /** MPL (commerce #978): a pont fajtája (postapont, locker) és a Posta típusa (PM, PP, CS). */
  kind?: string;
  service_point_type?: string;
} | null;

export function shippingOf(
  methods: MedusaOrderDetailRow["shipping_methods"],
  pickupOptionId: string | null = storePickupOptionIdFrom(),
): WebshopOrderDetail["shipping"] {
  const method = methods[0];
  const data = (method?.data ?? {}) as {
    foxpost_pickup_point?: PickupPointData;
    gls_pickup_point?: PickupPointData;
    mpl_pickup_point?: PickupPointData;
  };
  const foxpost = data.foxpost_pickup_point ?? null;
  const gls = data.gls_pickup_point ?? null;
  const mpl = data.mpl_pickup_point ?? null;
  const point = foxpost ?? gls ?? mpl;
  const name = method?.name ?? null;
  return {
    method: name,
    storePickup: isStorePickupMethod(
      { shippingOptionId: method?.shipping_option_id, name },
      pickupOptionId,
    ),
    carrier:
      foxpost || /foxpost/i.test(name ?? "")
        ? "FOXPOST"
        : gls || /^gls/i.test(name ?? "")
          ? "GLS"
          : mpl || /^mpl\b/i.test(name ?? "")
            ? "MPL"
            : null,
    pickupPoint: point?.name
      ? {
          id: point.id ?? null,
          name: point.name,
          address: point.address ?? null,
          kind: gls ? pointKindOf(point.type) : null,
          type: foxpost?.variant?.trim()
            ? foxpostPointType(foxpost.variant)
            : mpl
              ? mplPointType(mpl.service_point_type, mpl.kind)
              : null,
        }
      : null,
  };
}

export function paymentOf(
  collections: MedusaOrderDetailRow["payment_collections"],
  total: number,
): WebshopOrderDetail["payment"] {
  const collection = primaryPaymentCollection(collections);
  if (!collection) return null;
  const payment = collection.payments?.[0];
  // a függő fizetésnek csak munkamenete van (lásd orderPaymentProviderId)
  const providerId = orderPaymentProviderId(collection);
  const intent = payment?.data?.id;
  /*
    A DIFFERENCE PAID BY LINK STANDS ON A SECOND COLLECTION: an order that got
    more expensive than its hold keeps the first collection, and the buyer pays
    the rest on a new one. What was taken and what went back is the sum of all
    of them (a canceled one without money adds nothing); the hold (authorized
    amount, Stripe id, and the state while it waits) stays the first one's,
    because that is what the dispatch captures and the release lets go.
  */
  const others = (collections ?? []).filter((other) => other !== collection);
  const otherCaptured = sumOf(others.map((other) => other.captured_amount));
  const otherRefunded = sumOf(others.map((other) => other.refunded_amount));
  const captured = sumOf([collection.captured_amount, otherCaptured]);
  const refunded = sumOf([collection.refunded_amount, otherRefunded]);
  const firstState = paymentStateOf({
    provider_id: providerId,
    status: collection.status,
    amount: collection.amount,
    captured_amount: collection.captured_amount,
    refunded_amount: collection.refunded_amount,
  });
  // while nothing was taken from the first one, a refund elsewhere does not end its hold
  const state =
    refunded > 0 && Number(collection.captured_amount ?? 0) > 0
      ? paymentStateOf({
          provider_id: providerId,
          status: collection.status,
          amount: collection.amount,
          captured_amount: captured,
          refunded_amount: refunded,
        })
      : firstState;
  return {
    method: paymentMethodLabel(providerId),
    state,
    authorized:
      collection.authorized_amount != null
        ? Number(collection.authorized_amount)
        : collection.amount != null
          ? Number(collection.amount)
          : null,
    // while the hold waits, what was paid on top and stayed is not taken again (as the shop captures)
    toCapture:
      state === "AUTHORIZED"
        ? whole(total - (otherCaptured - otherRefunded))
        : total,
    captured,
    refunded,
    // CSAK az azonosító: a PaymentIntent többi mezője (a client_secret is) a szerveren marad
    stripePaymentIntentId:
      providerId === "pp_stripe_stripe" &&
      typeof intent === "string" &&
      intent.startsWith("pi_")
        ? intent
        : null,
  };
}

const whole = (value: number) => Math.round(value * 100) / 100;
const sumOf = (amounts: readonly (number | null | undefined)[]) =>
  whole(amounts.reduce<number>((sum, each) => sum + Number(each ?? 0), 0));

/**
 * AZ ÖSSZESÍTŐ SOROK A KEDVEZMÉNY ELŐTTI RÉSZÖSSZEGTŐL ADJÁK KI A VÉGÖSSZEGET (kártya 50df4bfe; mérve a teszten a #330-on: 8 000 Ft,
 * 10% kupon: „7 200 / 800 / 7 200” állt): a részösszeg a tételek bruttója a kedvezmény ELŐTT (a díjsor nélkül), a szállítás is
 * kedvezmény előtti, és a kettő kedvezménye együtt a `discount_total`. Ha a webshop válasza a kedvezmény előtti összegeket nem hozza,
 * a sorok maradnak a kedvezmény utániak.
 */
export function orderSumsOf(
  order: Pick<
    MedusaOrderDetailRow,
    | "original_item_total"
    | "original_shipping_total"
    | "discount_total"
    | "shipping_total"
  >,
  lines: readonly WebshopOrderLine[],
  feeTotal: number,
): { subtotal: number; discount: number; shipping: number } {
  const discount = whole(Number(order.discount_total ?? 0));
  const items = order.original_item_total;
  const shipping = order.original_shipping_total;
  if (items == null || shipping == null)
    return {
      subtotal: lines.reduce((sum, line) => sum + line.total, 0),
      discount,
      shipping: Number(order.shipping_total ?? 0),
    };
  return {
    subtotal: whole(Number(items) - feeTotal),
    discount,
    shipping: whole(Number(shipping)),
  };
}

/**
 * A FIZETÉS A JÓVÁÍRÁSOKKAL (lásd `creditCoverOf`): a teljesen fedezett rendelés fizetett, a mód a jóváírásé. A lemondott vagy
 * sikertelenül lezárt rendelés marad, ahogy a webshop mondja (a jóváírás visszament), és az is, amelyiken pénz vagy zárolás áll.
 */
export function paymentWithCredits(
  payment: WebshopOrderDetail["payment"],
  input: {
    total: number;
    credits: WebshopOrderDetail["totals"]["credits"];
    calledOff: boolean;
    /** Lásd `moneyOnOrder`. */
    moneyTaken: boolean;
  },
): WebshopOrderDetail["payment"] {
  if (input.calledOff || input.moneyTaken) return payment;
  const cover = creditCoverOf(input.total, creditsPaidOf(input.credits));
  if (!cover) return payment;
  return {
    method: cover.method,
    state: "CAPTURED",
    authorized: null,
    toCapture: 0,
    captured: 0,
    refunded: 0,
    stripePaymentIntentId: null,
    paidByCredits: cover.amount,
  };
}

/** Előre utalásnál a Számla lépés: az OS állítja ki, az utalás beérkezése után (d31a66a3, S1). */
export const TRANSFER_INVOICE_STEP = "Kiállítható az utalás beérkezése után";
/** Előre utalásnál a csomag oka: a számla, és előtte az utalás beérkezése. */
export const TRANSFER_PARCEL_WAIT = "A számla az utalás beérkezése után jön";

const AFTER = (
  reached: readonly (string | null)[],
  ...codes: WebshopOrderStatus[]
) =>
  reached.some((code) => (codes as readonly (string | null)[]).includes(code));

/** What the bar needs to know to tell an order that is over. */
export interface WebshopOrderStepsEnd {
  /** Medusa's own order is canceled, whatever the business status says. */
  cancelled: boolean;
  /** The business statuses the order has been through (the status history). */
  passed: readonly string[];
}

/**
 * A FELDOLGOZÁSI SÁV (a prompt 5. pontja). Kiszállításnál öt lépés, bolti
 * átvételnél négy. Az első nem kész lépés a jelenlegi; egy későbbi lépés,
 * aminek konkrét akadálya van, „blocked” a mondatával (a csomag a számla
 * előtt: „Előbb állítsd ki a számlát”).
 *
 * VÉGÁLLAPOTBAN (lezárt, sikertelenül lezárt vagy lemondott rendelés) nincs
 * függő lépés: a sáv a ténylegesen megtett lépéseket és magát a végállapotot
 * mutatja. A webshopban lemondott rendelés vége „Lemondva” akkor is, ha
 * üzletileg lezárt (`cancelledInShop`); a sikertelen vég jelzést kap.
 */
export function stepsOf(
  code: WebshopOrderStatus | null,
  storePickup: boolean,
  facts: WebshopOrderFacts,
  cardPayment: boolean,
  /** A prepaid order whose whole transfer is not in yet (d31a66a3, S1): the invoice waits for it. */
  bankTransfer: boolean,
  end: WebshopOrderStepsEnd,
): WebshopOrderStep[] {
  const over =
    code === "closed" || code === "closed_unsuccessfully" || end.cancelled;
  // the history counts only once the order is over: an open one is where its status says
  const reached = over ? [...end.passed, code] : [code];
  const confirmed = AFTER(
    reached,
    "confirmed",
    "stocking",
    "out_for_delivery",
    "ready_for_pickup",
    "closed",
  );
  const draft: Omit<WebshopOrderStep, "state">[] = [];
  const done = new Set<string>();
  const blocked = new Map<string, string>();
  draft.push({
    key: "confirm",
    label: "Visszaigazolás",
    detail: confirmed ? "Visszaigazolva" : "Visszaigazolásra vár",
  });
  if (confirmed) done.add("confirm");
  draft.push({
    key: "invoice",
    label: "Számla",
    /*
      ELŐRE UTALÁSNÁL A SZÁMLA AZ UTALÁS BEÉRKEZÉSE UTÁN JÖN (d31a66a3, S1): a
      Számlázz.hu Autokassza ki van kapcsolva, az OS állítja ki, de csak a
      rögzített beérkezésre. A lépés ezért azt mondja meg, mire vár, nem hív
      kiállításra (stage-próba, 2026-10-07: a #56-on „Számla kiállítása” állt,
      és a gomb 409-et kapott).
    */
    detail:
      facts.invoiceNumber ??
      (bankTransfer ? TRANSFER_INVOICE_STEP : "Számla kiállítása"),
  });
  if (facts.invoiceNumber) done.add("invoice");
  if (storePickup) {
    draft.push({
      key: "pickup",
      label: "Átvehető",
      detail: "Értesítés a vevőnek",
    });
    if (AFTER(reached, "ready_for_pickup", "closed")) done.add("pickup");
    draft.push({
      key: "closed",
      label: "Átvéve a boltban",
      detail: "Végállapot",
    });
  } else {
    draft.push({
      key: "parcel",
      label: "Csomag",
      detail: facts.parcel?.parcelNumber ?? "Csomagfeladás",
    });
    if (facts.hasParcel) done.add("parcel");
    else if (!facts.invoiceNumber)
      blocked.set(
        "parcel",
        bankTransfer ? TRANSFER_PARCEL_WAIT : "Előbb állítsd ki a számlát",
      );
    draft.push({
      key: "delivery",
      label: "Kiszállítás",
      detail: cardPayment ? "Levonás a kártyáról" : "Átadás a futárnak",
    });
    if (AFTER(reached, "out_for_delivery", "closed")) done.add("delivery");
    draft.push({
      key: "closed",
      label: "Átvéve / Lezárva",
      detail: "Végállapot",
    });
  }
  if (over) {
    const last = draft.at(-1)!;
    const cancelled = cancelledInShop(end.cancelled, code);
    const label = cancelled
      ? "Lemondva"
      : code === "closed_unsuccessfully"
        ? "Sikertelenül lezárva"
        : last.label;
    const unsuccessful = cancelled || code === "closed_unsuccessfully";
    return [
      ...draft
        .slice(0, -1)
        .filter((step) => done.has(step.key))
        .map((step) => ({ ...step, state: "done" as const })),
      {
        ...last,
        label,
        state: "done" as const,
        ...(unsuccessful ? { unsuccessful: true as const } : {}),
      },
    ];
  }

  let currentGiven = false;
  return draft.map((step) => {
    if (done.has(step.key)) return { ...step, state: "done" as const };
    const reason = blocked.get(step.key);
    if (!currentGiven) {
      currentGiven = true;
      return reason
        ? { ...step, detail: reason, state: "blocked" as const }
        : { ...step, state: "current" as const };
    }
    return reason
      ? { ...step, detail: reason, state: "blocked" as const }
      : { ...step, state: "todo" as const };
  });
}

/** A történet: a státusz-váltások, a létrejövéssel kezdve. */
export function historyOf(
  status: MedusaOrderBusinessStatus | null,
): WebshopOrderDetail["history"] {
  return (status?.history ?? []).map((entry) => ({
    at: entry.created_at,
    text:
      entry.from_status === null
        ? `Rendelés létrejött · ${entry.to_label}`
        : `${entry.from_label} → ${entry.to_label}${entry.actor === "carrier" ? " (futár)" : entry.source === "payment_deadline" ? " (fizetési határidő lejárt, rendszer)" : ""}`,
    mail: entry.notification
      ? {
          status: entry.notification.status,
          at: entry.notification.at,
          resent: entry.notification.resent,
        }
      : null,
  }));
}

/** The shop's cancel as a history row (card cc4a8ccb): the business status history does not carry it. */
const cancelRowOf = (
  at: string | null | undefined,
): WebshopOrderDetail["history"] =>
  at ? [{ at, text: "Lemondva a webshopban", mail: null }] : [];

export const relatedOf = (
  metadata: Record<string, unknown> | null,
): { id: string; role: "pickup" | "parent" } | null => {
  const pickup = metadata?.acropora_pickup_order_id;
  if (typeof pickup === "string" && pickup)
    return { id: pickup, role: "pickup" };
  const parent = metadata?.acropora_parent_order_id;
  if (typeof parent === "string" && parent)
    return { id: parent, role: "parent" };
  return null;
};

/**
 * A SZÉTBONTÁS KULCSAI (commerce, murena 26630): az eredetin
 * `acropora_split_order_ids`, a bontotton `acropora_split_from_order_id`.
 * Szándékosan nem a vegyes kosár kulcsai: azokból a közös kártyás levonás a
 * párt keresi, és a bontott rendelés nem ül az eredeti zárolásán.
 */
export function splitIdsOf(metadata: Record<string, unknown> | null): {
  from: string | null;
  into: string[];
} {
  const from = metadata?.acropora_split_from_order_id;
  const into = metadata?.acropora_split_order_ids;
  return {
    from: typeof from === "string" && from ? from : null,
    into: Array.isArray(into)
      ? into.filter((id): id is string => typeof id === "string" && !!id)
      : [],
  };
}

/**
 * A FÉLBEMARADT SZÉTBONTÁS (commerce #504, acrobot 26807): az eredeti
 * `acropora_split_requests` rekordjai közül az első, ami nincs kész. A
 * tételei már kikerültek innen; a webshop a következő kérésre befejezi.
 */
export function unfinishedSplitOf(
  metadata: Record<string, unknown> | null,
): WebshopOrderDetail["split"]["unfinished"] {
  const requests = metadata?.acropora_split_requests;
  if (!requests || typeof requests !== "object") return null;
  for (const [requestId, record] of Object.entries(
    requests as Record<string, unknown>,
  )) {
    if (!record || typeof record !== "object") continue;
    const { done, moved } = record as { done?: unknown; moved?: unknown };
    if (done === true || !Array.isArray(moved)) continue;
    const lines = moved.flatMap((line: unknown) => {
      const { from_item_id, title, quantity } = (line ?? {}) as Record<
        string,
        unknown
      >;
      return typeof from_item_id === "string" &&
        from_item_id !== "" &&
        Number.isInteger(quantity) &&
        (quantity as number) > 0
        ? [
            {
              itemId: from_item_id,
              title: typeof title === "string" ? title : "",
              quantity: quantity as number,
            },
          ]
        : [];
    });
    if (lines.length) return { requestId, lines };
  }
  return null;
}

/**
 * AZ ÁTUTALÁST NEM KÉRI KÉTSZER (kártya 33b57a00). A sikertelen lezárás nyomán rögzített összeg minden fizetését tartalmazza, az
 * átutalást is; azt viszont a „Visszautalandó” blokk kéri és rögzíti, és a rögzítés a webshop fizetésén nem látszik. A nyitott kézi
 * jelzés ezért az átutalás összegével kevesebb, és ha nem marad semmi, eltűnik. A már rendezett sor történet, változatlan.
 */
export function manualRefundBesideTransfer(
  manual: WebshopOrderDetail["manualRefund"],
  transfer: WebshopOrderDetail["transferRefund"],
): WebshopOrderDetail["manualRefund"] {
  if (!manual || manual.settled || !transfer?.available) return manual;
  const amount = manual.amount - transfer.amount;
  return amount > 0 ? { ...manual, amount } : null;
}

/**
 * A JELZÉS MELLÉ: LE VAN-E MONDVA A RENDELÉS A WEBSHOPBAN (kártya de520d71). A lemondott rendelésre a webshop nem térít vissza (a
 * Medusa elutasítja), ezért az oldal mást mond. Ez a webshop rendelés-státusza, nem az üzleti státusz: a sikertelen lezárás lemondhatja a
 * rendelést, és maradhat vele pénz (commerce #1327). Ha a státusz nem olvasható, a mező hiányzik.
 */
function manualRefundInShop(
  manual: WebshopOrderDetail["manualRefund"],
  orderStatus: string | null | undefined,
): WebshopOrderDetail["manualRefund"] {
  if (!manual || !orderStatus) return manual;
  return { ...manual, shopCancelled: orderStatus === "canceled" };
}

/**
 * A KÉZI KÁRTYA-VISSZATÉRÍTÉS JELZÉSE (kártya 527ba41e). A webshop a sikertelen lezáráskor, ha a rendelést nem tudja lemondani (feladott
 * csomag: nyitott fulfillment), a pontot és az ajándékkártyát közvetlenül adja vissza, és a rendelés metaadatán nyomot hagy
 * (`unsuccessful_close_credits_given_back`: `credit_lines`, `captured_unrefunded`, `at`). A kártyán rögzített összeget ilyenkor senki nem
 * téríti vissza, és eddig csak egy naplósor szólt róla. Itt lesz belőle a rendelés-oldal jelzése: CSAK akkor, ha tényleg van vissza nem
 * térített rögzített összeg (> 0); a nyom nélküli vagy nulla összegű rendelés `null`.
 *
 * A JELZÉS ELTŰNIK, AMIKOR A TEENDŐ MEGVAN (barracuda, OS #2833): a nyom a lezárás PILLANATÁNAK összegét őrzi, ezért az összeg a webshop
 * fizetésének mostani állásából is számolódik: a rögzített mínusz a visszatérített (`outstanding`). A jelzett összeg a kettő KISEBBIKE, és
 * 0-nál a jelzés megszűnik. Így egy a webshopon át (a Medusa adminból) indított visszatérítés kioltja; a Stripe irányítópultján indított
 * visszatérítést a webshop nem látja, azt egy külön „Visszatérítve” jelölés oldaná meg (külön kártya). Ha a fizetés összegei nem
 * olvashatók (`outstanding` hiányzik), a nyom összege marad.
 */
export function manualRefundOf(
  metadata: Record<string, unknown> | null | undefined,
  outstanding?: number | null,
): {
  amount: number;
  creditLines: number;
  at: string | null;
  settled: { by: string; at: string; note: string | null } | null;
  refundReturned?: true;
  notedBefore?: true;
} | null {
  const mark = metadata?.unsuccessful_close_credits_given_back;
  if (!mark || typeof mark !== "object") return null;
  const {
    captured_unrefunded,
    credit_lines,
    at,
    settled_at,
    settled_by,
    settled_note,
    failed_refunds,
    noted_before,
  } = mark as Record<string, unknown>;
  const marked = Number(captured_unrefunded);
  if (!Number.isFinite(marked) || marked <= 0) return null;
  const lines = Number(credit_lines);
  const base = {
    creditLines: Number.isFinite(lines) && lines > 0 ? lines : 0,
    at: typeof at === "string" ? at : null,
    ...(Array.isArray(failed_refunds) && failed_refunds.length
      ? { refundReturned: true as const }
      : {}),
    ...(noted_before === true ? { notedBefore: true as const } : {}),
  };
  /*
    RENDEZVE (kártya abf3f8f4): a nyomra valaki ráírta, hogy a visszatérítést elvégezte (a Stripe irányítópultján, amit a webshop nem lát).
    A jelzés helyén ilyenkor ki és mikor áll, és a nyom megmarad: a lezárás története nem tűnik el. A jelzett összeg a nyomé (a
    rendezéskor kimondott összeg), nem a webshop mostani maradéka.
  */
  if (typeof settled_at === "string" && settled_at) {
    return {
      amount: marked,
      ...base,
      settled: {
        by: typeof settled_by === "string" ? settled_by : "",
        at: settled_at,
        note: typeof settled_note === "string" ? settled_note : null,
      },
    };
  }
  const amount =
    typeof outstanding === "number" && Number.isFinite(outstanding)
      ? Math.min(marked, outstanding - settledBeforeOf(mark))
      : marked;
  if (!(amount > 0)) return null;
  return { amount, ...base, settled: null };
}

/**
 * AMIT EGY EMBER MÁR VISSZAKÜLDÖTT, MIELŐTT A NYOM ÚJRA KINYÍLT (kártya 909d3764, commerce #1331): egy korábban rendezett nyom újra kér, ha egy
 * másik visszatérítés elbukik, és a rendezett rész a `settled_before` listába kerül. A webshop fizetése erről a pénzről nem tud, ezért a
 * maradékában még benne van: enélkül a jelzés azután is állna, hogy a bukott összeg a webshopból visszament (barracuda 85562). Régi webshop
 * nyomán ez a mező nincs.
 */
function settledBeforeOf(mark: object): number {
  const parts = (mark as { settled_before?: unknown }).settled_before;
  if (!Array.isArray(parts)) return 0;
  return parts.reduce((total: number, part: unknown) => {
    const amount = Number((part as { amount?: unknown } | null)?.amount);
    return amount > 0 ? total + amount : total;
  }, 0);
}

/** A webshop fizetéseinek vissza nem térített, rögzített összege; `null`: nem olvasható (nincs fizetési gyűjtemény). */
/**
 * ÁTÁLLÍTHATÓ-E ELŐRE UTALÁSRA (kártya d31a66a3). A webshop maga is elutasítja, amit nem lehet (kifizetett, úton levő vagy lezárt
 * rendelés, vegyes kosár párja, ismeretlen mód); itt a gomb már előtte megmondja, miért nincs. A kiállított számla mellett nem
 * állítunk át: a díjbekérő és a számla ugyanarra a rendelésre két különböző fizetést mondana.
 */
export function transferSwitchOf(input: {
  bankTransfer: boolean;
  status: WebshopOrderStatus | null;
  paymentMethod: string | null;
  paymentState: string | null;
  invoice: unknown;
  related: boolean;
  /** Canceled in the shop (card cc4a8ccb). */
  cancelled?: boolean;
}): { allowed: boolean; reason: string | null } {
  const reason = input.bankTransfer
    ? "A rendelés már előre utalásos."
    : input.status === "out_for_delivery" ||
        input.status === "closed" ||
        input.status === "closed_unsuccessfully"
      ? "A rendelés már úton van vagy lezárult."
      : input.cancelled
        ? cancelledOrderReason("canceled", "előre utalásra nem állítható")
        : input.related
          ? "Vegyes kosár rendelése (élő állat és kiszállítandó tétel két rendelésben): most nem állítható át."
          : input.invoice
            ? "A rendelésen már van számla."
            : input.paymentState === "CAPTURED" ||
                input.paymentState === "PARTIALLY_CAPTURED" ||
                input.paymentState === "PARTIALLY_REFUNDED" ||
                input.paymentState === "REFUNDED"
              ? "A rendelést már kifizették."
              : !input.paymentMethod
                ? "A rendelés fizetési módja nem ismert."
                : null;
  return { allowed: reason === null, reason };
}

export function outstandingCapturedOf(
  collections: MedusaOrderDetailRow["payment_collections"] | undefined,
): number | null {
  if (!collections?.length) return null;
  let captured = 0;
  let refunded = 0;
  for (const collection of collections) {
    captured += Number(collection.captured_amount ?? 0);
    refunded += Number(collection.refunded_amount ?? 0);
  }
  return captured - refunded;
}

/**
 * THE BALANCE STILL EXPECTED AFTER AN ADVANCE (card d31a66a3, S3): the order's total minus the advance that came in, while the
 * advance is in and the balance is not; otherwise `null`. Exactly this is what the shop takes as the balance (commerce #908: the
 * uncaptured remainder on the same payment; any other amount is refused), and what the "Hátralék beérkezett" button records.
 */
export function balanceDueOf(
  orderTotal: number | string,
  receipt: { advance: boolean; amount: string } | null,
  balance: unknown,
): string | null {
  if (!receipt?.advance || balance) return null;
  const due = new Prisma.Decimal(orderTotal).minus(receipt.amount);
  return due.greaterThan(0) ? due.toFixed(4) : null;
}

/**
 * A „STÁTUSZ MÓDOSÍTÁSA” LISTA (Balázs, 2026-12-17 21:04 UTC: „ha kiállítom a számlát és megcsinálom a csomagot, akkor lehetne
 * egyből választani a kiszállítást”). A webshop táblája Visszaigazolva állapotból is engedi a Kiszállítást (commerce #1158), de a
 * lista CSAK akkor kínálja, ha a kiszállítás kapuja már teljesül (kiállított számla ÉS csomagszámos csomag), és a rendelés nem
 * bolti átvétel. Másképp a Készletezés alatt marad a következő lépés, ahogy eddig: a kapu felülbírálása és a személyes kiszállítás
 * onnan választható, nem a Visszaigazolva állapotból. A szerver a lépést ettől függetlenül a kapuval őrzi (409, vagy naplózott
 * felülbírálás); ez a szűrő csak azt dönti el, mit kínál a lista.
 *
 * BOLTI ÁTVÉTELNÉL EGYIK ÁLLAPOTBÓL SEM (kártya 1adb424e): a „Készletezés alatt” után a webshop a Kiszállítást adja elsőnek, az ablak tehát
 * azt választotta ki előre az „Átvehető” helyett, és a szerver kapuja a bolti átvételt átengedi.
 */
export function offeredNextStatuses(
  code: WebshopOrderStatus | null,
  next: { status: WebshopOrderStatus; label: string }[],
  storePickup: boolean,
  facts: Pick<WebshopOrderFacts, "invoiceNumber" | "hasParcel">,
): { status: WebshopOrderStatus; label: string }[] {
  const ready =
    !storePickup &&
    (code !== "confirmed" ||
      shippingGateMissing("out_for_delivery", {
        storePickup: false,
        invoiceNumber: facts.invoiceNumber,
        hasParcel: facts.hasParcel,
      }).length === 0);
  return ready ? next : next.filter((n) => n.status !== "out_for_delivery");
}

export function toDetail(input: {
  order: MedusaOrderDetailRow;
  status: MedusaOrderBusinessStatus | null;
  facts: WebshopOrderFacts;
  customerOrderCount: number | null;
  relatedDisplayId: number | null;
  now: Date;
  /** A vevő OS-partnere, ha a számlázás bekötötte. */
  osCustomer?: WebshopOrderDetail["osCustomer"];
  /** A belső megjegyzés (csak OS). */
  internalNote?: WebshopOrderDetail["internalNote"];
  deliveryNote?: WebshopOrderDetail["deliveryNote"];
  advanceInvoice?: WebshopOrderDetail["advanceInvoice"];
  finalInvoice?: WebshopOrderDetail["finalInvoice"];
  cancelledInvoice?: WebshopOrderDetail["cancelledInvoice"];
  /** A díjbekérő (bb3a6bd5); nincs: `null`. */
  proforma?: WebshopOrderDetail["proforma"];
  transferReceipt?: WebshopOrderDetail["transferReceipt"];
  /** Az előleg utáni hátralék beérkezése (d31a66a3, S3). */
  balanceReceipt?: WebshopOrderDetail["balanceReceipt"];
  externalInvoice?: WebshopOrderDetail["externalInvoice"];
  split?: WebshopOrderDetail["split"];
  /** A vevő jelzései a webshop áttekintéséből; `null`: nem olvasható. */
  signals?: MedusaOrderOverviewRow["customer_signals"] | null;
  /** A csomagfeladás előnézete (`parcelInputOf`); bolti átvételnél `null`. */
  dispatchPreview?: WebshopOrderDetail["dispatchPreview"];
  /** Az elavulási küszöbök órában (a beállított; ha hiányzik, az alapérték). */
  staleHours?: Partial<Record<WebshopOrderStatus, { hours: number }>>;
  /** A kártyás fizetés útja a webshopból; `null` vagy hiányzó: nincs ilyen (vagy nem olvasható). */
  orderPayment?: MedusaOrderPayment | null;
  /** What became of the confirmation letter; only where `needsConfirmationLetter`. */
  letter?: ConfirmationLetter;
}): WebshopOrderDetail {
  const { order, status, facts, now } = input;
  const code = isStatus(status?.status) ? status!.status : null;
  const total = Number(order.total);
  const { lines, feeTotal } = linesOf(order.items ?? []);
  const shipping = shippingOf(order.shipping_methods ?? []);
  const credits = orderCreditsOf(order);
  const payment = paymentWithCredits(
    paymentOf(order.payment_collections ?? [], total),
    {
      total,
      credits,
      calledOff:
        order.status === "canceled" || code === "closed_unsuccessfully",
      moneyTaken: moneyOnOrder(order.payment_collections),
    },
  );
  // a teljesen fedezett előre utalásos rendelés nem vár utalásra; egy rögzített beérkezés pénz, az az utalás szabályai szerint megy
  const nothingDue = !!nothingToPayOf(order) && !input.transferReceipt;
  const sums = orderSumsOf(order, lines, feeTotal);
  const billing = addressOf(order.billing_address);
  const delivery = addressOf(order.shipping_address);
  const related = relatedOf(order.metadata);
  const bankTransfer =
    orderPaymentProviderId(
      primaryPaymentCollection(order.payment_collections),
    ) === BANK_TRANSFER_PROVIDER_ID;
  const cancelled = cancelledInShop(order.status === "canceled", code);
  const confirmationMissing = confirmationMissingOf(
    { code, createdAt: order.created_at, cancelled },
    input.letter,
    now,
  );
  const sentBack = sentBackRefundsOf(order.metadata);
  const customLineVatRate = customLineVatRateOf(order.items);
  const totalLimits = lineTotalLimits({
    total,
    payment,
    transferReceipt: input.transferReceipt ?? null,
    balanceReceipt: input.balanceReceipt ?? null,
    externalPaid: !!input.externalInvoice?.paid,
  });
  return {
    id: order.id,
    displayId: order.display_id,
    createdAt: order.created_at,
    currency: (order.currency_code ?? "huf").toUpperCase(),
    // a cancelled order's stored status is not rewritten: the code stays, the words and the age do not
    status: {
      code,
      label: cancelled
        ? "Lemondva"
        : code
          ? WEBSHOP_ORDER_STATUS_LABELS[code]
          : null,
      changedAt: cancelled ? null : (status?.changed_at ?? null),
      stale:
        !cancelled &&
        isStale(code, status?.changed_at ?? null, now, input.staleHours),
    },
    ...(cancelled ? { cancelled: true as const } : {}),
    ...(confirmationMissing && { confirmationMissing }),
    ...(!cancelled && status?.pickup_missing
      ? {
          pickupMissing: {
            cardHeld: status.pickup_missing.card_held,
            closeCancels: status.pickup_missing.close_cancels,
          },
        }
      : {}),
    nextStatuses: cancelled
      ? []
      : offeredNextStatuses(
          code,
          (status?.next_statuses ?? [])
            .filter((next) => isStatus(next.status))
            .map((next) => ({
              status: next.status as WebshopOrderStatus,
              label: next.label,
            })),
          shipping.storePickup,
          facts,
        ),
    customer: {
      name: delivery?.name ?? billing?.name ?? null,
      email: order.email ?? "",
      phone: delivery?.phone ?? billing?.phone ?? null,
      isNew: input.customerOrderCount === 1,
      guest: !order.customer_id,
      unsuccessfulOrderCount: input.signals
        ? input.signals.unsuccessful_closed_order_count
        : null,
      hasOtherOpenOrder: input.signals
        ? input.signals.has_other_open_order
        : null,
    },
    dispatchPreview: input.dispatchPreview ?? null,
    billingAddress: billing,
    shippingAddress: delivery,
    shipping,
    lines,
    totals: {
      subtotal: sums.subtotal,
      discount: sums.discount,
      shipping: sums.shipping,
      codFee: feeTotal,
      credits,
      total,
    },
    payment,
    invoiceNumber: facts.invoiceNumber,
    invoice: facts.invoice,
    deliveryNote: input.deliveryNote ?? null,
    // díjbekérő nélkül nincs mit mutatni róla: a fedezett rendelésen a díjbekérő küldése sem jelenik meg
    bankTransfer: bankTransfer && !(nothingDue && !input.proforma),
    proforma: input.proforma ?? null,
    transferReceipt: input.transferReceipt ?? null,
    balanceReceipt: input.balanceReceipt ?? null,
    balanceDue: balanceDueOf(
      total,
      input.transferReceipt ?? null,
      input.balanceReceipt ?? null,
    ),
    advanceInvoice: input.advanceInvoice ?? null,
    finalInvoice: input.finalInvoice ?? null,
    cancelledInvoice: input.cancelledInvoice ?? null,
    externalInvoice: input.externalInvoice ?? null,
    parcel: facts.parcel,
    cardPayment: cardPaymentOf(input.orderPayment ?? null, code, now),
    manualRefund: manualRefundInShop(
      manualRefundOf(
        order.metadata,
        outstandingCapturedOf(order.payment_collections),
      ),
      order.status,
    ),
    ...(sentBack.length && { sentBackRefunds: sentBack }),
    osCustomer: input.osCustomer ?? null,
    internalNote: input.internalNote ?? null,
    notes: notesOf(order.metadata),
    notesEdit: notesEditOf({
      status: code,
      parcel: facts.parcel,
      hasPoint: !!shipping.pickupPoint,
      storePickup: shipping.storePickup,
    }),
    methodEdit: methodEditOf({
      status: code,
      invoice: facts.invoice,
      parcel: facts.parcel,
      storePickup: shipping.storePickup,
      cancelled,
    }),
    pointEdit: pointEditOf({
      status: code,
      parcel: facts.parcel,
      hasPoint: !!shipping.pickupPoint,
      mpl: shipping.carrier === "MPL",
      cancelled,
    }),
    addressEdit: addressEditOf({
      status: code,
      invoice: facts.invoice,
      parcel: facts.parcel,
      cancelled,
    }),
    lineEdit: (() => {
      const reason = cancelled
        ? cancelledOrderReason("canceled", "a tétel nem módosítható")
        : lineEditRefusal({
            status: code,
            invoice: facts.invoice,
            parcel: facts.parcel,
            cancelledInvoice: input.cancelledInvoice,
          });
      return { allowed: reason === null, reason };
    })(),
    ...(totalLimits && { lineTotalLimits: totalLimits }),
    ...(customLineVatRate !== undefined && { customLineVatRate }),
    ...(order.version != null && { version: Number(order.version) }),
    // a bontás az eredeti tételeit csökkenti: a tételek határa az övé is
    splitEdit: (() => {
      const reason = cancelled
        ? cancelledOrderReason("canceled", "a rendelés nem bontható szét")
        : lineEditRefusal({
            status: code,
            invoice: facts.invoice,
            parcel: facts.parcel,
            cancelledInvoice: input.cancelledInvoice,
          });
      return { allowed: reason === null, reason };
    })(),
    transferSwitch: transferSwitchOf({
      bankTransfer,
      status: code,
      paymentMethod: payment?.method ?? null,
      paymentState: payment?.state ?? null,
      invoice: facts.invoice,
      related: !!related,
      cancelled,
    }),
    split: input.split ?? { from: null, into: [] },
    steps: stepsOf(
      code,
      shipping.storePickup,
      facts,
      payment?.method === "Stripe",
      // a prepaid order waits for its transfer until the whole of it is in; then its invoice is issued as any other (S1)
      bankTransfer &&
        !nothingDue &&
        !(input.transferReceipt && !input.transferReceipt.advance),
      {
        cancelled: order.status === "canceled",
        passed: (status?.history ?? []).map((entry) => entry.to_status),
      },
    ),
    relatedOrder: related
      ? { ...related, displayId: input.relatedDisplayId }
      : null,
    history: cancelled
      ? [...historyOf(status), ...cancelRowOf(order.canceled_at)].sort((a, b) =>
          a.at.localeCompare(b.at),
        )
      : historyOf(status),
  };
}
