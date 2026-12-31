import { Module } from "@nestjs/common";

import { WebshopLegalController } from "./webshop-legal.controller.js";
import { WebshopLegalRepository } from "./webshop-legal.repository.js";

@Module({
  controllers: [WebshopLegalController],
  providers: [WebshopLegalRepository],
  exports: [WebshopLegalRepository],
})
export class WebshopLegalModule {}
