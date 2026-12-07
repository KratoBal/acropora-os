import { Injectable } from "@nestjs/common";
import type {
  UnasRelationRebuildRunsResponse,
  UnasRelationRebuildSchedulerStatus,
} from "@acropora/types";

import { ujraepitesScheduleConfig } from "./unas-kapcsolat-ujraepites.scheduler.js";
import { UnasRelationRebuildRunsRepository } from "./unas-relation-rebuild-runs.repository.js";

/**
 * WHAT THE SCHEDULER IS SET TO, AS THE PROCESS THAT ANSWERS SEES IT. The scheduler runs in this same API process, so its switch and quiet window
 * are read from the same environment through the scheduler's own function (the page and the scheduler cannot disagree about the configuration).
 * An invalid value makes that function throw: that is reported as its own case, not as "switched off".
 */
export function relationRebuildSchedulerStatus(
  environment: NodeJS.ProcessEnv = process.env,
): UnasRelationRebuildSchedulerStatus {
  const switchedOn =
    environment.UNAS_RELATION_REBUILD_SCHEDULE_ENABLED === "true";
  try {
    const config = ujraepitesScheduleConfig(environment);
    return {
      enabled: config.enabled,
      configInvalid: false,
      windowStartHour: config.enabled ? config.ablakKezdoOra : null,
      windowEndHour: config.enabled ? config.ablakZaroOra : null,
    };
  } catch {
    return {
      enabled: switchedOn,
      configInvalid: true,
      windowStartHour: null,
      windowEndHour: null,
    };
  }
}

@Injectable()
export class UnasRelationRebuildRunsService {
  constructor(private readonly repository: UnasRelationRebuildRunsRepository) {}

  async list(
    limit: number,
    environment: NodeJS.ProcessEnv = process.env,
  ): Promise<UnasRelationRebuildRunsResponse> {
    return {
      scheduler: relationRebuildSchedulerStatus(environment),
      runs: await this.repository.list(limit),
    };
  }
}
