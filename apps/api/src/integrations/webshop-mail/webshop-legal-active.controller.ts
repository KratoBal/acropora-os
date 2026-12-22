import { Controller, Get, UseGuards } from "@nestjs/common";
import {
  webshopLegalIsComplete,
  type WebshopLegalVersions,
} from "@acropora/types";

import { Public } from "../../auth/decorators/public.decorator.js";
import { WebshopLegalRepository } from "../../webshop-legal/webshop-legal.repository.js";
import { textsOf, versionsOf } from "../../webshop-legal/webshop-legal.view.js";
import { WebshopMailGuard } from "./webshop-mail.guard.js";

/**
 * THE VERSION THE LIVE CHECKOUT RECORDS (acrobot 77796, 2026-12-22): the OS holds which legal version is active, and the commerce reads it here (the service
 * token that guards the mail render endpoint), so activating a new version is a save in the OS and not a deploy of the shop. Read only. `version` is null when
 * none is marked; `complete` says the version's four texts and the company's lines are there (the commerce records an incomplete version at its own risk: its
 * confirmation would be held, see `webshopLegalSendRefusal`); `locked` says a confirmation has already gone out with it.
 */
@Controller("integrations/webshop-legal")
@Public()
@UseGuards(WebshopMailGuard)
export class WebshopLegalActiveController {
  constructor(private readonly legal: WebshopLegalRepository) {}

  @Get("active-version")
  async activeVersion(): Promise<{
    version: string | null;
    complete: boolean;
    locked: boolean;
  }> {
    const [rows, versionRows] = await Promise.all([
      this.legal.rows(),
      this.legal.versionRows(),
    ]);
    const active = versionRows.find((v) => v.active) ?? null;
    if (!active) return { version: null, complete: false, locked: false };
    const stored: WebshopLegalVersions = versionsOf(versionRows);
    return {
      version: active.id,
      complete: webshopLegalIsComplete(active.id, textsOf(rows), stored),
      locked: Boolean(active.firstUsedAt),
    };
  }
}
