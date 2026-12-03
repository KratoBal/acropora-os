import { Module } from "@nestjs/common";

import { UnasImportModule } from "../../imports/unas/unas-import.module.js";
import {
  UnasInvoiceTaxMeasurement,
  UnasInvoiceTaxRepository,
} from "./unas-customer-invoice-tax.js";
import { UnasCustomerPointsScheduler } from "./unas-customer-points.scheduler.js";
import { UnasCustomerSyncController } from "./unas-customer-sync.controller.js";
import { UnasCustomerSyncRepository } from "./unas-customer-sync.repository.js";
import { UnasCustomerSyncScheduler } from "./unas-customer-sync.scheduler.js";
import { UnasCustomerSyncService } from "./unas-customer-sync.service.js";

@Module({
  imports: [UnasImportModule],
  controllers: [UnasCustomerSyncController],
  providers: [
    UnasCustomerSyncRepository,
    UnasCustomerSyncService,
    UnasCustomerSyncScheduler,
    // the points-only sync (card 5cb844bf), its own switch: UNAS_CUSTOMER_POINTS_SYNC
    UnasCustomerPointsScheduler,
    // a one-time measurement in the start log (acrobot 42630)
    UnasInvoiceTaxRepository,
    UnasInvoiceTaxMeasurement,
  ],
})
export class UnasCustomerSyncModule {}
