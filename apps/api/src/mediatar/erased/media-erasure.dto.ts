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
 * AN ERASURE REQUEST (os-mediatar-eltunt-kepek PR 3b): the library ids of the pictures, and a short reference to the person's request.
 * The reference is a closed pattern (a ticket or letter id), so a name cannot slip in (barracuda 69045).
 */
export class MediaErasureRequestDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ERASURE_MAX_ASSETS)
  @IsUUID("all", { each: true })
  assetIds!: string[];

  @IsString()
  @Matches(/^[A-Za-z0-9._/-]{1,40}$/, {
    message:
      "reference is a short id of the request (letters, digits, . _ / -, at most 40), never a name",
  })
  reference!: string;
}
