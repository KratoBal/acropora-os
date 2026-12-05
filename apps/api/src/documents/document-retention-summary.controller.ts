import { Controller, ForbiddenException, Get, Query } from "@nestjs/common";
import { prisma } from "@acropora/database";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { expiredAttachmentCandidates } from "./attachment-retention.js";
import { fetchRetentionRows } from "./document-retention-dry-run.cli.js";
import {
  retentionSummary,
  type RetentionSummary,
} from "./document-retention-summary.js";

/** At most this many ids in one `?ids=` lookup. */
const LOOKUP_MAX = 50;

/**
 * THE RETENTION DRY RUN, READ BACK (task t-20261205-dokumodell-torlo; acrobot 66450). READ ONLY: it runs the same dry run as
 * `documents:retention-cleanup` and returns the summary (`document-retention-summary.ts`). There is no write in this controller and no
 * switch: a removal is the command's, behind `--apply` and `DOCUMENT_RETENTION_APPLY=1`, and nothing here reaches it.
 *
 * `SETTINGS_MANAGE` (OWNER and ADMIN), and only an internal account: a partner or supplier binding is refused, as on the other
 * administrator-only paths. The answer names ids and sizes, never a file name.
 */
@Controller("documents/retention")
export class DocumentRetentionSummaryController {
  @Get("dry-run")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async dryRun(
    @CurrentUser() user: AuthenticatedUser,
    @Query("ids") ids?: string,
  ): Promise<RetentionSummary> {
    if (user.customerId || user.supplierId)
      throw new ForbiddenException(
        "A megőrzési összesítő csak belső adminisztrátornak érhető el.",
      );
    const lookup = (ids ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
      .slice(0, LOOKUP_MAX);
    const now = new Date();
    const [rows, attachments] = await Promise.all([
      fetchRetentionRows(),
      expiredAttachmentCandidates(prisma, now),
    ]);
    return retentionSummary(rows, attachments, now, lookup);
  }
}
