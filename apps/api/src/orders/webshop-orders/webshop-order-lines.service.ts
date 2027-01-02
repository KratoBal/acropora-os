import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  WEBSHOP_CUSTOM_LINE_QUANTITY_MAX,
  WEBSHOP_CUSTOM_LINE_TITLE_MAX,
  WEBSHOP_LINE_PRICE_MAX,
  WEBSHOP_LINE_PRICE_MIN,
  webshopLineChange,
  webshopLineTotalRefusal,
  type AuthenticatedUser,
  type WebshopOrderCustomLineAdd,
  type WebshopOrderDetail,
  type WebshopOrderLine,
  type WebshopOrderLineAdd,
  type WebshopOrderLineEdit,
  type WebshopVariantOption,
} from "@acropora/types";

import {
  MedusaAdminHttpError,
  type MedusaAdminClient,
} from "../../integrations/medusa/medusa-admin.client.js";
import { forints } from "./webshop-order-card-payment.rules.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";
import {
  WebshopOrdersService,
  webshopErrorCode,
  webshopErrorMessage,
} from "./webshop-orders.service.js";
import { findShopVariants } from "../webshop-variant-search.js";

const KIND_LABEL: Record<WebshopOrderLineEdit["kind"], string> = {
  quantity: "mennyiség",
  remove: "törlés",
  replace: "csere",
  price: "ár",
};

const ORDER_CHANGED =
  "A rendelés közben megváltozott, ezért most semmi nem módosult. Töltsd újra az oldalt, és nézd meg a tételeket, mielőtt újra mentesz.";
// it is invoiced in its own way: with goods beside it the order could not be invoiced at all
const GIFT_CARD_ALONE =
  "Ajándékkártyás rendeléshez más tétel nem adható: a kettő egy számlán nem állhat.";

const titleOf = (line: WebshopOrderLine) =>
  [line.title, line.variantTitle].filter(Boolean).join(" · ");

function refuseBadPrice(unitPrice: number): void {
  if (
    !Number.isInteger(unitPrice) ||
    unitPrice < WEBSHOP_LINE_PRICE_MIN ||
    unitPrice > WEBSHOP_LINE_PRICE_MAX
  )
    throw new BadRequestException(
      `Az egységár ${WEBSHOP_LINE_PRICE_MIN} és ${forints(WEBSHOP_LINE_PRICE_MAX)} Ft közötti egész szám.`,
    );
}

function refuseOtherVersion(
  current: number | undefined,
  seen: number | undefined,
): void {
  if (current !== seen) throw new ConflictException(ORDER_CHANGED);
}

function refuseTotal(
  detail: WebshopOrderDetail,
  change: { difference: number; estimate?: boolean },
  total = detail.totals.total,
): void {
  const reason = webshopLineTotalRefusal(detail.lineTotalLimits, total, change);
  if (reason) throw new ConflictException(reason);
}

/**
 * A TÉTELMŰVELETEK (Rendelések, 6. PR): mennyiség, csere, törlés, soronként.
 * A rendelés a webshopé, ezért a művelet a Medusa saját szerkesztési útján
 * megy: megnyitás, a változás, kérés, megerősítés. A megerősítés előtt a
 * commerce őre áll: a kártyás zárolás megmarad, a levonás a Kiszállításkor
 * megy, a csökkentett összegre (commerce #482).
 *
 * HA EGY LÉPÉS ELBUKIK a megnyitás után, a szerkesztést visszavonjuk, hogy ne
 * maradjon félbehagyott változás a webshopban (a következő művelet különben
 * „már folyamatban van” hibán állna meg).
 */
@Injectable()
export class WebshopOrderLinesService {
  private readonly logger = new Logger(WebshopOrderLinesService.name);

  constructor(
    private readonly orders: WebshopOrdersService,
    private readonly repository: WebshopOrdersRepository,
  ) {}

  async edit(
    orderId: string,
    itemId: string,
    edit: WebshopOrderLineEdit,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    const detail = await this.editable(orderId, now);
    const line = detail.lines.find((candidate) => candidate.id === itemId);
    if (!line)
      throw new NotFoundException("A tétel nem található a rendelésen.");

    if (
      (edit.kind === "quantity" || edit.kind === "replace") &&
      !(Number.isInteger(edit.quantity) && edit.quantity >= 1)
    )
      throw new BadRequestException("A mennyiség legalább 1 egész darab.");
    if (edit.kind === "price") {
      if (line.giftCard)
        throw new ConflictException(
          "Az ajándékkártya ára az értéke, kézzel nem írható át.",
        );
      refuseBadPrice(edit.unitPrice);
      refuseOtherVersion(detail.version, edit.version);
    }
    if (edit.kind === "quantity" && edit.quantity === line.quantity)
      return detail;
    if (edit.kind === "price" && edit.unitPrice === line.unitPrice)
      return detail;
    if (edit.kind === "remove" && detail.lines.length === 1)
      throw new ConflictException(
        "Az utolsó tétel nem törölhető: ilyenkor a rendelést kell lezárni (Sikertelenül lezárt rendelés).",
      );
    if (edit.kind !== "replace")
      refuseTotal(
        detail,
        webshopLineChange(
          line,
          edit.kind === "remove"
            ? { quantity: 0 }
            : edit.kind === "price"
              ? { unitPrice: edit.unitPrice }
              : { quantity: edit.quantity },
        ),
      );

    await this.change(
      orderId,
      edit.kind === "price"
        ? `OS: ár · ${line.title} · ${line.unitPrice} -> ${edit.unitPrice} Ft · ${user.displayName}`
        : `OS: ${KIND_LABEL[edit.kind]} · ${line.title}`,
      "A tétel nem változott",
      edit.kind === "price" ? edit.version : undefined,
      async (client) => {
        if (edit.kind === "quantity")
          await client.setOrderEditItemQuantity(orderId, itemId, edit.quantity);
        else if (edit.kind === "price")
          await client.setOrderEditItemQuantity(
            orderId,
            itemId,
            line.quantity,
            edit.unitPrice,
          );
        else if (edit.kind === "remove")
          await client.setOrderEditItemQuantity(orderId, itemId, 0);
        else {
          await client.setOrderEditItemQuantity(orderId, itemId, 0);
          await client.addOrderEditItem(orderId, edit.variantId, edit.quantity);
        }
      },
    );

    await this.repository.recordLineEdit({
      userId: user.id,
      orderId,
      itemId,
      title: line.title,
      before: line.quantity,
      edit,
      ...(edit.kind === "price" && {
        price: { from: line.unitPrice, to: edit.unitPrice },
      }),
    });
    return this.orders.detail(orderId, now);
  }

  /**
   * ONE MORE PRODUCT ON AN ORDER ALREADY PLACED (card 551c792e; Balázs, 2027-01-01: the customer asks for it on the phone), at the
   * price said there. The price always travels: the operator saw the new total computed from it, so the shop's own price
   * must not decide it a moment later.
   */
  async add(
    orderId: string,
    input: WebshopOrderLineAdd,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    const detail = await this.editable(orderId, now);
    if (!(Number.isInteger(input.quantity) && input.quantity >= 1))
      throw new BadRequestException("A mennyiség legalább 1 egész darab.");
    refuseBadPrice(input.unitPrice);
    refuseOtherVersion(detail.version, input.version);
    refuseTotal(detail, { difference: input.quantity * input.unitPrice });
    if (detail.lines.some((line) => line.giftCard))
      throw new ConflictException(GIFT_CARD_ALONE);

    await this.change(
      orderId,
      `OS: új tétel · ${input.quantity} db · ${input.unitPrice} Ft · ${user.displayName}`,
      "A tétel nem került a rendelésre",
      input.version,
      (client) =>
        client.addOrderEditItem(
          orderId,
          input.variantId,
          input.quantity,
          input.unitPrice,
        ),
    );

    // the line is on the order by now: its trace is written even when the fresh page cannot be read
    const fresh = await this.orders
      .detail(orderId, now)
      .catch((error: unknown) => ({ error }));
    const added =
      "error" in fresh
        ? undefined
        : fresh.lines.find(
            (line) => !detail.lines.some((old) => old.id === line.id),
          );
    await this.repository.recordLineEdit({
      userId: user.id,
      orderId,
      itemId: added?.id ?? input.variantId,
      title: added ? titleOf(added) : input.variantId,
      before: 0,
      edit: {
        kind: "add",
        quantity: input.quantity,
        variantId: input.variantId,
      },
      price: {
        from: await this.shopPrice(added?.sku ?? null, now),
        to: input.unitPrice,
      },
    });
    if ("error" in fresh) throw fresh.error;
    return this.orders.detail(orderId, now);
  }

  /**
   * A LINE NAMED BY HAND (card 551c792e, 2), through the shop's own endpoint: an order edit takes products only. The shop checks the
   * total, opens and closes the edit and answers a repeated `requestId` with the line it has already made, so nothing is withdrawn here.
   */
  async addCustom(
    orderId: string,
    input: WebshopOrderCustomLineAdd,
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<WebshopOrderDetail> {
    const detail = await this.editable(orderId, now);
    const title = input.title.trim();
    if (
      !title ||
      title.length > WEBSHOP_CUSTOM_LINE_TITLE_MAX ||
      /\p{C}/u.test(title)
    )
      throw new BadRequestException(
        `A tétel neve kell, egy sorban, legfeljebb ${WEBSHOP_CUSTOM_LINE_TITLE_MAX} karakter.`,
      );
    if (
      !Number.isInteger(input.quantity) ||
      input.quantity < 1 ||
      input.quantity > WEBSHOP_CUSTOM_LINE_QUANTITY_MAX
    )
      throw new BadRequestException(
        `A mennyiség 1 és ${WEBSHOP_CUSTOM_LINE_QUANTITY_MAX} közötti egész darab.`,
      );
    refuseBadPrice(input.unitPrice);
    // from the total the page showed: on a repeat after a lost answer today's holds the line already; the shop checks it is the true one
    refuseTotal(
      detail,
      { difference: input.quantity * input.unitPrice },
      input.expectedTotal,
    );
    if (detail.lines.some((line) => line.giftCard))
      throw new ConflictException(GIFT_CARD_ALONE);

    const client = await this.orders.adminClient();
    let made: Awaited<ReturnType<MedusaAdminClient["addCustomOrderLine"]>>;
    try {
      made = await client.addCustomOrderLine(orderId, {
        request_id: input.requestId,
        title,
        quantity: input.quantity,
        unit_price: input.unitPrice,
        expected_total: input.expectedTotal,
        actor: user.id,
      });
    } catch (error) {
      throw this.customLineError(error);
    }
    if (
      detail.customLineVatRate !== undefined &&
      made.vat_rate !== detail.customLineVatRate
    )
      this.logger.warn(
        `order ${orderId}: the shop put ${made.vat_rate}% VAT on the line named by hand, the page said ${detail.customLineVatRate}%`,
      );
    // a repeat after a lost answer: the shop gave the line made then, and its trace is written now, once
    if (!(await this.repository.lineAddTraced(orderId, made.item_id)))
      await this.repository.recordLineEdit({
        userId: user.id,
        orderId,
        itemId: made.item_id,
        title,
        before: 0,
        edit: { kind: "add", quantity: input.quantity },
        price: { from: null, to: input.unitPrice },
      });
    return this.orders.detail(orderId, now);
  }

  private customLineError(error: unknown) {
    if (!(error instanceof MedusaAdminHttpError) || error.status >= 500) {
      this.logger.error(
        `no usable answer to the line named by hand, it may be on the order: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new ServiceUnavailableException(
        "A webshop nem adott rendes választ, ezért nem tudjuk, hogy a tétel a rendelésre került-e. Nyomd meg újra ugyanebben az ablakban: kétszer nem kerül rá.",
      );
    }
    // the order itself was read a moment ago: the shop's version has no such endpoint, or the old one still answers during its release
    if (error.status === 404)
      return new ConflictException(
        "A webshop mostani változata még nem tud egyedi nevű tételt felvenni, vagy épp frissül. Ez a gombnyomás semmit nem írt: próbáld néhány perc múlva, ugyanebben az ablakban.",
      );
    const code = webshopErrorCode(error.body);
    if (code === "order_changed") return new ConflictException(ORDER_CHANGED);
    // pressed again with another name, number or price after a lost answer: the first press did put its line on
    if (code === "request_mismatch")
      return new ConflictException(
        "Az előző gombnyomás tétele már a rendelésen van, a mostani módosítás nem. Töltsd újra az oldalt, és ott javítsd a tételt.",
      );
    return this.webshopError(error, "A tétel nem került a rendelésre");
  }

  /** Only for the trace: what the shop charges for it; unknown or unreadable is `null`, and stops nothing. */
  private async shopPrice(sku: string | null, now: Date) {
    if (!sku) return null;
    return this.repository
      .shopPricesBySku([sku], now)
      .then((prices) => prices.get(sku) ?? null)
      .catch(() => null);
  }

  private async editable(orderId: string, now: Date) {
    const detail = await this.orders.detail(orderId, now);
    if (!detail.lineEdit.allowed)
      throw new ConflictException(detail.lineEdit.reason);
    return detail;
  }

  /**
   * ONE CHANGE THROUGH THE SHOP'S OWN EDIT: open, change, request, confirm; whatever fails after the opening, the edit is withdrawn.
   *
   * THE VERSION IS READ AGAIN INSIDE THE OPEN EDIT: only one edit can be open on an order, so nobody else's fits between this read and
   * the confirm. A second click, or a repeat after a lost answer, meets the version the first one raised and changes nothing.
   */
  private async change(
    orderId: string,
    description: string,
    failed: string,
    version: number | undefined,
    work: (client: MedusaAdminClient) => Promise<void>,
  ): Promise<void> {
    const client = await this.orders.adminClient();
    try {
      await client.beginOrderEdit(orderId, description);
    } catch (error) {
      throw this.webshopError(
        error,
        `${failed}: a webshop nem nyitotta meg a szerkesztést`,
      );
    }
    let confirming = false;
    try {
      if (version !== undefined) {
        const open = await client.order(orderId);
        refuseOtherVersion(open?.version ?? undefined, version);
      }
      await work(client);
      await client.requestOrderEdit(orderId);
      confirming = true;
      await client.confirmOrderEdit(orderId);
    } catch (error) {
      await this.cancel(client, orderId);
      // a confirm without an answer may have been done: no claim either way
      if (
        confirming &&
        !(error instanceof MedusaAdminHttpError && error.status < 500)
      ) {
        this.logger.warn(
          `order edit of ${orderId}: the confirm has no answer: ${error instanceof Error ? error.message : String(error)}`,
        );
        throw new ServiceUnavailableException(
          "Nem tudjuk, a webshop elmentette-e a változást: töltsd újra az oldalt, és nézd meg a tételeket, mielőtt újra mentesz.",
        );
      }
      throw this.webshopError(error, `${failed}. A webshop válasza`);
    }
  }

  /** Változatok a cseréhez és az új tételhez, név vagy cikkszám szerint. Ajándékkártya kézzel nem kerülhet rendelésre. */
  async variants(
    query: string,
    now = new Date(),
  ): Promise<WebshopVariantOption[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    const client = await this.orders.adminClient();
    try {
      const rows = await findShopVariants(trimmed, {
        catalog: (text) => this.repository.catalogSkus(text),
        bySku: (skus) => client.searchVariantsBySku(skus),
        byText: (text) => client.searchVariants(text),
        offered: (row) => !row.product?.is_giftcard,
      });
      // without the prices the operator types one: the list still comes
      const prices = await this.repository
        .shopPricesBySku(
          rows.flatMap((row) => row.sku ?? []),
          now,
        )
        .catch(() => new Map<string, number>());
      return rows.map((row) => {
        const product = row.product?.title?.trim() || null;
        const variant =
          row.title && !/^default/i.test(row.title) && row.title !== product
            ? row.title
            : null;
        return {
          variantId: row.id,
          title: [product, variant].filter(Boolean).join(" · ") || row.id,
          sku: row.sku,
          price: (row.sku && prices.get(row.sku)) || null,
        };
      });
    } catch (error) {
      throw this.webshopError(error, "A webshop nem adta ki a termékeket");
    }
  }

  private async cancel(client: MedusaAdminClient, orderId: string) {
    try {
      await client.cancelOrderEdit(orderId);
    } catch (error) {
      // a visszavonás hibája nem takarja el az eredeti okot; naplóba megy
      this.logger.warn(
        `order edit of ${orderId} could not be cancelled: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private webshopError(error: unknown, prefix: string) {
    if (error instanceof MedusaAdminHttpError && error.status < 500)
      return new UnprocessableEntityException(
        `${prefix}: ${webshopErrorMessage(error.body) ?? `HTTP ${error.status}`}`,
      );
    if (error instanceof MedusaAdminHttpError)
      return new ServiceUnavailableException(
        `${prefix} (a webshop nem érhető el, HTTP ${error.status}).`,
      );
    return error;
  }
}
