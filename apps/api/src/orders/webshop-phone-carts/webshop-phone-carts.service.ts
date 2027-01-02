import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  phoneCartContactErrors,
  type AuthenticatedUser,
  type WebshopPhoneCart,
  type WebshopPhoneCartContactInput,
  type WebshopPhoneCartCreateInput,
  type WebshopPhoneCartCustomer,
  type WebshopPhoneCartItemInput,
  type WebshopPhoneCartLinkResult,
  type WebshopPhoneCartReady,
  type WebshopPhoneCartRow,
  type WebshopVariantOption,
} from "@acropora/types";

import { MedusaAdminHttpError } from "../../integrations/medusa/medusa-admin.client.js";
import { MedusaConnectionError } from "../../integrations/medusa/medusa-connection.types.js";
import { describeCredentialFailure } from "../../integrations/medusa/medusa-projection.credentials.js";
import {
  PHONE_CART_READ_AFTER_LINK_MS,
  PHONE_CART_READY_MS,
  type MedusaPhoneCart,
  type MedusaPhoneCartClient,
} from "./webshop-phone-carts.client.js";
import {
  WebshopPhoneCartsRepository,
  type PhoneCartStep,
} from "./webshop-phone-carts.repository.js";
import {
  refusalSentence,
  toMedusaAddress,
  toPhoneCart,
  toPhoneCartCustomer,
  toPhoneCartVariants,
} from "./webshop-phone-carts.rules.js";
import { findShopVariants } from "../webshop-variant-search.js";

export const PHONE_CART_CLIENT = Symbol("PHONE_CART_CLIENT");
export const PHONE_CART_CLOCK = Symbol("PHONE_CART_CLOCK");
export type PhoneCartClientFactory = () => Promise<MedusaPhoneCartClient>;

/** A link lives six days, so a cart older than this has nothing left to do. */
const LIST_DAYS = 14;
const LIST_CARTS = 10;

/** What the colleague reads when the shop gave no usable answer to a write: it may have happened all the same. */
const UNSURE = {
  create:
    "A webshop nem adott választ, ezért nem tudjuk, létrejött-e a kosár. Link még nem ment ki, nyugodtan próbáld újra. Ha egyedi darab is volt benne, azt a félbemaradt kosár legfeljebb fél óráig foglalja.",
  change:
    "A webshop nem adott választ, ezért nem tudjuk, megtörtént-e a változás. Nézd meg a kosarat, mielőtt újra próbálod.",
  link: "A webshop nem adott választ, ezért nem tudjuk, elment-e a levél. Kérdezd meg a vevőt. Ha új linket küldesz, a korábbi megszűnik.",
} as const;

/** The id of no cart. */
const READY_QUESTION = "cart_none";

class ShopWithoutPhoneCarts extends ServiceUnavailableException {
  constructor() {
    super(
      "A webshop ezt még nem tudja: a telefonos rendelés a bolt következő kiadásával jön.",
    );
  }
}

/**
 * TELEPHONE ORDERS (card 551c792e, part 3): the OS side of the shop's staff cart. Every check of the shop runs in the shop; here
 * the refusals become Hungarian sentences, and a write with no answer is never reported as not done (barracuda 89225).
 */
@Injectable()
export class WebshopPhoneCartsService {
  private readonly logger = new Logger(WebshopPhoneCartsService.name);

  constructor(
    @Inject(PHONE_CART_CLIENT)
    private readonly client: PhoneCartClientFactory,
    private readonly repository: WebshopPhoneCartsRepository,
    @Inject(PHONE_CART_CLOCK) private readonly now: () => Date,
  ) {}

  /** `unsure` is given for a write only. */
  private async call<T>(
    fn: (client: MedusaPhoneCartClient) => Promise<T>,
    unsure?: string,
  ): Promise<T> {
    let client: MedusaPhoneCartClient;
    try {
      client = await this.client();
    } catch (error) {
      if (error instanceof MedusaConnectionError)
        throw new ServiceUnavailableException(describeCredentialFailure(error));
      throw error;
    }
    try {
      return await fn(client);
    } catch (error) {
      if (error instanceof MedusaAdminHttpError && error.status < 500)
        throw this.refusal(error);
      // a 5xx, a broken connection or a timeout: for a write, the shop may have done it
      this.logger.error(
        `Phone cart: no usable answer from the shop: ${error instanceof MedusaAdminHttpError ? `HTTP ${error.status}` : error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
      );
      throw new ServiceUnavailableException(
        unsure ?? "A webshop most nem érhető el. Próbáld újra.",
      );
    }
  }

  private refusal(error: MedusaAdminHttpError) {
    const sentence = refusalSentence(error.body);
    if (error.status === 404) {
      if (/Cannot (GET|POST) /.test(error.body))
        return new ShopWithoutPhoneCarts();
      return new NotFoundException(
        sentence ?? "Ez a webshopban már nem található.",
      );
    }
    if (sentence) return new UnprocessableEntityException(sentence);
    this.logger.warn(
      `Phone cart: the shop refused with HTTP ${error.status}: ${error.body.slice(0, 300)}`,
    );
    return new UnprocessableEntityException(
      `A webshop elutasította a kérést (HTTP ${error.status}).`,
    );
  }

  private async view(cart: MedusaPhoneCart): Promise<WebshopPhoneCart> {
    const names = await this.repository.names(
      cart.link ? [cart.link.sent_by] : [],
    );
    return toPhoneCart(cart, names, this.now());
  }

  /** The change stands in the shop: a log row that cannot be written does not turn it into a failure. */
  private async record(userId: string, cartId: string, step: PhoneCartStep) {
    try {
      await this.repository.record(userId, cartId, step);
    } catch (error) {
      this.logger.error(
        `Phone cart ${cartId}: ${step.action} by user ${userId} is not in the audit log: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private requireContact(
    contact: Parameters<typeof phoneCartContactErrors>[0],
  ) {
    const [first] = Object.values(phoneCartContactErrors(contact));
    if (first) throw new BadRequestException(first);
  }

  async list(): Promise<WebshopPhoneCartRow[]> {
    const since = new Date(this.now().getTime() - LIST_DAYS * 86_400_000);
    const rows = await this.repository.lastCreated(since, LIST_CARTS);
    if (!rows.length) return [];
    return this.call(async (client) => {
      const carts = await Promise.allSettled(
        rows.map((row) => client.get(row.id)),
      );
      const failed = carts.find((one) => one.status === "rejected");
      // none came back: the shop is the trouble, and a list of empty rows would hide it
      if (failed && carts.every((one) => one.status === "rejected"))
        throw failed.reason;
      const found = carts.map((one) =>
        one.status === "fulfilled" ? one.value : null,
      );
      const names = await this.repository.names([
        ...new Set(found.flatMap((cart) => cart?.link?.sent_by ?? [])),
      ]);
      return rows.map((row, index) => {
        const cart = found[index];
        return {
          id: row.id,
          createdAt: row.createdAt.toISOString(),
          createdByName: row.createdByName,
          cart: cart ? toPhoneCart(cart, names, this.now()) : null,
        };
      });
    });
  }

  /**
   * Asked before anything is typed, with a short limit of its own: a shop without these endpoints answers the question itself with
   * "Cannot GET". Any other answer (no such cart, a refusal) is `true`: the form's own steps say what is wrong. No answer at all (the
   * limit, the network, a 5xx, no way to sign in) is `true` too, and said as `unanswered`.
   */
  async ready(): Promise<WebshopPhoneCartReady> {
    return this.call((client) =>
      client.get(READY_QUESTION, PHONE_CART_READY_MS),
    ).then(
      (): WebshopPhoneCartReady => ({ ready: true }),
      (error: unknown): WebshopPhoneCartReady => {
        if (error instanceof ShopWithoutPhoneCarts) return { ready: false };
        return error instanceof ServiceUnavailableException
          ? { ready: true, unanswered: true }
          : { ready: true };
      },
    );
  }

  async get(id: string): Promise<WebshopPhoneCart> {
    return this.view(await this.call((client) => client.get(id)));
  }

  async searchCustomers(query: string): Promise<WebshopPhoneCartCustomer[]> {
    const q = query.trim();
    if (q.length < 3)
      throw new BadRequestException("Legalább 3 karakter kell a kereséshez.");
    return this.call(async (client) =>
      (await client.searchCustomers(q)).map(toPhoneCartCustomer),
    );
  }

  async searchVariants(query: string): Promise<WebshopVariantOption[]> {
    const q = query.trim();
    if (q.length < 2) return [];
    return this.call(async (client) =>
      toPhoneCartVariants(
        await findShopVariants(q, {
          catalog: (text) => this.repository.catalogSkus(text),
          bySku: (skus) => client.searchVariantsBySku(skus),
          byText: (text) => client.searchVariants(text),
          offered: (row) => row.product?.status === "published",
        }),
      ),
    );
  }

  async create(
    input: WebshopPhoneCartCreateInput,
    user: AuthenticatedUser,
  ): Promise<WebshopPhoneCart> {
    if (!input.customerId === !input.email)
      throw new BadRequestException(
        "Válassz egy vevőt a fiókok közül, vagy írj be egy e-mail címet.",
      );
    this.requireContact(input);
    const cart = await this.call(
      (client) =>
        client.create({
          actor: user.id,
          ...(input.customerId
            ? { customer_id: input.customerId }
            : { email: input.email!.trim().toLowerCase() }),
          shipping_address: toMedusaAddress(input.address),
          items: input.items.map((item) => ({
            variant_id: item.variantId,
            quantity: item.quantity,
          })),
        }),
      UNSURE.create,
    );
    await this.record(user.id, cart.id, {
      action: "created",
      account: !!input.customerId,
      items: input.items.length,
    });
    return this.view(cart);
  }

  async addItem(
    id: string,
    item: WebshopPhoneCartItemInput,
    user: AuthenticatedUser,
  ): Promise<WebshopPhoneCart> {
    const cart = await this.call(
      (client) =>
        client.addItem(id, {
          variant_id: item.variantId,
          quantity: item.quantity,
        }),
      UNSURE.change,
    );
    await this.record(user.id, id, { action: "item-added", ...item });
    return this.view(cart);
  }

  /** 0 removes the line. */
  async setLine(
    id: string,
    lineId: string,
    quantity: number,
    user: AuthenticatedUser,
  ): Promise<WebshopPhoneCart> {
    const cart = await this.call(
      (client) => client.setLine(id, lineId, quantity),
      UNSURE.change,
    );
    await this.record(user.id, id, {
      action: "item-changed",
      lineId,
      quantity,
    });
    return this.view(cart);
  }

  async changeContact(
    id: string,
    input: WebshopPhoneCartContactInput,
    user: AuthenticatedUser,
  ): Promise<WebshopPhoneCart> {
    this.requireContact(input);
    const email = input.email?.trim().toLowerCase();
    const cart = await this.call(
      (client) =>
        client.changeContact(id, {
          actor: user.id,
          ...(email ? { email } : {}),
          shipping_address: toMedusaAddress(input.address),
        }),
      UNSURE.change,
    );
    await this.record(user.id, id, {
      action: "contact-changed",
      email: !!email,
    });
    return this.view(cart);
  }

  async sendLink(
    id: string,
    user: AuthenticatedUser,
  ): Promise<WebshopPhoneCartLinkResult> {
    const { sent, message } = await this.call(
      (client) => client.sendLink(id, user.id),
      UNSURE.link,
    );
    await this.record(user.id, id, { action: "link-sent", sent });
    // the mail is out (or not) by now: a cart that cannot be read must not hide which
    const cart = await this.call((client) =>
      client.get(id, PHONE_CART_READ_AFTER_LINK_MS),
    )
      .then((found) => this.view(found))
      .catch(() => null);
    return { cart, sent, message };
  }
}
