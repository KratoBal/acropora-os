import { Controller, Get } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import {
  readDocumentMirror,
  summariseDocumentMirror,
  type MirrorSummary,
} from "./document-mirror-read.js";

/**
 * THE MIRROR CHECK OVER HTTP, READ ONLY (task t-20261205-mirror-check-vegpont; acrobot 66472). In production the command (`document-mirror-check.cli.js`)
 * needs a container command; this is the same answer in one call, for the check after a release.
 *
 *   - ADMIN only: `settings.manage`, which OWNER and ADMIN have and nobody else. The other roles get 403 from the permission guard.
 *   - GET, nothing written, no lock beyond a plain SELECT. The reading is `readDocumentMirror`, the SAME function the command calls.
 *   - The answer is the counts, the totals of every kind of difference and at most ten ids of each (`summariseDocumentMirror`): ids and field NAMES only,
 *     no file name, no hash, no size, no storage key.
 *   - A reading that fails is a 500, never "clean": a failed reading does not know whether there is a difference.
 */
@Controller("documents")
export class DocumentMirrorCheckController {
  @Get("mirror-check")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async mirrorCheck(): Promise<MirrorSummary> {
    return summariseDocumentMirror(await readDocumentMirror());
  }
}
