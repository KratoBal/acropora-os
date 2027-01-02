import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from "@nestjs/common";
import { trackingUrlFor } from "../../integrations/carriers/tracking-url.js";
import { notesOf } from "./webshop-order-address.rules.js";
import {
  WEBSHOP_ORDER_STATUSES,
  type AuthenticatedUser,
  type WebshopOrderDetail,
  type WebshopOrderParcelCancelResult,
  type WebshopOrderParcelResult,
  type WebshopOrderStatus,
  type WebshopOrderParcelCreate,
  type WebshopShippingNoticeOutcome,
  type WebshopMplDayCloseResult,
  WEBSHOP_MPL_PARCEL_SIZES,
  WEBSHOP_MPL_WEIGHT_MAX_KG,
  WEBSHOP_MPL_WEIGHT_MIN_KG,
  type WebshopParcelTracking,
} from "@acropora/types";

import {
  CARRIER_ERROR_MESSAGE,
  type CarrierCode,
  CarrierError,
  type CarrierErrorCode,
} from "../../integrations/carriers/carrier.types.js";
import { MplNothingToCloseError } from "../../integrations/carriers/mpl-api.client.js";
import {
  type ParcelCancelled,
  WebshopParcelService,
  type WebshopParcelView,
} from "../../integrations/carriers/webshop-parcel.service.js";
import {
  cardPaymentOf,
  parcelPaymentRefusal,
} from "./webshop-order-card-payment.rules.js";
import { shippingOf } from "./webshop-order-detail.rules.js";
import {
  parcelInputOf,
  parcelRefusal,
  sizeFor,
} from "./webshop-order-parcel.rules.js";
import {
  BANK_TRANSFER_PROVIDER_ID,
  orderPaymentProviderId,
  primaryPaymentCollection,
  externalSettlingNumber,
} from "./webshop-orders.rules.js";
import { cancelledOrderRefusal } from "./webshop-order-invoice.rules.js";
import { MplDayClosesService } from "./mpl-day-closes.service.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";

const statusOf = (
  code: string | null | undefined,
): WebshopOrderStatus | null =>
  code && (WEBSHOP_ORDER_STATUSES as readonly string[]).includes(code)
    ? (code as WebshopOrderStatus)
    : null;

const MPL_CLOSED =
  "Ezt a csomagot az MPL napi zárása már lezárta, nem törölhető. Ha hibás, a Postán kell rendezni.";

/** With the Posta's last close beside it: a close whose answer was lost shows here, and nowhere else in the OS. */
const nothingToClose = (last: MplNothingToCloseError["lastClose"]) =>
  "Nincs nyitott MPL-csomag, nincs mit lezárni." +
  (last
    ? ` A Posta szerint az utolsó sikeres zárás ${last.day} ${last.time}-kor volt, ${last.parcels} csomaggal. Ha ez nincs a Korábbi MPL-zárások között, a feladójegyzékét a Posta felületén keresd.`
    : "");

/** A táblába írt részlet felső határa: a kliens szerződése szerint csak kulcsnevek, de a hossz ettől független. */
const AUDIT_DETAIL_LIMIT = 500;

/** A szállító hibája HTTP-ként, a kollegának szóló mondattal (a részlet csak naplóba megy). */
const HTTP_OF: Record<CarrierErrorCode, number> = {
  NOT_CONFIGURED: 503,
  SERVICE_UNAVAILABLE: 503,
  TIMEOUT: 503,
  UNEXPECTED_RESPONSE: 503,
  LABEL_FAILED: 503,
  INVALID_POINT: 422,
  INVALID_ADDRESS: 422,
  INVALID_SIZE: 422,
  REJECTED: 422,
  DUPLICATE: 409,
  UNCONFIRMED: 409,
  NO_PARCEL: 404,
  READ_ONLY: 409,
  MOVED: 409,
  STANDING_UNKNOWN: 503,
  STANDING_UNDECIDED: 409,
  STILL_THERE: 409,
  PARCEL_CHANGED: 409,
};

/** The cancel was called, and its answer does not say whether the parcel is gone. */
const MAYBE_CANCELLED: ReadonlySet<CarrierErrorCode> = new Set([
  "TIMEOUT",
  "SERVICE_UNAVAILABLE",
  "UNEXPECTED_RESPONSE",
]);

/** The carrier in a sentence: who („A Posta”), where („a Postánál”), and its page („a Posta felületén”). */
const CARRIER_WORDS: Record<
  CarrierCode,
  { who: string; where: string; page: string }
> = {
  mpl: { who: "A Posta", where: "a Postánál", page: "a Posta felületén" },
  gls: { who: "A GLS", where: "a GLS-nél", page: "a GLS felületén" },
  foxpost: {
    who: "A Foxpost",
    where: "a Foxpostnál",
    page: "a Foxpost felületén",
  },
};

/** What a failed cancel says: the shared sentences speak of making a parcel. */
function cancelSentences(
  carrier: CarrierCode,
  known: boolean,
): Partial<Record<CarrierErrorCode, string>> {
  const { who, where, page } = CARRIER_WORDS[carrier];
  const refused =
    carrier === "mpl"
      ? "A Posta nem törölte a csomagot: vagy már lezárták a napját, vagy a Postánál már törölve van. Nézd meg a Posta felületén."
      : `${who} nem törölte a csomagot: vagy már átvette, vagy ${where} már törölve van. Nézd meg ${page}.`;
  return {
    REJECTED: refused,
    // our parcel is there, so this is the carrier's own „not found”, not an order without a parcel
    ...(known ? { NO_PARCEL: refused } : {}),
    SERVICE_UNAVAILABLE: `${who} rendszere hibát jelzett, vagy megszakadt a kapcsolat. A csomag nála már törölve lehet: nézd meg ${page}, mielőtt újra próbálod.`,
    UNEXPECTED_RESPONSE: `${who} válasza nem értelmezhető, a csomag nála már törölve lehet. Nézd meg ${page}, mielőtt újra próbálod.`,
    STANDING_UNDECIDED: `${who} válaszolt, de nem derül ki belőle, törölhető-e a csomag, ezért nem történt semmi. Nézd meg ${page}: ha még él, ott töröld, és ha ott törölve van, a „Már törölték a szállítónál” gombbal jelezd.`,
    TIMEOUT: `${who} nem válaszolt időben, a csomag nála már törölve lehet. Nézd meg ${page}, mielőtt újra próbálod.`,
  };
}

/**
 * A WEBSHOP RENDELÉS CSOMAGJA (Rendelések, 5. PR). A létrehozás, a címke és a
 * duplikáció-védelem murena szolgáltatása (#1469); itt a rendelés oldala: a
 * számla előbb, a címzett és a cél a rendelésből, és utána a „Feladtuk” levél
 * kérése a webshoptól (commerce #477).
 *
 * TESZT-CSOMAGSZÁMRÓL NEM MEGY LEVÉL. Az alszolgáltató (`STUB-`) csomagszáma
 * nem valódi; a webshop nem szűri, tehát itt nem hívjuk (murena 26397).
 */
/**
 * A STUB CSOMAGSZÁM LEVELE A TESZT OS-EN (nautilus B6, acrobot 76051: "teszt-kapcsoló a stub csomagszám levelére, alapból ki, a teszten be, élesen nem
 * létezik vagy ki"). A stub szállító (`STUB-...` csomagszám) nem valódi csomag: a vevőnek menő "Feladtuk" levél csomagszámmal és követési linkkel ezért
 * alapból NEM megy rá, hogy egy kitalált számot senki ne kapjon meg. A teszt OS-en, ahol a szállítók stubok, ez a kapcsoló (`WEBSHOP_PARCEL_NOTICE_STUB=true`)
 * engedi, hogy a teljes út (címke, csomagszám, levél a követési linkkel) kipróbálható legyen. Pontosan a `true` érték kapcsol; éles OS-en nincs ilyen változó.
 */
export const stubNoticeAllowed = (
  env: Record<string, string | undefined> = process.env,
): boolean => env.WEBSHOP_PARCEL_NOTICE_STUB === "true";

@Injectable()
export class WebshopOrderParcelService {
  private readonly logger = new Logger(WebshopOrderParcelService.name);

  constructor(
    private readonly orders: WebshopOrdersService,
    private readonly repository: WebshopOrdersRepository,
    private readonly parcels: WebshopParcelService,
    private readonly dayCloses: MplDayClosesService,
  ) {}

  /** A szállító hibája a felületnek; minden más változatlanul megy tovább. */
  private async carrier<T>(
    work: () => Promise<T>,
    /** Ha megvan, a szállító VÁRATLAN válasza táblába is kerül (a napló egy újraindítással elvész). */
    audit?: { orderId: string; operation: string; userId: string | null },
    /** The sentence where the shared one speaks of making a parcel, and this step is another one. */
    say: Partial<Record<CarrierErrorCode, string>> = {},
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CarrierError) {
        this.logger.warn(
          `${error.message}${error.detail ? `: ${error.detail}` : ""}`,
        );
        if (audit && error.code === "UNEXPECTED_RESPONSE")
          await this.repository
            .recordCarrierUnexpectedResponse({
              userId: audit.userId,
              orderId: audit.orderId,
              operation: audit.operation,
              carrier: error.carrier,
              detail: error.detail?.slice(0, AUDIT_DETAIL_LIMIT) ?? null,
            })
            // best effort: a kollegának szóló válasz nem változik azon, hogy a nyom nem íródott
            .catch((auditError: unknown) =>
              this.logger.warn(
                `carrier answer audit failed: ${auditError instanceof Error ? auditError.name : "UNKNOWN"}`,
              ),
            );
        throw new HttpException(
          say[error.code] ?? error.userMessage,
          HTTP_OF[error.code],
        );
      }
      throw error;
    }
  }

  async create(
    orderId: string,
    request: WebshopOrderParcelCreate,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderParcelResult> {
    const { order, status } = await this.orders.source(orderId);
    if (order.status === "canceled")
      throw new ConflictException(
        cancelledOrderRefusal("canceled", "csomag nem adható fel"),
      );
    // the invoice, or after an advance the issued final invoice (S4): either releases the parcel
    const invoice = (await this.repository.settlingInvoices([orderId])).get(
      orderId,
    );
    // előre utalásnál a Számlázz.hu számlája is számít (bb3a6bd5; az Autokassza ma ki van kapcsolva, d31a66a3 S1)
    const external =
      invoice?.status === "ISSUED"
        ? undefined
        : (await this.repository.externalInvoices([orderId])).get(orderId);
    const shipping = shippingOf(order.shipping_methods ?? []);
    const refusal = parcelRefusal({
      status: statusOf(status?.status),
      storePickup: shipping.storePickup,
      carrier: shipping.carrier,
      // an advance invoice (ES, or the OS's own advance) does not release the parcel: only an invoice or a final invoice (S2)
      invoiceIssued:
        invoice?.status === "ISSUED" ||
        externalSettlingNumber(external) !== null,
      bankTransfer:
        orderPaymentProviderId(
          primaryPaymentCollection(order.payment_collections),
        ) === BANK_TRANSFER_PROVIDER_ID,
    });
    if (refusal) throw new ConflictException(refusal);
    // a fizetés útja: feloldott zárolásnál csak a link kifizetése után (a webshop 5xx-e itt NEM nyelődik el)
    const paymentRefusal = parcelPaymentRefusal(
      cardPaymentOf(
        await (await this.orders.adminClient()).orderPayment(order.id),
        statusOf(status?.status),
        now,
      ),
    );
    if (paymentRefusal) throw new ConflictException(paymentRefusal);
    const input = parcelInputOf(order);
    if (!input.ok) throw new UnprocessableEntityException(input.message);

    const { size, weightKg } = request;
    // MPL (card 0588e52b): the Posta needs the weight and an MPL size (S, M, L); asked here, before the carrier is called
    if (
      input.carrier === "mpl" &&
      (!size ||
        !(WEBSHOP_MPL_PARCEL_SIZES as readonly string[]).includes(size) ||
        typeof weightKg !== "number" ||
        !(
          weightKg >= WEBSHOP_MPL_WEIGHT_MIN_KG &&
          weightKg <= WEBSHOP_MPL_WEIGHT_MAX_KG
        ))
    )
      throw new UnprocessableEntityException(
        `MPL-csomaghoz add meg a súlyt (${WEBSHOP_MPL_WEIGHT_MIN_KG}–${WEBSHOP_MPL_WEIGHT_MAX_KG} kg) és a méretet (XS–L).`,
      );
    const parcelSize = sizeFor(input.carrier, size);
    const courierNote = notesOf(order.metadata).carrier ?? undefined;
    const parcel = await this.carrier(
      () =>
        this.parcels.createParcel({
          commerceOrderId: order.id,
          displayId: order.display_id,
          carrier: input.carrier,
          recipient: input.recipient,
          destination: input.destination,
          ...(parcelSize ? { size: parcelSize } : {}),
          ...(input.carrier === "mpl" && weightKg !== undefined
            ? { weightKg }
            : {}),
          ...(input.codHuf ? { codHuf: input.codHuf } : {}),
          // az utánvét hivatkozása a számla sorszáma, a címkén a rendelésszám (Balázs, emlék 2109)
          ...(input.codHuf && invoice?.number
            ? { codReference: invoice.number }
            : {}),
          /*
          A SZÁLLÍTÓNAK SZÓLÓ ÜZENET (commerce #493) a rendelés metaadatán áll,
          és csak házhoz szállításnál értelmes (a pénztár másutt törli). GLS-nél
          a címke szövegébe kerül a rendelésszám után (a kliens 40 karakterre
          vág), Foxpostnál a futárnak szóló mezőbe.
        */
          labelContent: courierNote
            ? `Rendelés #${order.display_id} · ${courierNote}`
            : `Rendelés #${order.display_id}`,
          ...(courierNote ? { courierNote } : {}),
          createdByUserId: user.id,
        }),
      { orderId: order.id, operation: "create", userId: user.id },
    );

    let notice: WebshopShippingNoticeOutcome;
    const carrier = input.carrier;
    if ((parcel.stub && !stubNoticeAllowed()) || !parcel.parcelNumber) {
      notice = { sent: false, reason: "stub" };
    } else {
      try {
        const trackingUrl = trackingUrlFor(carrier, parcel.parcelNumber);
        notice = await this.orders.sendShippingNotice(order.id, {
          carrier,
          tracking_number: parcel.parcelNumber,
          ...(trackingUrl ? { tracking_url: trackingUrl } : {}),
          parcel_id: parcel.id,
        });
      } catch (error) {
        // a csomag létrejött: a levél hibája nem teszi semmissé, csak megmondjuk
        this.logger.warn(
          `shipping notice for ${order.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        notice = { sent: false, reason: "failed" };
      }
    }
    return { order: await this.orders.detail(orderId, now), notice };
  }

  /** A címke PDF-je; a meglévő csomagra, újat sosem hoz létre. */
  label(orderId: string): Promise<Buffer> {
    return this.carrier(() => this.parcels.labelPdf(orderId));
  }

  /**
   * A CSOMAG ÁLLAPOTA A SZÁLLÍTÓNÁL (a prompt 7. pontja): csak olvasás. A
   * teszten az álszolgáltató válaszol; a szállító hibája a kollegának szóló
   * mondattal megy ki, mint a címkénél.
   */
  async tracking(
    orderId: string,
    now = new Date(),
  ): Promise<WebshopParcelTracking> {
    const events = await this.carrier(() => this.parcels.tracking(orderId));
    return {
      events: events
        .map((event) => ({
          status: event.status,
          text: event.statusText,
          at:
            event.at && !Number.isNaN(event.at.getTime())
              ? event.at.toISOString()
              : null,
        }))
        .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")),
      checkedAt: now.toISOString(),
    };
  }

  /**
   * A PARCEL CANCELLED AT ITS CARRIER, so that the order can get a new one. MPL (card 0588e52b; acrobot 84897): only until the day's
   * close, the Posta's own rule; what we know to be closed is not even asked. GLS and Foxpost (card c66f0758): only a parcel that has
   * not moved, and it is gone here only when the carrier's answer proves it. `seen`: the parcel number on the caller's page.
   */
  async cancel(
    orderId: string,
    user: AuthenticatedUser,
    seen?: string,
    now = new Date(),
  ): Promise<WebshopOrderParcelCancelResult> {
    const parcel = await this.seenParcel(orderId, seen);
    if (parcel?.parcelNumber && parcel.carrier === "mpl") {
      const closedAt = await this.repository.mplDayClosedAt(
        parcel.parcelNumber,
      );
      if (closedAt) throw new ConflictException(MPL_CLOSED);
    } else if (parcel && parcel.carrier !== "mpl")
      await this.refuseFinished(orderId);
    const done = await this.carrier(
      () =>
        this.parcels
          .cancelParcel(orderId, parcel?.parcelNumber ?? undefined)
          .catch(async (error: unknown) => {
            if (
              parcel &&
              parcel.carrier !== "mpl" &&
              error instanceof CarrierError &&
              MAYBE_CANCELLED.has(error.code)
            )
              await this.repository
                .recordParcelCancelUncertain({
                  userId: user.id,
                  orderId,
                  carrier: parcel.carrier,
                  code: error.code,
                })
                // best effort: the colleague's answer does not change because the trace was not written
                .catch((auditError: unknown) =>
                  this.logger.warn(
                    `uncertain cancel audit failed: ${auditError instanceof Error ? auditError.name : "UNKNOWN"}`,
                  ),
                );
            throw error;
          }),
      undefined,
      cancelSentences(parcel?.carrier ?? "mpl", !!parcel?.parcelNumber),
    );
    return this.afterCancel(orderId, user, parcel!, done, now);
  }

  /**
   * THE PARCEL WAS DELETED ON THE CARRIER'S OWN PAGE (card c66f0758): the order is stuck on it until somebody says so here. GLS and Foxpost
   * only, MPL has the day's close. The carrier is asked, and what it said is written down beside the person.
   */
  async cancelledAtCarrier(
    orderId: string,
    user: AuthenticatedUser,
    seen: string,
    now = new Date(),
  ): Promise<WebshopOrderParcelCancelResult> {
    const parcel = await this.seenParcel(orderId, seen);
    if (parcel?.carrier === "mpl")
      throw new ConflictException(
        "MPL-csomagot itt a „Csomag törlése” gombbal lehet törölni, a napi zárásig.",
      );
    await this.refuseFinished(orderId);
    const done = await this.carrier(() =>
      this.parcels.markDeletedAtCarrier(orderId, seen),
    );
    return this.afterCancel(orderId, user, parcel!, done, now);
  }

  /**
   * The customer has the goods: an old parcel the carrier no longer knows would count as gone, and its number would leave the customer's
   * page. An order called off, or closed unsuccessfully, keeps the way out.
   */
  private async refuseFinished(orderId: string): Promise<void> {
    const { order, status } = await this.orders.source(orderId);
    if (order.status !== "canceled" && statusOf(status?.status) === "closed")
      throw new ConflictException(
        "A rendelés lezárva, teljesült: a csomagja már nem törölhető.",
      );
  }

  /** The order's parcel, if it is the one on the caller's page: another one, made since, is not touched. */
  private async seenParcel(
    orderId: string,
    seen: string | undefined,
  ): Promise<WebshopParcelView | undefined> {
    const parcel = (await this.parcels.activeParcelsFor([orderId]))[orderId];
    if (seen !== undefined && parcel?.parcelNumber !== seen)
      throw new ConflictException(CARRIER_ERROR_MESSAGE.PARCEL_CHANGED);
    return parcel;
  }

  private async afterCancel(
    orderId: string,
    user: AuthenticatedUser,
    parcel: WebshopParcelView,
    done: ParcelCancelled | undefined,
    now: Date,
  ): Promise<WebshopOrderParcelCancelResult> {
    const parcelNumber = parcel.parcelNumber!;
    await this.repository.recordParcelCancelled({
      userId: user.id,
      orderId,
      parcelNumber,
      carrier: parcel.carrier,
      ...done,
    });
    // the parcel is gone at the carrier whatever the shop answers: a failure here is said beside the result, not as a failed cancel
    const trackingLeft = await this.orders
      .forgetParcelNumber(orderId, parcelNumber)
      .then(() => false)
      .catch((error: unknown) => {
        this.logger.warn(
          `the cancelled parcel's number stays on ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        return true;
      });
    return {
      order: await this.orders.detail(orderId, now),
      ...(trackingLeft ? { trackingLeft } : {}),
    };
  }

  /**
   * A BIZONYTALAN FOGLALÁS FELOLDÁSA, kifejezett kezelői lépésként, miután a
   * szállító felületén megnézték, hogy nem jött létre csomag. Ki tette, az
   * auditnaplóba kerül.
   */
  async release(
    orderId: string,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    await this.carrier(() => this.parcels.releaseUnconfirmed(orderId));
    await this.repository.recordParcelReleased({ userId: user.id, orderId });
    return this.orders.detail(orderId, now);
  }

  /**
   * THE MPL DAY'S CLOSE (card 0588e52b, slice d2; Balázs 2026-12-12 17:29 UTC: "mi megnyomjuk", the parcels go to the post office): the
   * Posta closes the day's MPL parcels and gives the handover list, to be taken with them. Pressed by a person, never automatically.
   * Only on the Posta's own connection; otherwise said why, and nothing is called.
   *
   * The close and its lists are then saved. A failed save is NOT a failed close: the day is closed at the Posta and cannot be closed
   * again, so the lists still go to the page, with the save's problem said beside them.
   */
  async closeMplDay(
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopMplDayCloseResult> {
    const closed = await this.carrier(
      () =>
        this.parcels.closeMplDay().catch((error: unknown) => {
          throw error instanceof MplNothingToCloseError
            ? new UnprocessableEntityException(nothingToClose(error.lastClose))
            : error;
        }),
      undefined,
      {
        REJECTED:
          "A Posta nem zárta le a napot. Nézd meg a Posta felületén, mi az oka.",
        SERVICE_UNAVAILABLE:
          "A Posta rendszere hibát jelzett, vagy megszakadt a kapcsolat. A nap nála már lezárva lehet: nézd meg a Posta felületén, mielőtt újra próbálod.",
        UNEXPECTED_RESPONSE:
          "A Posta válasza nem értelmezhető, a nap nála már lezárva lehet. Nézd meg a Posta felületén, mielőtt újra próbálod.",
        TIMEOUT:
          "A Posta nem válaszolt időben, a nap nála már lezárva lehet. Nézd meg a Posta felületén, mielőtt újra próbálod.",
      },
    );
    if (!closed)
      throw new ConflictException(
        "Az MPL napi zárása csak a Posta-kapcsolattal működik (MPL_CARRIER_SOURCE=posta, nem csonk és nem csak olvasó mód).",
      );
    this.logger.log(
      `MPL day closed by ${user.id}: ${closed.parcels.length} parcels, ${closed.manifests.length} handover lists`,
    );
    const saveError = await this.dayCloses.save(closed, user.id, now);
    return {
      manifests: closed.manifests.map((pdf) => pdf.toString("base64")),
      parcels: closed.parcels,
      ...(closed.refused ? { refused: closed.refused } : {}),
      closedAt: now.toISOString(),
      ...(saveError ? { saveError } : {}),
    };
  }
}
