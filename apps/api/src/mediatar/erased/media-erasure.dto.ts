import { MEDIA_ERASURE_REFERENCE_PATTERN } from "@acropora/types";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsString,
  IsUUID,
  Matches,
} from "class-validator";

/** At most this many pictures one request erases. */
export const ERASURE_MAX_ASSETS = 50;

/**
 * THE PICTURES OF AN ERASURE, BEFORE IT (card e3c2977b, barracuda 69298): the library ids to show to the person who erases. The request
 * itself carries the same ids, so a typed id that names another picture is caught on the preview, not after the erasure.
 */
export class MediaErasurePreviewDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ERASURE_MAX_ASSETS)
  @IsUUID("all", { each: true })
  assetIds!: string[];
}

/**
 * AN ERASURE REQUEST (os-mediatar-eltunt-kepek PR 3b): the library ids of the pictures, and a short reference to the person's request.
 * The reference is a ticket or date id (`MEDIA_ERASURE_REFERENCE_PATTERN`, card 20c3dbe9): a name is unlikely to fit, not impossible.
 * The `confirmHash` is the one the preview answered for these pictures (card e3c2977b): the request goes only for pictures that were
 * shown as they are now.
 */
export class MediaErasureRequestDto extends MediaErasurePreviewDto {
  @IsString()
  @Matches(MEDIA_ERASURE_REFERENCE_PATTERN, {
    message:
      "reference is a ticket or date id (an optional upper-case prefix and a dash, then digits with . / -; at most 40), never a name",
  })
  reference!: string;

  @IsString()
  @Matches(/^[0-9a-f]{64}$/, {
    message: "confirmHash is the hash the preview answered for these pictures",
  })
  confirmHash!: string;
}
