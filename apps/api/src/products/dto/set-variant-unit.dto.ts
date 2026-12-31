import { IsString, Matches, MaxLength } from "class-validator";

/**
 * A VÁLTOZAT MÉRTÉKEGYSÉGE (kártya 94f8e5d0, acrobot 71040): csak az OS-ben felvett terméken, és csak készlet nélkül; a felvételkor ez volt az egyetlen alkalom (a létrehozó
 * `unit` mezője). Nem üres, legfeljebb 16 karakter, mint a létrehozásnál.
 */
export class SetVariantUnitDto {
  @IsString()
  @Matches(/\S/, { message: "A mértékegység nem lehet üres." })
  @MaxLength(16, { message: "A mértékegység legfeljebb 16 karakter." })
  unit!: string;
}
