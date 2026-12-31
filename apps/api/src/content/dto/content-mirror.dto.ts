import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

import {
  MIRROR_CHANNELS,
  MIRROR_INPUT_STATES,
  type MirrorChannel,
  type MirrorInputState,
} from "../content-mirror.js";

/**
 * A TÜKÖR BEADÁSA (task tartalom-b-s2). Az `externalPostId` szűk mintára illeszkedik (a Facebook `oldal_poszt` azonosítója), mert ez a
 * kulcs: egy elgépelt azonosító új tükör-sort szülne. Egy kérés legfeljebb 100 tételt hordoz, de a JSON törzs alapértelmezett határa (100 KB)
 * miatt a behúzó kisebb csomagokat küld.
 */
export class ContentMirrorItemDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_.:-]{3,100}$/)
  externalPostId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(300)
  title!: string;

  /** A poszt szövege; hiányzik, ha a poszt szöveg nélküli (kép vagy link). */
  @IsOptional()
  @IsString()
  @MaxLength(65000)
  body?: string | null;

  /** A poszt linkje a külső felületen; csak https. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Matches(/^https:\/\//)
  externalUrl?: string | null;

  /**
   * A poszt képe a külső felületen (os-friss-a-boltbol); csak https. Az OS átmásolja a saját tárába (a Facebook címe lejár). Hiányzik: a
   * beküldő nem küldte, semmi nem változik; `null`: a posztnak nincs használható képe.
   */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Matches(/^https:\/\//)
  imageUrl?: string | null;

  @IsIn(MIRROR_INPUT_STATES)
  state!: MirrorInputState;

  /** A kiküldés ideje (SENT) vagy az ütemezett idő (SCHEDULED). */
  @IsISO8601({ strict: true })
  at!: string;
}

export class ContentMirrorDto {
  @IsIn(MIRROR_CHANNELS)
  channel!: MirrorChannel;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ContentMirrorItemDto)
  items!: ContentMirrorItemDto[];
}

/**
 * AZ ELTŰNT ÜTEMEZETT POSZTOK ELVETÉSE. A `complete` KÖTELEZŐ és kimondott: a hívó azt állítja, hogy az ütemezett posztok listáját VÉGIGJÁRTA
 * (a lapozó végéig). Hamis esetén a szerver nem csinál semmit. A `seenIds` az ütemezett posztok azonosítói, amiket a hívó látott.
 */
export class ContentMirrorReconcileDto {
  @IsIn(MIRROR_CHANNELS)
  channel!: MirrorChannel;

  @IsBoolean()
  complete!: boolean;

  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @Matches(/^[A-Za-z0-9_.:-]{3,100}$/, { each: true })
  seenIds!: string[];
}

/**
 * EGY PONTOS PÁR (S2b): egy eszköz, ami a tartalom azonosítóját és a Facebook-poszt azonosítóját is pontosan ismeri (például az, ami a posztot
 * ütemezte), megerősítés nélkül jelzi a párt. A tartalom azonosítója `cuid`.
 */
export class ContentMirrorPairDto {
  @IsString()
  @Matches(/^c[a-z0-9]{20,40}$/)
  contentId!: string;

  @IsIn(MIRROR_CHANNELS)
  channel!: MirrorChannel;

  @IsString()
  @Matches(/^[A-Za-z0-9_.:-]{3,100}$/)
  externalPostId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Matches(/^https:\/\//)
  externalUrl?: string | null;

  @IsIn(MIRROR_INPUT_STATES)
  state!: MirrorInputState;

  @IsISO8601({ strict: true })
  at!: string;
}
