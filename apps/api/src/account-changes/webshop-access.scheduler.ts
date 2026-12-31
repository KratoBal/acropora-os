import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from "@nestjs/common";

import {
  type MedusaAdminAccess,
  type MedusaAdminClient,
  medusaClientFromEnvironment,
} from "../integrations/medusa/medusa-admin.client.js";
import { MedusaCredentialProvider } from "../integrations/medusa/medusa-credential.provider.js";
import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import { AdminNoticeService } from "./admin-notice.service.js";
import { isNight } from "./night.js";

/** Every quarter of an hour, the first one two minutes after start. */
export const WEBSHOP_ACCESS_INTERVAL_MS = 15 * 60_000;
export const WEBSHOP_ACCESS_STARTUP_DELAY_MS = 2 * 60_000;
/** Unreadable for this long: said once, or the silence would pass for "nothing new". */
export const WEBSHOP_ACCESS_BLIND_MS = 60 * 60_000;

export interface WebshopAccessRun {
  outcome: "IDLE" | "BASELINE" | "NEW" | "WAITING" | "UNREADABLE" | "FAILED";
  /** accounts and keys nobody has been told about yet */
  fresh: number;
  reached: number;
}

const line = ({ kind, id, name }: MedusaAdminAccess) =>
  `${kind === "account" ? "Admin fiók" : "Titkos kulcs"}: ${name}, azonosító ..${id.slice(-6)}`;

/**
 * THE WEBSHOP'S OWN ADMINS AND SECRET KEYS (task t-20261231-os-fiok-jelzes): a new one is told to the owners and the admins of the OS. The shop
 * itself tells nobody, and whoever has one of these reads and changes every order. Read with the OS's own key, so it does not depend on the
 * shop's admin screen being open.
 *
 * THE BASELINE IS WHAT WAS TOLD: the notification log keeps every account and key somebody has been told about. When it knows none of today's,
 * this is the first look, and the notice lists all of them: a stranger who is there already must be seen too.
 *
 * AT NIGHT (`night.ts`) a new account or key is told at once, and so is an hour of the shop refusing our key: somebody may have revoked it, and
 * from then on we see nothing. The first list, any other failure to read the shop, and that it can be read again, wait for eight.
 *
 * OUR OWN KEY REPLACEMENT is told like any other new key, on purpose.
 */
@Injectable()
export class WebshopAccessScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebshopAccessScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private blindSince: number | null = null;
  private blindTold = false;
  /** since when every reading has been refused by the shop for our key */
  private refusedSince: number | null = null;
  /** told apart from `blindTold`: that the shop cannot be read does not say that our key may be revoked */
  private refusedTold = false;
  now: () => Date = () => new Date();

  constructor(
    private readonly credentials: MedusaCredentialProvider,
    private readonly admins: AdminNoticeService,
    private readonly log: NotificationLogRepository,
    @Optional()
    private readonly clientFactory: (
      apiKey: string,
    ) => Pick<
      MedusaAdminClient,
      "listAdminAccess"
    > = medusaClientFromEnvironment,
  ) {}

  onModuleInit(): void {
    this.schedule(WEBSHOP_ACCESS_STARTUP_DELAY_MS);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async runOnce(): Promise<WebshopAccessRun> {
    try {
      let access: MedusaAdminAccess[];
      try {
        const { apiKey } = await this.credentials.resolve();
        access = await this.clientFactory(apiKey).listAdminAccess();
      } catch (error) {
        return await this.unreadable(error);
      }
      await this.readable();

      const told = await this.log.accessNoticesTold(
        "WebshopAccess",
        access.map(({ id }) => id),
      );
      const fresh = access.filter(({ id }) => !told.has(id));
      if (fresh.length === 0) return { outcome: "IDLE", fresh: 0, reached: 0 };

      const first = told.size === 0;
      if (first && isNight(this.now()))
        return { outcome: "WAITING", fresh: fresh.length, reached: 0 };
      const accounts = access.filter(({ kind }) => kind === "account").length;
      const { reached } = await this.admins.tell({
        subjects: fresh.map(({ id }) => ({ type: "WebshopAccess", id })),
        title: first
          ? "A webshop hozzáféréseinek figyelése elindult"
          : "Új hozzáférés a webshophoz",
        body: [
          ...(first
            ? [
                `Mostantól minden új admin fiókról és titkos kulcsról jön értesítés. Ma ${accounts} admin fiók és ${access.length - accounts} titkos kulcs van. Ha valamelyiket nem ismeritek, szóljatok:`,
              ]
            : []),
          ...fresh.map(line),
        ].join("\n"),
      });
      // ids only: the name of an account is an e-mail address
      this.logger[reached > 0 ? "log" : "warn"](
        `Webshop access: ${first ? "baseline" : "new"}, ${reached} reached: ${fresh.map(({ id }) => id).join(" ")}`,
      );
      return {
        outcome: first ? "BASELINE" : "NEW",
        fresh: fresh.length,
        reached,
      };
    } catch (error) {
      // the next run tries again. Only the kind: an error's text can quote an answer or a value
      this.logger.error(
        `Webshop access check failed: ${error instanceof Error ? error.name : "UNKNOWN"}`,
      );
      return { outcome: "FAILED", fresh: 0, reached: 0 };
    }
  }

  private async unreadable(error: unknown): Promise<WebshopAccessRun> {
    const now = this.now().getTime();
    this.blindSince ??= now;
    const code =
      error instanceof Error && "status" in error ? error.status : null;
    this.refusedSince = code === 401 ? (this.refusedSince ?? now) : null;
    const refused =
      this.refusedSince !== null &&
      now - this.refusedSince >= WEBSHOP_ACCESS_BLIND_MS;
    const status = code === null ? "" : ` ${String(code)}`;
    this.logger.warn(
      `Webshop access not readable: ${error instanceof Error ? error.name : "UNKNOWN"}${status}`,
    );
    let reached = 0;
    if (
      refused
        ? !this.refusedTold
        : !this.blindTold &&
          now - this.blindSince >= WEBSHOP_ACCESS_BLIND_MS &&
          !isNight(this.now())
    ) {
      ({ reached } = await this.admins.tell({
        subjects: [],
        title: "A webshop hozzáférései nem ellenőrizhetők",
        body: `${
          refused
            ? "A webshop legalább egy órája elutasítja az OS kulcsát: lehet, hogy valaki visszavonta."
            : "Az OS legalább egy órája nem tudja elolvasni a webshop admin fiókjait és titkos kulcsait."
        } Amíg ez így van, egy új fiókról vagy kulcsról nem jön értesítés. Ellenőrizd a Beállítások, Medusa kapcsolat lapot.`,
      }));
      if (reached > 0) {
        this.blindTold = true;
        this.refusedTold = refused;
      }
    }
    return { outcome: "UNREADABLE", fresh: 0, reached };
  }

  private async readable(): Promise<void> {
    this.blindSince = null;
    this.refusedSince = null;
    this.refusedTold = false;
    if (!this.blindTold || isNight(this.now())) return;
    this.blindTold = false;
    await this.admins.tell({
      subjects: [],
      title: "A webshop hozzáférései újra ellenőrizhetők",
      body: "Az OS megint el tudja olvasni a webshop admin fiókjait és titkos kulcsait. Ha közben új került közéjük, arról külön értesítés jön.",
    });
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => {
        if (!this.stopped) this.schedule(WEBSHOP_ACCESS_INTERVAL_MS);
      });
    }, delayMs);
    this.timer.unref();
  }
}
