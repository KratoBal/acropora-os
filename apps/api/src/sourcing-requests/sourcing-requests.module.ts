import { Module } from "@nestjs/common";

import { SourcingRequestsController } from "./sourcing-requests.controller.js";
import { SourcingRequestsRepository } from "./sourcing-requests.repository.js";
import { SourcingRequestsService } from "./sourcing-requests.service.js";

/** Beszerzéstámogatás (beszerzes-s1): the customers' sourcing requests. */
@Module({
  controllers: [SourcingRequestsController],
  providers: [SourcingRequestsRepository, SourcingRequestsService],
})
export class SourcingRequestsModule {}
