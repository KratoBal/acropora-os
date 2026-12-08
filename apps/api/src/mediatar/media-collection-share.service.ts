import { BadRequestException, Injectable } from "@nestjs/common";
import {
  MEDIA_SHARE_MAX_ASSETS,
  type MediaCollectionShareInput,
  type MediaShareLinkView,
} from "@acropora/types";

import { MediaCollectionService } from "./media-collection.service.js";
import { MediaShareService } from "./media-share.service.js";

/**
 * SHARING A COLLECTION (card 93949ded): a link made from a collection's pictures AT THIS MOMENT. The link is the picture link of
 * `MediaShareService` (same expiry rule, same refusal of a downloadable link, same log, same library check), made from the ids the
 * collection's one engine gives; this class only decides WHICH pictures and whether the collection may be shared at all:
 *
 *   - empty: 400 `collection_empty`; over `MEDIA_SHARE_MAX_ASSETS`: 400 `collection_too_large` (a link names at most that many pictures);
 *   - a SNAPSHOT: the link does not follow the collection. A picture put into it later is not on the link; a picture taken out of it later
 *     stays on the link until it expires or is revoked.
 */
@Injectable()
export class MediaCollectionShareService {
  constructor(
    private readonly collections: MediaCollectionService,
    private readonly shares: MediaShareService,
  ) {}

  async share(
    collectionId: string,
    input: MediaCollectionShareInput,
    userId: string,
  ): Promise<MediaShareLinkView> {
    const members = await this.collections.memberIds(
      collectionId,
      MEDIA_SHARE_MAX_ASSETS + 1,
    );
    if (members.total === 0)
      throw new BadRequestException({
        message: "the collection has no picture to share",
        code: "collection_empty",
      });
    if (members.total > MEDIA_SHARE_MAX_ASSETS)
      throw new BadRequestException({
        message: `the collection has ${members.total} pictures: a link names at most ${MEDIA_SHARE_MAX_ASSETS}`,
        code: "collection_too_large",
      });
    return this.shares.createFromCollection(
      { id: members.id, name: members.name },
      members.ids,
      input,
      userId,
    );
  }
}
