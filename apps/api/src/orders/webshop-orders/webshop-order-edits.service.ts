import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  pointKindOf,
  type AuthenticatedUser,
  type WebshopOrderAddressInput,
  type WebshopOrderDetail,
  type WebshopOrderManualRefundSettleInput,
  type WebshopTransferRefundInput,
  type WebshopOrderNotesInput,
  type WebshopPickupPointSearch,
  WebshopSentBackRef,
  WebshopSentBackSettleInput,
} from "@acropora/types";

import {
  MedusaAdminHttpError,
  type MedusaPickupPointRow,
} from "../../integrations/medusa/medusa-admin.client.js";
import { addressPayloadOf } from "./webshop-order-address.rules.js";
import { sentBackRefundAt } from "./webshop-order-sent-back.rules.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import {
  WebshopOrdersService,
  webshopErrorMessage,
} from "./webshop-orders.service.js";

/**
 * AZ ADATLAP CERUZÁI, AMIK CSAK AZ OS-T VAGY A WEBSHOP BEÉPÍTETT ÚTJÁT KÉRIK
 * (a Figma 494:386; acrobot 26502, 26507): a számlázási és a szállítási cím
 * (a név a szállítási címen áll), és a belső megjegyzés. A szállítási mód és
 * a vevői megjegyzés commerce-munka, nem ez.
 *
 * Az OS-partner (a számla vevője) a címmel NEM íródik át: ha a számlázási cím
 * változik, a kiállítás az eltérést megnevezi, és a partnert a kezelő javítja.
 */
@Injectable()
export class WebshopOrderEditsService {
  constructor(
    private readonly orders: WebshopOrdersService,
    private readonly repository: WebshopOrdersRepository,
  ) {}

  async updateAddress(
    id: string,
    input: WebshopOrderAddressInput,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    const detail = await this.orders.detail(id, now);
    const rule = detail.addressEdit[input.kind];
    if (!rule.allowed) throw new ConflictException(rule.reason);
    const { order } = await this.orders.source(id);
    const current =
      input.kind === "billing" ? order.billing_address : order.shipping_address;
    const client = await this.orders.adminClient();
    try {
      await client.updateOrderAddress(
        id,
        input.kind,
        addressPayloadOf(input, current),
      );
    } catch (error) {
      if (error instanceof MedusaAdminHttpError && error.status < 500)
        throw new UnprocessableEntityException(
          `A cím nem változott. A webshop válasza: ${webshopErrorMessage(error.body) ?? `HTTP ${error.status}`}`,
        );
      if (error instanceof MedusaAdminHttpError)
        throw new ServiceUnavailableException(
          `A webshop nem érhető el, a cím nem változott (HTTP ${error.status}).`,
        );
      throw error;
    }
    await this.repository.recordAddressEdit({
      userId: user.id,
      orderId: id,
      kind: input.kind,
      before: current ?? null,
    });
    return this.orders.detail(id, now);
  }

  async saveInternalNote(
    id: string,
    text: string,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    // a rendelésnek léteznie kell a webshopban: egy elírt azonosítóra ne írjunk jegyzetet
    await this.orders.source(id);
    await this.repository.saveInternalNote(id, text.trim(), user.id);
    return this.orders.detail(id, now);
  }

  /**
   * A RENDELÉS MÓDJÁHOZ VÁLASZTHATÓ PONTOK (commerce #494). A fuvarozót és a
   * GLS nehézáru-szabályát a webshop a rendelésből dönti el, tehát az OS nem
   * tud rossz listából választani.
   */
  async pickupPoints(
    id: string,
    query: string,
    now = new Date(),
  ): Promise<WebshopPickupPointSearch> {
    const q = query.trim();
    if (!q)
      throw new BadRequestException("Írj be legalább egy betűt a kereséshez.");
    const detail = await this.orders.detail(id, now);
    if (!detail.pointEdit.allowed)
      throw new ConflictException(detail.pointEdit.reason);
    const client = await this.orders.adminClient();
    try {
      const answer = await client.orderPickupPoints(
        id,
        q.slice(0, 100),
        POINT_PAGE,
      );
      return {
        carrier: answer.carrier === "gls" ? "GLS" : "FOXPOST",
        currentPointId: answer.current_point_id,
        points: (answer.pickup_points ?? []).map(pointOptionOf),
        count: answer.count ?? answer.pickup_points?.length ?? 0,
      };
    } catch (error) {
      throw refusalOf(error, "A csomagpontok listája most nem érhető el");
    }
  }

  async changePoint(
    id: string,
    pointId: string,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    const detail = await this.orders.detail(id, now);
    if (!detail.pointEdit.allowed)
      throw new ConflictException(detail.pointEdit.reason);
    const client = await this.orders.adminClient();
    let changed: boolean;
    try {
      const answer = await client.changeOrderPickupPoint(id, {
        point_id: pointId,
        actor: user.displayName?.trim() || user.email,
      });
      changed = answer.changed;
    } catch (error) {
      throw refusalOf(error, "A csomagpont nem változott");
    }
    if (changed)
      await this.repository.recordOrderEdit({
        userId: user.id,
        orderId: id,
        action: "pickup-point-changed",
        before: detail.shipping.pickupPoint,
      });
    return this.orders.detail(id, now);
  }

  async saveNotes(
    id: string,
    input: WebshopOrderNotesInput,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    const detail = await this.orders.detail(id, now);
    if (input.customerNote !== undefined && !detail.notesEdit.customer.allowed)
      throw new ConflictException(detail.notesEdit.customer.reason);
    if (input.carrierNote !== undefined && !detail.notesEdit.carrier.allowed)
      throw new ConflictException(detail.notesEdit.carrier.reason);
    const client = await this.orders.adminClient();
    try {
      await client.updateOrderNotes(id, {
        ...(input.customerNote !== undefined
          ? { customer_note: input.customerNote.trim() || null }
          : {}),
        ...(input.carrierNote !== undefined
          ? { carrier_note: input.carrierNote.trim() || null }
          : {}),
      });
    } catch (error) {
      throw refusalOf(error, "A megjegyzés nem változott");
    }
    await this.repository.recordOrderEdit({
      userId: user.id,
      orderId: id,
      action: "notes-edited",
      before: detail.notes,
    });
    return this.orders.detail(id, now);
  }

  /**
   * A KÉZI KÁRTYA-VISSZATÉRÍTÉS RENDEZÉSE (kártya abf3f8f4; commerce #904). A Stripe irányítópultján indított visszatérítést a webshop nem
   * látja, a jelzés ezért ott maradt; a „Visszatérítve” gomb ide jut: a webshop a rendelés markerére ráírja, KI és mikor rendezte.
   * A „ki” a bejelentkezett felhasználó hivatalos neve, innen töltődik, SOHA nem a kérésből (barracuda, commerce #904): a kérés törzséből
   * csak a rövid megjegyzés vehető át. Ismételt megnyomás az elsőt adja vissza (a webshop idempotens), és nem ír második naplósort.
   * Csak olyan rendelésre, amin tényleg van rendezetlen kézi visszatérítés (409 különben, a jelzés szavával).
   *
   * A KÉSEI PÓTLÁS (kártya 4b381c76; barracuda, OS #2834 review): ha az első megnyomásnál a webshop-hívás SIKERÜLT, de az OS naplósora
   * elbukott (a kérés 500-zal végzett), az újrapróba a már rendezett ágra jut, és ott eddig semmi nem írt naplósort: az OS-ben nyoma sem
   * lett annak, hogy valaki rendezett, a webshop jelzésén viszont ott áll. Most a rendezett ág megnézi, van-e az OS-ben ilyen sor, és ha
   * nincs, PÓTOLJA: a sor a most próbálkozó felhasználóé (ő rögzíti utólag), a metaadat pedig kimondja, hogy KÉSEI pótlás, és hogy a
   * webshop jelzése KIT és MIKORRA ír (a két név eltérhet: nem az újrapróbálót tesszük meg rendezőnek). Ahol van sor, ott nem ír semmit.
   */
  async settleManualRefund(
    id: string,
    input: WebshopOrderManualRefundSettleInput,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    const detail = await this.orders.detail(id, now);
    const refund = detail.manualRefund;
    if (!refund)
      throw new ConflictException(
        "Ennél a rendelésnél nincs kézi visszatérítés, amit rendezni kellene.",
      );
    // már rendezve: az elsőt mutatjuk, nincs második webshop-írás; naplósort csak akkor írunk, ha az OS-ben még nincs (a késői pótlás)
    if (refund.settled) {
      if (!(await this.repository.hasOrderEdit(id, "manual-refund-settled")))
        await this.repository.recordOrderEdit({
          userId: user.id,
          orderId: id,
          action: "manual-refund-settled",
          before: refund,
          extra: {
            lateRecord: true,
            markerSettledBy: refund.settled.by,
            markerSettledAt: refund.settled.at,
          },
        });
      return detail;
    }
    const client = await this.orders.adminClient();
    try {
      await client.settleManualRefund(id, {
        settled_by: user.displayName,
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      });
    } catch (error) {
      throw refusalOf(error, "A visszatérítés rendezése nem sikerült");
    }
    await this.repository.recordOrderEdit({
      userId: user.id,
      orderId: id,
      action: "manual-refund-settled",
      before: refund,
    });
    return this.orders.detail(id, now);
  }

  /**
   * A CARD REFUND THE BANK SENT BACK, PUT RIGHT BY A PERSON (card a8daad20). The shop first, the OS journal after: the shop's note is what a
   * later call-off goes by, and a journal row about a settling the shop refused would say what is not so.
   */
  settleSentBackRefund(
    id: string,
    { how, reason, ...ref }: WebshopSentBackSettleInput,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    return this.changeSentBackRefund(id, ref, { how, reason }, user, now);
  }

  /** The settling was pressed by mistake: the note speaks again. */
  reopenSentBackRefund(
    id: string,
    ref: WebshopSentBackRef,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    return this.changeSentBackRefund(id, ref, null, user, now);
  }

  private async changeSentBackRefund(
    id: string,
    ref: WebshopSentBackRef,
    settle: Pick<WebshopSentBackSettleInput, "how" | "reason"> | null,
    user: AuthenticatedUser,
    now: Date,
  ): Promise<WebshopOrderDetail> {
    const detail = await this.orders.detail(id, now);
    const refund = sentBackRefundAt(detail.sentBackRefunds, ref);
    if (!refund)
      throw new ConflictException(
        "Ez a jelzés közben megváltozott vagy megszűnt. Töltsd újra a lapot, és nézd meg, kell-e még rendezni.",
      );
    if (!!refund.settled === !!settle) return detail;
    const client = await this.orders.adminClient();
    const note = {
      refund_id: ref.refundId,
      stripe_id: ref.stripeId,
      covered: ref.covered,
    };
    let already: boolean;
    try {
      ({ already } = await client.changeSentBackRefund(
        id,
        settle
          ? { ...note, action: "settle", ...settle, by: user.displayName }
          : { ...note, action: "reopen" },
      ));
    } catch (error) {
      throw refusalOf(error, "A rendezés rögzítése nem sikerült");
    }
    // somebody else was first between the reading and the call: the row is theirs
    if (!already)
      await this.repository.recordOrderEdit({
        userId: user.id,
        orderId: id,
        action: settle
          ? "sent-back-refund-settled"
          : "sent-back-refund-reopened",
        before: refund,
        ...(settle && { extra: { ...settle } }),
      });
    return this.orders.detail(id, now);
  }

  /**
   * "VISSZAUTALTUK" (card 30372fb9): the bank transfer of a canceled order was sent back by hand. The shop keeps the record
   * and refuses what is not its own amount or a canceled order; nothing moves money here. A second press shows the first.
   */
  async recordTransferRefund(
    id: string,
    input: WebshopTransferRefundInput,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    const detail = await this.orders.detail(id, now);
    const refund = detail.transferRefund;
    if (!refund)
      throw new ConflictException(
        "Ennél a rendelésnél nincs visszautalandó átutalás.",
      );
    if (!refund.available)
      throw new ConflictException(
        "A webshop ezt a rögzítést még nem ismeri: a visszautalás most nem jelölhető.",
      );
    // already recorded: the first one is shown. A row is written only when the OS has none (the shop's write went through,
    // the audit row did not), and it says it is a late one and whose the record is
    if (refund.sent) {
      if (!(await this.repository.hasOrderEdit(id, "transfer-refund-sent")))
        await this.repository.recordOrderEdit({
          userId: user.id,
          orderId: id,
          action: "transfer-refund-sent",
          before: refund,
          extra: {
            lateRecord: true,
            markerBy: refund.sent.by,
            markerAt: refund.sent.at,
            refundedOn: refund.sent.refundedOn,
          },
        });
      return detail;
    }
    const client = await this.orders.adminClient();
    let already = false;
    try {
      ({ already } = await client.recordTransferRefund(id, {
        by: user.displayName || user.email,
        refunded_on: input.refundedOn,
        amount: input.amount,
      }));
    } catch (error) {
      throw refusalOf(error, "A visszautalás rögzítése nem sikerült");
    }
    // someone else's press got there first: the record is theirs, and so is the audit row
    if (!already)
      await this.repository.recordOrderEdit({
        userId: user.id,
        orderId: id,
        action: "transfer-refund-sent",
        before: refund,
        extra: { refundedOn: input.refundedOn },
      });
    return this.orders.detail(id, now);
  }
}

/** Egy keresés legfeljebb ennyi pontot ad (a pénztár alapértéke körül). */
export const POINT_PAGE = 20;

export function pointOptionOf(row: MedusaPickupPointRow) {
  return {
    id: row.id,
    name: row.name,
    address: [`${row.zip} ${row.city}`.trim(), row.address]
      .filter(Boolean)
      .join(", "),
    kind: pointKindOf(row.type),
    variant: row.variant?.trim() || null,
    outOfOrder: row.locker_saturation === "outOfOrder",
  };
}

/**
 * A WEBSHOP ELUTASÍTÁSA A SAJÁT MONDATÁVAL: 404 és 409 az ő szavával, 422 (nem
 * választható pont) is; 5xx-re, 503-ra (a fuvarozó listája) „most nem
 * érhető el”. Minden más hiba változatlanul megy tovább.
 */
export function refusalOf(error: unknown, what: string): unknown {
  if (!(error instanceof MedusaAdminHttpError)) return error;
  const message = webshopErrorMessage(error.body);
  if (error.status === 404 || error.status === 409)
    return new ConflictException(message ?? `${what}. (HTTP ${error.status})`);
  if (error.status < 500)
    return new UnprocessableEntityException(
      message ?? `${what}. (HTTP ${error.status})`,
    );
  return new ServiceUnavailableException(
    message ?? `${what}: a webshop nem érhető el (HTTP ${error.status}).`,
  );
}
