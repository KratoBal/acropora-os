import {
  WEBSHOP_CUSTOM_LINE_QUANTITY_MAX,
  WEBSHOP_LINE_PRICE_MAX,
  WEBSHOP_LINE_PRICE_MIN,
  type WebshopOrderCustomLineAdd,
  type WebshopOrderLineAdd,
  type WebshopOrderLineEdit,
} from "@acropora/types";
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";

/** Egy tételművelet törzse; a `kind` dönti el, mi kötelező. */
export class WebshopOrderLineEditDto {
  @IsIn(["quantity", "remove", "replace", "price"])
  kind!: WebshopOrderLineEdit["kind"];

  @ValidateIf(
    (body: WebshopOrderLineEditDto) =>
      body.kind === "quantity" || body.kind === "replace",
  )
  @IsInt()
  @Min(1)
  quantity?: number;

  @ValidateIf((body: WebshopOrderLineEditDto) => body.kind === "replace")
  @IsString()
  @MinLength(1)
  variantId?: string;

  @ValidateIf((body: WebshopOrderLineEditDto) => body.kind === "price")
  @IsInt()
  @Min(WEBSHOP_LINE_PRICE_MIN)
  @Max(WEBSHOP_LINE_PRICE_MAX)
  unitPrice?: number;

  @IsOptional()
  @IsInt()
  version?: number;
}

/** One more product on the order; the price is whole forints, gross. */
export class WebshopOrderLineAddDto implements WebshopOrderLineAdd {
  @IsString()
  @MinLength(1)
  variantId!: string;

  @IsInt()
  @Min(1)
  quantity!: number;

  @IsInt()
  @Min(WEBSHOP_LINE_PRICE_MIN)
  @Max(WEBSHOP_LINE_PRICE_MAX)
  unitPrice!: number;

  @IsOptional()
  @IsInt()
  version?: number;
}

export class WebshopOrderCustomLineAddDto implements WebshopOrderCustomLineAdd {
  @IsUUID()
  requestId!: string;

  @IsString()
  @MaxLength(200)
  title!: string;

  @IsInt()
  @Min(1)
  @Max(WEBSHOP_CUSTOM_LINE_QUANTITY_MAX)
  quantity!: number;

  @IsInt()
  @Min(WEBSHOP_LINE_PRICE_MIN)
  @Max(WEBSHOP_LINE_PRICE_MAX)
  unitPrice!: number;

  @IsNumber()
  @Min(0)
  expectedTotal!: number;
}

/** A validált törzs a művelet alakjára. */
export function lineEditOf(
  body: WebshopOrderLineEditDto,
): WebshopOrderLineEdit {
  if (body.kind === "remove") return { kind: "remove" };
  if (body.kind === "replace")
    return {
      kind: "replace",
      variantId: body.variantId!,
      quantity: body.quantity!,
    };
  if (body.kind === "price")
    return { kind: "price", unitPrice: body.unitPrice!, version: body.version };
  return { kind: "quantity", quantity: body.quantity! };
}
