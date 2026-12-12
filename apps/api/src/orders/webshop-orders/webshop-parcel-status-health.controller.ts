import { Controller, Get } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import {
  ParcelStatusObserveScheduler,
  type ParcelObserveStatus,
} from "./parcel-status-observe.scheduler.js";
import {
  WebshopParcelStatusScheduler,
  type ParcelSyncCarrierStatus,
  type ParcelSyncStatus,
} from "./webshop-parcel-status.scheduler.js";
import type { ParcelSyncCarrier } from "./webshop-parcel-status-sync.js";

/** The sync's state per carrier, plus what the code observer last saw (`lastObserve`, `lastAttempt`). */
export interface ParcelStatusHealth extends Omit<ParcelSyncStatus, "carriers"> {
  carriers: Record<
    ParcelSyncCarrier,
    ParcelSyncCarrierStatus & ParcelObserveStatus
  >;
}

/**
 * THE PARCEL STATUS SYNC'S STATE, READ ONLY (card ef84489d, acrobot 56760). The run's report went only to the application log, which the
 * fleet cannot read on the test API, so the observe mode (the Foxpost delivered codes are not known yet) could not be measured. Numbers,
 * short status codes and times: no order identifier, name, address or secret; it reads nothing and starts nothing (the run writes its
 * report to memory; a restart forgets it). Behind the same permission as the projection's status (`health/medusa-projection`), not public.
 *
 * THE CODE OBSERVER'S LAST REPORT TOO (card 17fe0cfd, acrobot 70245): `carriers.<carrier>.lastObserve` is the last successful observation
 * (asked, answered, the (code, short description, parcels) list, failures by error code) and `lastAttempt` the last try's outcome. The live
 * log reaches the fleet only through the quarantine reader, which summarises and loses the (code, description) pairs; this is the same
 * report as JSON, so the delivered-code list can be read from data.
 */
@Controller("health/parcel-status-sync")
export class WebshopParcelStatusHealthController {
  constructor(
    private readonly scheduler: WebshopParcelStatusScheduler,
    private readonly observer: ParcelStatusObserveScheduler,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.INVENTORY_VIEW)
  status(): ParcelStatusHealth {
    const sync = this.scheduler.allapot();
    return {
      ...sync,
      carriers: {
        gls: { ...sync.carriers.gls, ...this.observer.observeStatus("gls") },
        foxpost: {
          ...sync.carriers.foxpost,
          ...this.observer.observeStatus("foxpost"),
        },
        mpl: { ...sync.carriers.mpl, ...this.observer.observeStatus("mpl") },
      },
    };
  }
}
