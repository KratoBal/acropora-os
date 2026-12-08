import { Injectable } from "@nestjs/common";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient } from "../immich.client.js";
import { mapLimited } from "../map-limited.js";
import { MediaShareService } from "../media-share.service.js";
import { httpFor } from "../mediatar.service.js";
import { MediaErasedRegistry } from "./media-erased.registry.js";
import {
  MediaErasureRepository,
  type ErasureCounts,
  type ErasureTask,
} from "./media-erasure.repository.js";

/** The person's step in Immich is due this long after the request; past it the task stands overdue on their list. */
export const ERASURE_IMMICH_STEP_MS = 72 * 60 * 60_000;
/** At most this many asks of the library at once. */
const LIBRARY_CONCURRENCY = 5;

/** What the request answers. */
export interface MediaErasureRequestView {
  id: string;
  reference: string;
  assetIds: string[];
  requestedAt: string;
  counts: ErasureCounts;
  linksRevoked: string[];
  linksFailed: string[];
  /** The step still a person's: deleting the pictures in Immich (force), by this moment. */
  immichStepDueAt: string;
}

/**
 * AN ERASURE REQUEST (task os-mediatar-eltunt-kepek, PR 3b; barracuda 69045, acrobot 69046 and 69051). A person asked for pictures of
 * them to be erased. At once, in the OS:
 * 1. The albums the pictures are in are read FIRST (after the erasure the gate answers none), so the album links can be found. A library
 *    that cannot answer stops the request before anything is written.
 * 2. One transaction (`MediaErasureRepository.erase`): the pictures on the erased list, everything the OS keeps of them deleted, the
 *    free text of the links that showed them emptied, one audit row. The library gate forgets its memory, so this process stops showing
 *    them at once (another one within ERASED_IDS_TTL_MS).
 * 3. Every live OS link that named a picture or showed an album one is in is REVOKED: the OS's key can neither take a picture out of
 *    an album nor out of a link (measured on stage, acrobot 69051), and a picture that went out cannot be taken back. Each link's maker
 *    gets a task saying why it is gone. A link the library would not revoke is written down and named on the requester's task.
 * 4. The requester gets the task that is still a person's: delete the pictures in Immich (force, past the trash), due in 72 hours.
 */
@Injectable()
export class MediaErasureService {
  constructor(
    private readonly client: ImmichClient,
    private readonly erased: MediaErasedRegistry,
    private readonly shares: MediaShareService,
    private readonly erasures: MediaErasureRepository,
  ) {}

  async request(
    input: { assetIds: readonly string[]; reference: string },
    userId: string,
    now: Date = new Date(),
  ): Promise<MediaErasureRequestView> {
    const assetIds = [...new Set(input.assetIds)].sort();
    const albumIds = [
      ...new Set(
        (
          await this.library(() =>
            mapLimited(assetIds, LIBRARY_CONCURRENCY, (id) =>
              this.client.albumsOfAsset(id),
            ),
          )
        ).flat(),
      ),
    ];
    const { requestId, counts, linksToRevoke } = await this.erasures.erase({
      reference: input.reference,
      assetIds,
      albumIds,
      requestedById: userId,
      at: now,
    });
    this.erased.forget();

    const revoked: string[] = [];
    const failed: string[] = [];
    for (const link of linksToRevoke) {
      try {
        await this.shares.revoke(link.id, userId);
        revoked.push(link.id);
      } catch {
        // the library would not revoke it (down, not set up): the requester's task names it, and the link is tried again by hand
        failed.push(link.id);
      }
    }
    await this.erasures.recordLinks(requestId, revoked, failed);

    const due = new Date(now.getTime() + ERASURE_IMMICH_STEP_MS);
    const tasks: ErasureTask[] = [
      {
        title: `Mediatár törlési kérés (${input.reference}): ${assetIds.length} kép törlése az Immichben`,
        description: [
          `A kérésre (${input.reference}) a képeket az OS-ből már töröltük, és az OS többé nem mutatja őket. Ami még a te lépésed: töröld őket az Immichben is, véglegesen (a lomtáron túl, force).`,
          `Az Immich-azonosítók: ${assetIds.join(", ")}`,
          ...(failed.length > 0
            ? [
                `Ezeket a megosztó linkeket a könyvtár nem engedte visszavonni, vond vissza kézzel: ${failed.join(", ")}`,
              ]
            : []),
          "Ha kész, jelöld a kérést elvégzettnek: a rendszer visszaméri, hogy a képek tényleg eltűntek-e.",
        ].join("\n\n"),
        sourceRef: `erasure:${requestId}`,
        assigneeId: userId,
        createdById: userId,
        dueAt: due,
      },
      ...linksToRevoke
        .filter((link) => revoked.includes(link.id) && link.createdById)
        .map((link): ErasureTask => ({
          title: "Egy megosztó linkedet visszavontuk (törlési kérés)",
          description:
            "A link egy olyan képet mutatott, amelyet egy személy kérésére töröltünk, ezért a linket visszavontuk. Ha a többi képet újra meg akarod osztani, készíts új linket.",
          sourceRef: `erasure-link:${link.id}`,
          assigneeId: link.createdById!,
          createdById: userId,
        })),
    ];
    await this.erasures.createTasks(tasks);
    return {
      id: requestId,
      reference: input.reference,
      assetIds,
      requestedAt: now.toISOString(),
      counts,
      linksRevoked: revoked,
      linksFailed: failed,
      immichStepDueAt: due.toISOString(),
    };
  }

  private async library<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
  }
}
