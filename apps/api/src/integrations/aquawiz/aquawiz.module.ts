import { Module } from "@nestjs/common";

import { AquariumsModule } from "../../aquariums/aquariums.module.js";
import { AquaWizClient } from "./aquawiz.client.js";
import { AquaWizConnectionController } from "./aquawiz-connection.controller.js";
import { AquaWizConnectionRepository } from "./aquawiz-connection.repository.js";
import { AquaWizConnectionService } from "./aquawiz-connection.service.js";
import { AquaWizCredentialCryptoService } from "./aquawiz-credential-crypto.service.js";
import { AquaWizSyncController } from "./aquawiz-sync.controller.js";
import { AquaWizSyncScheduler } from "./aquawiz-sync.scheduler.js";
import {
  AQUAWIZ_CLIENT_FACTORY,
  AquaWizSyncService,
} from "./aquawiz-sync.service.js";

@Module({
  imports: [AquariumsModule],
  controllers: [AquaWizConnectionController, AquaWizSyncController],
  providers: [
    AquaWizConnectionRepository,
    AquaWizConnectionService,
    AquaWizCredentialCryptoService,
    AquaWizSyncService,
    AquaWizSyncScheduler,
    { provide: AQUAWIZ_CLIENT_FACTORY, useValue: () => new AquaWizClient() },
  ],
  // The decrypted connection is read through the service (the import, and anything that needs the account later).
  exports: [AquaWizConnectionService],
})
export class AquaWizModule {}
