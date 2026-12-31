import { Module } from "@nestjs/common";
import { UnasImportModule } from "../../imports/unas/unas-import.module.js";
import { ServiceTokenRepository } from "../../tasks/service-token.repository.js";
import { WebshopUnasLoginController } from "./webshop-unas-login.controller.js";
import { WebshopUnasLoginGuard } from "./webshop-unas-login.guard.js";

/** The webshop's old-UNAS-password check (V1 K6): one guarded door; the UNAS client and its sign-in come from the import module. */
@Module({
  imports: [UnasImportModule],
  controllers: [WebshopUnasLoginController],
  providers: [WebshopUnasLoginGuard, ServiceTokenRepository],
})
export class WebshopUnasLoginModule {}
