import { Inject, Injectable, Logger } from "@nestjs/common";

import { RunOnSave } from "../../integrations/medusa/run-on-save.js";

/**
 * THE STORE TREE TO THE SHOP ON SAVE (card adf9ee85, slice 3b), the home page editor's pattern: only where the environment may write
 * the shop's category tree (`MEDUSA_PROJECT_STORE_CATEGORIES=true`, the test shop). Off everywhere else, production included: there
 * the tree goes out by the command (`medusa:store-categories --apply`), on Balázs's yes, as a live shop write.
 */
export function storeCategoryProjectionAllowed(
  env: NodeJS.ProcessEnv,
): boolean {
  return env.MEDUSA_PROJECT_STORE_CATEGORIES === "true";
}

/** One whole-tree run of the projection; the answer is the line the log gets. */
export type StoreCategoryProjector = () => Promise<string>;

export const STORE_CATEGORY_PROJECTOR = Symbol("STORE_CATEGORY_PROJECTOR");
export const STORE_CATEGORY_PROJECTION_ENVIRONMENT = Symbol(
  "STORE_CATEGORY_PROJECTION_ENVIRONMENT",
);

/**
 * ONE RUN AT A TIME, AND ONE MORE AFTER IT (`RunOnSave`): the run plans from the shop's whole category list, so two at once could both
 * create the same new category. A failed run is logged, not thrown: the save is already stored, and the next save or the command
 * carries it out.
 */
@Injectable()
export class StoreCategoryProjectionTrigger {
  private readonly logger = new Logger("StoreCategoryProjection");
  private readonly runs: RunOnSave;

  constructor(
    @Inject(STORE_CATEGORY_PROJECTOR) project: StoreCategoryProjector,
    @Inject(STORE_CATEGORY_PROJECTION_ENVIRONMENT)
    private readonly environment: NodeJS.ProcessEnv,
  ) {
    this.runs = new RunOnSave(
      async () => this.logger.log(await project()),
      (error) =>
        this.logger.warn(
          `A kategóriafa vetítése mentés után elbukott: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }

  /** `off`: this environment does not project on save; `queued`: a run starts now, or after the one going. */
  request(): "off" | "queued" {
    if (!storeCategoryProjectionAllowed(this.environment)) return "off";
    this.runs.request();
    return "queued";
  }

  /** Resolves when no run is going, a follow-up run included (tests, and a clean shutdown). */
  idle(): Promise<void> {
    return this.runs.idle();
  }
}
