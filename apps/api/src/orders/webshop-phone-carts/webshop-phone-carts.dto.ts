import {
  WEBSHOP_PHONE_CART_LIMITS as LIMITS,
  type WebshopPhoneCartAddress,
  type WebshopPhoneCartContactInput,
  type WebshopPhoneCartCreateInput,
  type WebshopPhoneCartItemInput,
} from "@acropora/types";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from "class-validator";

class PhoneCartAddressDto implements WebshopPhoneCartAddress {
  @IsString() @MaxLength(LIMITS.textMax) lastName!: string;
  @IsString() @MaxLength(LIMITS.textMax) firstName!: string;
  @IsString() @MaxLength(LIMITS.textMax) company!: string;
  @IsString() @MaxLength(20) postalCode!: string;
  @IsString() @MaxLength(LIMITS.textMax) city!: string;
  @IsString() @MaxLength(LIMITS.textMax) line1!: string;
  @IsString() @MaxLength(40) phone!: string;
  @IsString() @Length(2, 2) countryCode!: string;
}

export class PhoneCartItemDto implements WebshopPhoneCartItemInput {
  @IsString() @MinLength(1) @MaxLength(100) variantId!: string;
  @IsInt() @Min(1) @Max(LIMITS.quantityMax) quantity!: number;
}

/** 0 removes the line. */
export class PhoneCartLineDto {
  @IsInt() @Min(0) @Max(LIMITS.quantityMax) quantity!: number;
}

export class PhoneCartContactDto implements WebshopPhoneCartContactInput {
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(254)
  email!: string | null;

  @ValidateNested()
  @Type(() => PhoneCartAddressDto)
  address!: PhoneCartAddressDto;
}

export class PhoneCartCreateDto
  extends PhoneCartContactDto
  implements WebshopPhoneCartCreateInput
{
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(/^cus_[0-9A-Za-z]{1,96}$/)
  customerId!: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(LIMITS.itemsMax)
  @ValidateNested({ each: true })
  @Type(() => PhoneCartItemDto)
  items!: PhoneCartItemDto[];
}
