import { IsNotEmpty, IsString, MaxLength } from "class-validator";

export class PosCustomerLookupQueryDto {
  /** A vevőszám (a QR ugyanezt hordozza): kis- és nagybetű nélkül keresett. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  number!: string;
}
