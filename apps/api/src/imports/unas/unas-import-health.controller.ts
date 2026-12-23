import {
  Controller,
  Get,
  Injectable,
  Logger,
  type OnModuleInit,
} from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { unasCustomerPointsSyncConfig } from "../../customers/unas-customer-sync/unas-customer-points.js";
import { unasCustomerSyncScheduleConfig } from "../../customers/unas-customer-sync/unas-customer-sync.scheduler.js";
import { stockCountNewShopOnlyFrom } from "../../inventory/stock-count-new-shop-only.js";
import { unasStockSyncWorkerConfig } from "../../inventory/unas-stock-sync-outbox.service.js";
import { unasOrderDeletionReconciliationConfig } from "../../orders/unas-order-sync/unas-order-deletion-reconciliation.service.js";
import { unasOrderSyncScheduleConfig } from "../../orders/unas-order-sync/unas-order-sync.scheduler.js";
import { posLoyaltyUnasConfig } from "../../pos/pos-loyalty-unas.rules.js";
import { ujraepitesScheduleConfig } from "./unas-kapcsolat-ujraepites.scheduler.js";
import {
  UNAS_IMPORT_OFF_MESSAGE,
  unasImportState,
  type UnasImportState,
} from "./unas-import-switch.js";
import { unasSyncScheduleConfig } from "./unas-product-sync.scheduler.js";
import { unasWriteBlock, type UnasWriteBlock } from "./unas-write-switch.js";

export interface UnasImportHealth {
  /** `UNAS_IMPORT`: off stops every UNAS -> OS write, scheduled and manual. */
  unasImport: UnasImportState;
  /** Whether each UNAS -> OS scheduler starts, its own flag AND the switch (what the running process does, not only the env). */
  unasToOs: {
    orderSync: boolean;
    orderDeletionReconciliation: boolean;
    productSync: boolean;
    customerSync: boolean;
    customerPoints: boolean;
    relationRebuild: boolean;
  };
  /** The OS -> UNAS paths, NOT behind the switch: their own flags. */
  osToUnas: {
    stockPush: boolean;
    storePointsOnUnas: boolean;
    /** The stock counts closed from this instant on stay out of the old shop (ISO); null: every count goes to it. */
    stockCountsHeldFrom: string | null;
    /** Why this server writes nothing to UNAS at all (`unas-write-switch.ts`); null: the flags above decide. */
    writeBlockedBy: UnasWriteBlock | null;
  };
}

/**
 * THE SWITCH'S STATE, READABLE (T7, acrobot 77141). The production Coolify does not return the env values, the start log is not
 * readable from the fleet, and the sync-run tables are closed to the read-only role: so before and after the switchover the only
 * measurable answer is the running process's own. Values only, no secret.
 */
export function unasImportHealth(
  environment: NodeJS.ProcessEnv = process.env,
): UnasImportHealth {
  return {
    unasImport: unasImportState(environment),
    unasToOs: {
      orderSync: unasOrderSyncScheduleConfig(environment).enabled,
      orderDeletionReconciliation:
        unasOrderDeletionReconciliationConfig(environment).enabled,
      productSync: unasSyncScheduleConfig(environment).enabled,
      customerSync: unasCustomerSyncScheduleConfig(environment).enabled,
      customerPoints: unasCustomerPointsSyncConfig(environment).enabled,
      relationRebuild: ujraepitesScheduleConfig(environment).enabled,
    },
    osToUnas: {
      stockPush: unasStockSyncWorkerConfig(environment).enabled,
      storePointsOnUnas: posLoyaltyUnasConfig(environment).enabled,
      stockCountsHeldFrom:
        stockCountNewShopOnlyFrom(environment)?.toISOString() ?? null,
      writeBlockedBy: unasWriteBlock(environment),
    },
  };
}

@Controller("health/unas-import")
export class UnasImportHealthController {
  @Get()
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  status(): UnasImportHealth {
    return unasImportHealth();
  }
}

/**
 * The start log says it once when a switch is set, so the state is in the log too, not only behind a route. Reading them here also
 * makes a mistyped value fail the start, instead of the first stock-count close or publish.
 */
@Injectable()
export class UnasImportSwitchAnnouncer implements OnModuleInit {
  private readonly logger = new Logger("UnasImportSwitch");

  onModuleInit() {
    if (unasImportState() === "off") this.logger.warn(UNAS_IMPORT_OFF_MESSAGE);
    const writeBlockedBy = unasWriteBlock();
    if (writeBlockedBy)
      this.logger.warn(
        `Ez a szerver semmit nem ír a UNAS-ba (${writeBlockedBy}): sem készletet, sem pontot.`,
      );
    const from = stockCountNewShopOnlyFrom();
    if (from !== null)
      this.logger.warn(
        `A ${from.toISOString()} után lezárt leltárak korrekciója nem megy a régi (UNAS) boltba (STOCK_COUNT_NEW_SHOP_ONLY_FROM).`,
      );
  }
}
