import { BadRequestException, Injectable } from "@nestjs/common";
import {
  AQUARIUM_AGGREGATE_WINDOW_MONTHS,
  AQUARIUM_MEASUREMENT_TARGET_RANGE,
  aquariumMeasurementParameter,
  type AquariumMeasurementAggregate,
  type AquariumMeasurementParameterCode,
} from "@acropora/types";

import { aggregateMeasurements } from "./aquarium-measurement-aggregate.js";
import { AquariumMeasurementAggregateRepository } from "./aquarium-measurement-aggregate.repository.js";
import type { AquariumMeasurementAggregateQueryDto } from "./dto/aquarium-measurement-aggregate.dto.js";

/**
 * A HIHETŐ TARTOMÁNY ALAPÉRTELMEZÉSE: CSAK A KALCIUMNÁL VAN, mert azt hagyta jóvá az epizód (100-800 mg/l, Balázs 2026-12-07: az ezen kívüli
 * érték elírás vagy más mértékegység). Más paraméterre tartományt NEM találunk ki: a hívó adja meg (`min` és `max`), különben 400.
 */
export const DEFAULT_PLAUSIBLE_RANGE: Partial<
  Record<AquariumMeasurementParameterCode, { min: number; max: number }>
> = { KALCIUM: { min: 100, max: 800 } };

const bad = (message: string, code: string) =>
  new BadRequestException({ message, code });

@Injectable()
export class AquariumMeasurementAggregateService {
  constructor(
    private readonly repository: AquariumMeasurementAggregateRepository,
  ) {}

  async aggregate(
    query: AquariumMeasurementAggregateQueryDto,
    now: Date = new Date(),
  ): Promise<AquariumMeasurementAggregate> {
    const parameter = aquariumMeasurementParameter(query.parameter);
    const supplied = query.min !== undefined || query.max !== undefined;
    const plausible = supplied
      ? { min: query.min, max: query.max }
      : DEFAULT_PLAUSIBLE_RANGE[query.parameter];
    if (
      !plausible ||
      plausible.min === undefined ||
      plausible.max === undefined
    )
      throw bad(
        `a ${query.parameter} paraméterhez nincs alapértelmezett hihető tartomány: add meg a min és a max értéket`,
        "plausible_range_required",
      );
    if (plausible.min >= plausible.max)
      throw bad("a min kisebb legyen, mint a max", "invalid_query");
    if (
      query.tailBelow !== undefined &&
      query.tailAbove !== undefined &&
      query.tailBelow >= query.tailAbove
    )
      throw bad("a tailBelow kisebb legyen, mint a tailAbove", "invalid_query");

    const waterType = query.waterType ?? "TENGERI";
    const source = query.source ?? "ALL";
    // a célsáv csak a tengeri vízre van meghatározva (aquarium-management.ts), tehát édesvíznél nincs célsáv-arány
    const target =
      waterType === "TENGERI"
        ? (AQUARIUM_MEASUREMENT_TARGET_RANGE[query.parameter] ?? null)
        : null;
    // a Prisma időbélyege UTC-ben tárolt, időzóna nélküli: az ablak határa is UTC
    const since = new Date(now);
    since.setUTCMonth(since.getUTCMonth() - AQUARIUM_AGGREGATE_WINDOW_MONTHS);

    const values = await this.repository.latestPerAquarium({
      parameter: query.parameter,
      unit: parameter.unit,
      waterType,
      source,
      since,
    });
    const result = aggregateMeasurements({
      values,
      plausible: { min: plausible.min, max: plausible.max },
      target,
      binWidth: query.binWidth,
      tailBelow: query.tailBelow,
      tailAbove: query.tailAbove,
    });
    if (!result.available) return result;
    return {
      ...result,
      parameter: query.parameter,
      unit: parameter.unit,
      waterType,
      source,
      windowMonths: AQUARIUM_AGGREGATE_WINDOW_MONTHS,
    };
  }
}
