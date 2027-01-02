import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import { stockQuantityRefusal } from "@acropora/types";

import {
  ensureMainWarehouse,
  type WarehouseLookupDatabase,
} from "../common/warehouse.util.js";
import type { StockCorrectionRequestDto } from "./dto/stock-correction.dto.js";
import {
  readStockCorrectionView,
  type StockCorrectionViewDatabase,
} from "./stock-correction-view.js";
import {
  StockCorrectionConflict,
  StockCorrectionVariantNotFound,
  postStockCorrection,
  type StockCorrectionDatabase,
  type StockCorrectionResult,
} from "./stock-correction.js";

export type StockCorrectionTransactionDatabase = StockCorrectionViewDatabase & {
  $transaction<T>(
    operation: (
      tx: StockCorrectionDatabase & WarehouseLookupDatabase,
    ) => Promise<T>,
  ): Promise<T>;
};

export const STOCK_CORRECTION_DATABASE = Symbol("STOCK_CORRECTION_DATABASE");

/** The main warehouse's one-variant stock correction (stock-correction.ts); the rules' refusals as 409 with their code. */
@Injectable()
export class StockCorrectionService {
  private readonly database: StockCorrectionTransactionDatabase;

  constructor(
    @Optional()
    @Inject(STOCK_CORRECTION_DATABASE)
    database?: StockCorrectionTransactionDatabase,
  ) {
    this.database =
      database ?? (prisma as unknown as StockCorrectionTransactionDatabase);
  }

  async view(productId: string) {
    const view = await readStockCorrectionView(this.database, productId);
    if (!view)
      throw new NotFoundException({
        code: "STOCK_CORRECTION_PRODUCT_NOT_FOUND",
        message: "Nincs ilyen termék.",
      });
    return view;
  }

  async correct(
    body: StockCorrectionRequestDto,
    actorUserId: string,
  ): Promise<StockCorrectionResult> {
    // a barcode scanned into the new stock's field
    const refusal = stockQuantityRefusal(Number(body.onHand));
    if (refusal) throw new BadRequestException(refusal);
    try {
      return await this.database.$transaction(async (tx) =>
        postStockCorrection(tx, {
          variantId: body.variantId,
          expectedOnHand: new Prisma.Decimal(body.expectedOnHand),
          onHand: new Prisma.Decimal(body.onHand),
          reason: body.reason,
          actorUserId,
          warehouseId: (await ensureMainWarehouse(tx)).id,
        }),
      );
    } catch (error) {
      if (error instanceof StockCorrectionVariantNotFound)
        throw new NotFoundException({
          code: "STOCK_CORRECTION_VARIANT_NOT_FOUND",
          message: "Nincs ilyen változat.",
        });
      if (error instanceof StockCorrectionConflict)
        throw new ConflictException({
          code: `STOCK_CORRECTION_${error.code}`,
          message: error.detail,
          ...(error.currentOnHand !== null
            ? { currentOnHand: error.currentOnHand }
            : {}),
        });
      throw error;
    }
  }
}
