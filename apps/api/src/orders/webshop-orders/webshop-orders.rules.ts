import {
  WEBSHOP_CONFIRMATION_MISSING_AFTER_HOURS,
  WEBSHOP_PLACEMENT_LETTER_AFTER_MINUTES,
  WEBSHOP_ORDER_CLOSED_STATUSES,
  WEBSHOP_ORDER_STAGES,
  WEBSHOP_ORDER_STALE_DEFAULTS,
  WEBSHOP_ORDER_STATUSES,
  WEBSHOP_ORDER_STATUS_LABELS,
  WEBSHOP_PROFORMA_MISSING_AFTER_DAYS,
  pointKindOf,
  type WebshopConfirmationMissing,
  type WebshopOrderDetail,
  type WebshopOrderListItem,
  type WebshopOrderListQuery,
  type WebshopOrderPaymentState,
  type WebshopOrderStage,
  type WebshopOrderStatus,
} from "@acropora/types";

import { holdWarningOf } from "./webshop-order-card-payment.rules.js";
import { creditCoverOf } from "./webshop-order-credits.rules.js";
import type { MedusaOrderOverviewRow } from "../../integrations/medusa/medusa-admin.client.js";

/**
 * A WEBSHOP RENDELÉSLISTA SZABÁLYAI, adatbázis és hálózat nélkül: a webshop
 * sorából a lista sora, a számlálók, a szűrés, a rendezés és a lapozás.
 */

/**
 * A webshop szállítási módja a seed nevével (commerce `initial-data-seed.ts`).
 * Csak TARTALÉK: a név a rendelés létrehozásakor a rendelésre másolódik, és egy
 * admin átnevezheti az opciót, ezért a döntést az opció azonosítója hozza
 * (`isStorePickupMethod`).
 */
export const STORE_PICKUP_METHOD = "Bolti átvétel";

/** The shipping option id of the store pickup; the same variable the commerce role table reads. */
export const STORE_PICKUP_OPTION_ENV = "ACROPORA_SO_PICKUP";

/** The configured pickup option id, or null when the variable is missing or blank. */
export function storePickupOptionIdFrom(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return env[STORE_PICKUP_OPTION_ENV]?.trim() || null;
}

/**
 * IS THIS ORDER SHIPPING METHOD THE STORE PICKUP. One function for the list, the
 * detail, the parcel plan and the address rules, so they cannot disagree.
 *
 * WHEN THE ID IS KNOWN ON BOTH SIDES (the variable is set and the row carries
 * `shipping_option_id`, which the Medusa cart completion copies to the order
 * together with the name), ONLY THE ID DECIDES. An admin rename of the pickup
 * option then changes nothing, and another option renamed to "Bolti átvétel"
 * does not become a pickup either (barracuda, #2637: that case would remove the
 * parcel plan of a delivery order, which then never ships).
 *
 * The name decides only when one side of the id is missing: a row without an id
 * (an older commerce answer, the list until the commerce overview carries it) or
 * an environment where the variable is not set. That is the weaker rule.
 * Known cost: if the pickup option were deleted and recreated (new id), old
 * orders carrying the old id would read as deliveries once the variable names
 * the new one.
 */
export function isStorePickupMethod(
  method: { shippingOptionId?: string | null; name?: string | null },
  pickupOptionId: string | null = storePickupOptionIdFrom(),
): boolean {
  const optionId = method.shippingOptionId ?? null;
  if (pickupOptionId !== null && optionId !== null)
    return optionId === pickupOptionId;
  return (method.name ?? null) === STORE_PICKUP_METHOD;
}

/**
 * A FIZETÉSI SZOLGÁLTATÓ NEVE. Csak a biztosan ismert azonosítók kapnak nevet: a
 * szolgáltatók szerepét a webshop környezeti változói osztják ki, az OS nem
 * látja, tehát a többit nem találgatjuk, hanem kiírjuk.
 */
export function paymentMethodLabel(providerId: string | null): string | null {
  if (!providerId) return null;
  if (providerId === "pp_stripe_stripe") return "Stripe";
  if (providerId === "pp_acropora_cod") return "Utánvét";
  // bb3a6bd5: előre utalás (commerce #506)
  if (providerId === "pp_acropora_transfer") return "Előre utalás";
  // A bolt saját "Fizetés átvételkor" módja: a commerce kirakat ugyanezen az azonosítón
  // nevezi (`lib/constants.tsx`, `pp_system_default`), tehát ez nem találgatás.
  if (providerId === "pp_system_default") return "Fizetés átvételkor";
  return `Egyéb (${providerId})`;
}

/** A webshop saját, függő fizetési szolgáltatói: a rendelés a pénz beérkezéséig fizetetlen. */
export const COD_PROVIDER_ID = "pp_acropora_cod";
/** The shop's „Fizetés átvételkor” (pay at the store). */
export const PAY_AT_STORE_PROVIDER_ID = "pp_system_default";
export const BANK_TRANSFER_PROVIDER_ID = "pp_acropora_transfer";

/**
 * A RENDELÉS FIZETÉSI SZOLGÁLTATÓJA: a fizetés-rekordé, ha van, különben az
 * élő munkamenet szolgáltatója.
 *
 * MIÉRT KELL A MUNKAMENET (mérve 2026-10-06, a stage-en): a függő fizetésnek
 * (utánvét, előre utalás) a leadáskor NINCS fizetés-rekordja, mert a Medusa
 * `pending_authorization`-nél nem hoz létre (payment 2.20.1,
 * `authorizePaymentSession`). A stage tíz utánvétes rendelésénél a rekord
 * nulla volt, a munkamenet `pp_acropora_cod`. Csak a rekordot olvasva az OS
 * ezeknél üres módot mutatott, a számlára „Átutalás” került volna, és a
 * csomag utánvét-összeg nélkül ment volna fel.
 *
 * A törölt vagy hibás munkamenet nem számít: az nem a rendelés fizetése.
 */
export function orderPaymentProviderId(
  collection:
    | {
        payments?: { provider_id: string }[] | null;
        payment_sessions?:
          { provider_id: string; status: string | null }[] | null;
      }
    | null
    | undefined,
): string | null {
  if (!collection) return null;
  const recorded = collection.payments?.[0]?.provider_id;
  if (recorded) return recorded;
  const live = (collection.payment_sessions ?? []).find(
    (session) => session.status !== "canceled" && session.status !== "error",
  );
  return live?.provider_id ?? null;
}

/**
 * A RENDELÉS FIZETÉSI GYŰJTŐJE: az első, ami nincs lemondva. Egy előre utalásra átállított rendelés (kártya d31a66a3) megtartja
 * az első, lemondott kártyás vagy utánvétes gyűjtőjét, és az új, átutalásos utána jön; az első gyűjtő olvasása a régi módot
 * mutatná, és a díjbekérő gomb meg sem jelenne. Egy lemondott rendelésen minden gyűjtő le van mondva: akkor az, amelyikre pénz
 * érkezett (kártya 75f31f5b: az átállított rendelés „Utánvét”-nek látszott, pedig az utalás beérkezett), ha ilyen nincs
 * (feloldott kártya-zárolás), az első. A webshop listája ugyanígy olvassa (commerce `order-query-projection`).
 */
export function primaryPaymentCollection<
  T extends
    | { status?: string | null; captured_amount?: number | null }
    | null
    | undefined,
>(collections: readonly T[] | null | undefined): T | undefined {
  const list = collections ?? [];
  return (
    list.find((c) => c?.status !== "canceled") ??
    list.find((c) => Number(c?.captured_amount ?? 0) > 0) ??
    list[0]
  );
}

/** A fizetés állapota a fizetési gyűjtő összegeiből és állapotából. */
export function paymentStateOf(
  payment: MedusaOrderOverviewRow["payment"],
): WebshopOrderPaymentState | null {
  if (!payment) return null;
  const captured = payment.captured_amount ?? 0;
  const refunded = payment.refunded_amount ?? 0;
  if (refunded > 0)
    return captured > 0 && refunded >= captured
      ? "REFUNDED"
      : "PARTIALLY_REFUNDED";
  if (payment.status === "canceled") return "CANCELED";
  if (payment.status === "failed") return "FAILED";
  /*
    AN ADVANCE BY TRANSFER (card d31a66a3, 2b): the webshop captured the advance's amount on the order's transfer payment, the
    balance is still to come. Only for the transfer: a card order captured for less than its hold after an order edit is paid in
    full (its collection keeps the hold's amount).
  */
  if (
    payment.provider_id === BANK_TRANSFER_PROVIDER_ID &&
    captured > 0 &&
    payment.amount !== null &&
    captured < payment.amount
  )
    return "PARTIALLY_CAPTURED";
  if (captured > 0 || payment.status === "completed") return "CAPTURED";
  /*
    PAID ON RECEIPT (card 40b2df5e; Balázs on the first live trial order: „miert irja azt hogy zarolva a penz?”): the shop keeps these
    two as authorized or pending, and no money is held behind either.
  */
  if (
    payment.provider_id === COD_PROVIDER_ID ||
    payment.provider_id === PAY_AT_STORE_PROVIDER_ID
  )
    return "ON_RECEIPT";
  if (
    payment.status === "authorized" ||
    payment.status === "partially_authorized"
  )
    return "AUTHORIZED";
  return "AWAITING";
}

const isStatus = (code: string | null): code is WebshopOrderStatus =>
  code !== null && (WEBSHOP_ORDER_STATUSES as readonly string[]).includes(code);

/** Elavult-e: a státuszban töltött idő elérte a küszöböt (ha a státusznak van). */
export function isStale(
  code: WebshopOrderStatus | null,
  changedAt: string | null,
  now: Date,
  thresholds = WEBSHOP_ORDER_STALE_DEFAULTS,
): boolean {
  if (!code || !changedAt) return false;
  const threshold = thresholds[code];
  if (!threshold) return false;
  return (
    now.getTime() - new Date(changedAt).getTime() >= threshold.hours * 3_600_000
  );
}

/** Az OS saját tényei egy rendelésről (számla, küldemény). */
export interface WebshopOrderFacts {
  /** CSAK a kiállított számla száma: a vázlat még nem számla. */
  invoiceNumber: string | null;
  invoice: WebshopOrderDetail["invoice"];
  /** CSAK a létrejött csomag (van csomagszáma): a foglalás még nem csomag. */
  hasParcel: boolean;
  parcel: WebshopOrderDetail["parcel"];
  /** A díjbekérő határideje elmúlt, és a rendelés még áll (bb3a6bd5). */
  proformaExpired: boolean;
  /** Az előre utalás pénze megjött (bb3a6bd5). */
  transferReceived: boolean;
  /** Előre utalásos rendelés, két napja áll, díjbekérő nincs kiállítva (P1/6). */
  proformaMissing: boolean;
  /** Az aktív (OPEN vagy AGREED) készlethiányok darabszáma; `null`, ha nincs (card ac167fc2). */
  stockShortage: { open: number; agreed: number } | null;
}

/** A sor a rendelés naplójából, amennyi a visszaigazoló levélhez kell belőle. */
export type ConfirmationTrace = { action: string; metadata: unknown };

/**
 * MI LETT A VISSZAIGAZOLÓ LEVÉLLEL.
 *
 * - `gone`: kiment;
 * - `queued`: a webshop sorába került. Az OS által készített leveleknél minden bukás ez, a végleges is: hogy kiment-e, azt a webshop elakadt
 *   levelei és az elvetettek döntik el (`queuedLetterOf`);
 * - `missing`: nem ment ki, vagy a rendelés visszaigazolás nélkül lépett tovább;
 * - `null`: nem tudjuk, és amit nem tudunk, azt nem jelezzük: a rendelést nem az OS léptette, vagy a sor még a levél sorsa nélkül íródott.
 */
export type ConfirmationLetter = "gone" | "queued" | "stuck" | "missing" | null;

/** A levél sorsa a rendelés naplósoraiból (régebbi elöl). */
export function confirmationLetterOf(
  traces: readonly ConfirmationTrace[],
): ConfirmationLetter {
  let moved = false;
  let confirmed = false;
  let letter: ConfirmationLetter = null;
  for (const { action, metadata } of traces) {
    const row = (metadata ?? {}) as {
      from?: unknown;
      to?: unknown;
      mail?: { sent?: unknown; reason?: unknown };
      sent?: unknown;
      reason?: unknown;
      status?: unknown;
    };
    if (action === STATUS_CHANGED_ACTION) {
      moved = true;
      // it was confirmed, though the OS has no row of that step (the shop's answer or the audit write was lost): not a skipped step
      if (row.from === "confirmed") confirmed = true;
      if (row.to !== "confirmed") continue;
      confirmed = true;
      if (row.mail) letter = letterOf(row.mail);
    } else if (action === STATUS_MAIL_RESENT_ACTION)
      // a resend that failed does not undo a letter that went or waits
      if (row.status === "confirmed" && letterOf(row) !== "missing")
        letter = letter === "gone" ? "gone" : letterOf(row);
  }
  return moved && !confirmed ? "missing" : letter;
}
const letterOf = (mail: {
  sent?: unknown;
  reason?: unknown;
}): "gone" | "queued" | "missing" =>
  mail.sent === true || mail.reason === "already_sent"
    ? "gone"
    : mail.reason === "queued"
      ? "queued"
      : "missing";

/** A letter that went into the shop's queue: stuck there, thrown away, or gone since. */
export function queuedLetterOf(
  orderId: string,
  stuck: ReadonlySet<string>,
  discarded: ReadonlySet<string>,
): ConfirmationLetter {
  if (stuck.has(orderId)) return "stuck";
  return discarded.has(orderId) ? "missing" : "gone";
}

export const STATUS_CHANGED_ACTION = "webshop-order.status-changed";
export const STATUS_MAIL_RESENT_ACTION = "webshop-order.status-mail-resent";

/** Whose letter has to be looked up: the order moved on, has not left the shop, and a day has passed since it was placed. */
export function needsConfirmationLetter(
  code: string | null,
  createdAt: string,
  now: Date,
): boolean {
  return (
    (code === "confirmed" || code === "stocking") && isDayOld(createdAt, now)
  );
}
const isDayOld = (createdAt: string, now: Date) =>
  now.getTime() - Date.parse(createdAt) >=
  WEBSHOP_CONFIRMATION_MISSING_AFTER_HOURS * 3_600_000;

/** `WebshopConfirmationMissing`; once the order has left the shop, it is no longer a question whether it was accepted. */
export function confirmationMissingOf(
  order: { code: string | null; createdAt: string; cancelled: boolean },
  letter: ConfirmationLetter | undefined,
  now: Date,
): WebshopConfirmationMissing | null {
  if (order.cancelled) return null;
  if (order.code === "pending_processing")
    return isDayOld(order.createdAt, now) ? "status" : null;
  if (!needsConfirmationLetter(order.code, order.createdAt, now)) return null;
  if (letter === "stuck") return "queue";
  return letter === "missing" ? "letter" : null;
}

/**
 * The letter sent when the order was placed has not gone out (`WebshopPlacementLetterMissing`); the same meaning as the order guard's
 * (acroveliq `os-t10-elso-24-ora-ellenor.py`), later by an hour. A pickup half and a split-off order have no letter of their own, a
 * called-off order needs none. `collected`: a collecting test shop kept it.
 */
export function placementLetterUnsent(
  order: {
    code: string | null;
    createdAt: string;
    cancelled: boolean;
    /** Another order's letter speaks of this one too. */
    withoutOwnLetter: boolean;
    history: {
      from_status: string | null;
      notification?: { status: string } | null;
    }[];
  },
  now: Date,
): boolean {
  if (order.cancelled || order.withoutOwnLetter) return false;
  if (order.code === null || order.code === "closed_unsuccessfully")
    return false;
  const age = now.getTime() - Date.parse(order.createdAt);
  if (age < WEBSHOP_PLACEMENT_LETTER_AFTER_MINUTES * 60_000) return false;
  const placed = order.history.find((row) => row.from_status === null);
  const letter = placed?.notification?.status;
  return !!placed && letter !== "sent" && letter !== "collected";
}
export const NO_FACTS: WebshopOrderFacts = {
  invoiceNumber: null,
  invoice: null,
  hasParcel: false,
  parcel: null,
  proformaExpired: false,
  transferReceived: false,
  proformaMissing: false,
  stockShortage: null,
};

/**
 * THE SZÁMLÁZZ.HU DOCUMENT THAT INVOICES THE ORDER (card d31a66a3, S2): its number, when it is an invoice (SZ) or a final invoice
 * (VS). An advance invoice (ES) settles part of the order: the invoice step is not done, and the parcel is not released by it.
 */
export function externalSettlingNumber(
  external: { number: string; kindCode: string } | null | undefined,
): string | null {
  return external && external.kindCode.toUpperCase() !== "ES"
    ? external.number
    : null;
}

/** A tények a rendelés számlájából és aktív csomagjából. */
export function factsOf(
  invoice: WebshopOrderDetail["invoice"] | undefined,
  parcel: WebshopOrderDetail["parcel"] = null,
  proformaExpired = false,
  transferReceived = false,
  /** A Számlázz.hu által kiállított, a rendeléshez kötött számla száma (bb3a6bd5). */
  externalInvoiceNumber: string | null = null,
  /** Lásd `proformaMissingOf`. */
  proformaMissing = false,
  /** Az aktív készlethiányok darabszáma a rendelésen (card ac167fc2). */
  stockShortage: { open: number; agreed: number } | null = null,
): WebshopOrderFacts {
  const issuedNumber =
    invoice?.status === "ISSUED" ? (invoice.number ?? null) : null;
  return {
    invoiceNumber: issuedNumber ?? externalInvoiceNumber,
    invoice: invoice ?? null,
    hasParcel: !!parcel?.parcelNumber,
    parcel,
    // a kifizetett díjbekérő nem jár le
    proformaExpired: proformaExpired && !transferReceived,
    transferReceived,
    // a kifizetett rendelésnek nincs mit kiállítani
    proformaMissing: proformaMissing && !transferReceived,
    stockShortage,
  };
}

/**
 * „NINCS DÍJBEKÉRŐ” (commerce-audit-p1, P1/6; acrobot 2026-10-27, az F3 maradék
 * rése): az OS a díjbekérő SAJÁT határidejét már követi (`proformaExpired`,
 * „Lejárt díjbekérő”), de ha díjbekérőt SOHA nem állítottak ki (senki nem
 * nyomta meg a gombot), nincs mit lejárttá jelölni, és a rendelés néma marad.
 * Ez az a rés. IGAZ, ha: előre utalásos a rendelés, a pénz nem jött meg, nincs
 * KIÁLLÍTOTT díjbekérő (vázlat, kiállítás alatt, sikertelen kiállítás: még
 * nincs), a rendelés nem végállapotú, és a rendelés ideje óta elmúlt
 * `WEBSHOP_PROFORMA_MISSING_AFTER_DAYS` (két) nap. NEM a díjbekérő 8 napja:
 * díjbekérő nélkül az a határidő el sem indult (acrobot, 2026-10-27 17:01).
 * Csak jelzés: a rendszer semmit nem zár (acrobot, (b) döntés).
 */
export function proformaMissingOf(input: {
  providerId: string | null;
  statusCode: string | null;
  createdAt: string;
  proformaStatus: string | null | undefined;
  transferReceived: boolean;
  now: Date;
}): boolean {
  if (input.providerId !== BANK_TRANSFER_PROVIDER_ID) return false;
  if (input.transferReceived) return false;
  if (input.proformaStatus === "ISSUED") return false;
  if (
    input.statusCode &&
    (WEBSHOP_ORDER_CLOSED_STATUSES as readonly string[]).includes(
      input.statusCode,
    )
  )
    return false;
  const created = Date.parse(input.createdAt);
  if (!Number.isFinite(created)) return false;
  return (
    input.now.getTime() - created >=
    WEBSHOP_PROFORMA_MISSING_AFTER_DAYS * 24 * 3_600_000
  );
}

/**
 * MELYIK SZÁMLÁLÓBA ESIK. Előbb számla, utána csomag (Balázs, 2026-10-05
 * 11:24): a visszaigazolt vagy készletezett rendelés számla nélkül „Számlára
 * vár”, számlával és csomag nélkül „Feladásra vár” (bolti átvételnél nincs
 * csomag, ott a következő lépés az „Átvehető”).
 */
export function stageOf(
  code: WebshopOrderStatus | null,
  storePickup: boolean,
  facts: WebshopOrderFacts,
): WebshopOrderListItem["stage"] {
  if (code === "pending_processing") return "processing";
  if (code === "ready_for_pickup") return "pickup";
  if (code === "confirmed" || code === "stocking") {
    if (!facts.invoiceNumber) return "invoice";
    if (!storePickup && !facts.hasParcel) return "dispatch";
  }
  return null;
}

/**
 * A fizetés a listán; a jóváírásokkal teljesen fedezett rendelés fizetett (`creditCoverOf`). A lista kevesebbet lát, mint az
 * adatlap: ismeretlen jóváírásról nem tud. Ha a rendelésen kártya-zárolás lejárata áll, a zárolás marad (a figyelmeztetés nem tűnhet
 * el), és a lemondott vagy sikertelenül lezárt rendelés nem fizetett.
 */
function listPaymentOf(
  row: MedusaOrderOverviewRow,
  code: WebshopOrderStatus | null,
  now: Date,
): WebshopOrderListItem["payment"] {
  const cover =
    code !== "closed_unsuccessfully" &&
    row.status !== "canceled" &&
    !row.payment?.hold_expires_at &&
    !(row.payment?.captured_amount || row.payment?.refunded_amount)
      ? creditCoverOf(Number(row.total), {
          giftCard: Number(row.gift_card_total ?? 0),
          loyalty: Number(row.loyalty_total ?? 0),
        })
      : null;
  if (cover)
    return {
      method: cover.method,
      state: "CAPTURED",
      holdExpiresAt: null,
      holdWarning: null,
    };
  const state = paymentStateOf(row.payment);
  // the shop books a refund on cancel for a bank transfer too, though no money moved, and the row does not say whether a
  // person has sent it since (card ec19e178): a called-off transfer row names the method alone
  const unsentRefundUnknown =
    (row.status === "canceled" || code === "closed_unsuccessfully") &&
    row.payment?.provider_id === BANK_TRANSFER_PROVIDER_ID &&
    (state === "REFUNDED" || state === "PARTIALLY_REFUNDED");
  return {
    method: paymentMethodLabel(row.payment?.provider_id ?? null),
    state: unsentRefundUnknown ? null : state,
    holdExpiresAt: row.payment?.hold_expires_at ?? null,
    holdWarning: holdWarningOf(row.payment?.hold_expires_at, code, now),
  };
}

/**
 * LEMONDVA, AMIT AZ ÜZLETI STÁTUSZ NEM MOND (kártya cc4a8ccb). A „Sikertelenül lezárt” maga mondja le a rendelést a
 * webshopban (commerce `cancel-on-unsuccessful-close`), az a saját szavát tartja meg. Minden más státusz mellett a lemondás
 * az erősebb: a lezárt rendelés utána is lemondható, és a lemondott utána is lezárható.
 */
export const cancelledInShop = (
  medusaCancelled: boolean,
  code: WebshopOrderStatus | null,
): boolean => medusaCancelled && code !== "closed_unsuccessfully";

export function toListItem(
  row: MedusaOrderOverviewRow,
  facts: WebshopOrderFacts,
  now: Date,
  thresholds = WEBSHOP_ORDER_STALE_DEFAULTS,
  /** Only where `needsConfirmationLetter`. */
  letter?: ConfirmationLetter,
  invoiceOwed = false,
): WebshopOrderListItem {
  const code = isStatus(row.business_status.code)
    ? row.business_status.code
    : null;
  const storePickup = isStorePickupMethod({
    shippingOptionId: row.shipping_option_id,
    name: row.shipping_method,
  });
  // canceled in the shop (card cc4a8ccb): nothing waits for this order; the stored business status is not rewritten
  const cancelled = cancelledInShop(row.status === "canceled", code);
  const confirmationMissing = confirmationMissingOf(
    { code, createdAt: row.created_at, cancelled },
    letter,
    now,
  );
  return {
    id: row.id,
    displayId: row.display_id,
    createdAt: row.created_at,
    total: row.total,
    currency: (row.currency_code ?? "huf").toUpperCase(),
    customer: {
      name: row.customer_name,
      email: row.email,
      phone: row.phone,
      isNew: row.customer_signals.is_new_customer,
      unsuccessfulOrderCount:
        row.customer_signals.unsuccessful_closed_order_count,
      hasOtherOpenOrder: row.customer_signals.has_other_open_order,
      guest: row.customer_signals.purchased_without_registration,
    },
    shipping: {
      method: row.shipping_method,
      pickupPoint: row.pickup_point?.name ?? null,
      pointKind: pointKindOf(row.pickup_point?.type),
      storePickup,
    },
    payment: listPaymentOf(row, code, now),
    invoiceNumber: facts.invoiceNumber,
    parcelNumber: facts.parcel?.parcelNumber ?? null,
    proformaExpired: !cancelled && facts.proformaExpired,
    proformaMissing: !cancelled && facts.proformaMissing,
    transferReceived: facts.transferReceived,
    ...(row.transfer_refund && { transferRefund: row.transfer_refund }),
    ...(row.transfer_refund && row.transfer_refund_amount
      ? { transferRefundAmount: row.transfer_refund_amount }
      : {}),
    stockShortage: facts.stockShortage,
    status: cancelled
      ? { code, label: "Lemondva", changedAt: null, stale: false }
      : {
          code,
          label: code ? WEBSHOP_ORDER_STATUS_LABELS[code] : null,
          changedAt: row.business_status.changed_at,
          stale: isStale(code, row.business_status.changed_at, now, thresholds),
        },
    ...(cancelled && { cancelled: true as const }),
    ...(confirmationMissing && { confirmationMissing }),
    ...(invoiceOwed && { invoiceOwed: true as const }),
    stage: cancelled ? null : stageOf(code, storePickup, facts),
    relatedOrder: row.related_order,
  };
}

const isOpen = (item: WebshopOrderListItem) =>
  !item.cancelled &&
  (!item.status.code ||
    !WEBSHOP_ORDER_CLOSED_STATUSES.includes(item.status.code));

/** A számlálók a nézet halmazán (Nyitott/Összes), a többi szűrőtől függetlenül. */
export function countersOf(
  items: readonly WebshopOrderListItem[],
): Record<WebshopOrderStage, number> {
  const counters = Object.fromEntries(
    WEBSHOP_ORDER_STAGES.map((stage) => [stage, 0]),
  ) as Record<WebshopOrderStage, number>;
  for (const item of items) {
    if (item.stage) counters[item.stage] += 1;
    if (item.status.stale) counters.stale += 1;
  }
  return counters;
}

const BUDAPEST_DAY = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
/** A leadás napja budapesti idő szerint (a szűrő napjai ott értendők). */
export const budapestDay = (iso: string) => BUDAPEST_DAY.format(new Date(iso));

const digits = (value: string) => value.replace(/\D/g, "");

/** Rendelésszám (#38 vagy 38), név, e-mail, telefon (számjegyekre), számlaszám és csomagszám szerint. */
export function matchesSearch(item: WebshopOrderListItem, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const numeric = needle.replace(/^#/, "");
  if (/^\d+$/.test(numeric) && String(item.displayId) === numeric) return true;
  const haystack = [
    item.customer.name,
    item.customer.email,
    item.invoiceNumber,
    item.parcelNumber,
  ]
    .filter(Boolean)
    .map((value) => value!.toLowerCase());
  if (haystack.some((value) => value.includes(needle))) return true;
  const needleDigits = digits(needle);
  return (
    needleDigits.length >= 6 &&
    !!item.customer.phone &&
    digits(item.customer.phone).includes(needleDigits)
  );
}

/** A nézet (Nyitott/Összes): ezen számolódnak a számlálók. */
export function inView(
  items: readonly WebshopOrderListItem[],
  view: WebshopOrderListQuery["view"],
): WebshopOrderListItem[] {
  return view === "all" ? [...items] : items.filter(isOpen);
}

export function applyFilters(
  items: readonly WebshopOrderListItem[],
  query: WebshopOrderListQuery,
): WebshopOrderListItem[] {
  return items.filter((item) => {
    if (query.stage === "stale" && !item.status.stale) return false;
    if (query.stage && query.stage !== "stale" && item.stage !== query.stage)
      return false;
    if (query.q && !matchesSearch(item, query.q)) return false;
    const day = budapestDay(item.createdAt);
    if (query.from && day < query.from) return false;
    if (query.to && day > query.to) return false;
    // a canceled order reads „Lemondva”: found under that filter only, not under the status it was left in
    if (
      query.status &&
      (query.status === "cancelled"
        ? !item.cancelled
        : item.cancelled || item.status.code !== query.status)
    )
      return false;
    if (query.shippingMethod && item.shipping.method !== query.shippingMethod)
      return false;
    if (query.paymentMethod && item.payment.method !== query.paymentMethod)
      return false;
    if (query.paymentState && item.payment.state !== query.paymentState)
      return false;
    if (query.invoice === "issued" && !item.invoiceNumber) return false;
    if (query.invoice === "missing" && item.invoiceNumber) return false;
    if (query.invoiceOwed === "due" && !item.invoiceOwed) return false;
    if (query.shortage === "active" && !item.stockShortage) return false;
    if (query.transferRefund === "due" && item.transferRefund !== "due")
      return false;
    if (query.customerType === "guest" && !item.customer.guest) return false;
    if (query.customerType === "registered" && item.customer.guest)
      return false;
    if (
      query.newCustomer !== undefined &&
      item.customer.isNew !== query.newCustomer
    )
      return false;
    return true;
  });
}

const STATUS_ORDER = new Map(
  WEBSHOP_ORDER_STATUSES.map((status, index) => [status, index]),
);
const byName = new Intl.Collator("hu");

/** Rendezés; azonos kulcsnál a leadás ideje dönt (újabb elöl), hogy a sorrend stabil legyen. */
export function sortItems(
  items: readonly WebshopOrderListItem[],
  sort: WebshopOrderListQuery["sort"] = "createdAt",
  direction: WebshopOrderListQuery["direction"] = "desc",
): WebshopOrderListItem[] {
  const sign = direction === "asc" ? 1 : -1;
  const key = (a: WebshopOrderListItem, b: WebshopOrderListItem): number => {
    // a canceled order sorts where the unsuccessful ones do, not under the status it was left in
    const rank = (item: WebshopOrderListItem) =>
      STATUS_ORDER.get(
        item.cancelled ? "closed_unsuccessfully" : item.status.code!,
      ) ?? 99;
    switch (sort) {
      case "displayId":
        return a.displayId - b.displayId;
      case "customer":
        return byName.compare(a.customer.name ?? "", b.customer.name ?? "");
      case "total":
        return a.total - b.total;
      case "status":
        return rank(a) - rank(b);
      default:
        return a.createdAt.localeCompare(b.createdAt);
    }
  };
  return [...items].sort(
    (a, b) =>
      sign * key(a, b) ||
      b.createdAt.localeCompare(a.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

export const distinctSorted = (values: readonly (string | null)[]): string[] =>
  [...new Set(values.filter((value): value is string => !!value))].sort(
    byName.compare,
  );

/**
 * A KÉSZLETHIÁNY-REKORDOK (rendelés, állapot) CSOPORTOSÍTOTT SZÁMAIBÓL RENDELÉSENKÉNTI NYITOTT/MEGÁLLAPODOTT SZÁM (card ac167fc2). Csak az OPEN
 * és az AGREED számít aktívnak; más állapot nem kerül a térképbe, akkor sem, ha a lekérdezés tévedésből odaadná.
 */
export function shortageCountsOf(
  rows: readonly {
    orderId: string;
    status: string;
    _count: { _all: number };
  }[],
): Map<string, { open: number; agreed: number }> {
  const result = new Map<string, { open: number; agreed: number }>();
  for (const row of rows) {
    if (row.status !== "OPEN" && row.status !== "AGREED") continue;
    const entry = result.get(row.orderId) ?? { open: 0, agreed: 0 };
    if (row.status === "OPEN") entry.open += row._count._all;
    else entry.agreed += row._count._all;
    result.set(row.orderId, entry);
  }
  return result;
}
