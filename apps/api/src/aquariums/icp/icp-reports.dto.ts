import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";
import { ICP_READ_STATUSES, type IcpReadStatus } from "@acropora/types";

export class IcpReportListQueryDto {
  @Type(() => Number) @IsInt() @Min(1) @IsOptional() page = 1;
  @Type(() => Number) @IsInt() @Min(10) @IsOptional() pageSize = 25;
  /** the aquarium's name, the analysis number or the sample number */
  @IsString() @IsOptional() search?: string;
  @IsString() @IsOptional() aquariumId?: string;
  @IsIn(ICP_READ_STATUSES) @IsOptional() status?: IcpReadStatus;
}

export class UpdateIcpLetterDto {
  @IsString() @MaxLength(10_000) text!: string;
  @IsISO8601() expectedUpdatedAt!: string;
}

export class ApproveIcpLetterDto {
  @IsISO8601() expectedUpdatedAt!: string;
}
