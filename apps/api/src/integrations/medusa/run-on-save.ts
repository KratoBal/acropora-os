/**
 * ONE RUN AT A TIME, AND ONE MORE AFTER IT, for the projections a save starts. A save asks for a run and gets its answer at once. A
 * request while a run goes marks one more run, which starts when this one ends and sees every save made meanwhile; ten saves during one
 * run make one more run, not ten. A failed run is handed to `failed`, not thrown: the save is already stored.
 */
export class RunOnSave {
  private running: Promise<void> | null = null;
  private again = false;

  constructor(
    private readonly run: () => Promise<void>,
    private readonly failed: (error: unknown) => void,
  ) {}

  request(): void {
    if (this.running) this.again = true;
    else this.start();
  }

  // one run; a request that came while it went starts the next one here, after `running` is cleared, so none is lost
  private start(): void {
    this.again = false;
    this.running = this.runOnce().finally(() => {
      this.running = null;
      if (this.again) this.start();
    });
  }

  private async runOnce(): Promise<void> {
    try {
      await this.run();
    } catch (error) {
      this.failed(error);
    }
  }

  /** Resolves when no run is going, a follow-up run included (tests, and a clean shutdown). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }
}
