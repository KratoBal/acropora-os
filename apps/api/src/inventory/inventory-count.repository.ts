import {
  ConflictException,
  Inject,
  Injectable,
  Optional,
} from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import {
  INVENTORY_COUNT_LINE_CHANGED,
  INVENTORY_COUNT_MOVED_NOT_CONFIRMED,
  INVENTORY_COUNT_OPEN_STATUSES,
  INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED,
  INVENTORY_COUNT_ZEROED_NOT_CONFIRMED,
  isOpenInventoryCount,
  isSuspiciousCount,
  movedLineKey,
  needsZeroedTick,
  suspiciousLineKey,
  type InventoryCountDetail,
  type InventoryCountListResponse,
  type InventoryCountMovedLine,
  type UpdateInventoryCountLineInput,
} from "@acropora/types";

import { retryOnSerializationConflict } from "../common/transaction-retry.util.js";
import { withUniqueCode } from "../common/unique-code.util.js";
import {
  addInventoryCountBarcodes,
  type InventoryCountBarcodeOutcome,
  type InventoryCountBarcodeRequest,
} from "./inventory-count-barcode.js";
import {
  isDuplicateMovementIdempotencyKeyError,
  lockVariantWarehouse,
  postInventoryMovement,
  type InventoryMovementDatabase,
} from "../common/inventory-movement-writer.js";
import { isUnasMasteredVariant } from "../products/catalog-authority.js";
import { setStockItemQuantity } from "../common/stock-item-writer.js";
import {
  ensureMainWarehouse,
  type WarehouseLookupDatabase,
} from "../common/warehouse.util.js";
import { listOrderBy } from "../common/list-sort.js";
import type { InventoryCountListQueryDto } from "./dto/inventory-count-list-query.dto.js";
import { INVENTORY_COUNT_SORT } from "./inventory-count-list-sort.js";
import {
  movedCountLines,
  movedOrderIds,
  movesOfLine,
  readCountMoves,
  type CountMoveDatabase,
  type MovedOrder,
} from "./inventory-count-moved-lines.js";
import {
  toInventoryCountDetail,
  toInventoryCountListItem,
  type InventoryCountListWithRelations,
  type InventoryCountWithRelations,
} from "./inventory-count.types.js";
import {
  STOCK_COUNT_REFERENCE_TYPE,
  isStockCountNewShopOnly,
} from "./stock-count-new-shop-only.js";

const detailInclude = {
  warehouse: true,
  startedBy: true,
  discardedBy: true,
  lines: {
    include: {
      variant: {
        include: {
          product: true,
          // the primary first, the same order the product page uses (os-leltar-s4: the scanner and the "missing" mark read them)
          barcodes: {
            select: { code: true },
            orderBy: [{ isPrimary: "desc" }, { code: "asc" }],
          },
        },
      },
      // who wrote the count, and when (stock-take review point 7)
      countedBy: { select: { displayName: true } },
      // a line added during the count: who added it (stock-take review point 18)
      addedBy: { select: { displayName: true } },
    },
  },
} as const;

const listInclude = {
  warehouse: true,
  startedBy: true,
  _count: { select: { lines: true } },
} as const;

export interface InventoryCountApplyResultRow {
  detail: InventoryCountDetail;
  movementNumber: string;
  /** Tétel, aminek a helyi könyvelése rendben lezajlott (megváltozott
   * mennyiség -> ADJUSTMENT + outbox a közös writeren át; változatlan vagy
   * csak most alapkészletet kapó tétel -> nincs is mit könyvelni). A tényleges
   * UNAS-publikálás ETTŐL FÜGGETLENÜL, később, a háttér-workeren keresztül
   * történik - ez a szám NEM azt jelenti, hogy a UNAS már megkapta a
   * frissítést, csak hogy a helyi tranzakció sikeres volt. Lásd
   * docs/INVENTORY-CONSISTENCY.md. */
  successCount: number;
  /** A jelenlegi tranzakciós modell mellett gyakorlatilag mindig 0: egy
   * valódi hiba a teljes korrekciós tranzakciót visszagörgeti (nincs
   * részleges, "néhány tétel sikertelen" állapot) - a mező a válasz
   * visszafelé-kompatibilitása miatt maradt meg. */
  failedCount: number;
}

/// Exported so a test double can NAME the contract it stands in for. This is
/// the seam: the repository hands the transaction object to the movement
/// writer, so what a double must satisfy is THIS type. Taken as `any`, a
/// double compiles while missing a method the writer calls, and fails only at
/// run time.
export interface InventoryCountApplyTransaction extends InventoryMovementDatabase {
  inventoryCountLine: {
    findMany(args: unknown): Promise<
      Array<{
        id: string;
        variantId: string;
        expectedQty: Prisma.Decimal;
        countedQty: Prisma.Decimal | null;
        addedAt: Date | null;
        variant: {
          sku: string;
          unit: string;
          product: {
            catalogAuthority: "UNAS" | "ACROPORA" | null;
            unasSnapshot: { isPackageProduct: boolean } | null;
          };
        };
      }>
    >;
    update(args: unknown): Promise<unknown>;
  };
  // what moved since the count started, read again at the close (acrobot 88688)
  stockMovementLine: InventoryMovementDatabase["stockMovementLine"] &
    CountMoveDatabase["stockMovementLine"];
  // Widened beyond InventoryMovementDatabase's stockItem (which only needs
  // findFirst/update/create): the count's start reads every variant's
  // stock in one findMany.
  stockItem: InventoryMovementDatabase["stockItem"] & {
    findMany(args: unknown): Promise<Array<{ variantId: string }>>;
  };
  inventoryCount: {
    // the close's own guard against a second close (see applyCorrection)
    findUnique(args: unknown): Promise<{ status: string } | null>;
    update(args: unknown): Promise<InventoryCountWithRelations>;
  };
}

export interface InventoryCountDatabase {
  warehouse: WarehouseLookupDatabase["warehouse"];
  productVariant: {
    findMany(args: unknown): Promise<
      Array<{
        id: string;
        sku: string;
        unit: string;
        unasReportedStock: Prisma.Decimal | null;
        product: {
          name: string;
          catalogAuthority: "UNAS" | "ACROPORA" | null;
          unasSnapshot: { reportedStock: Prisma.Decimal | null } | null;
        };
      }>
    >;
  };
  stockItem: {
    findMany(
      args: unknown,
    ): Promise<Array<{ variantId: string; onHand: Prisma.Decimal }>>;
  };
  inventoryCount: {
    updateMany(args: unknown): Promise<unknown>;
    create(args: unknown): Promise<InventoryCountWithRelations>;
    findMany(args: unknown): Promise<InventoryCountListWithRelations[]>;
    findUnique(args: unknown): Promise<InventoryCountWithRelations | null>;
    count(args: unknown): Promise<number>;
  };
  inventoryCountLine: {
    updateMany(args: unknown): Promise<{ count: number }>;
    update(args: unknown): Promise<unknown>;
    createMany(args: unknown): Promise<{ count: number }>;
    /** `Row` is what the caller's `select` asks for. */
    findMany<Row = { variantId: string }>(args: unknown): Promise<Row[]>;
  };
  stockMovementLine: CountMoveDatabase["stockMovementLine"];
  salesOrder: {
    findMany(args: unknown): Promise<Array<MovedOrder & { id: string }>>;
  };
  $transaction<T>(
    operation: (transaction: InventoryCountApplyTransaction) => Promise<T>,
    options?: { isolationLevel: "Serializable"; timeout?: number },
  ): Promise<T>;
}

/** What the discard's transaction needs (the delete and its audit row); the Prisma transaction client, a fake in the spec. */
export type InventoryCountDiscardTransaction = {
  inventoryCount: {
    findUnique(args: unknown): Promise<{
      countNumber: string;
      status: string;
      warehouseId: string;
    } | null>;
    deleteMany(args: unknown): Promise<{ count: number }>;
  };
  inventoryCountLine: { count(args: unknown): Promise<number> };
  auditLog: { create(args: unknown): Promise<unknown> };
};

/**
 * A line the close turns to zero: counted 0 while there is stock at the close. The closing window's number and the close's own
 * check both use this rule.
 */
export function isZeroedByClose(
  countedQty: Prisma.Decimal | null,
  closeQty: Prisma.Decimal,
): boolean {
  return countedQty !== null && countedQty.isZero() && closeQty.greaterThan(0);
}

export const INVENTORY_COUNT_DATABASE = Symbol("INVENTORY_COUNT_DATABASE");

@Injectable()
export class InventoryCountRepository extends Repository {
  private readonly countDatabase: InventoryCountDatabase;

  constructor(
    @Optional()
    @Inject(INVENTORY_COUNT_DATABASE)
    countDatabase?: InventoryCountDatabase,
  ) {
    super(prisma);
    this.countDatabase =
      countDatabase ?? (prisma as unknown as InventoryCountDatabase);
  }

  async list(
    query: InventoryCountListQueryDto,
  ): Promise<InventoryCountListResponse> {
    // a discarded count is deleted (75930); an older DISCARDED row (from before) is not listed either
    const where: { status: string | { not: string } } = {
      status: query.status ? query.status : { not: "DISCARDED" },
    };
    const skip = (query.page - 1) * query.pageSize;
    const [items, totalItems] = await Promise.all([
      this.countDatabase.inventoryCount.findMany({
        where,
        include: listInclude,
        orderBy: listOrderBy(INVENTORY_COUNT_SORT, query.sort, query.direction),
        skip,
        take: query.pageSize,
      }),
      this.countDatabase.inventoryCount.count({ where }),
    ]);
    return {
      items: items.map(toInventoryCountListItem),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  /**
   * A count's status and one of its lines, without loading the whole count (stock-take review point 11): a line save checked these
   * on the full detail, and then loaded the full detail again for its answer, two loads of every line per save. `null` when the
   * count does not exist; `line: null` when the line is not the count's.
   */
  async lineState(
    id: string,
    lineId: string,
  ): Promise<{
    status: InventoryCountDetail["status"];
    line: { variantId: string; sku: string } | null;
  } | null> {
    const count = (await this.countDatabase.inventoryCount.findUnique({
      where: { id },
      select: {
        status: true,
        lines: {
          where: { id: lineId },
          select: { variantId: true, variant: { select: { sku: true } } },
        },
      },
    })) as unknown as {
      status: InventoryCountDetail["status"];
      lines: { variantId: string; variant: { sku: string } }[];
    } | null;
    if (!count) return null;
    const [line] = count.lines;
    return {
      status: count.status,
      line: line ? { variantId: line.variantId, sku: line.variant.sku } : null,
    };
  }

  async findById(id: string): Promise<InventoryCountDetail | null> {
    const count = await this.countDatabase.inventoryCount.findUnique({
      where: { id },
      include: detailInclude,
    });
    return count ? toInventoryCountDetail(count) : null;
  }

  /** An open (not yet closed) count's number, if there is one (stock-take review point 18). */
  async openCountNumber(): Promise<string | null> {
    const [open] = await this.countDatabase.inventoryCount.findMany({
      where: { status: { in: [...INVENTORY_COUNT_OPEN_STATUSES] } },
      include: listInclude,
      orderBy: { createdAt: "asc" },
      take: 1,
    });
    return open?.countNumber ?? null;
  }

  /**
   * The variants a count takes, each with its stock now: the same rule at the count's start and when lines are added during it
   * (stock-take review point 18). Active, stock-tracked, not a package product; the stock from the StockItem row, else UNAS's.
   */
  private async countableVariants(): Promise<{
    warehouseId: string;
    variants: { id: string; expectedQty: Prisma.Decimal }[];
  }> {
    const warehouse = await ensureMainWarehouse(this.countDatabase);
    const variants = await this.countDatabase.productVariant.findMany({
      where: {
        isActive: true,
        product: {
          isActive: true,
          // a nem készletkezelt termék (vízmérés, ozmózisvíz) nem kerül a leltárba: nincs mit megszámolni
          stockTracked: true,
          OR: [
            // csomag a gazdától függetlenül kimarad; pillanatkép nélkül csak az OS saját terméke fér be
            { catalogAuthority: "ACROPORA", unasSnapshot: { is: null } },
            { unasSnapshot: { isPackageProduct: false } },
          ],
        },
      },
      select: {
        id: true,
        sku: true,
        unasReportedStock: true,
        unit: true,
        product: {
          select: {
            name: true,
            catalogAuthority: true,
            unasSnapshot: { select: { reportedStock: true } },
          },
        },
      },
      orderBy: { sku: "asc" },
    });
    // v1 scope: a single warehouse-wide stock pool (no per-location tracking
    // yet in the UI), so only the location/lot-less StockItem row is read.
    const stockItems = await this.countDatabase.stockItem.findMany({
      where: { warehouseId: warehouse.id, locationId: null, lotId: null },
      select: { variantId: true, onHand: true },
    });
    const onHandByVariant = new Map(
      stockItems.map((item) => [item.variantId, item.onHand]),
    );

    // The internal StockItem ledger only gets rows once a leltár correction
    // (or a future goods-receipt flow) has run for a variant. Until then,
    // the only "current quantity" this system actually knows is the UNAS
    // reported stock snapshot, so that's the fallback source here. Not for an
    // Acropora-mastered product: what UNAS reported froze at the takeover.
    const expectedQtyFor = (variant: (typeof variants)[number]) =>
      onHandByVariant.get(variant.id) ??
      (variant.product.catalogAuthority === "ACROPORA"
        ? null
        : (variant.unasReportedStock ??
          variant.product.unasSnapshot?.reportedStock)) ??
      new Prisma.Decimal(0);

    return {
      warehouseId: warehouse.id,
      variants: variants.map((variant) => ({
        id: variant.id,
        expectedQty: expectedQtyFor(variant),
      })),
    };
  }

  /** How many countable variants the open count has no line for (stock-take review point 18): read only. */
  async missingLineCount(id: string): Promise<number> {
    const [{ variants }, existing] = await Promise.all([
      this.countableVariants(),
      this.lineVariantIds(id),
    ]);
    return variants.filter((variant) => !existing.has(variant.id)).length;
  }

  /**
   * Adds the countable variants the count has no line for, each with its stock NOW and who added it when (stock-take review point
   * 18, acrobot 75670). Only on a click; a second click adds only what is still missing (the line is unique per count and
   * variant, `skipDuplicates`), so it never doubles a line.
   */
  async addMissingLines(id: string, actorUserId: string): Promise<number> {
    const [{ variants }, existing] = await Promise.all([
      this.countableVariants(),
      this.lineVariantIds(id),
    ]);
    const missing = variants.filter((variant) => !existing.has(variant.id));
    if (missing.length === 0) return 0;
    const addedAt = new Date();
    const { count } = await this.countDatabase.inventoryCountLine.createMany({
      data: missing.map((variant) => ({
        inventoryCountId: id,
        variantId: variant.id,
        expectedQty: variant.expectedQty,
        addedById: actorUserId,
        addedAt,
      })),
      skipDuplicates: true,
    });
    return count;
  }

  private async lineVariantIds(id: string): Promise<Set<string>> {
    const lines = await this.countDatabase.inventoryCountLine.findMany({
      where: { inventoryCountId: id },
      select: { variantId: true },
    });
    return new Set(lines.map((line) => line.variantId));
  }

  /**
   * How many lines a close NOW would turn to zero (card ffe35453): read only, for the closing window. The same lines and the same
   * stock as in `applyCorrection`: no package product, the stock row's quantity, else the line's expected one.
   */
  async zeroedLineCount(id: string, warehouseId: string): Promise<number> {
    const lines = await this.countDatabase.inventoryCountLine.findMany<{
      variantId: string;
      expectedQty: Prisma.Decimal;
      countedQty: Prisma.Decimal | null;
      variant: {
        product: { unasSnapshot: { isPackageProduct: boolean } | null };
      };
    }>({
      where: { inventoryCountId: id, countedQty: 0 },
      select: {
        variantId: true,
        expectedQty: true,
        countedQty: true,
        variant: {
          select: {
            product: {
              select: { unasSnapshot: { select: { isPackageProduct: true } } },
            },
          },
        },
      },
    });
    const stockItems = await this.countDatabase.stockItem.findMany({
      where: {
        variantId: { in: lines.map((line) => line.variantId) },
        warehouseId,
        locationId: null,
        lotId: null,
      },
      select: { variantId: true, onHand: true },
    });
    const onHandByVariant = new Map(
      stockItems.map((item) => [item.variantId, item.onHand]),
    );
    return lines.filter(
      (line) =>
        !line.variant.product.unasSnapshot?.isPackageProduct &&
        isZeroedByClose(
          line.countedQty,
          onHandByVariant.get(line.variantId) ?? line.expectedQty,
        ),
    ).length;
  }

  /**
   * A DISCARD DELETES THE COUNT (Balázs, 2026-12-17 09:24 UTC: "ha elvetek egy leltárt akkor törölje is le és tűnjön el a
   * listából"; acrobot 75930). An open count has written nothing yet: no stock, no movement (those come with the close), nothing
   * locked (the one-open rule is the count itself). So the count goes, its lines with it (the relation cascades), in one
   * conditional delete: a close or a discard that got there first wins and this one deletes nothing. What stays is an audit row
   * (number, status, lines, counted lines, who), so the deletion has a trace. The barcodes scanned during the count are product
   * data and stay. Returns the deleted count's number, or null when nothing was deleted.
   */
  async discard(id: string, actorUserId: string): Promise<string | null> {
    return this.countDatabase.$transaction(async (raw) => {
      const transaction = raw as unknown as InventoryCountDiscardTransaction;
      const current = await transaction.inventoryCount.findUnique({
        where: { id },
        select: { countNumber: true, status: true, warehouseId: true },
      });
      if (!current) return null;
      const [lines, counted] = await Promise.all([
        transaction.inventoryCountLine.count({
          where: { inventoryCountId: id },
        }),
        transaction.inventoryCountLine.count({
          where: { inventoryCountId: id, countedQty: { not: null } },
        }),
      ]);
      const deleted = await transaction.inventoryCount.deleteMany({
        where: { id, status: { in: [...INVENTORY_COUNT_OPEN_STATUSES] } },
      });
      if (deleted.count !== 1) return null;
      await transaction.auditLog.create({
        data: {
          userId: actorUserId,
          action: "inventory_count.discarded",
          entityType: "InventoryCount",
          entityId: id,
          metadata: {
            countNumber: current.countNumber,
            status: current.status,
            warehouseId: current.warehouseId,
            lines,
            countedLines: counted,
          },
        },
      });
      return current.countNumber;
    });
  }

  async create(actorUserId: string): Promise<InventoryCountDetail> {
    const { warehouseId, variants } = await this.countableVariants();

    /**
     * A LELTARSZAM UTKOZESE UJRAPROBALKOZAST KAP. Ket leltar akkor kap azonos
     * szamot, ha ugyanabban a masodpercben indul es a generator ugyanazt a
     * negyjegyu veget huzza. A burkolat CSAK ezt az egy irast ismetli meg, uj
     * kodddal; az elotte allo olvasas es szamitas kivul marad.
     */
    const created = await withUniqueCode(
      { prefix: "LELTAR", field: "countNumber" },
      (countNumber) =>
        this.countDatabase.inventoryCount.create({
          data: {
            countNumber,
            warehouseId,
            startedById: actorUserId,
            lines: {
              create: variants.map((variant) => ({
                variantId: variant.id,
                expectedQty: variant.expectedQty,
              })),
            },
          },
          include: detailInclude,
        }),
    );
    return toInventoryCountDetail(created);
  }

  async markUploaded(
    id: string,
    rows: { sku: string; countedQty: string; exportedQty?: string }[],
    actorUserId: string,
  ): Promise<{
    detail: InventoryCountDetail;
    unmatchedSkus: string[];
    keptSkus: string[];
  }> {
    const current = await this.countDatabase.inventoryCount.findUnique({
      where: { id },
      include: detailInclude,
    });
    if (!current) throw new Error("A leltár nem található.");

    const lineBySku = new Map(
      current.lines.map((line) => [line.variant.sku.toLowerCase(), line]),
    );
    const unmatchedSkus: string[] = [];
    const keptSkus: string[] = [];
    const updates: { lineId: string; countedQty: string }[] = [];
    for (const row of rows) {
      const line = lineBySku.get(row.sku.toLowerCase());
      if (!line) {
        unmatchedSkus.push(row.sku);
        continue;
      }
      /*
        A LAP KITÖLTŐJE A SORHOZ NEM NYÚLT, KÖZBEN MÁS BEÍRT (os-leltar-s1, acrobot 75427, a B út): a sor értéke a letöltéskori (a
        rejtett oszlop), a tétel száma viszont azóta más lett. Ilyenkor a közben beírt szám marad; a változatlan, senki által nem
        számolt sor továbbra is beíródik (a 0-s kitöltéssel: a kihagyott polc 0, Balázs 2026-10-07).
      */
      const current = line.countedQty;
      if (
        row.exportedQty !== undefined &&
        new Prisma.Decimal(row.countedQty).equals(row.exportedQty) &&
        current !== null &&
        !new Prisma.Decimal(current).equals(row.exportedQty)
      ) {
        keptSkus.push(row.sku);
        continue;
      }
      // the same value again writes nothing
      if (
        current !== null &&
        new Prisma.Decimal(current).equals(row.countedQty)
      )
        continue;
      updates.push({ lineId: line.id, countedQty: row.countedQty });
    }

    const countedAt = new Date();
    await this.countDatabase.$transaction(async (transaction) => {
      for (const update of updates) {
        await transaction.inventoryCountLine.update({
          where: { id: update.lineId },
          data: {
            countedQty: update.countedQty,
            countedById: actorUserId,
            countedAt,
          },
        });
      }
      await transaction.inventoryCount.update({
        where: { id },
        data: { status: "UPLOADED", uploadedAt: new Date() },
      });
      // the January size, measured 2026-12-16 on a real Postgres: 2000 rows wrote in ~2 s, inside the default 5 s
    });

    const updated = await this.countDatabase.inventoryCount.findUnique({
      where: { id },
      include: detailInclude,
    });
    return {
      detail: toInventoryCountDetail(updated!),
      unmatchedSkus,
      keptSkus,
    };
  }

  /**
   * The barcodes a count adds (os-leltar-s4), in one serializable transaction, the same isolation the product page's add uses so the
   * two cannot both make a primary. A code another writer took meanwhile fails it (a unique or a serialization error); the one retry
   * then reads that code as owned and lists it, instead of failing the whole request.
   */
  async addBarcodes(input: {
    inventoryCountId: string;
    userId: string;
    via: "line" | "upload";
    requests: readonly InventoryCountBarcodeRequest[];
  }): Promise<InventoryCountBarcodeOutcome[]> {
    if (input.requests.length === 0) return [];
    const run = () =>
      this.database.$transaction(
        (transaction) => addInventoryCountBarcodes(transaction, input),
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: 30_000,
        },
      );
    try {
      return await run();
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2002" || error.code === "P2034")
      )
        return run();
      throw error;
    }
  }

  /**
   * ONE LINE'S NUMBER, ONLY OVER WHAT THE PAGE SAW (barracuda, #3875): two people count the same product on two shelves, and the last
   * write won without a word. The condition is part of the write, so of two saves at once only one goes through. It writes when
   *   - the line holds what the page saw (or is still uncounted or 0 where the page saw no number);
   *   - or the page says it sends a save again whose answer was lost, and the same person's same number is there.
   * An older page does not say what it saw: it may fill an empty line and correct its own number, not someone else's.
   * The count has to be open at the write too, not only at the check before it.
   */
  async updateLineCount(
    inventoryCountId: string,
    lineId: string,
    countedQty: string,
    actorUserId: string,
    {
      seenCountedQty,
      repeat,
    }: Omit<UpdateInventoryCountLineInput, "countedQty"> = {},
  ): Promise<InventoryCountDetail> {
    const writable: object[] = [];
    if (repeat) writable.push({ countedQty, countedById: actorUserId });
    if (seenCountedQty === undefined)
      writable.push(
        { countedQty: null },
        { countedQty: 0 },
        { countedById: actorUserId },
      );
    else if (seenCountedQty === null)
      writable.push({ countedQty: null }, { countedQty: 0 });
    else writable.push({ countedQty: String(seenCountedQty) });
    const { count } = await this.countDatabase.inventoryCountLine.updateMany({
      where: {
        id: lineId,
        inventoryCount: {
          id: inventoryCountId,
          status: { in: [...INVENTORY_COUNT_OPEN_STATUSES] },
        },
        OR: writable,
      },
      data: { countedQty, countedById: actorUserId, countedAt: new Date() },
    });
    const found = await this.countDatabase.inventoryCount.findUnique({
      where: { id: inventoryCountId },
      include: detailInclude,
    });
    if (!found)
      throw new ConflictException(
        "A leltárt közben elvetették, a szám nem mentődött el.",
      );
    const detail = toInventoryCountDetail(found);
    if (count > 0) return detail;
    if (!isOpenInventoryCount(detail.status))
      throw new ConflictException(
        "A leltárt közben lezárták, a szám nem mentődött el.",
      );
    const line = detail.lines.find((candidate) => candidate.id === lineId);
    throw new ConflictException({
      code: INVENTORY_COUNT_LINE_CHANGED,
      message: `Ehhez a termékhez ${line?.countedByName ?? "valaki"} közben már beírt egy számot (${line?.countedQty ?? "nincs"}), ezért a tiéd nem mentődött el. Frissítsd a lapot.`,
    });
  }

  /** The open count's lines whose stock moved since it started, for the closing window; read only. */
  async movedLines(
    count: InventoryCountDetail,
  ): Promise<InventoryCountMovedLine[]> {
    const moves = await readCountMoves(this.countDatabase, {
      warehouseId: count.warehouseId,
      createdAt: new Date(count.createdAt),
    });
    const orders = await this.countDatabase.salesOrder.findMany({
      where: { id: { in: movedOrderIds(moves) } },
      select: { id: true, orderNumber: true, channel: true },
    });
    return movedCountLines(
      count.lines,
      moves,
      new Map(orders.map((order) => [order.id, order])),
    );
  }

  /// Egyetlen tranzakció: leltárállapot ellenőrzés, ADJUSTMENT-mozgás a
  /// közös postInventoryMovement-en át (StockMovement+StockMovementLine+
  /// StockItem+UnasStockSyncOutbox mind ugyanabban a DB tranzakcióban),
  /// baseline-only sorok, majd a leltár lezárása. A UNAS-push innentől nem
  /// itt, hanem a háttér-workerben történik (lásd
  /// unas-stock-sync-outbox.service.ts) - ez a metódus commit után visszatér,
  /// mielőtt a UNAS egyáltalán tudna a változásról.
  async applyCorrection(
    id: string,
    actorUserId: string,
    confirmedZeroedLines = 0,
    confirmedSuspicious: readonly string[] = [],
    confirmedMoved: readonly string[] = [],
  ): Promise<InventoryCountApplyResultRow> {
    const countBeforeApply = await this.countDatabase.inventoryCount.findUnique(
      {
        where: { id },
        include: detailInclude,
      },
    );
    if (!countBeforeApply) throw new Error("A leltár nem található.");
    const warehouseId = countBeforeApply.warehouseId;
    let successCount = 0;
    /**
     * A KORREKCIO SZAMA VISSZATERESI ERTEK, ezert nem eleg a tranzakciot
     * korbezarni: a kodot KI is kell vezetni a lezarbol. A lezar ezert a kodot
     * adja vissza, es a metodus onnan veszi.
     *
     * Ez a hely EZERT mas, mint a tobbi bekotes, es ezert kapott sajat commitot:
     * nem kifejezes-csere, hanem a metodus szerzodesenek erintese.
     */
    /*
      A MOZGÁSSZÁM A VISSZAHÍVÁS SAJÁT `code`-JA (os-leltar-s1, 2026-12-16): a #166 óta a két mozgás-írás a külső változót kapta, ami a
      visszahívás futásakor még üres; a Prisma a kötelező mezőt hiányolta, és MINDEN lezárás elbukott (mérve valódi Postgresen). A
      külső változó csak a sikeres írás UTÁN kap értéket, a válaszhoz.
    */
    let movementNumber: string;

    try {
      movementNumber = await withUniqueCode(
        { prefix: "KORR", field: "movementNumber" },
        async (code) => {
          /*
            A SERIALIZABLE ÜTKÖZÉS ÚJRAPRÓBÁLÁST KAP (leltár-átnézés 15. pont, valódi Postgresen mérve): két egyszerre induló
            lezárásból (dupla kattintás) eltérő tételnél a vesztes P2034-et kapott, és a felületen nyers 500 lett belőle; egy
            közben futó pénztári eladás ugyanígy elbuktatta a lezárást. A tranzakció ilyenkor egészében visszagörgött, tehát a
            közös újrapróbáló (`retryOnSerializationConflict`) friss tranzakciót indít: a dupla kattintás vesztese az állapot-őrön
            tiszta 409-et kap, az eladással ütköző lezárás pedig lefut.
          */
          await retryOnSerializationConflict(() =>
            this.countDatabase.$transaction(
              async (transaction) => {
                /*
                A MÁSODIK LEZÁRÁS ŐRE A TRANZAKCIÓN BELÜL (os-leltar-s1): az abszolút lezárás után egy második hívásnak nincs eltérése,
                tehát a mozgás idempotencia-kulcsa önmagában már nem fogná meg. Itt az állapot, a "nincs változás" mozgásnál pedig
                ugyanaz a kulcs, ami párhuzamos hívásnál az egyedi indexen bukik.
              */
                const state = await transaction.inventoryCount.findUnique({
                  where: { id },
                  select: { status: true },
                });
                // a discarded count is gone (deleted, 75930; or an older DISCARDED row): a discard that committed first wins
                if (!state || state.status === "DISCARDED") {
                  throw new ConflictException(
                    "A leltárt közben elvetették, nem zárható le.",
                  );
                }
                if (state?.status === "CORRECTED") {
                  throw new ConflictException(
                    "A leltár korrekciója közben egy másik feldolgozás már lekönyvelte ezt a leltárt.",
                  );
                }
                const lines = await transaction.inventoryCountLine.findMany({
                  where: { inventoryCountId: id },
                  include: {
                    variant: {
                      select: {
                        sku: true,
                        unit: true,
                        product: {
                          select: {
                            catalogAuthority: true,
                            unasSnapshot: {
                              select: { isPackageProduct: true },
                            },
                          },
                        },
                      },
                    },
                  },
                });
                /*
                  THE SUSPICIOUSLY LARGE NUMBERS NEED THEIR TICK (acrobot 88646; barracuda, #3875): read here, so a number the other
                  counter wrote after the window opened, or an older page that never showed the list, does not get through.
                */
                const confirmed = new Set(confirmedSuspicious);
                const unconfirmed = lines.filter(
                  (line) =>
                    line.countedQty !== null &&
                    isSuspiciousCount(
                      Number(line.countedQty),
                      Number(line.expectedQty),
                    ) &&
                    !confirmed.has(
                      suspiciousLineKey({
                        lineId: line.id,
                        countedQty: line.countedQty.toString(),
                      }),
                    ),
                );
                if (unconfirmed.length > 0) {
                  throw new ConflictException({
                    code: INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED,
                    message: `A leltár nem zárult le: ${unconfirmed.length} tétel száma gyanúsan nagy, és nincs bepipálva. Nézd meg őket a lezárás ablakában; ha ott nincs ilyen lista, frissítsd a lapot.`,
                  });
                }
                /*
                  WHAT MOVED SINCE THE START NEEDS ITS TICK TOO (acrobot 88688): read here, so a sale that came after the window
                  opened does not get overwritten unseen. The numbers the close writes do not change by it.
                */
                const moves = await readCountMoves(
                  transaction,
                  countBeforeApply,
                );
                const confirmedMoves = new Set(confirmedMoved);
                const unconfirmedMoves = lines.filter((line) => {
                  const own = movesOfLine(moves, line);
                  return (
                    own.length > 0 &&
                    !confirmedMoves.has(
                      movedLineKey({
                        lineId: line.id,
                        countedQty: line.countedQty?.toString() ?? null,
                        moves: own,
                      }),
                    )
                  );
                });
                if (unconfirmedMoves.length > 0) {
                  throw new ConflictException({
                    code: INVENTORY_COUNT_MOVED_NOT_CONFIRMED,
                    message: `A leltár nem zárult le: ${unconfirmedMoves.length} termék készlete mozgott a leltár indítása óta, és nincs bepipálva. Nézd meg őket a lezárás ablakában; ha ott nincs ilyen lista, frissítsd a lapot.`,
                  });
                }
                // locked below in this order, the one every stock write uses (postInventoryMovement): two closes, or a close and an
                // order that took its products in another order, would wait for each other, and the database stops one of them
                const inventoryLines = lines
                  .filter(
                    (line) =>
                      !line.variant.product.unasSnapshot?.isPackageProduct,
                  )
                  .sort((left, right) =>
                    left.variantId < right.variantId
                      ? -1
                      : left.variantId > right.variantId
                        ? 1
                        : 0,
                  );

                /*
                A LEZÁRÁS ABSZOLÚT (Balázs, 2026-12-16 17:40 UTC, Leltár szál; acrobot 75444): minden tétel végső készlete a
                leltározott mennyiség. A korrekció a LEZÁRÁSKORI készlethez mér (számolt mínusz a mostani), nem az indításkori
                pillanatképhez: a leltár közbeni eladás így nem vonódik le kétszer, és a -1-ről 5-re számolt tétel 5 lesz (+6).
                Tételenként előbb a zár, utána az olvasás, ugyanabban a Serializable tranzakcióban, tehát a beolvasott szám az,
                amire a mozgás ráíródik.

                Egy változatnak, aminek még nincs helyi készletsora, az indításkori várt értéke a UNAS-jelentés volt, nem helyi
                alap: ilyenkor a készletsor előbb ezen az értéken jön létre (mint eddig), és a mozgás ehhez képest mutatja az
                eltérést, nem a teljes számolt mennyiséget.
              */
                // one instant for the movement and the count: the publish side finds the held corrections by it
                const closedAt = new Date();
                const newShopOnly = isStockCountNewShopOnly(closedAt);
                const closeQtyByLineId = new Map<string, Prisma.Decimal>();
                const changedLines: typeof inventoryLines = [];
                const baselineOnlyLines: typeof inventoryLines = [];
                let zeroedLines = 0;
                for (const line of inventoryLines) {
                  if (line.countedQty === null) continue;
                  await lockVariantWarehouse(
                    transaction,
                    line.variantId,
                    warehouseId,
                  );
                  const stockItem = await transaction.stockItem.findFirst({
                    where: {
                      variantId: line.variantId,
                      warehouseId,
                      locationId: null,
                      lotId: null,
                    },
                    select: { onHand: true },
                  });
                  const closeQty = stockItem?.onHand ?? line.expectedQty;
                  closeQtyByLineId.set(line.id, closeQty);
                  if (isZeroedByClose(line.countedQty, closeQty))
                    zeroedLines += 1;
                  if (!line.countedQty.minus(closeQty).isZero()) {
                    if (!stockItem) {
                      // the baseline first, so the movement shows the difference from it (see above)
                      await setStockItemQuantity(transaction, {
                        variantId: line.variantId,
                        warehouseId,
                        onHand: closeQty,
                      });
                    }
                    changedLines.push(line);
                  } else if (!stockItem) {
                    baselineOnlyLines.push(line);
                  }
                }

                /*
                  A SOK NULLÁZÓDÓ TÉTELHEZ KÜLÖN PIPA KELL (ffe35453, acrobot 79522): a letöltött lap minden sora 0, tehát egy
                  kitöltött sorral visszatöltve a többi nullának számít. A szám itt, a zárak alatt mért készletből jön: ami az
                  ablak megnyitása óta változott, azt is látja. Többre, mint amennyit bepipáltak, nem zár, és semmi nem íródik.
                */
                if (
                  needsZeroedTick(zeroedLines) &&
                  zeroedLines > confirmedZeroedLines
                ) {
                  throw new ConflictException({
                    code: INVENTORY_COUNT_ZEROED_NOT_CONFIRMED,
                    message: `A leltár nem zárult le: ${zeroedLines} tétel készlete lenne 0, pedig most van belőlük. Ezt a lezárás ablakában külön be kell pipálni; ha ott nincs ilyen pipa, frissítsd a lapot.`,
                    zeroedLines,
                  });
                }

                if (changedLines.length > 0) {
                  const posted = await postInventoryMovement(transaction, {
                    idempotencyKey: `INVENTORY_COUNT:${id}`,
                    movementNumber: code,
                    type: "ADJUSTMENT",
                    warehouseId,
                    referenceType: STOCK_COUNT_REFERENCE_TYPE,
                    referenceId: id,
                    performedById: actorUserId,
                    occurredAt: closedAt,
                    sourceProcess: "INVENTORY_COUNT",
                    lines: changedLines.map((line) => ({
                      variantId: line.variantId,
                      sku: line.variant.sku,
                      unit: line.variant.unit,
                      quantityDelta: line.countedQty!.minus(
                        closeQtyByLineId.get(line.id)!,
                      ),
                      syncToUnas:
                        !newShopOnly &&
                        isUnasMasteredVariant(line.variant) &&
                        !line.variant.product.unasSnapshot?.isPackageProduct,
                    })),
                  });
                  // Should be rare (the service layer already guards against
                  // re-applying a CORRECTED count), but two concurrent
                  // applyCorrection calls for the same count - e.g. a double
                  // click, or two admins closing it at once - could both pass
                  // that check before either commits. postInventoryMovement's own
                  // idempotency check (backed by StockMovement's unique
                  // idempotencyKey) is what actually decides the race, and this
                  // makes the loser's outcome an explicit, honest error instead of
                  // silently reporting success with nothing actually re-posted.
                  if (posted.alreadyPosted) {
                    throw new ConflictException(
                      "A leltár korrekciója közben egy másik feldolgozás már lekönyvelte ezt a leltárt.",
                    );
                  }
                } else {
                  // Nothing to adjust, but a movement record is still created for
                  // this leltár-closing event (preserves the existing, exposed
                  // "movementNumber is always returned" API contract) - there is
                  // nothing to post to the shared writer (it requires >=1 line by
                  // design, see inventory-movement-writer.ts), so this bypasses it
                  // deliberately for this one, real "nothing changed" case.
                  await transaction.stockMovement.create({
                    data: {
                      idempotencyKey: `INVENTORY_COUNT:${id}`,
                      movementNumber: code,
                      type: "ADJUSTMENT",
                      status: "POSTED",
                      referenceType: STOCK_COUNT_REFERENCE_TYPE,
                      referenceId: id,
                      performedById: actorUserId,
                      occurredAt: closedAt,
                      postedAt: closedAt,
                    },
                  });
                }

                for (const line of baselineOnlyLines) {
                  // Establishing a first-ever StockItem baseline is not a real
                  // stock movement (nothing to adjust, no outbox needed - UNAS
                  // already reports this same value), but it still touches the
                  // exact same (variantId, warehouseId) contention point the
                  // writer protects, so it takes the same advisory lock before
                  // writing, directly via setStockItemQuantity rather than through
                  // postInventoryMovement (which would require treating a
                  // zero-quantity "change" as a postable line).
                  await lockVariantWarehouse(
                    transaction,
                    line.variantId,
                    warehouseId,
                  );
                  await setStockItemQuantity(transaction, {
                    variantId: line.variantId,
                    warehouseId,
                    onHand: line.countedQty!,
                  });
                }

                const changedLineIds = new Set(
                  changedLines.map((line) => line.id),
                );
                for (const line of lines) {
                  const hasCount = line.countedQty !== null;
                  const changed = changedLineIds.has(line.id);
                  // "PENDING" for a real change - the local movement is
                  // committed, but actual UNAS publication is now the outbox
                  // worker's job and hasn't necessarily happened yet by the time
                  // this transaction commits. syncStatus therefore no longer
                  // claims a (possibly false) synchronous OK/FAILED outcome - see
                  // docs/INVENTORY-CONSISTENCY.md. A count kept out of the old
                  // shop has no publication to wait for.
                  const syncStatus =
                    hasCount && changed && !newShopOnly ? "PENDING" : "OK";
                  // Always "successful" at this synchronous layer - a real
                  // failure throws and aborts the whole transaction instead of
                  // producing a per-line FAILED status (see failedCount's doc
                  // comment on InventoryCountApplyResultRow above).
                  successCount += 1;
                  // the closed count shows what it was corrected against: the stock at close, not the one at start
                  const closeQty = closeQtyByLineId.get(line.id);
                  await transaction.inventoryCountLine.update({
                    where: { id: line.id },
                    data: {
                      syncStatus,
                      syncError: null,
                      ...(closeQty !== undefined
                        ? { expectedQty: closeQty }
                        : {}),
                    },
                  });
                }

                await transaction.inventoryCount.update({
                  where: { id },
                  data: { status: "CORRECTED", correctedAt: closedAt },
                });
              },
              // Large leltárs can have thousands of lines, each needing its own
              // sequential read/write inside this transaction; Prisma's 5s default
              // interactive-transaction timeout is easily too short for that, so
              // it's raised here to give big corrections enough room to finish.
              // This also means the whole correction is all-or-nothing: either
              // every changed line is posted, baseline is established, and the
              // count is marked CORRECTED together, or (on any error, including a
              // timeout) none of it is - there is no partially-corrected leltár.
              { isolationLevel: "Serializable", timeout: 120_000 },
            ),
          );
          return code;
        },
      );
    } catch (error) {
      if (isDuplicateMovementIdempotencyKeyError(error)) {
        throw new ConflictException(
          "A leltár korrekciója közben egy másik feldolgozás már lekönyvelte ezt a leltárt.",
        );
      }
      throw error;
    }

    const updated = await this.countDatabase.inventoryCount.findUnique({
      where: { id },
      include: detailInclude,
    });
    return {
      detail: toInventoryCountDetail(updated!),
      movementNumber,
      successCount,
      failedCount: 0,
    };
  }
}
