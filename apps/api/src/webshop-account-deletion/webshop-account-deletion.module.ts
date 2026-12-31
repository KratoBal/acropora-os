import { Module } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { storedCredentialProvider } from "../integrations/medusa/medusa-projection.credentials.js";
import { accountDeletionClientFromEnvironment } from "./webshop-account-deletion.client.js";
import { WebshopAccountDeletionController } from "./webshop-account-deletion.controller.js";
import {
  ACCOUNT_DELETION_AUDIT,
  ACCOUNT_DELETION_CLIENT,
  ACCOUNT_DELETION_ENVIRONMENT,
  WebshopAccountDeletionService,
  type AccountDeletionClientFactory,
} from "./webshop-account-deletion.service.js";

/** The stored Medusa credential, resolved per call, as the customer discounts do. */
const clientFactory: AccountDeletionClientFactory = async () =>
  accountDeletionClientFromEnvironment(
    (await storedCredentialProvider().resolve()).apiKey,
  );

@Module({
  controllers: [WebshopAccountDeletionController],
  providers: [
    WebshopAccountDeletionService,
    { provide: ACCOUNT_DELETION_CLIENT, useValue: clientFactory },
    { provide: ACCOUNT_DELETION_AUDIT, useValue: prisma },
    { provide: ACCOUNT_DELETION_ENVIRONMENT, useFactory: () => process.env },
  ],
})
export class WebshopAccountDeletionModule {}
