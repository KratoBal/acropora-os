import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from "class-validator";

/** Az "Esedékes karbantartások" lista szűrői (kártya c8f4ec0c): fajta, partner, helyszín (a hely alegységeivel), és hány napon belüli esedékességet is mutasson. */
export class MaintenanceDueQueryDto {
  @IsIn(["PREVENTIVE", "GENERAL"]) @IsOptional() kind?:
    "PREVENTIVE" | "GENERAL";
  @IsString() @IsOptional() customerId?: string;
  @IsString() @IsOptional() departmentId?: string;
  /** 0 = csak a mai és a lejárt esedékesség; a közelgők is: legfeljebb 365 nap. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  @IsOptional()
  withinDays?: number;
}
