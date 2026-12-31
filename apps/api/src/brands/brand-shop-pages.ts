import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { BrandShopPage } from "@acropora/types";

import {
  BRAND_PAGE_REFERENCE,
  brandShopPage,
  carryBrandPages,
  describeBrandPages,
  PRODUCT_FOR_BRAND_PAGE,
  type BrandPagesDatabase,
  type BrandPagesReport,
} from "../integrations/medusa/medusa-brand-pages.js";
import {
  medusaClientForProjection,
  storedCredentialProvider,
} from "../integrations/medusa/medusa-projection.credentials.js";
import { prismaRedirectSource } from "../integrations/medusa/medusa-redirect.cli.js";
import {
  describeRedirectProjection,
  projectRedirectsInRound,
  projectUrlRedirects,
  type RedirectProjectionOutcome,
} from "../integrations/medusa/medusa-redirect-projection.js";
import { RunOnSave } from "../integrations/medusa/run-on-save.js";

export interface BrandShopPagesDeps {
  environment: NodeJS.ProcessEnv;
  carry: () => Promise<BrandPagesReport>;
  redirects: () => Promise<RedirectProjectionOutcome>;
}

export const BRAND_SHOP_PAGES_DEPS = Symbol("BRAND_SHOP_PAGES_DEPS");

/**
 * A SAVED BRAND TO THE SHOP, AND WHERE IT STANDS (card 5f75af52). The save asks for a run and is answered at once; the run takes every
 * waiting brand (`carryBrandPages`), and what it could not take the projection round takes later. On where the round is on: a save sends
 * nothing the round would not.
 *
 * A MOVED ADDRESS TAKES ITS REDIRECT ALONG. The record's new address is live a moment after the save, and the old one is gone with it: until the redirect
 * list arrives, a link to the old address would meet a 404, which was the wait for the next round. The list goes after the pages, and not when a page did
 * not get out: then the old address still works, and a redirect would send it to one that does not.
 */
@Injectable()
export class BrandShopPages {
  private readonly logger = new Logger("BrandShopPages");
  private readonly environment: NodeJS.ProcessEnv;
  private readonly runs: RunOnSave;
  private addressMoved = false;

  constructor(
    @Optional() @Inject(BRAND_SHOP_PAGES_DEPS) deps?: BrandShopPagesDeps,
  ) {
    this.environment = deps?.environment ?? process.env;
    const connect = () =>
      medusaClientForProjection(storedCredentialProvider(), {
        stdout: () => undefined,
        stderr: (line) => this.logger.warn(line.trimEnd()),
      });
    const carry =
      deps?.carry ??
      (() => carryBrandPages(prisma as unknown as BrandPagesDatabase, connect));
    const redirects =
      deps?.redirects ??
      (async () =>
        projectUrlRedirects(await connect(), prismaRedirectSource, true));
    this.runs = new RunOnSave(
      async () => {
        const moved = this.addressMoved;
        this.addressMoved = false;
        const report = await carry();
        if (report.failed) this.logger.warn(describeBrandPages(report));
        else if (report.waiting) this.logger.log(describeBrandPages(report));
        if (
          moved &&
          !report.failed &&
          projectRedirectsInRound(this.environment)
        )
          this.logger.log(describeRedirectProjection(await redirects()));
      },
      (error) =>
        this.logger.warn(
          `A márkaoldal kivitele mentés után elbukott, a vetítés köre pótolja: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }

  private get on(): boolean {
    return this.environment.MEDUSA_PROJECTION_SCHEDULE_ENABLED === "true";
  }

  carry(addressMoved = false): void {
    if (!this.on) return;
    this.addressMoved ||= addressMoved;
    this.runs.request();
  }

  async of(brand: {
    id: string;
    isActive: boolean;
    archivedAt?: string;
    updatedAt: string;
  }): Promise<BrandShopPage> {
    const [reference, product] = this.on
      ? await Promise.all([
          prisma.externalReference.findUnique({
            where: {
              system_entityType_entityId: {
                ...BRAND_PAGE_REFERENCE,
                entityId: brand.id,
              },
            },
            select: { lastSyncedAt: true, metadata: true },
          }),
          prisma.product.findFirst({
            where: { brandId: brand.id, ...PRODUCT_FOR_BRAND_PAGE },
            select: { id: true },
          }),
        ])
      : [null, null];
    return brandShopPage(
      this.on,
      {
        isActive: brand.isActive,
        archivedAt: brand.archivedAt ? new Date(brand.archivedAt) : null,
        updatedAt: new Date(brand.updatedAt),
      },
      product !== null,
      reference,
    );
  }

  /** Resolves when no run is going (tests, and a clean shutdown). */
  idle(): Promise<void> {
    return this.runs.idle();
  }
}
