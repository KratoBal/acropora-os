import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  parseWebshopMailEventInput,
  toWebshopMailEvents,
  type WebshopMailEvents,
} from "@acropora/types";

import { MedusaAdminHttpError } from "../integrations/medusa/medusa-admin.client.js";
import { MedusaConnectionError } from "../integrations/medusa/medusa-connection.types.js";
import { describeCredentialFailure } from "../integrations/medusa/medusa-projection.credentials.js";
import { medusaMessage } from "../webshop-coupons/webshop-coupons.service.js";
import type { MedusaMailEventsClient } from "./webshop-mail-events.client.js";

export const MAIL_EVENTS_CLIENT = Symbol("MAIL_EVENTS_CLIENT");
export const MAIL_EVENTS_ENVIRONMENT = Symbol("MAIL_EVENTS_ENVIRONMENT");

/** A kliens gyára: a tárolt hitelesítő adatot csak akkor oldja fel, ha tényleg kell. */
export type MailEventsClientFactory = () => Promise<MedusaMailEventsClient>;

/**
 * EBBEN A KÖRNYEZETBEN SZABAD-E A WEBSHOP VEVŐI LEVELEINEK KAPCSOLÓIT ÍRNI (kártya cdb171a9; a commerce a teszt kirakatig megy). A
 * kapcsoló a webshop viselkedése (megy-e egy levél a vevőnek), tehát a mentés írás a boltba: csak ott megy, ahol a
 * `MEDUSA_WEBSHOP_MAIL_EVENTS=true` áll (a teszt OS-ben). Ahol nincs, a végpontok 404-et adnak, és a lap sem látszik.
 */
export function mailEventsAllowed(
  env: Record<string, string | undefined>,
): boolean {
  return env.MEDUSA_WEBSHOP_MAIL_EVENTS === "true";
}

@Injectable()
export class WebshopMailEventsService {
  constructor(
    @Inject(MAIL_EVENTS_CLIENT)
    private readonly client: MailEventsClientFactory,
    @Inject(MAIL_EVENTS_ENVIRONMENT)
    private readonly environment: Record<string, string | undefined>,
  ) {}

  private requireAllowed() {
    if (!mailEventsAllowed(this.environment)) throw new NotFoundException();
  }

  /** A webshop hibája az ember nyelvén; a kulcs és a fejlécek sosem kerülnek a válaszba. */
  private async call<T>(
    fn: (client: MedusaMailEventsClient) => Promise<T>,
  ): Promise<T> {
    let client: MedusaMailEventsClient;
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
      if (error instanceof MedusaAdminHttpError) {
        if (error.status === 404)
          throw new ServiceUnavailableException(
            "A webshop még nem ismeri a levél-kapcsolókat: a teszt webshop egy régebbi változaton fut.",
          );
        if (error.status === 400)
          throw new BadRequestException(
            `A webshop elutasította: ${medusaMessage(error.body)}`,
          );
        throw new ServiceUnavailableException(
          `A webshop most nem érhető el (HTTP ${error.status}).`,
        );
      }
      throw error;
    }
  }

  async get(): Promise<WebshopMailEvents> {
    this.requireAllowed();
    return this.call(async (client) =>
      toWebshopMailEvents(await client.listEvents()),
    );
  }

  /**
   * Egy esemény kapcsolója: csak olyan esemény, amit a webshop most felsorol (egy ismeretlen azonosító 404, a webshopig nem jut),
   * és csak a megváltozott érték megy (a változatlan nem ír). A válasz a webshopból visszaolvasott állapot.
   */
  async setEnabled(id: string, raw: unknown): Promise<WebshopMailEvents> {
    this.requireAllowed();
    const parsed = parseWebshopMailEventInput(raw);
    if (!parsed.ok)
      throw new BadRequestException({
        message: "A kapcsoló értéke hibás.",
        errors: parsed.errors,
      });
    return this.call(async (client) => {
      const events = await client.listEvents();
      const event = events.find((item) => item.id === id);
      if (!event) throw new NotFoundException("Ilyen levél-esemény nincs.");
      if (event.source !== "setting" || event.enabled !== parsed.value.enabled)
        await client.setSwitch(event.key, parsed.value.enabled);
      return toWebshopMailEvents(await client.listEvents());
    });
  }
}
