import { IsString, MaxLength } from "class-validator";

import { BARCODE_MAX_LENGTH } from "../../products/barcode.util.js";

export class AddInventoryCountLineBarcodeDto {
  // the same bound as the product page's add: parseBarcode normalises and validates, this only keeps junk out
  @IsString()
  @MaxLength(BARCODE_MAX_LENGTH * 2)
  code!: string;
}
