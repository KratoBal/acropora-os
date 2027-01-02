import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import {
  WEBSHOP_STALE_THRESHOLD_DEFAULTS,
  type BillingDocumentStatus,
  type WebshopStaleThreshold,
  type WebshopBalanceReceipt,
  type WebshopTransferReceipt,
  type WebshopStatusMailOutcome,
  type WebshopOrderDetail,
  type WebshopPickupCloseChoice,
  type WebshopPickupUnpaid,
  type WebshopSignalRef,
} from "@acropora/types";
import type { SignalSettlementRow } from "./webshop-order-signals.rules.js";

import {
  webshopStockProducts,
  webshopStockWarnings,
  type WebshopStockLine,
  webshopStockSinceDay,
} from "../../billing/webshop-stock-settle.js";
import {
  pendingWebshopStock,
  unplacedWebshopStock,
  type PendingWebshopStockInput,
} from "../../billing/webshop-invoice-stock.repository.js";
import { isPartnerMirror } from "../../customers/customers.repository.js";
import { resolvePriceSource } from "../../integrations/medusa/medusa-price-source.js";
import {
  euKey,
  huBase,
} from "../../partner-duplicates/partner-duplicate-groups.js";
import {
  invoiceDraftIdOf,
  WEBSHOP_ADVANCE_TAG,
  tagsWithAdvance,
  type OrderTaxKey,
} from "./webshop-order-invoice.rules.js";
import { foreignFeedInvoicesOf } from "./webshop-foreign-feed-invoices.js";
import {
  shortageCountsOf,
  STATUS_CHANGED_ACTION,
  STATUS_MAIL_RESENT_ACTION,
  type ConfirmationTrace,
} from "./webshop-orders.rules.js";

import {
  linkExternalInvoices,
  mentionsNumber,
  type LinkProforma,
  type LinkedExternalInvoice,
} from "./webshop-external-invoice-link.js";
import { catalogSkus } from "../webshop-variant-search.js";

/** The order's cancelled invoice: what the page names, and whether only the Számlázz.hu site knows of it. */
export interface WebshopCancelledInvoiceRow {
  id: string;
  number: string | null;
  /** Cancelled on the Számlázz.hu site only: the OS booked no stock back for it. */
  feedOnly: boolean;
}

const ISSUED_STORNO = {
  where: { documentType: "STORNO", status: "ISSUED" },
  select: { id: true },
} as const;

/**
 * WHICH OF THESE DOCUMENTS ARE CANCELLED: an issued storno in the OS, or the Számlázz.hu twin cancelled on the site, the two
 * signals of the over-invoicing rule (`webshopOrderInvoices`). A storno still being issued does not cancel: its outcome is
 * not known. The value says whether the site is the only one that knows (`true`).
 */
async function cancelledAmong(
  rows: readonly {
    id: string;
    invoiceNumber: string | null;
    correctionInvoices: readonly { id: string }[];
  }[],
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  for (const invoice of rows)
    if (invoice.correctionInvoices.length) result.set(invoice.id, false);
  const numbers = rows.flatMap((invoice) =>
    !result.has(invoice.id) && invoice.invoiceNumber
      ? [invoice.invoiceNumber]
      : [],
  );
  if (!numbers.length) return result;
  const twins = new Set(
    (
      await prisma.externalBillingDocument.findMany({
        where: { documentNumber: { in: numbers }, cancelled: true },
        select: { documentNumber: true },
      })
    ).map((twin) => twin.documentNumber),
  );
  // the loop name matters: the select-field guard is a text reader and resolves a later `data` shorthand by name
  for (const invoice of rows)
    if (!result.has(invoice.id) && twins.has(invoice.invoiceNumber ?? ""))
      result.set(invoice.id, true);
  return result;
}

/** Egy rendelés számlája az OS-ben: a `WEBSHOP_ORDER` forrású bizonylat. */
export interface WebshopOrderInvoiceRow {
  id: string;
  status: BillingDocumentStatus;
  number: string | null;
}

export interface WebshopOrderProformaRow {
  id: string;
  status: BillingDocumentStatus;
  number: string | null;
  dueDate: Date | null;
  emailStatus: string | null;
  lastOutcome?: string | null;
  grossAmount?: Prisma.Decimal | null;
}

/** A webshop vevőinek kötése: `ExternalReference(MEDUSA, "Customer")`. */
const CUSTOMER_REFERENCE = {
  system: "MEDUSA",
  entityType: "Customer",
} as const;

/** A kapu felülbírálásának naplósora: külön `action`, hogy külön szűrhető legyen. */
export const SHIPPING_OVERRIDE_ACTION =
  "webshop-order.shipping-gate-overridden";

/** A személyes kiszállítás naplósora (Luca, 2026-11-20): saját `action`, hogy ne keveredjen a felülbírálással ("ki kerülte meg a kaput" kontra "ki vitte ki személyesen"). */
export const PERSONAL_DELIVERY_ACTION = "webshop-order.personal-delivery";

/**
 * Bolti átvétel lezárása számla vagy pénz nélkül, a kezelő kimondott választásával (acrobot 85698, 85963). Külön `action`-ök; hogy a pénz
 * hiányzott-e, a sor `unpaid` mezője mondja. Nyugtával 2026-12-31 óta nem zárható (Balázs): azt a sort csak olvassuk, és nem tartozik számlával.
 */
export const CLOSED_ON_RECEIPT_ACTION = "webshop-order.closed-on-receipt";
export const CLOSED_INVOICE_LATER_ACTION = "webshop-order.closed-invoice-later";
export const CLOSED_UNPAID_ACTION = "webshop-order.closed-unpaid";
/** A signal settled by hand (card 95d0169f): `signal`, `basis` and `reason` in the row's metadata. */
export const SIGNAL_SETTLED_ACTION = "webshop-order.signal-settled";
export const SIGNAL_REOPENED_ACTION = "webshop-order.signal-reopened";

export type PickupCloseTrace = {
  invoice: WebshopPickupCloseChoice | null;
  unpaid: WebshopPickupUnpaid | null;
};
const PICKUP_CLOSES = {
  later: {
    action: CLOSED_INVOICE_LATER_ACTION,
    reason: "A számla később készül",
  },
  unpaid: {
    action: CLOSED_UNPAID_ACTION,
    reason: "A pénz megérkezése előtt lezárva",
  },
} as const;
const PICKUP_CLOSE_ACTIONS = [
  CLOSED_ON_RECEIPT_ACTION,
  CLOSED_INVOICE_LATER_ACTION,
  CLOSED_UNPAID_ACTION,
];
const pickupCloseOf = (pickup: PickupCloseTrace) =>
  PICKUP_CLOSES[pickup.invoice ?? "unpaid"];
export const pickupCloseReason = (pickup: PickupCloseTrace): string =>
  pickupCloseOf(pickup).reason;

type PickupClosed = NonNullable<WebshopOrderDetail["pickupClosed"]>;
export type PickupClosedRow = PickupClosed & { orderId: string };
const PICKUP_CLOSE_ROW = {
  action: true,
  createdAt: true,
  metadata: true,
  user: { select: { displayName: true } },
} as const;
const pickupClosedOf = (row: {
  action: string;
  createdAt: Date;
  metadata: unknown;
  user: { displayName: string } | null;
}): PickupClosed => {
  const kept = row.metadata as Partial<
    Pick<PickupClosed, "receiptNumber" | "unpaid">
  > | null;
  return {
    at: row.createdAt.toISOString(),
    by: row.user?.displayName ?? null,
    invoice:
      row.action === CLOSED_ON_RECEIPT_ACTION
        ? "receipt"
        : row.action === CLOSED_INVOICE_LATER_ACTION
          ? "later"
          : null,
    receiptNumber: kept?.receiptNumber ?? null,
    unpaid: kept?.unpaid ?? null,
  };
};

export const LINE_EDITED_ACTION = "webshop-order.line-edited";
/** A price set by hand on an order, as the page's history tells it. */
export interface LinePriceTrace {
  at: string;
  by: string | null;
  kind: "price" | "add";
  title: string;
  quantity: number | null;
  price: { from: number | null; to: number };
}

export type ShippingOverrideTrace = {
  /** Melyik kivétel: a felülbírálás (alapértelmezés) vagy a személyes kiszállítás; ez dönti el a napló `action`-jét. */
  kind?: "override" | "personal";
  /** A bolti átvétel lezárása: a saját `action`-jével (`PICKUP_CLOSES`). */
  pickup?: PickupCloseTrace;
  userId: string;
  orderId: string;
  from: string | null;
  to: string;
  reason: string;
  missing: string[];
};

const shippingTraceAction = (input: ShippingOverrideTrace) =>
  input.pickup
    ? pickupCloseOf(input.pickup).action
    : input.kind === "personal"
      ? PERSONAL_DELIVERY_ACTION
      : SHIPPING_OVERRIDE_ACTION;

const shippingOverrideMetadata = (
  input: ShippingOverrideTrace,
  status: "requested" | "applied",
) => ({
  status,
  from: input.from,
  to: input.to,
  reason: input.reason,
  missing: input.missing,
  ...(input.pickup && { unpaid: input.pickup.unpaid }),
});

/**
 * AZ OS SAJÁT NYOMA A WEBSHOP RENDELÉSEKEN. A státuszváltást a webshop
 * `admin` szereplőként rögzíti, név nélkül; KI nyomta meg, azt csak az OS
 * tudja, ezért az auditnaplóba itt kerül.
 */
@Injectable()
export class WebshopOrdersRepository {
  readonly catalogSkus = catalogSkus;

  /** A STÁTUSZVÁLTÁS NAPLÓJA: egy sor, `webshop-order.status-changed`, a váltás UTÁN. */
  async recordStatusChange(input: {
    userId: string;
    orderId: string;
    from: string | null;
    to: string;
    /** Only the confirmation's: what became of the letter that makes the contract (b0720d6d). */
    mail?: WebshopStatusMailOutcome;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: "webshop-order.status-changed",
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: {
          from: input.from,
          to: input.to,
          ...(input.mail && { mail: input.mail }),
        },
      },
    });
  }

  /**
   * A KISZÁLLÍTÁSI KAPU FELÜLBÍRÁLÁSÁNAK NYOMA (kártya 33a0d3c7, barracuda #2724; a minta az ajándékkártya-kiadás, #2739). A sor a
   * webshop-hívás ELŐTT íródik `requested` állapottal (ki, honnan hová, az indok, mi hiányzott), és ha nem íródik meg, a lépés nem
   * indul: egy megkerült kapu nem maradhat név és indok nélkül (a levonás lefuthat, és az újrapróbálás már más ágra futna). Külön
   * `action`, hogy szűrhető legyen ("ki kerülte meg a kaput és miért"). Visszaadja a sor azonosítóját az `applied`-re állításhoz.
   */
  async requestShippingOverride(input: ShippingOverrideTrace): Promise<string> {
    const row = await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: shippingTraceAction(input),
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: shippingOverrideMetadata(input, "requested"),
      },
      select: { id: true },
    });
    return row.id;
  }

  /** A webshop elfogadta a váltást: a `requested` sor `applied` lesz (a tartalma ugyanaz). Ha ez bukik, a hívó csak naplózza. */
  async markShippingOverrideApplied(
    rowId: string,
    input: ShippingOverrideTrace,
  ): Promise<void> {
    await prisma.auditLog.update({
      where: { id: rowId },
      data: { metadata: shippingOverrideMetadata(input, "applied") },
    });
  }

  /**
   * Hogyan zárták le a bolti átvételt számla vagy pénz nélkül: az utolsó LEFUTOTT lépés. A `requested` sor nem számít: egy visszautasított
   * lezárás nyoma később nyugtának látszana (barracuda 85961). Ha a lefutott lépésé maradt `requested`, a rendelés számlára várónak látszik,
   * és ez a biztonságos irány.
   */
  async pickupClosed(
    orderId: string,
  ): Promise<WebshopOrderDetail["pickupClosed"] | null> {
    const row = await prisma.auditLog.findFirst({
      where: {
        entityType: "WebshopOrder",
        entityId: orderId,
        action: { in: PICKUP_CLOSE_ACTIONS },
        metadata: { path: ["status"], equals: "applied" },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: PICKUP_CLOSE_ROW,
    });
    return row && pickupClosedOf(row);
  }

  /** The store pickups closed without their money or to be invoiced later (`pickupClosed`), newest first; whether it is still so, the caller asks. */
  async pickupsClosedUnsettled(): Promise<PickupClosedRow[]> {
    const rows = await prisma.auditLog.findMany({
      where: {
        entityType: "WebshopOrder",
        entityId: { not: null },
        action: { in: PICKUP_CLOSE_ACTIONS },
        metadata: { path: ["status"], equals: "applied" },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      distinct: ["entityId"],
      select: { ...PICKUP_CLOSE_ROW, entityId: true },
    });
    return rows
      .map((row) => ({ orderId: row.entityId!, ...pickupClosedOf(row) }))
      .filter((row) => row.unpaid || row.invoice === "later");
  }

  /** „Rendezve”, or with no reason the taking back of it: one row each, never rewritten. */
  async recordSignalSettled(
    input: WebshopSignalRef & {
      orderId: string;
      userId: string;
      reason: string | null;
    },
  ): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action:
          input.reason === null
            ? SIGNAL_REOPENED_ACTION
            : SIGNAL_SETTLED_ACTION,
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: {
          signal: input.signal,
          basis: input.basis,
          ...(input.reason !== null && { reason: input.reason }),
        },
      },
    });
  }

  /** The settlings of these orders and the ones taken back, newest first. */
  async signalSettlements(orderIds: string[]): Promise<SignalSettlementRow[]> {
    if (!orderIds.length) return [];
    const rows = await prisma.auditLog.findMany({
      where: {
        entityType: "WebshopOrder",
        entityId: { in: orderIds },
        action: { in: [SIGNAL_SETTLED_ACTION, SIGNAL_REOPENED_ACTION] },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        entityId: true,
        action: true,
        createdAt: true,
        metadata: true,
        user: { select: { displayName: true } },
      },
    });
    return rows.map((row) => {
      const kept = row.metadata as unknown as WebshopSignalRef & {
        reason?: string;
      };
      return {
        orderId: row.entityId!,
        signal: kept.signal,
        basis: kept.basis,
        reason: kept.reason ?? "",
        ...(row.action === SIGNAL_REOPENED_ACTION && {
          reopened: true as const,
        }),
        by: row.user?.displayName ?? null,
        at: row.createdAt.toISOString(),
      };
    });
  }

  /** Of these orders the ones closed as a store pickup against a cash register receipt (`pickupClosed`, for the list). */
  async closedOnReceipt(orderIds: string[]): Promise<Set<string>> {
    if (!orderIds.length) return new Set();
    const rows = await prisma.auditLog.findMany({
      where: {
        entityType: "WebshopOrder",
        entityId: { in: orderIds },
        action: CLOSED_ON_RECEIPT_ACTION,
        metadata: { path: ["status"], equals: "applied" },
      },
      select: { entityId: true },
    });
    return new Set(rows.flatMap((row) => row.entityId ?? []));
  }

  /** Egy tételművelet: ki, melyik tételen, mit (a webshop „admin” névvel rögzíti). */
  async recordLineEdit(input: {
    userId: string;
    orderId: string;
    itemId: string;
    title: string;
    before: number;
    edit: { kind: string; quantity?: number; variantId?: string };
    /** Only where a price was set by hand: what it was (or what the shop charges, `null` if unknown) and what it became. */
    price?: { from: number | null; to: number };
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: LINE_EDITED_ACTION,
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: {
          itemId: input.itemId,
          title: input.title,
          before: input.before,
          ...input.edit,
          ...(input.price && { price: input.price }),
        },
      },
    });
  }

  /** Is this line's adding in the history already? */
  async lineAddTraced(orderId: string, itemId: string): Promise<boolean> {
    return Boolean(
      await prisma.auditLog.findFirst({
        where: {
          entityType: "WebshopOrder",
          entityId: orderId,
          action: LINE_EDITED_ACTION,
          metadata: { path: ["itemId"], equals: itemId },
        },
        select: { id: true },
      }),
    );
  }

  /** The prices set by hand and the lines added on this order, oldest first: who, when, from what to what (card 551c792e). */
  async linePriceTraces(orderId: string): Promise<LinePriceTrace[]> {
    const rows = await prisma.auditLog.findMany({
      where: {
        entityType: "WebshopOrder",
        entityId: orderId,
        action: LINE_EDITED_ACTION,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        createdAt: true,
        metadata: true,
        user: { select: { displayName: true } },
      },
    });
    return rows.flatMap((row) => {
      const kept = row.metadata as Partial<
        Pick<LinePriceTrace, "kind" | "title" | "quantity" | "price">
      > | null;
      return kept?.price && (kept.kind === "price" || kept.kind === "add")
        ? [
            {
              at: row.createdAt.toISOString(),
              by: row.user?.displayName ?? null,
              kind: kept.kind,
              title: kept.title ?? "",
              quantity: kept.quantity ?? null,
              price: kept.price,
            },
          ]
        : [];
    });
  }

  /**
   * WHAT THE SHOP CHARGES FOR THESE SKUS NOW, gross forints: the projection's own rule (`resolvePriceSource`), the running sale
   * included. A sku the OS has no price for is left out: the operator types it, nobody guesses.
   */
  async shopPricesBySku(
    skus: string[],
    now: Date,
  ): Promise<Map<string, number>> {
    const unique = [...new Set(skus.filter(Boolean))];
    if (!unique.length) return new Map();
    const variants = await prisma.productVariant.findMany({
      where: { sku: { in: unique } },
      select: {
        sku: true,
        sellingGrossPrice: true,
        sellingPriceCurrency: true,
        sellingSaleGrossPrice: true,
        sellingSaleStartsAt: true,
        sellingSaleEndsAt: true,
        unasVariantExtraGrossPrice: true,
        product: {
          select: {
            catalogAuthority: true,
            unasSnapshot: {
              select: {
                grossPrice: true,
                currency: true,
                saleGrossPrice: true,
                saleStartsAt: true,
                saleEndsAt: true,
              },
            },
          },
        },
      },
    });
    const result = new Map<string, number>();
    for (const variant of variants) {
      const decision = resolvePriceSource({
        authority: variant.product.catalogAuthority,
        mirror: variant.product.unasSnapshot,
        own: variant,
        ownSale: variant,
        variantSurcharge: variant.unasVariantExtraGrossPrice,
        now,
      });
      const gross = decision.ok ? decision.price.sellingGrossPrice : null;
      if (gross?.greaterThan(0)) result.set(variant.sku, gross.toNumber());
    }
    return result;
  }

  /**
   * AZ ELAVULÁSI KÜSZÖBÖK: a beállított sor, ahol van, különben az alapérték.
   * Mindig mind a négy státusz, a prompt sorrendjében.
   */
  async staleThresholds(): Promise<WebshopStaleThreshold[]> {
    const rows = await prisma.webshopOrderStaleThreshold.findMany();
    const stored = new Map(rows.map((row) => [row.status, row]));
    return WEBSHOP_STALE_THRESHOLD_DEFAULTS.map((fallback) => {
      const row = stored.get(fallback.status);
      return row
        ? {
            status: fallback.status,
            value: row.value,
            unit: row.unit,
            enabled: row.enabled,
          }
        : { ...fallback };
    });
  }

  /** A küszöbök mentése egy tranzakcióban, ki mentette (auditnapló, előtte és utána). */
  async saveStaleThresholds(
    thresholds: WebshopStaleThreshold[],
    userId: string,
  ): Promise<void> {
    const before = await this.staleThresholds();
    await prisma.$transaction([
      ...thresholds.map((threshold) =>
        prisma.webshopOrderStaleThreshold.upsert({
          where: { status: threshold.status },
          create: { ...threshold, updatedByUserId: userId },
          update: {
            value: threshold.value,
            unit: threshold.unit,
            enabled: threshold.enabled,
            updatedByUserId: userId,
          },
        }),
      ),
      prisma.auditLog.create({
        data: {
          userId,
          action: "webshop-order.stale-thresholds-saved",
          entityType: "WebshopOrderStaleThreshold",
          entityId: "all",
          metadata: {
            before,
            after: thresholds,
          } as unknown as Prisma.InputJsonValue,
        },
      }),
    ]);
  }

  /** A lejáró zárolás gombjai: ki nyomta meg, melyiket, és mi lett a levéllel. */
  async recordPaymentAction(input: {
    userId: string;
    orderId: string;
    action: "release-hold" | "payment-link";
    mail: { sent: boolean; reason?: string };
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action:
          input.action === "release-hold"
            ? "webshop-order.hold-released"
            : "webshop-order.payment-link-sent",
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: input.mail,
      },
    });
  }

  /** Átállítás előre utalásra (kártya d31a66a3): ki nyomta, honnan, lekerült-e az utánvét-díj. */
  async recordTransferSwitch(input: {
    userId: string;
    orderId: string;
    from: string | null;
    removedCodFee: boolean;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: "webshop-order.switched-to-transfer",
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: { from: input.from, removedCodFee: input.removedCodFee },
      },
    });
  }

  /** A státuszlevél újraküldése: ki kérte, és mi lett a sorsa. */
  async recordStatusMailResent(input: {
    userId: string;
    orderId: string;
    mail: { sent: boolean; reason?: string };
    /** Which status' letter it was: the resend sends the last one. */
    status: string | null;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: "webshop-order.status-mail-resent",
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: {
          ...input.mail,
          ...(input.status && { status: input.status }),
        },
      },
    });
  }

  /** When the MPL day's close took this parcel, null while its day is open (or its close was never saved). */
  async mplDayClosedAt(trackingNumber: string): Promise<Date | null> {
    const row = await prisma.mplDayCloseParcel.findFirst({
      where: { trackingNumber },
      select: { dayClose: { select: { closedAt: true } } },
      orderBy: { dayClose: { closedAt: "desc" } },
    });
    return row?.dayClose.closedAt ?? null;
  }

  /** Who cancelled which parcel at the carrier: the number stays readable after the order gets a new parcel. */
  async recordParcelCancelled(input: {
    userId: string;
    orderId: string;
    parcelNumber: string;
    carrier: string;
    /** how it came to be cancelled, and the carrier's codes at that moment (never its free text, it may name the buyer) */
    how?: string;
    said?: string;
  }): Promise<void> {
    const { userId, orderId, ...metadata } = input;
    await prisma.auditLog.create({
      data: {
        userId,
        action: "webshop-order.parcel-cancelled",
        entityType: "WebshopOrder",
        entityId: orderId,
        metadata,
      },
    });
  }

  /** The cancel was called at the carrier and its answer proves nothing: the parcel stays here, and this says who pressed it. */
  async recordParcelCancelUncertain(input: {
    userId: string;
    orderId: string;
    carrier: string;
    code: string;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: "webshop-order.parcel-cancel-uncertain",
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: { carrier: input.carrier, code: input.code },
      },
    });
  }

  /** A bizonytalan csomag-foglalás feloldása: ki engedte újra a létrehozást. */
  async recordParcelReleased(input: {
    userId: string;
    orderId: string;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: "webshop-order.parcel-reservation-released",
        entityType: "WebshopOrder",
        entityId: input.orderId,
      },
    });
  }

  /**
   * A SZÁLLÍTÓ VÁRATLAN VÁLASZA, TÁBLÁBAN (kártya 6077cda9, task t-20261116-foxpost-kulcsnevek; acrobot 53880).
   *
   * Az éles Foxpost csomag-létrehozás válaszának kulcsneve nem mért, és a kliens a hiányzó `barcode` esetén a kulcsneveket
   * naplóba írja: a napló viszont csak az aktuális konténeré, és minden telepítés újat indít, tehát a bizonyíték elvész. Az
   * `AuditLog` tábla nincs ürítve és nem kell hozzá migráció. A `detail` CSAK kulcsneveket és a `set`/`empty` jelzést hordozza (a
   * kliens szerződése), értéket (csomagszám, név, cím) nem.
   */
  async recordCarrierUnexpectedResponse(input: {
    userId: string | null;
    orderId: string;
    operation: string;
    carrier: string | null;
    detail: string | null;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: "webshop-order.carrier-unexpected-response",
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: {
          operation: input.operation,
          carrier: input.carrier,
          detail: input.detail,
        },
      },
    });
  }

  /**
   * A RENDELÉSEK SZÁMLÁI. Rendelésenként a legutóbbi `WEBSHOP_ORDER` forrású
   * számla. A sztornózott számla és végszámla nem számít (`cancelledAmong`):
   * utána új készül, és a sztornózottat a `cancelledInvoices` adja. Ugyanez
   * adja a szállítólevelet is (`DELIVERY_NOTE`).
   */
  async invoices(
    orderIds: string[],
    documentType:
      | "INVOICE"
      | "DELIVERY_NOTE"
      | "PROFORMA"
      | "ADVANCE_INVOICE"
      | "FINAL_INVOICE" = "INVOICE",
  ): Promise<Map<string, WebshopOrderInvoiceRow>> {
    if (!orderIds.length) return new Map();
    const rows = await prisma.invoice.findMany({
      where: {
        sourceType: "WEBSHOP_ORDER",
        sourceId: { in: orderIds },
        documentType,
        // a gift card sale's advance invoice (S5) is the order's own invoice, not an advance of the S4 chain: not listed here
        ...(documentType === "ADVANCE_INVOICE"
          ? { id: { notIn: orderIds.map(invoiceDraftIdOf) } }
          : {}),
      },
      select: {
        id: true,
        sourceId: true,
        status: true,
        invoiceNumber: true,
        correctionInvoices: ISSUED_STORNO,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    // the S4 advance keeps its own rules (one per proforma, and its final refuses a cancelled one)
    const cancelled =
      documentType === "INVOICE" || documentType === "FINAL_INVOICE"
        ? await cancelledAmong(rows)
        : new Map<string, boolean>();
    const result = new Map<string, WebshopOrderInvoiceRow>();
    for (const row of rows)
      if (row.sourceId && !cancelled.has(row.id))
        result.set(row.sourceId, {
          id: row.id,
          status: row.status as BillingDocumentStatus,
          number: row.invoiceNumber,
        });
    return result;
  }

  /**
   * THE DOCUMENT THAT INVOICES THE ORDER (card d31a66a3, S4): its invoice, or, after an advance, its ISSUED final invoice. The
   * invoice step, the parcel's release, the delivery note and the list read the order's invoice from here, so an OS-issued
   * final invoice closes them as an invoice does (the OS's own documents are not linked back from the feed, S2). A final
   * invoice draft does not count: until it is issued the order is not invoiced. An S4 advance invoice never counts here; a gift
   * card sale's advance invoice (S5) does, in any status, since it is that order's invoice (`giftCardSaleInvoices`).
   */
  async settlingInvoices(
    orderIds: string[],
  ): Promise<Map<string, WebshopOrderInvoiceRow>> {
    const [invoices, finals, giftCardSales] = await Promise.all([
      this.invoices(orderIds),
      this.invoices(orderIds, "FINAL_INVOICE"),
      this.giftCardSaleInvoices(orderIds),
    ]);
    const result = new Map(invoices);
    for (const [orderId, row] of giftCardSales)
      if (!result.has(orderId)) result.set(orderId, row);
    for (const [orderId, row] of finals)
      if (!result.has(orderId) && row.status === "ISSUED")
        result.set(orderId, row);
    return result;
  }

  /**
   * A GIFT CARD SALE'S ADVANCE INVOICE (card fc2b3d19, S5): the order's own invoice id (`invoiceDraftIdOf`) as an advance invoice.
   * It is the order's invoice (`settlingInvoices`, the invoice step), and it is not an advance of the S4 chain (`invoices`). Any
   * status, as the order's invoice is read: a draft shows as a draft.
   */
  async giftCardSaleInvoices(
    orderIds: string[],
  ): Promise<Map<string, WebshopOrderInvoiceRow>> {
    if (!orderIds.length) return new Map();
    const rows = await prisma.invoice.findMany({
      where: {
        id: { in: orderIds.map(invoiceDraftIdOf) },
        sourceType: "WEBSHOP_ORDER",
        sourceId: { in: orderIds },
        documentType: "ADVANCE_INVOICE",
      },
      select: {
        id: true,
        sourceId: true,
        status: true,
        invoiceNumber: true,
        correctionInvoices: ISSUED_STORNO,
      },
    });
    const cancelled = await cancelledAmong(rows);
    const result = new Map<string, WebshopOrderInvoiceRow>();
    for (const row of rows)
      if (row.sourceId && !cancelled.has(row.id))
        result.set(row.sourceId, {
          id: row.id,
          status: row.status as BillingDocumentStatus,
          number: row.invoiceNumber,
        });
    return result;
  }

  /**
   * THE ORDER'S CANCELLED INVOICE (card 24a40d20), the latest one: an invoice, a final invoice, or a gift card sale's advance
   * invoice. The readers above leave it out, so the order counts as not invoiced; the page names it, and the lines stay locked.
   */
  async cancelledInvoices(
    orderIds: string[],
  ): Promise<Map<string, WebshopCancelledInvoiceRow>> {
    if (!orderIds.length) return new Map();
    const rows = await prisma.invoice.findMany({
      where: {
        sourceType: "WEBSHOP_ORDER",
        sourceId: { in: orderIds },
        status: "ISSUED",
        OR: [
          { documentType: { in: ["INVOICE", "FINAL_INVOICE"] } },
          {
            documentType: "ADVANCE_INVOICE",
            id: { in: orderIds.map(invoiceDraftIdOf) },
          },
        ],
      },
      select: {
        id: true,
        sourceId: true,
        invoiceNumber: true,
        correctionInvoices: ISSUED_STORNO,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const cancelled = await cancelledAmong(rows);
    const result = new Map<string, WebshopCancelledInvoiceRow>();
    for (const row of rows)
      if (row.sourceId && cancelled.has(row.id))
        result.set(row.sourceId, {
          id: row.id,
          number: row.invoiceNumber,
          feedOnly: cancelled.get(row.id)!,
        });
    return result;
  }

  /**
   * The id of the invoice made after a cancelled one: the order's own draft id is taken by it, so the next free of
   * `webshop-<order>-2`, `-3`. Each document books and settles stock under its own id.
   */
  async nextInvoiceDraftId(orderId: string): Promise<string> {
    const base = invoiceDraftIdOf(orderId);
    let id = base;
    for (
      let next = 2;
      await prisma.invoice.findUnique({ where: { id }, select: { id: true } });
      next += 1
    )
      id = `${base}-${next}`;
    return id;
  }

  /**
   * A SZÁMLÁZZ.HU ÁLTAL KIÁLLÍTOTT SZÁMLA A RENDELÉSHEZ (bb3a6bd5): a
   * kifizetett díjbekérőből az Autokassza állítja ki, a kimenő továbbítás
   * hozza be. A kötés szabálya `linkExternalInvoices`; itt csak a bemenete áll
   * össze: a rendelések kiállított díjbekérői, a díjbekérő napja óta kelt
   * kimenő számlák, és hogy melyik nyers üzenet nevezi meg a díjbekérő számát.
   * `paid`: a számla a saját kifizetései szerint ki van egyenlítve.
   */
  async externalInvoices(orderIds: string[]): Promise<
    Map<
      string,
      LinkedExternalInvoice & {
        paid: boolean;
        paidOn: string | null;
        /** The feed's kind: SZ invoice, ES advance, VS final (the parcel gate opens on SZ and VS only). */
        kindCode: string;
      }
    >
  > {
    if (!orderIds.length) return new Map();
    const proformas = await prisma.invoice.findMany({
      where: {
        sourceType: "WEBSHOP_ORDER",
        sourceId: { in: orderIds },
        documentType: "PROFORMA",
        status: "ISSUED",
        invoiceNumber: { not: null },
        grossAmount: { not: null },
      },
      select: {
        sourceId: true,
        invoiceNumber: true,
        reference: true,
        partnerName: true,
        grossAmount: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const input: LinkProforma[] = proformas.flatMap((row) =>
      row.sourceId && row.invoiceNumber && row.grossAmount
        ? [
            {
              orderId: row.sourceId,
              number: row.invoiceNumber,
              reference: row.reference,
              partnerName: row.partnerName,
              grossAmount: row.grossAmount.toFixed(4),
              issuedOn: row.createdAt.toISOString().slice(0, 10),
            },
          ]
        : [],
    );
    if (!input.length) return new Map();
    const since = input.reduce(
      (min, row) => (row.issuedOn < min ? row.issuedOn : min),
      input[0]!.issuedOn,
    );
    const sinceDate = new Date(`${since}T00:00:00Z`);
    /*
      THE OS'S OWN DOCUMENTS ARE NOT "EXTERNAL" (card d31a66a3, S2; the plan's 4th risk). An invoice or advance invoice the OS issued
      for the order comes back through the outgoing feed as its twin, with the order number on it, and would link here as the
      Számlázz.hu's invoice: the step would look done, and an advance would open the parcel. The order's own numbers are left out.
    */
    const ownNumbers = (
      await prisma.invoice.findMany({
        where: {
          sourceType: "WEBSHOP_ORDER",
          sourceId: { in: orderIds },
          invoiceNumber: { not: null },
          documentType: { not: "PROFORMA" },
        },
        select: { invoiceNumber: true },
      })
    ).flatMap((row) => (row.invoiceNumber ? [row.invoiceNumber] : []));
    const documents = await prisma.externalBillingDocument.findMany({
      where: {
        issueDate: { gte: sinceDate },
        ...(ownNumbers.length ? { documentNumber: { notIn: ownNumbers } } : {}),
      },
      select: {
        id: true,
        externalId: true,
        kindCode: true,
        documentNumber: true,
        orderNumber: true,
        customerName: true,
        grossAmount: true,
        paidAmount: true,
        lastPaymentDate: true,
        issueDate: true,
        cancelled: true,
      },
    });
    if (!documents.length) return new Map();
    // a díjbekérő száma a nyers üzenetben, bármelyik mezőben
    const mentions = new Map<string, string[]>();
    for (const proforma of input) {
      const messages = await prisma.szamlazzFeedMessage.findMany({
        where: {
          kind: "SZAMLAKI",
          receivedAt: { gte: sinceDate },
          body: { contains: proforma.number },
        },
        select: { externalId: true, body: true },
      });
      for (const message of messages.filter((m) =>
        mentionsNumber(m.body, proforma.number),
      ))
        mentions.set(message.externalId, [
          ...(mentions.get(message.externalId) ?? []),
          proforma.number,
        ]);
    }
    const linked = linkExternalInvoices(
      input,
      documents.map((doc) => ({
        id: doc.id,
        kindCode: doc.kindCode,
        documentNumber: doc.documentNumber,
        orderNumber: doc.orderNumber,
        customerName: doc.customerName,
        grossAmount: doc.grossAmount.toFixed(2),
        issueDate: doc.issueDate.toISOString().slice(0, 10),
        cancelled: doc.cancelled,
        mentions: mentions.get(doc.externalId) ?? [],
      })),
    );
    const byId = new Map(documents.map((doc) => [doc.id, doc]));
    return new Map(
      [...linked].map(([orderId, link]) => {
        const doc = byId.get(link.id)!;
        return [
          orderId,
          {
            ...link,
            paid: doc.grossAmount.gt(0) && doc.paidAmount.gte(doc.grossAmount),
            paidOn: doc.lastPaymentDate
              ? doc.lastPaymentDate.toISOString().slice(0, 10)
              : null,
            kindCode: doc.kindCode.toUpperCase(),
          },
        ];
      }),
    );
  }

  /** The OS product of each webshop SKU, for the invoice's lines (`WEBSHOP_STOCK_SETTLE`). */
  webshopStockProducts(skus: string[]) {
    return webshopStockProducts(prisma, skus);
  }

  /** Which goods the invoice will not take from stock, and why. */
  webshopStockWarnings(lines: WebshopStockLine[]) {
    return webshopStockWarnings(prisma, lines);
  }

  /** Invoices of these orders (all, if none named) whose stock is not yet settled or restored (card 24a40d20). */
  pendingInvoiceStock(input: PendingWebshopStockInput) {
    return pendingWebshopStock(prisma, input);
  }

  /** The OS unit of each SKU's variant: what the webshop invoice line says, as the till's does (card 243c26b7). */
  async unitsBySku(skus: readonly string[]): Promise<Map<string, string>> {
    if (!skus.length) return new Map();
    const variants = await prisma.productVariant.findMany({
      where: { sku: { in: [...skus] } },
      select: { sku: true, unit: true },
    });
    return new Map(variants.map((variant) => [variant.sku, variant.unit]));
  }

  /** Invoices whose settlement could not place some goods on the order (card 24a40d20). */
  unplacedInvoiceStock(input: { since: Date; orderIds?: readonly string[] }) {
    return unplacedWebshopStock(prisma, input);
  }

  /** Issued on or after the start day, with a mapped line: the only invoices the settlement speaks about. */
  async issuedSince(invoiceId: string, since: Date): Promise<boolean> {
    return Boolean(
      await prisma.invoice.findFirst({
        where: {
          id: invoiceId,
          issueDate: { gte: webshopStockSinceDay(since) },
          lines: { some: { productId: { not: null } } },
        },
        select: { id: true },
      }),
    );
  }

  /** The issued invoice's goods lines that moved no stock (a goods line carries its "Cikkszám" comment). */
  async unmovedInvoiceGoods(invoiceId: string, since: Date): Promise<string[]> {
    const lines = await prisma.invoiceLine.findMany({
      where: {
        invoiceId,
        invoice: {
          issueDate: { gte: webshopStockSinceDay(since) },
          lines: { some: { productId: { not: null } } },
        },
        comment: { startsWith: "Cikkszám: " },
        OR: [
          { stockOutcome: null },
          {
            stockOutcome: {
              in: [
                "NOT_STOCKED",
                "VARIANT_NOT_CHOSEN",
                "PACKAGE_UNRESOLVED",
                "NO_VARIANT",
              ],
            },
          },
        ],
      },
      select: { description: true, productId: true },
      orderBy: { position: "asc" },
    });
    // a water measurement or another untracked thing takes nothing, and that is right
    const untracked = new Set(
      (
        await prisma.product.findMany({
          where: {
            id: { in: lines.flatMap((line) => line.productId ?? []) },
            OR: [{ type: "SERVICE" }, { stockTracked: false }],
          },
          select: { id: true },
        })
      ).map((product) => product.id),
    );
    return lines
      .filter((line) => !line.productId || !untracked.has(line.productId))
      .map((line) => line.description);
  }

  /**
   * AZ OS KÉSZLETE CIKKSZÁMONKÉNT (az összes raktár onHand összege, ahogy a termék-lista `stockOnHand` mezője). Csak a követett,
   * nem csomag termékre van érték: a többinél az összevetésnek nincs mit mérnie, ezért a cikkszám kimarad a térképből.
   */
  async stockOnHandBySku(skus: string[]): Promise<Map<string, number>> {
    const unique = [...new Set(skus.filter(Boolean))];
    if (!unique.length) return new Map();
    const variants = await prisma.productVariant.findMany({
      where: { sku: { in: unique } },
      select: {
        sku: true,
        stockItems: { select: { onHand: true } },
        product: {
          select: {
            stockTracked: true,
            unasSnapshot: { select: { isPackageProduct: true } },
          },
        },
      },
    });
    const result = new Map<string, number>();
    for (const variant of variants) {
      if (!variant.product.stockTracked) continue;
      if (variant.product.unasSnapshot?.isPackageProduct) continue;
      if (!variant.stockItems.length) continue;
      result.set(
        variant.sku,
        variant.stockItems
          .reduce((sum, item) => sum.plus(item.onHand), new Prisma.Decimal(0))
          .toNumber(),
      );
    }
    return result;
  }

  /** The status steps and resent letters the OS recorded on these orders, oldest first (`confirmationLetterGone`). */
  async confirmationTraces(
    orderIds: string[],
  ): Promise<Map<string, ConfirmationTrace[]>> {
    const traces = new Map<string, ConfirmationTrace[]>();
    if (!orderIds.length) return traces;
    const rows = await prisma.auditLog.findMany({
      where: {
        entityType: "WebshopOrder",
        entityId: { in: orderIds },
        action: { in: [STATUS_CHANGED_ACTION, STATUS_MAIL_RESENT_ACTION] },
      },
      select: { entityId: true, action: true, metadata: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    for (const { entityId, ...trace } of rows)
      if (entityId)
        traces.set(entityId, [...(traces.get(entityId) ?? []), trace]);
    return traces;
  }

  /** The orders a webshop letter of this template was thrown away for, on the Levélsablonok page (card ab9a3cff). */
  async discardedMailOrders(template: string): Promise<Set<string>> {
    const rows = await prisma.auditLog.findMany({
      where: {
        entityType: "WebshopMail",
        action: "webshop_mail.discarded",
        metadata: { path: ["template"], equals: template },
      },
      select: { metadata: true },
    });
    return new Set(
      rows.flatMap(({ metadata }) => {
        const id = (metadata as { resourceId?: unknown } | null)?.resourceId;
        return typeof id === "string" ? [id] : [];
      }),
    );
  }

  /**
   * AZ AKTÍV KÉSZLETHIÁNYOK a megadott rendelésekre (card ac167fc2): rendelésenként a nyitott (OPEN) és a megállapodott (AGREED) hiányok
   * száma. EGY kötegelt olvasás az oldal összes azonosítójára; hiány nélküli rendelés nincs a térképben.
   */
  async activeShortages(
    orderIds: string[],
  ): Promise<Map<string, { open: number; agreed: number }>> {
    if (!orderIds.length) return new Map();
    const rows = await prisma.webshopOrderShortage.groupBy({
      by: ["orderId", "status"],
      where: {
        orderId: { in: orderIds },
        status: { in: ["OPEN", "AGREED"] },
      },
      _count: { _all: true },
    });
    return shortageCountsOf(rows);
  }

  /**
   * AZ ELŐRE UTALÁS BEÉRKEZÉSEI (bb3a6bd5), rendelésenként; kézi rögzítésnél
   * a rögzítő megjelenítendő nevével.
   */
  async transferReceipts(
    orderIds: string[],
  ): Promise<Map<string, WebshopTransferReceipt>> {
    if (!orderIds.length) return new Map();
    const rows = await prisma.webshopTransferReceipt.findMany({
      where: { orderId: { in: orderIds } },
    });
    const userIds = [
      ...new Set(
        rows.flatMap((row) =>
          row.recordedByUserId ? [row.recordedByUserId] : [],
        ),
      ),
    ];
    const users = userIds.length
      ? await prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, displayName: true },
        })
      : [];
    const names = new Map(users.map((user) => [user.id, user.displayName]));
    // the paid proforma's own mark says whether the transfer was an advance (`WEBSHOP_ADVANCE_TAG`, as `receiptProformaIsAdvance`)
    const proformas = rows.length
      ? await prisma.invoice.findMany({
          where: { id: { in: rows.map((row) => row.proformaId) } },
          select: { id: true, tags: true },
        })
      : [];
    const advance = new Set(
      proformas
        .filter((row) => row.tags.includes(WEBSHOP_ADVANCE_TAG))
        .map((row) => row.id),
    );
    return new Map(
      rows.map((row) => [
        row.orderId,
        {
          source: row.source,
          receivedOn: row.receivedOn.toISOString().slice(0, 10),
          reference: row.reference,
          amount: row.amount.toFixed(4),
          currency: row.currency,
          recordedBy: row.recordedByUserId
            ? (names.get(row.recordedByUserId) ?? null)
            : null,
          advance: advance.has(row.proformaId),
        },
      ]),
    );
  }

  /**
   * THE BALANCE RECEIPTS AFTER AN ADVANCE (card d31a66a3, S3), per order, with the recording person's display name.
   */
  async balanceReceipts(
    orderIds: string[],
  ): Promise<Map<string, WebshopBalanceReceipt>> {
    if (!orderIds.length) return new Map();
    const rows = await prisma.webshopBalanceReceipt.findMany({
      where: { orderId: { in: orderIds } },
    });
    const userIds = [
      ...new Set(
        rows.flatMap((row) =>
          row.recordedByUserId ? [row.recordedByUserId] : [],
        ),
      ),
    ];
    const users = userIds.length
      ? await prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, displayName: true },
        })
      : [];
    const names = new Map(users.map((user) => [user.id, user.displayName]));
    return new Map(
      rows.map((row) => [
        row.orderId,
        {
          source: row.source,
          receivedOn: row.receivedOn.toISOString().slice(0, 10),
          reference: row.reference,
          amount: row.amount.toFixed(4),
          currency: row.currency,
          recordedBy: row.recordedByUserId
            ? (names.get(row.recordedByUserId) ?? null)
            : null,
        },
      ]),
    );
  }

  /**
   * THE BALANCE'S RECEIPT (card d31a66a3, S3). One per order, after the order's (advance) receipt (the foreign key): a second one
   * answers `false` and writes nothing (the person and a later bank pairing race; the first wins), as `createTransferReceipt`.
   */
  async createBalanceReceipt(input: {
    orderId: string;
    source: "BANK_PAIRING" | "MANUAL";
    bankTransactionId: string | null;
    reference: string;
    receivedOn: string;
    amount: Prisma.Decimal;
    currency: string;
    recordedByUserId: string | null;
  }): Promise<boolean> {
    try {
      await prisma.webshopBalanceReceipt.create({
        data: {
          ...input,
          receivedOn: new Date(`${input.receivedOn}T00:00:00Z`),
        },
      });
      return true;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        return false;
      throw error;
    }
  }

  /**
   * THE ADVANCE INVOICE DRAFT'S DAYS (card d31a66a3, S2): fulfilled and due on the day the advance came in. Only on a draft, as
   * `linkInvoiceProforma`; answers whether it wrote (a write moves `updatedAt`, which the issue checks).
   */
  async setDraftDays(invoiceId: string, day: string): Promise<boolean> {
    const row = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { status: true, fulfillmentDate: true, dueDate: true },
    });
    const date = new Date(`${day}T00:00:00.000Z`);
    if (
      !row ||
      row.status !== "DRAFT" ||
      (row.fulfillmentDate?.getTime() === date.getTime() &&
        row.dueDate?.getTime() === date.getTime())
    )
      return false;
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { fulfillmentDate: date, dueDate: date },
    });
    return true;
  }

  /**
   * The proforma the order's recorded transfer paid, with what the Autokassza check needs of it (`null`: no transfer
   * recorded). The day is the proforma's creation, the same day `externalInvoices` links from.
   */
  async transferReceiptProforma(orderId: string): Promise<{
    id: string;
    number: string | null;
    reference: string | null;
    issuedOn: Date;
  } | null> {
    const row = await prisma.webshopTransferReceipt.findUnique({
      where: { orderId },
      select: { proformaId: true },
    });
    if (!row) return null;
    const proforma = await prisma.invoice.findUnique({
      where: { id: row.proformaId },
      select: { invoiceNumber: true, reference: true, createdAt: true },
    });
    return proforma
      ? {
          id: row.proformaId,
          number: proforma.invoiceNumber,
          reference: proforma.reference,
          issuedOn: proforma.createdAt,
        }
      : null;
  }

  /**
   * THE ORDER INVOICE DRAFT NAMES THE PROFORMA IT SETTLES (card d31a66a3, S1): Számlázz.hu gets its number
   * (`dijbekeroSzamlaszam`) and takes the proforma as settled. Only on a draft, as `markProformaAdvance`; answers whether it
   * wrote, since a write moves the draft's `updatedAt`, which the issue checks.
   */
  async linkInvoiceProforma(
    invoiceId: string,
    proformaId: string,
  ): Promise<boolean> {
    const row = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { proformaInvoiceId: true, status: true },
    });
    if (!row || row.status !== "DRAFT" || row.proformaInvoiceId === proformaId)
      return false;
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { proformaInvoiceId: proformaId },
    });
    return true;
  }

  /** The Autokassza check's input for this order (`foreignFeedInvoicesOf`, shared with the billing issue). */
  foreignFeedInvoices(
    orderId: string,
    proforma: { number: string; reference: string | null; issuedOn: Date },
  ): Promise<string[]> {
    return foreignFeedInvoicesOf(prisma, orderId, proforma);
  }

  /**
   * A BEÉRKEZÉS RÖGZÍTÉSE. Rendelésenként egy sor: ha már van, `false`, és
   * nem ír (a párosítás és a kézi gomb versenyében az első nyer).
   */
  async createTransferReceipt(input: {
    orderId: string;
    proformaId: string;
    source: "BANK_PAIRING" | "MANUAL";
    bankTransactionId: string | null;
    reference: string;
    receivedOn: string;
    amount: Prisma.Decimal;
    currency: string;
    recordedByUserId: string | null;
  }): Promise<boolean> {
    try {
      await prisma.webshopTransferReceipt.create({
        data: {
          ...input,
          receivedOn: new Date(`${input.receivedOn}T00:00:00Z`),
        },
      });
      return true;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        return false;
      throw error;
    }
  }

  /**
   * THE LIVE BANK PAIRING'S PROFORMAS (card d31a66a3, S5): per webshop order its latest proforma, when that one is issued, unpaid,
   * numbered and priced, and the order has no receipt yet (whole order or advance alike; the receipt's kind is the proforma's own
   * mark). An older proforma the order replaced is not a target: the manual button records to the latest too.
   */
  async pairingProformas(): Promise<
    {
      id: string;
      orderId: string;
      number: string;
      grossAmount: Prisma.Decimal;
      currency: string;
      issuedAt: Date;
    }[]
  > {
    const open = await prisma.invoice.findMany({
      where: {
        sourceType: "WEBSHOP_ORDER",
        documentType: "PROFORMA",
        status: "ISSUED",
        isPaid: false,
        invoiceNumber: { not: null },
        grossAmount: { not: null },
        sourceId: { not: null },
      },
      select: {
        id: true,
        sourceId: true,
        invoiceNumber: true,
        grossAmount: true,
        currency: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if (!open.length) return [];
    const orderIds = [...new Set(open.map((row) => row.sourceId!))];
    const [latest, received] = await Promise.all([
      this.proformas(orderIds),
      prisma.webshopTransferReceipt.findMany({
        where: { orderId: { in: orderIds } },
        select: { orderId: true },
      }),
    ]);
    const done = new Set(received.map((row) => row.orderId));
    return open
      .filter(
        (row) =>
          latest.get(row.sourceId!)?.id === row.id && !done.has(row.sourceId!),
      )
      .map((row) => ({
        id: row.id,
        orderId: row.sourceId!,
        number: row.invoiceNumber!,
        grossAmount: row.grossAmount!,
        currency: row.currency,
        issuedAt: row.createdAt,
      }));
  }

  /**
   * THE LIVE BANK PAIRING'S BALANCES (S5): the orders whose receipt paid an ADVANCE proforma and whose balance has not come in,
   * with that proforma's number (the balance's transfer names it, as the advance's did) and the advance received.
   */
  async pairingBalances(): Promise<
    {
      orderId: string;
      number: string;
      advanceAmount: Prisma.Decimal;
      advanceReceivedOn: string;
      currency: string;
    }[]
  > {
    const receipts = await prisma.webshopTransferReceipt.findMany({
      where: { balance: { is: null } },
      select: {
        orderId: true,
        proformaId: true,
        amount: true,
        receivedOn: true,
        currency: true,
      },
      orderBy: { orderId: "asc" },
    });
    if (!receipts.length) return [];
    const proformas = await prisma.invoice.findMany({
      where: {
        id: { in: receipts.map((row) => row.proformaId) },
        tags: { has: WEBSHOP_ADVANCE_TAG },
        invoiceNumber: { not: null },
      },
      select: { id: true, invoiceNumber: true },
    });
    const numbers = new Map(
      proformas.map((row) => [row.id, row.invoiceNumber!]),
    );
    return receipts.flatMap((row) => {
      const number = numbers.get(row.proformaId);
      return number
        ? [
            {
              orderId: row.orderId,
              number,
              advanceAmount: row.amount,
              advanceReceivedOn: row.receivedOn.toISOString().slice(0, 10),
              currency: row.currency,
            },
          ]
        : [];
    });
  }

  /**
   * THE CREDITS THE LIVE PAIRING MAY USE (S5), from `since`: incoming, not marked as a duplicate, bound to no document
   * (`BankTransactionMatch`), and recorded as no receipt in EITHER receipt table (barracuda 62377: one bank line pays one receipt).
   */
  async pairingCredits(since: Date): Promise<
    {
      id: string;
      amount: Prisma.Decimal;
      currency: string;
      bookingDate: Date;
      narrative: string;
    }[]
  > {
    const [transfers, balances] = await Promise.all([
      prisma.webshopTransferReceipt.findMany({
        where: { bankTransactionId: { not: null } },
        select: { bankTransactionId: true },
      }),
      prisma.webshopBalanceReceipt.findMany({
        where: { bankTransactionId: { not: null } },
        select: { bankTransactionId: true },
      }),
    ]);
    const used = [...transfers, ...balances].map(
      (row) => row.bankTransactionId!,
    );
    return prisma.bankTransaction.findMany({
      where: {
        direction: "CREDIT",
        duplicateMarkedAt: null,
        bookingDate: { gte: since },
        matches: { none: {} },
        ...(used.length ? { id: { notIn: used } } : {}),
      },
      select: {
        id: true,
        amount: true,
        currency: true,
        bookingDate: true,
        narrative: true,
      },
      orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
    });
  }

  /**
   * THE LIVE PAIRING'S ONE WRITE (S5): the order's receipt (`transfer`, to the paid proforma) or its balance (`balance`), from the
   * bank line, and nothing else. In one transaction, under a lock on the bank line: the line must be bound to no document and
   * recorded in neither receipt table (the cross-check, barracuda 62377), and the order's slot must be empty. A manual recording
   * that won the race leaves the line free: `order-recorded`, nothing written. Only this path writes a bank line's id, always
   * under its lock, so the line's own uniqueness cannot race; a unique violation here is the order's slot.
   */
  async recordPairedReceipt(
    input: ({ kind: "transfer"; proformaId: string } | { kind: "balance" }) & {
      orderId: string;
      bankTransactionId: string;
      reference: string;
      receivedOn: string;
      amount: Prisma.Decimal;
      currency: string;
    },
  ): Promise<"recorded" | "credit-used" | "order-recorded"> {
    const row = {
      orderId: input.orderId,
      source: "BANK_PAIRING" as const,
      bankTransactionId: input.bankTransactionId,
      reference: input.reference,
      receivedOn: new Date(`${input.receivedOn}T00:00:00Z`),
      amount: input.amount,
      currency: input.currency,
      recordedByUserId: null,
    };
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`webshop-transfer-pairing:${input.bankTransactionId}`}, 0))`;
        const bound =
          (await tx.bankTransactionMatch.count({
            where: { bankTransactionId: input.bankTransactionId },
          })) +
          (await tx.webshopTransferReceipt.count({
            where: { bankTransactionId: input.bankTransactionId },
          })) +
          (await tx.webshopBalanceReceipt.count({
            where: { bankTransactionId: input.bankTransactionId },
          }));
        if (bound > 0) return "credit-used" as const;
        if (input.kind === "transfer") {
          if (
            await tx.webshopTransferReceipt.findUnique({
              where: { orderId: input.orderId },
              select: { orderId: true },
            })
          )
            return "order-recorded" as const;
          await tx.webshopTransferReceipt.create({
            data: { ...row, proformaId: input.proformaId },
          });
        } else {
          if (
            await tx.webshopBalanceReceipt.findUnique({
              where: { orderId: input.orderId },
              select: { orderId: true },
            })
          )
            return "order-recorded" as const;
          await tx.webshopBalanceReceipt.create({ data: row });
        }
        return "recorded" as const;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        return "order-recorded";
      throw error;
    }
  }

  /** Akiknél a „Webshop befizetés-felelős” értesítési szerep be van jelölve. */
  async transferRecipients(): Promise<string[]> {
    const rows = await prisma.userNotificationRole.findMany({
      where: { role: "WEBSHOP_TRANSFER_RECEIVED", user: { isActive: true } },
      select: { userId: true },
      orderBy: { userId: "asc" },
    });
    return rows.map((row) => row.userId);
  }

  /** Whether the order's recorded transfer paid an advance proforma (the document's own mark, `WEBSHOP_ADVANCE_TAG`). */
  async receiptProformaIsAdvance(orderId: string): Promise<boolean> {
    return (await this.receiptAdvanceProforma(orderId)) !== null;
  }

  /**
   * The advance proforma the order's recorded transfer paid, with its Számlázz.hu number (card d31a66a3, acrobot 63071: the guest
   * page names it for the balance's transfer). `null`: no recorded transfer, or not an advance proforma's.
   */
  async receiptAdvanceProforma(
    orderId: string,
  ): Promise<{ number: string | null } | null> {
    const receipt = await prisma.webshopTransferReceipt.findUnique({
      where: { orderId },
      select: { proformaId: true },
    });
    if (!receipt) return null;
    const proforma = await prisma.invoice.findUnique({
      where: { id: receipt.proformaId },
      select: { tags: true, invoiceNumber: true },
    });
    return proforma?.tags.includes(WEBSHOP_ADVANCE_TAG)
      ? { number: proforma.invoiceNumber }
      : null;
  }

  /**
   * The proforma draft's advance mark (card 2c5fbfb5): set when the window was opened for an advance, cleared when for the whole
   * order. Only on a draft: an issued proforma keeps what it was issued as. Answers whether it wrote: a write moves the draft's
   * `updatedAt`, and the caller then reads the fresh one (the issue checks it).
   */
  async markProformaAdvance(
    proformaId: string,
    advance: boolean,
  ): Promise<boolean> {
    const row = await prisma.invoice.findUnique({
      where: { id: proformaId },
      select: { tags: true, status: true },
    });
    if (!row || row.status !== "DRAFT") return false;
    const tags = tagsWithAdvance(row.tags, advance);
    // no write when the mark is already so: a write moves the draft's `updatedAt`, which the issue checks
    if (
      tags.length === row.tags.length &&
      tags.every((tag) => row.tags.includes(tag))
    )
      return false;
    await prisma.invoice.update({
      where: { id: proformaId },
      data: { tags },
    });
    return true;
  }

  /** A díjbekérő bruttó összege és devizája (a kézi rögzítés ezt írja be). */
  async proformaAmount(
    proformaId: string,
  ): Promise<{ amount: Prisma.Decimal; currency: string } | null> {
    const row = await prisma.invoice.findUnique({
      where: { id: proformaId },
      select: { grossAmount: true, currency: true },
    });
    return row?.grossAmount
      ? { amount: row.grossAmount, currency: row.currency }
      : null;
  }

  /**
   * A RENDELÉSEK DÍJBEKÉRŐJE (bb3a6bd5): rendelésenként a legújabb, a
   * határidejével és a kiküldés állapotával. A lista a lejárt díjbekérőt
   * jelöli, ezért egy lekérdezés megy az egész oldalra.
   */
  async proformas(
    orderIds: string[],
  ): Promise<Map<string, WebshopOrderProformaRow>> {
    if (!orderIds.length) return new Map();
    const rows = await prisma.invoice.findMany({
      where: {
        sourceType: "WEBSHOP_ORDER",
        sourceId: { in: orderIds },
        documentType: "PROFORMA",
      },
      select: {
        id: true,
        sourceId: true,
        status: true,
        invoiceNumber: true,
        dueDate: true,
        emailStatus: true,
        grossAmount: true,
        mailDeliveries: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { outcome: true },
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const result = new Map<string, WebshopOrderProformaRow>();
    for (const row of rows)
      if (row.sourceId)
        result.set(row.sourceId, {
          id: row.id,
          status: row.status as BillingDocumentStatus,
          number: row.invoiceNumber,
          dueDate: row.dueDate,
          emailStatus: row.emailStatus,
          lastOutcome: row.mailDeliveries?.[0]?.outcome ?? null,
          grossAmount: row.grossAmount,
        });
    return result;
  }

  /** A webshop-vevő kulcsához kötött OS-partner adatlapja (az adatlap „Vevő adatlapja” gombja). */
  async osCustomerByKey(key: string): Promise<{
    id: string;
    customerNumber: string;
    displayName: string;
  } | null> {
    const id = await this.customerByKey(key);
    if (!id) return null;
    return prisma.customer.findUnique({
      where: { id },
      select: { id: true, customerNumber: true, displayName: true },
    });
  }

  /** A rendelés belső megjegyzése, ha van. */
  async internalNote(
    orderId: string,
  ): Promise<{ text: string; updatedAt: string } | null> {
    const row = await prisma.webshopOrderNote.findUnique({
      where: { orderId },
    });
    return row
      ? { text: row.text, updatedAt: row.updatedAt.toISOString() }
      : null;
  }

  /** A belső megjegyzés mentése (üres szöveg: törlés), ki írta, auditnaplóban. */
  async saveInternalNote(orderId: string, text: string, userId: string) {
    await prisma.$transaction([
      text
        ? prisma.webshopOrderNote.upsert({
            where: { orderId },
            create: { orderId, text, updatedByUserId: userId },
            update: { text, updatedByUserId: userId },
          })
        : prisma.webshopOrderNote.deleteMany({ where: { orderId } }),
      prisma.auditLog.create({
        data: {
          userId,
          action: "webshop-order.internal-note-saved",
          entityType: "WebshopOrder",
          entityId: orderId,
          metadata: { length: text.length },
        },
      }),
    ]);
  }

  /** Egy cím szerkesztése: ki, melyiket, és mi volt előtte. */
  /** Ki cserélte a csomagpontot vagy írta át a megjegyzéseket, és mi volt előtte. */
  async recordOrderEdit(input: {
    userId: string;
    orderId: string;
    action:
      | "pickup-point-changed"
      | "notes-edited"
      | "loyalty-adjusted"
      | "loyalty-taken-back"
      | "manual-refund-settled"
      | "transfer-refund-sent"
      | "sent-back-refund-settled"
      | "sent-back-refund-reopened"
      | "split"
      | "shipping-method-changed";
    before: unknown;
    /** Plus mezok a naplosorra (a `before` mellett), pl. a KESEI potlas jelzese; a `before` nem irhato felul. */
    extra?: Record<string, unknown>;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: `webshop-order.${input.action}`,
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: {
          ...(input.extra ?? {}),
          before: input.before,
        } as Prisma.InputJsonValue,
      },
    });
  }

  /** A withdrawal declaration of this order, as the pull filed it: a task keyed `withdrawal:…` linking to the order. */
  async hasWithdrawalDeclaration(orderId: string): Promise<boolean> {
    const task = await prisma.task.findFirst({
      where: {
        sourceRef: { startsWith: "withdrawal:" },
        linkUrl: `/webshop/rendelesek/${encodeURIComponent(orderId)}`,
      },
      select: { id: true },
    });
    return task !== null;
  }

  /** Van-e mar az OS-ben ilyen rendeles-szerkesztesi naplosor (a keso potlas ebbol dont). */
  async hasOrderEdit(
    orderId: string,
    action: "manual-refund-settled" | "transfer-refund-sent",
  ) {
    const row = await prisma.auditLog.findFirst({
      where: {
        action: `webshop-order.${action}`,
        entityType: "WebshopOrder",
        entityId: orderId,
      },
      select: { id: true },
    });
    return row !== null;
  }

  async recordAddressEdit(input: {
    userId: string;
    orderId: string;
    kind: "billing" | "shipping";
    before: unknown;
  }): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId: input.userId,
        action: `webshop-order.${input.kind}-address-edited`,
        entityType: "WebshopOrder",
        entityId: input.orderId,
        metadata: { before: input.before } as Prisma.InputJsonValue,
      },
    });
  }

  /** A webshop-vevő kulcsához kötött OS-partner, ha van. */
  async customerByKey(key: string): Promise<string | null> {
    const reference = await prisma.externalReference.findUnique({
      where: {
        system_entityType_externalId: {
          ...CUSTOMER_REFERENCE,
          externalId: key,
        },
      },
      select: { entityId: true },
    });
    return reference?.entityId ?? null;
  }

  /**
   * AZ AKTÍV OS-PARTNEREK EZZEL AZ E-MAIL CÍMMEL (kis- és nagybetű nélkül), és
   * hogy van-e már webshop-kötésük. Egy partnernek egy kötése lehet (az
   * `ExternalReference` egyedi a rendszer, típus és partner hármasán).
   */
  async customersByEmail(
    email: string,
  ): Promise<{ id: string; displayName: string; linked: boolean }[]> {
    const rows = await prisma.customer.findMany({
      where: {
        email: { equals: email, mode: "insensitive" },
        archivedAt: null,
        isActive: true,
      },
      select: { id: true, displayName: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if (!rows.length) return [];
    const linked = new Set(
      (
        await prisma.externalReference.findMany({
          where: {
            ...CUSTOMER_REFERENCE,
            entityId: { in: rows.map((row) => row.id) },
          },
          select: { entityId: true },
        })
      ).map((row) => row.entityId),
    );
    return rows.map((row) => ({ ...row, linked: linked.has(row.id) }));
  }

  /**
   * A VEVŐK AZ ADÓSZÁM KULCSA SZERINT (kártya c499739d): a magyar adószám első nyolc számjegye vagy a közösségi adószám, ugyanazzal a
   * szabállyal, mint a duplikátum-mérés. A jelölteket az adatbázis szűri (magyar: a nyolc számjegyet tartalmazó adószám; közösségi: ahol
   * van közösségi adószám), a PONTOS egyezést a `huBase` és az `euKey` dönti el, mert az adószám tárolt alakja szabad (`15509246-2-41`,
   * `HU15509246`, `DE 123 456 789`).
   */
  async customersByTaxKey(key: OrderTaxKey): Promise<
    {
      id: string;
      displayName: string;
      linked: boolean;
      /** a sor egy partner vevő-tükre (`Supplier.customerId`): a számla ezt tekinti a jó vevőnek */
      partnerMirror: boolean;
    }[]
  > {
    const candidates = await prisma.customer.findMany({
      where: {
        archivedAt: null,
        isActive: true,
        ...(key.kind === "HU"
          ? { taxNumber: { contains: key.value } }
          : { euTaxNumber: { not: null } }),
      },
      select: {
        id: true,
        displayName: true,
        taxNumber: true,
        euTaxNumber: true,
        partner: { select: { id: true, deletedAt: true } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const rows = candidates.filter((row) =>
      key.kind === "HU"
        ? huBase(row.taxNumber) === key.value
        : euKey(row.euTaxNumber) === key.value,
    );
    if (!rows.length) return [];
    const linked = new Set(
      (
        await prisma.externalReference.findMany({
          where: {
            ...CUSTOMER_REFERENCE,
            entityId: { in: rows.map((row) => row.id) },
          },
          select: { entityId: true },
        })
      ).map((row) => row.entityId),
    );
    return rows.map(({ id, displayName, partner }) => ({
      id,
      displayName,
      linked: linked.has(id),
      // a TÖRÖLT partner sora ismét sima vevő-sor (ugyanaz a definíció, mint a vevő-listán és a szerkesztés tiltásán)
      partnerMirror: isPartnerMirror(partner),
    }));
  }

  /**
   * A KÖTÉS. Ha a kulcsot közben más kötötte be (egyedi megkötés), az ő
   * partnerét adjuk vissza: a két kérés ugyanazt a vevőt kapja.
   */
  /**
   * A PARTNER HIÁNYZÓ SZÁMLÁZÁSI ADATAI A RENDELÉSBŐL (75969, `missingBuyerFill`): az üres cím (a kiállítás által választott sor, ha
   * az számlázási; különben egy új, alapértelmezett számlázási cím) és az üres adószám. Ami a partneren áll, azt nem írja felül; az
   * adószám feltételesen (csak ha közben sem lett). Egy auditsor marad, a rendeléssel és a kitöltött mezőkkel.
   */
  async fillCustomerBuyer(
    customerId: string,
    fill: {
      address?: {
        name?: string;
        country: string;
        postalCode: string;
        city: string;
        line1: string;
        line2?: string;
      };
      taxNumber?: string;
    },
    meta: { orderId: string; userId: string },
  ): Promise<void> {
    await prisma.$transaction(async (tx) => {
      if (fill.address) {
        const addresses = await tx.customerAddress.findMany({
          where: { customerId },
          orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
          select: { id: true, type: true, isDefault: true },
        });
        const chosen =
          addresses.find((a) => a.type === "BILLING" && a.isDefault) ??
          addresses.find((a) => a.type === "BILLING");
        if (chosen)
          await tx.customerAddress.update({
            where: { id: chosen.id },
            data: { ...fill.address, line2: fill.address.line2 ?? null },
          });
        else
          await tx.customerAddress.create({
            data: {
              customerId,
              type: "BILLING",
              isDefault: true,
              ...fill.address,
            },
          });
      }
      if (fill.taxNumber)
        await tx.customer.updateMany({
          where: {
            id: customerId,
            OR: [{ taxNumber: null }, { taxNumber: "" }],
          },
          data: { taxNumber: fill.taxNumber },
        });
      await tx.auditLog.create({
        data: {
          userId: meta.userId,
          action: "customer.billing_filled_from_webshop_order",
          entityType: "Customer",
          entityId: customerId,
          metadata: {
            orderId: meta.orderId,
            fields: [
              ...(fill.address ? ["address"] : []),
              ...(fill.taxNumber ? ["taxNumber"] : []),
            ],
          },
        },
      });
    });
  }

  /**
   * "PARTNER FRISSÍTÉSE A RENDELÉS ADATAIVAL" (75969): egy valódi eltérésnél a dolgozó dönt, a kiállítás ablakából. A partner neve
   * (cégnél a cégnév, magánszemélynél a megjelenített név), adószáma és a választott számlázási címe a rendelésé lesz; az előző értékek
   * az auditsorba kerülnek, hogy visszanézhető legyen, mi volt.
   */
  async syncCustomerBuyer(
    customerId: string,
    wanted: {
      type: "PERSON" | "COMPANY";
      displayName: string;
      companyName?: string;
      taxNumber?: string;
      address: {
        name?: string;
        country: string;
        postalCode: string;
        city: string;
        line1: string;
        line2?: string;
      };
    },
    meta: { orderId: string; userId: string },
  ): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const before = await tx.customer.findUnique({
        where: { id: customerId },
        select: {
          displayName: true,
          companyName: true,
          taxNumber: true,
          addresses: {
            where: { type: "BILLING" },
            orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
            select: {
              id: true,
              postalCode: true,
              city: true,
              line1: true,
              line2: true,
            },
          },
        },
      });
      if (!before) throw new Error("A partner nem található.");
      await tx.customer.update({
        where: { id: customerId },
        // a person's order has no tax number: the partner's is not touched (barracuda 75994; a partner with company data does not
        // get here, `separatePersonBuyer` takes that case)
        data:
          wanted.type === "COMPANY"
            ? {
                companyName: wanted.companyName ?? wanted.displayName,
                taxNumber: wanted.taxNumber ?? null,
              }
            : { displayName: wanted.displayName },
      });
      const chosen = before.addresses[0];
      if (chosen)
        await tx.customerAddress.update({
          where: { id: chosen.id },
          data: { ...wanted.address, line2: wanted.address.line2 ?? null },
        });
      else
        await tx.customerAddress.create({
          data: {
            customerId,
            type: "BILLING",
            isDefault: true,
            ...wanted.address,
          },
        });
      await tx.auditLog.create({
        data: {
          userId: meta.userId,
          action: "customer.billing_synced_from_webshop_order",
          entityType: "Customer",
          entityId: customerId,
          metadata: {
            orderId: meta.orderId,
            before: {
              displayName: before.displayName,
              companyName: before.companyName,
              taxNumber: before.taxNumber,
              address: chosen
                ? [chosen.postalCode, chosen.city, chosen.line1, chosen.line2]
                    .filter(Boolean)
                    .join(", ")
                : null,
            },
          },
        },
      });
    });
  }

  /** Áll-e a partneren cégadat (adószám vagy cégnév): magánszemély rendelése ilyenkor nem írja át (`separatePersonBuyer`). */
  async customerHasCompanyData(customerId: string): Promise<boolean> {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { taxNumber: true, companyName: true },
    });
    return Boolean(
      customer?.taxNumber?.trim() || customer?.companyName?.trim(),
    );
  }

  /**
   * A RENDELÉS KULCSA AZ ÚJ MAGÁNSZEMÉLY-PARTNERRE KERÜL (barracuda 75994): a kulcs szerinti vagy e-mail alapján talált partner cégadattal
   * állt, és egy magánszemély rendelése azt nem írhatja át. A kulcs (a webshop-vevő vagy a vendég e-mailje) innen az új partneré, a régi
   * partner változatlan; egy auditsor mondja meg, honnan jött.
   */
  async moveCustomerKey(
    key: string,
    fromCustomerId: string,
    toCustomerId: string,
    meta: { orderId: string; userId: string },
    /** The caller's transaction (the new partner's, barracuda 76076); absent: an own one. */
    within?: Prisma.TransactionClient,
  ): Promise<void> {
    const move = async (tx: Prisma.TransactionClient) => {
      await tx.externalReference.upsert({
        where: {
          system_entityType_externalId: {
            ...CUSTOMER_REFERENCE,
            externalId: key,
          },
        },
        update: { entityId: toCustomerId },
        create: {
          ...CUSTOMER_REFERENCE,
          entityId: toCustomerId,
          externalId: key,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: meta.userId,
          action: "customer.webshop_person_separated",
          entityType: "Customer",
          entityId: toCustomerId,
          metadata: { orderId: meta.orderId, fromCustomerId },
        },
      });
    };
    if (within) await move(within);
    else await prisma.$transaction(move);
  }

  async linkCustomer(customerId: string, key: string): Promise<string> {
    try {
      await prisma.externalReference.create({
        data: { ...CUSTOMER_REFERENCE, entityId: customerId, externalId: key },
      });
      return customerId;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const existing = await this.customerByKey(key);
        if (existing) return existing;
      }
      throw error;
    }
  }

  /**
   * A PARTNER SZÁMLÁZÁSI ADATAI, ugyanazzal a cím-választással, amivel a
   * kiállítás a vevőt rögzíti (`billing-document-issue.ts`): a számlára ez
   * kerül, nem a rendelés címe.
   */
  async customerBuyer(id: string): Promise<{
    name: string;
    taxNumber: string | null;
    postalCode: string | null;
    city: string | null;
    line: string | null;
  } | null> {
    const customer = await prisma.customer.findUnique({
      where: { id },
      select: {
        displayName: true,
        companyName: true,
        taxNumber: true,
        addresses: {
          select: {
            type: true,
            isDefault: true,
            postalCode: true,
            city: true,
            line1: true,
            line2: true,
          },
          orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        },
      },
    });
    if (!customer) return null;
    const addresses = customer.addresses;
    const chosen =
      addresses.find((a) => a.type === "BILLING" && a.isDefault) ??
      addresses.find((a) => a.type === "BILLING") ??
      addresses.find((a) => a.isDefault) ??
      addresses[0];
    return {
      name: customer.companyName?.trim() || customer.displayName,
      taxNumber: customer.taxNumber,
      postalCode: chosen?.postalCode ?? null,
      city: chosen?.city ?? null,
      line: chosen
        ? [chosen.line1, chosen.line2].filter(Boolean).join(", ")
        : null,
    };
  }
}
