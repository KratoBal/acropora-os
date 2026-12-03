import { Module } from "@nestjs/common";

import { UnasImportModule } from "../imports/unas/unas-import.module.js";
import { CustomerUnasPointsService } from "./customer-unas-points.service.js";

import { CustomersController } from "./customers.controller.js";
import { CustomersRepository } from "./customers.repository.js";
import { CustomersService } from "./customers.service.js";
import {
  CustomerTaxNumberBackfillReporter,
  CustomerTaxNumberBackfillRepository,
} from "./customer-tax-number-backfill.reporter.js";

@Module({
  // the UNAS client and token: the points balance refresh of one customer (card 5cb844bf), read only
  imports: [UnasImportModule],
  controllers: [CustomersController],
  providers: [
    CustomersRepository,
    CustomersService,
    CustomerUnasPointsService,
    CustomerTaxNumberBackfillRepository,
    CustomerTaxNumberBackfillReporter,
  ],
  exports: [CustomersRepository],
})
export class CustomersModule {}
