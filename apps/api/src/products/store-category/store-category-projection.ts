import { Inject, Injectable, Logger } from "@nestjs/common";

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
 * ONE RUN AT A TIME, AND ONE MORE AFTER IT. A save asks for a run and gets its answer at once: the run plans from the shop's whole
 * category list, so two at once could both create the same new category. A request while a run goes marks one more run, which starts
 * when this one ends and sees every save made meanwhile; ten saves during one run make one more run, not ten. A failed run is
 * logged, not thrown: the save is already stored, and the next save or the command carries it out.
 */
@Injectable()
export class StoreCategoryProjectionTrigger {
  private readonly logger = new Logger("StoreCategoryProjection");
  private running: Promise<void> | null = null;
  private again = false;

  constructor(
    @Inject(STORE_CATEGORY_PROJECTOR)
    private readonly project: StoreCategoryProjector,
    @Inject(STORE_CATEGORY_PROJECTION_ENVIRONMENT)
    private readonly environment: NodeJS.ProcessEnv,
  ) {}

  /** `off`: this environment does not project on save; `queued`: a run starts now, or after the one going. */
  request(): "off" | "queued" {
    if (!storeCategoryProjectionAllowed(this.environment)) return "off";
    if (this.running) {
      this.again = true;
      return "queued";
    }
    this.start();
    return "queued";
  }

  // one run; a request that came while it went starts the next one here, after `running` is cleared, so none is lost
  private start(): void {
    this.again = false;
    this.running = this.runOnce().finally(() => {
      this.running = null;
      if (this.again) this.start();
    });
  }

  /** Resolves when no run is going, a follow-up run included (tests, and a clean shutdown). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private async runOnce(): Promise<void> {
    try {
      this.logger.log(await this.project());
    } catch (error) {
      this.logger.warn(
        `A kategóriafa vetítése mentés után elbukott: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
