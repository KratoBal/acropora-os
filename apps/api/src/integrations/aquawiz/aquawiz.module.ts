import { Module } from "@nestjs/common";

import { AquaWizConnectionController } from "./aquawiz-connection.controller.js";
import { AquaWizConnectionRepository } from "./aquawiz-connection.repository.js";
import { AquaWizConnectionService } from "./aquawiz-connection.service.js";
import { AquaWizCredentialCryptoService } from "./aquawiz-credential-crypto.service.js";

@Module({
  controllers: [AquaWizConnectionController],
  providers: [
    AquaWizConnectionRepository,
    AquaWizConnectionService,
    AquaWizCredentialCryptoService,
  ],
  // The hourly sync (a later PR) reads the decrypted connection through the service.
  exports: [AquaWizConnectionService],
})
export class AquaWizModule {}
