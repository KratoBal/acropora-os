import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";
import type {
  AquariumAggregateSource,
  AquariumAggregateWaterType,
} from "@acropora/types";

/** A ReefClub kézi mérésének `source` értéke (`reefclub-aquariums.service.ts`); a spec azonosságot ellenőriz. A modulok közti körkörös import miatt másolat. */
export const REEFCLUB_MANUAL_SOURCE_VALUE = "REEFCLUB_MANUAL";

export interface LatestValue {
  value: number;
  manual: boolean;
}

/**
 * A LEGUTÓBBI ÉRTÉK AKVÁRIUMONKÉNT, AZONOSÍTÓ NÉLKÜL (task os-vizmeres-osszesites). CSAK OLVAS. Egy vevői akvárium egy sort ad: a legutóbbi
 * mérése az ablakban, a forrás-szűrő a legutóbbi kiválasztása ELŐTT szűri a méréseket. A sor nem hordoz akvárium-, vevő- vagy időpont-adatot:
 * csak az értéket és hogy a vevő appjából jött-e.
 */
@Injectable()
export class AquariumMeasurementAggregateRepository {
  async latestPerAquarium(input: {
    parameter: string;
    unit: string;
    waterType: AquariumAggregateWaterType;
    source: AquariumAggregateSource;
    since: Date;
  }): Promise<LatestValue[]> {
    // fix szövegek a megengedett listáról, nem a kérésből: egy enum-oszlop nem hasonlítható szöveg-paraméterhez
    const water =
      input.waterType === "TENGERI"
        ? Prisma.sql`a."waterType" = 'TENGERI'`
        : Prisma.sql`a."waterType" = 'EDESVIZI'`;
    const source =
      input.source === "MANUAL"
        ? Prisma.sql`AND m."source" = ${REEFCLUB_MANUAL_SOURCE_VALUE}`
        : input.source === "SHOP"
          ? Prisma.sql`AND m."source" IS DISTINCT FROM ${REEFCLUB_MANUAL_SOURCE_VALUE}`
          : Prisma.empty;
    const rows = await prisma.$queryRaw<{ value: number; manual: boolean }[]>(
      Prisma.sql`
        SELECT DISTINCT ON (m."aquariumId")
               m."value"::float8 AS value,
               (m."source" IS NOT DISTINCT FROM ${REEFCLUB_MANUAL_SOURCE_VALUE}) AS manual
          FROM "AquariumMeasurement" m
          JOIN "Aquarium" a ON a."id" = m."aquariumId"
         WHERE m."parameterCode" = ${input.parameter}
           AND m."unit" = ${input.unit}
           AND a."ownershipType" = 'CUSTOMER'
           AND ${water}
           AND m."measuredAt" >= ${input.since}
           ${source}
         ORDER BY m."aquariumId", m."measuredAt" DESC`,
    );
    return rows.map((row) => ({
      value: Number(row.value),
      manual: row.manual,
    }));
  }
}
