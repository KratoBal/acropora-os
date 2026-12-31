import { Module } from "@nestjs/common";

import { storedCredentialProvider } from "../integrations/medusa/medusa-projection.credentials.js";
import { mailEventsClientFromEnvironment } from "./webshop-mail-events.client.js";
import { WebshopMailEventsController } from "./webshop-mail-events.controller.js";
import {
  MAIL_EVENTS_CLIENT,
  MAIL_EVENTS_ENVIRONMENT,
  WebshopMailEventsService,
  type MailEventsClientFactory,
} from "./webshop-mail-events.service.js";

/** A kliens, amit egy hívás kér: a tárolt Medusa hitelesítő adat, hívásonként feloldva (egy kulcscsere nem kér újraindítást). */
export const mailEventsClientFactory: MailEventsClientFactory = async () => {
  const resolved = await storedCredentialProvider().resolve();
  return mailEventsClientFromEnvironment(resolved.apiKey);
};

@Module({
  controllers: [WebshopMailEventsController],
  providers: [
    WebshopMailEventsService,
    { provide: MAIL_EVENTS_CLIENT, useValue: mailEventsClientFactory },
    { provide: MAIL_EVENTS_ENVIRONMENT, useFactory: () => process.env },
  ],
})
export class WebshopMailEventsModule {}
