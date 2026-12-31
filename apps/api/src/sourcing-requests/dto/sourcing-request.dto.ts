import { Type } from "class-transformer";
import {
  SOURCING_ITEM_STATUSES,
  SOURCING_LOST_REASON_CHOICES,
  SOURCING_REQUEST_CHANNELS,
  SOURCING_TURNS,
  type SourcingItemStatus,
  type SourcingLostReason,
  type SourcingRequestChannel,
  type SourcingTurn,
} from "@acropora/types";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A whole gross forint price, up to a billion (the column holds twelve digits). */
const MAX_PRICE = 1_000_000_000;

/**
 * ONE ITEM. `null` clears a field on an edit; an absent field stays as it was. Which of product, description and
 * species must be there is the service's rule (a description or a species, a product brings its name).
 */
export class SourcingItemDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) productId?:
    string | null;
  @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @IsOptional() @IsString() @MaxLength(200) species?: string | null;
  @IsOptional() @IsString() @MaxLength(100) size?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(100_000) quantity?: number;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) supplierId?:
    string | null;
  @IsOptional() @IsString() @MaxLength(200) supplierName?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PRICE) purchasePrice?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PRICE) quotedPrice?: number | null;
  /** `YYYY-MM-DD` */
  @IsOptional() @Matches(DAY) expectedArrivalOn?: string | null;
}

/** The customer and the channel; on an edit every field is optional, `null` clears. */
export class SourcingHeaderDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) customerId?:
    string | null;
  @IsOptional() @IsString() @MaxLength(200) contactName?: string | null;
  @IsOptional() @IsString() @MaxLength(50) contactPhone?: string | null;
  @IsOptional() @IsEmail() @MaxLength(200) contactEmail?: string | null;
  @IsOptional()
  @IsIn([...SOURCING_REQUEST_CHANNELS])
  channel?: SourcingRequestChannel;
  /** when the customer asked; ISO time, the entry's time when absent */
  @IsOptional() @IsISO8601() receivedAt?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) ownerId?:
    string | null;
  @IsOptional() @IsString() @MaxLength(2000) note?: string | null;
}

/** The channel is required here; the service says so (a decorator cannot tighten an inherited optional field). */
export class CreateSourcingRequestDto extends SourcingHeaderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => SourcingItemDto)
  items!: SourcingItemDto[];
}

export class SourcingStatusDto {
  @IsIn([...SOURCING_ITEM_STATUSES]) status!: SourcingItemStatus;
  /** the status the screen showed: if it changed meanwhile, the answer is 409, not a jump from somewhere else */
  @IsIn([...SOURCING_ITEM_STATUSES]) fromStatus!: SourcingItemStatus;
  @IsOptional()
  /** a new closing chooses from the three Balázs named (22:24 UTC); the older values are only read */
  @IsIn([...SOURCING_LOST_REASON_CHOICES])
  lostReason?: SourcingLostReason;
  @IsOptional() @IsString() @MaxLength(1000) lostNote?: string;
  /** the price told to the customer, with the step that needs it (PRICE_GIVEN) */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PRICE) quotedPrice?: number;
  /** a remark for the log row */
  @IsOptional() @IsString() @MaxLength(2000) text?: string;
}

/** The items to merge into the one in the path (`sourcingMergeProblem`); a request holds at most 50 items. */
export class SourcingMergeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(49)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  itemIds!: string[];
}

export class SourcingNoteDto {
  @IsString() @MinLength(1) @MaxLength(2000) text!: string;
  @IsOptional()
  @IsIn([...SOURCING_REQUEST_CHANNELS])
  channel?: SourcingRequestChannel;
}

/** The filters the turn counts share with the list (the turn buttons count within the channel, owner and text). */
export class SourcingCountQueryDto {
  @IsOptional()
  @IsIn([...SOURCING_REQUEST_CHANNELS])
  channel?: SourcingRequestChannel;
  @IsOptional() @IsString() @MaxLength(100) ownerId?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class SourcingListQueryDto {
  /** whose turn it is (S2 design): the request's most urgent item */
  @IsOptional() @IsIn([...SOURCING_TURNS]) turn?: SourcingTurn;
  /** "1": only requests with an overdue or stale item, "0": only those without */
  @IsOptional() @IsIn(["1", "0", "true", "false"]) attention?: string;
  @IsOptional() @IsIn(["1", "0", "true", "false"]) open?: string;
  @IsOptional() @IsIn([...SOURCING_ITEM_STATUSES]) status?: SourcingItemStatus;
  @IsOptional()
  @IsIn([...SOURCING_REQUEST_CHANNELS])
  channel?: SourcingRequestChannel;
  @IsOptional() @IsString() @MaxLength(100) ownerId?: string;
  @IsOptional() @IsIn(["1", "true"]) overdue?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsString() @MaxLength(100) cursor?: string;
}
