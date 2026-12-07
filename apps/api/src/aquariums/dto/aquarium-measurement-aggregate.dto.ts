import { Type } from "class-transformer";
import { IsIn, IsNumber, IsOptional, Max, Min } from "class-validator";
import {
  AQUARIUM_AGGREGATE_SOURCES,
  AQUARIUM_AGGREGATE_WATER_TYPES,
  AQUARIUM_MEASUREMENT_PARAMETERS,
  type AquariumAggregateSource,
  type AquariumAggregateWaterType,
  type AquariumMeasurementParameterCode,
} from "@acropora/types";

/** A `GET /aquariums/measurement-aggregate` lekérdezése (task os-vizmeres-osszesites). Minden szám korlátos, hogy a lekérdezés ne lehessen visszaélés. */
export class AquariumMeasurementAggregateQueryDto {
  @IsIn(AQUARIUM_MEASUREMENT_PARAMETERS.map((p) => p.code))
  parameter!: AquariumMeasurementParameterCode;

  /** A mérés forrása szerinti szűrő (barracuda 68413, 13a); hiányában ALL. */
  @IsOptional()
  @IsIn(AQUARIUM_AGGREGATE_SOURCES)
  source?: AquariumAggregateSource;

  /** Hiányában TENGERI (a célsáv csak arra van meghatározva). */
  @IsOptional()
  @IsIn(AQUARIUM_AGGREGATE_WATER_TYPES)
  waterType?: AquariumAggregateWaterType;

  /** A sáv-szélesség (barracuda 68413, 14): KÖTELEZŐ, hogy a hívó a célsáv határát oszlophatárra tehesse (a 10-es is). */
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  @Max(10000)
  binWidth!: number;

  /** A hihető tartomány alsó és felső vége: a kalciumnál van alapértelmezés (100-800), minden más paraméternél KÖTELEZŐ megadni. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-1000000)
  @Max(1000000)
  min?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-1000000)
  @Max(1000000)
  max?: number;

  /** Ez alatti értékek egy nyitott alsó sávba mennek. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-1000000)
  @Max(1000000)
  tailBelow?: number;

  /** Ez és afeletti értékek egy nyitott felső sávba mennek. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-1000000)
  @Max(1000000)
  tailAbove?: number;
}
