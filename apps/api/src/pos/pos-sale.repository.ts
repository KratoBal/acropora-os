import {
  ConflictException,
  Inject,
  Injectable,
  Optional,
} from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import type {
  PosPaymentMethod,
  PosPaymentSummaryResponse,
  PosSaleDetail,
  PosSaleLineSyncStatus,
  PosSaleListResponse,
  PosSaleStockWarning,
} from "@acropora/types";

import { generateCode } from "../common/code-generator.util.js";
import {
  postInventoryMovement,
  type InventoryMovementDatabase,
} from "../common/inventory-movement-writer.js";
import {
  ensureMainWarehouse,
  type WarehouseLookupDatabase,
} from "../common/warehouse.util.js";
import { isUnasMasteredVariant } from "../products/catalog-authority.js";
import {
  resolvePackageStock,
  withPackageFacts,
} from "../common/package-stock.js";
import { parseUnasPackageComponents } from "../common/unas-package-product.util.js";
import { retryOnTakenCode } from "../common/unique-code.util.js";
import type { PosSaleListQueryDto } from "./dto/pos-sale-list-query.dto.js";
import {
  summarizePosPayments,
  type PosPaymentRow,
  type PosReturnRow,
} from "./pos-payment-summary.js";
import {
  toPosSaleDetail,
  toPosSaleListItem,
  type SalesOrderListWithRelations,
  type PosSaleSyncRecord,
  type SalesOrderWithRelations,
} from "./pos-sale.types.js";
import {
  TILL_OWN_PRICE_SELECT,
  TILL_SALE_PRODUCTS,
  tillOwnPrice,
  type TillOwnPriceFacts,
} from "./pos-sellable.js";
import {
  isSuperseded,
  outboxRowState,
  posLineSyncStates,
  SUPERSEDED_NOTE_PREFIX,
  worstSyncState,
  type PosOutboxRow,
} from "./pos-line-sync.rules.js";

const detailInclude = {
  customer: { select: { displayName: true } },
  soldBy: { select: { displayName: true } },
  lines: true,
} as const;

const AUTHORITY_SELECT = {
  select: { product: { select: { catalogAuthority: true } } },
} as const;

/** The detail read also needs what ties a line to its outbox rows (a package line's rows are its components'). */
const saleDetailInclude = {
  ...detailInclude,
  lines: {
    include: {
      variant: AUTHORITY_SELECT,
      posStock: { select: { variantId: true, variant: AUTHORITY_SELECT } },
    },
  },
  posReturns: { select: { id: true } },
} as const;

const OUTBOX_STATE_SELECT = {
  id: true,
  variantId: true,
  warehouseId: true,
  sequence: true,
  status: true,
  resolutionNote: true,
} as const;

const listInclude = {
  customer: { select: { displayName: true } },
  soldBy: { select: { displayName: true } },
  posReturns: {
    select: { totalGross: true, loyaltyHuf: true, loyaltyPoints: true },
  },
  _count: { select: { lines: true } },
} as const;

export interface PosSaleVariantInfo {
  variantId: string;
  sku: string;
  productName: string;
  unit: string;
  /** VAT rate percentage, e.g. "27". Null when neither the variant nor the UNAS snapshot has one. */
  vatRate: Prisma.Decimal | null;
  /** A helyi termék készletmozgása nem kerülhet az UNAS outboxba. */
  syncToUnas: boolean;
  stockComponents: PosSaleStockComponent[];
  /** Csomag, amelynek összetevői nem oldhatók fel (`package-stock.ts`); az üres `stockComponents` enélkül csak annyit jelent, hogy nincs mit mozgatni. */
  packageUnresolved: boolean;
  /**
   * Igaz: a készlet nélküli, OS-ben felvett (Acropora-gazdájú) termék, `Product.stockTracked` hamis: az eladás nem ír készletmozgást és nincs
   * UNAS-szinkron, de eladható (kártya 94f8e5d0). Az UNAS-termék ilyen sosem.
   */
  untracked: boolean;
  /** Acropora-gazdájú termék, amit valami (ár, ÁFA-kulcs) hiánya miatt nem lehet eladni; `null`: eladható. A belső felhasználás nem nézi. */
  unsellableReason: string | null;
}

export interface PosSaleStockComponent {
  variantId: string;
  sku: string;
  productName: string;
  unit: string;
  quantityPerSale: Prisma.Decimal;
  syncToUnas: boolean;
}

export interface PosSaleCurrentStock {
  warehouseId: string;
  variants: Map<string, PosSaleVariantInfo>;
}

export interface CreatePosSaleLine {
  /** `null`: kézi tétel (hétfői lista M3), nincs mögötte termék és készlet. */
  variantId: string | null;
  sku: string;
  productName: string;
  unit: string;
  quantity: Prisma.Decimal;
  taxRate: Prisma.Decimal;
  unitNet: Prisma.Decimal;
  lineGross: Prisma.Decimal;
  discountPercent: Prisma.Decimal | null;
  syncToUnas: boolean;
  stockComponents: PosSaleStockComponent[];
}

/**
 * What one sold line takes off the stock, per variant. Rounded to the column's six decimals HERE, once: the movement sums these same
 * numbers, so the lines always add up to exactly what the movement took.
 */
export function lineStockOf(
  line: Pick<CreatePosSaleLine, "quantity" | "stockComponents">,
): (PosSaleStockComponent & { quantity: Prisma.Decimal })[] {
  const byVariant = new Map<
    string,
    PosSaleStockComponent & { quantity: Prisma.Decimal }
  >();
  for (const component of line.stockComponents) {
    const quantity = line.quantity
      .times(component.quantityPerSale)
      .toDecimalPlaces(6);
    const existing = byVariant.get(component.variantId);
    if (existing) existing.quantity = existing.quantity.plus(quantity);
    else byVariant.set(component.variantId, { ...component, quantity });
  }
  return [...byVariant.values()];
}

export interface CreatePosSaleParams {
  orderNumber: string;
  /** The till's key for this request (`CreatePosSaleInput.key`); unique, so a second record of the same request cannot be written. */
  requestKey: string | null;
  warehouseId: string;
  actorUserId: string;
  paymentMethod: PosPaymentMethod;
  customerId: string | null;
  discountPercent: Prisma.Decimal | null;
  lines: CreatePosSaleLine[];
  totals: {
    totalNet: Prisma.Decimal;
    totalTax: Prisma.Decimal;
    totalGross: Prisma.Decimal;
  };
  /** A kassza pontbeváltása (4. szelet): a sor azonosítója és ami az eladásra kerül; a sor az eladással EGY tranzakcióban zárul (COMPLETED). */
  loyaltyRedeemed?: { redemptionId: string; points: number; valueHuf: number };
}

export interface CreatePosSaleResult {
  detail: PosSaleDetail;
  /** Computed from postInventoryMovement's real, under-lock resulting onHand
   * for each line - never from a pre-transaction read (which two concurrent
   * checkouts could race past each other on). See
   * PosSaleService.createSale for why this must never block the sale. */
  stockWarnings: PosSaleStockWarning[];
}

/// Exported so a test double can NAME the contract it stands in for. This is
/// the seam: the repository hands the transaction object to the movement
/// writer, so what a double must satisfy is THIS type. Taken as `any`, a
/// double compiles while missing a method the writer calls, or returning
/// less than it promises, and fails only at run time.
export interface PosSaleTransaction extends InventoryMovementDatabase {
  salesOrder: {
    create(args: unknown): Promise<SalesOrderWithRelations>;
  };
  posLoyaltyRedemption?: {
    updateMany(args: unknown): Promise<{ count: number }>;
  };
}

/// The summary reads three columns of the completed POS sales; typed apart
/// from the list query so a double cannot answer one with the other's shape.
export interface PosPaymentRowsQuery {
  where: {
    channel: "POS";
    status: "COMPLETED";
    createdAt: { gte: Date; lt: Date };
  };
  select: {
    createdAt: true;
    paymentMethod: true;
    totalGross: true;
    loyaltyRedeemedHuf: true;
  };
}

/// The returns' columns for the same summary (card 0beddccf).
export interface PosReturnRowsQuery {
  where: { occurredAt: { gte: Date; lt: Date } };
  select: {
    occurredAt: true;
    refundMethod: true;
    totalGross: true;
    loyaltyHuf: true;
  };
}

export interface PosSaleDatabase extends WarehouseLookupDatabase {
  unasStockSyncOutbox: {
    findMany(args: unknown): Promise<PosOutboxRow[]>;
  };
  productVariant: {
    findMany(args: unknown): Promise<
      Array<
        TillOwnPriceFacts & {
          id: string;
          sku: string;
          name: string | null;
          unit: string;
          vatRate: Prisma.Decimal | null;
          unasReportedStock: Prisma.Decimal | null;
          product: {
            name: string;
            catalogAuthority: "UNAS" | "ACROPORA" | null;
            stockTracked: boolean;
            unasSnapshot: {
              vatRate: Prisma.Decimal | null;
              reportedStock: Prisma.Decimal | null;
              isPackageProduct: boolean;
              packageComponents: Prisma.JsonValue;
            } | null;
          };
        }
      >
    >;
  };
  stockItem: {
    findMany(
      args: unknown,
    ): Promise<Array<{ variantId: string; onHand: Prisma.Decimal }>>;
  };
  salesOrder: {
    findMany(args: PosPaymentRowsQuery): Promise<PosPaymentRow[]>;
    findMany(args: unknown): Promise<SalesOrderListWithRelations[]>;
    findUnique(args: unknown): Promise<PosSaleSyncRecord | null>;
    count(args: unknown): Promise<number>;
  };
  posReturn: {
    findMany(args: PosReturnRowsQuery): Promise<PosReturnRow[]>;
  };
  $transaction<T>(
    operation: (transaction: PosSaleTransaction) => Promise<T>,
  ): Promise<T>;
}

export const POS_SALE_DATABASE = Symbol("POS_SALE_DATABASE");

@Injectable()
export class PosSaleRepository extends Repository {
  private readonly saleDatabase: PosSaleDatabase;

  constructor(
    @Optional()
    @Inject(POS_SALE_DATABASE)
    saleDatabase?: PosSaleDatabase,
  ) {
    super(prisma);
    this.saleDatabase = saleDatabase ?? (prisma as unknown as PosSaleDatabase);
  }

  async currentStock(variantIds: string[]): Promise<PosSaleCurrentStock> {
    const warehouse = await ensureMainWarehouse(this.saleDatabase);
    if (variantIds.length === 0) {
      return { warehouseId: warehouse.id, variants: new Map() };
    }

    const variants = await this.saleDatabase.productVariant.findMany({
      where: {
        id: { in: variantIds },
        // mit ad el a pénztár: `pos-sellable.ts`
        OR: [...TILL_SALE_PRODUCTS],
      },
      select: {
        id: true,
        sku: true,
        name: true,
        unit: true,
        vatRate: true,
        unasReportedStock: true,
        ...TILL_OWN_PRICE_SELECT,
        product: {
          select: {
            name: true,
            catalogAuthority: true,
            stockTracked: true,
            unasSnapshot: {
              select: {
                vatRate: true,
                reportedStock: true,
                isPackageProduct: true,
                packageComponents: true,
              },
            },
          },
        },
      },
    });
    const packageComponentSkus = [
      ...new Set(
        variants.flatMap((variant) =>
          variant.product.unasSnapshot?.isPackageProduct
            ? parseUnasPackageComponents(
                variant.product.unasSnapshot.packageComponents,
              ).map((component) => component.sku)
            : [],
        ),
      ),
    ];
    const componentVariants =
      packageComponentSkus.length > 0
        ? await this.saleDatabase.productVariant.findMany({
            where: { sku: { in: packageComponentSkus }, isActive: true },
            select: {
              id: true,
              sku: true,
              unit: true,
              vatRate: true,
              product: {
                select: {
                  name: true,
                  catalogAuthority: true,
                  stockTracked: true,
                  type: true,
                  unasSnapshot: {
                    select: {
                      vatRate: true,
                      reportedStock: true,
                      isPackageProduct: true,
                      packageComponents: true,
                    },
                  },
                },
              },
            },
          })
        : [];
    const componentVariantBySku = new Map(
      componentVariants.map((variant) => [
        variant.sku,
        withPackageFacts(variant),
      ]),
    );
    const now = new Date();
    const result = new Map<string, PosSaleVariantInfo>();
    for (const variant of variants) {
      const snapshot = variant.product.unasSnapshot;
      const untracked =
        variant.product.catalogAuthority === "ACROPORA" &&
        !variant.product.stockTracked;
      const bundle = snapshot?.isPackageProduct
        ? resolvePackageStock(snapshot.packageComponents, componentVariantBySku)
        : null;
      const stockComponents =
        bundle === null
          ? [
              {
                variantId: variant.id,
                sku: variant.sku,
                productName: variant.name ?? variant.product.name,
                unit: variant.unit,
                quantityPerSale: new Prisma.Decimal(1),
                syncToUnas: isUnasMasteredVariant(variant),
              },
            ]
          : bundle.kind === "resolved"
            ? bundle.parts.map((part) => ({
                variantId: part.variant.id,
                sku: part.variant.sku,
                productName: part.variant.product.name,
                unit: part.variant.unit,
                quantityPerSale: part.quantityPerSale,
                syncToUnas: part.syncToUnas,
              }))
            : [];
      result.set(variant.id, {
        variantId: variant.id,
        sku: variant.sku,
        productName: variant.name ?? variant.product.name,
        unit: variant.unit,
        vatRate: variant.vatRate ?? snapshot?.vatRate ?? null,
        syncToUnas: isUnasMasteredVariant(variant),
        untracked,
        unsellableReason:
          variant.product.catalogAuthority === "ACROPORA"
            ? tillOwnPrice(
                variant,
                variant.vatRate ?? snapshot?.vatRate ?? null,
                now,
              ).unsellableReason
            : null,
        // a készlet nélküli termék eladása nem könyvel készletet: nincs összetevő, ugyanúgy, mint a kézi tételnél
        stockComponents: untracked ? [] : stockComponents,
        packageUnresolved: !untracked && bundle?.kind === "unresolved",
      });
    }
    return { warehouseId: warehouse.id, variants: result };
  }

  /// A készletmozgás idempotenciakulcsa az eladás számából: UGYANAZT a
  /// feldolgozási kísérletet védi (egy belső újrafuttatás ugyanazt az
  /// `orderNumber`-t látja). A pénztár ismételt kérését NEM ez fogja meg,
  /// hanem a `SalesOrder.posRequestKey` egyedi oszlopa (53db2255).
  private buildIdempotencyKey(orderNumber: string): string {
    return `POS_SALE:${orderNumber}`;
  }

  /// A KESZLET-MOZGAS SZAMA IDEBENT KESZUL, es a POS a legnagyobb forgalmu
  /// csalad: itt a legvalószinubb, hogy ket bizonylat ugyanabba a masodpercbe
  /// esik es ugyanazt a negyjegyu veget huzza. Ma az eladas ilyenkor hibaval
  /// vegzodik, es az eladonak kell ujraprobalnia, a vevo elott.
  ///
  /// A BURKOLAT AZ EGESZ TRANZAKCIOT FUTTATJA UJRA, es nem kap kodot kivulrol:
  /// a `generateCode("ELAD")` a lezaron belul all, tehat a masodik kiserlet mas
  /// veget huz. Ez az `orderNumber`-re NEM vonatkozik -- azt ma a szolgaltatas
  /// allitja elo es adja at, tehat egy ujrafuttatas ugyanazt latja.
  ///
  /// AMIT SZANDEKOSAN ATENGED: az idempotencia-kulcs egyedisegi hibaja. Az nem
  /// kodutkozes, hanem ugyanaz a keres masodszor, es a mai valasz a helyes. A
  /// burkolat csak a `movementNumber` oszlopra van felirva, minden mas egyedisegi
  /// hiba az elso kiserletben, valtozatlanul megy tovabb a hivo fele.
  async createSale(params: CreatePosSaleParams): Promise<CreatePosSaleResult> {
    const now = new Date();

    const created = await retryOnTakenCode({ field: "movementNumber" }, () =>
      this.saleDatabase.$transaction(async (transaction) => {
        // A figyelmeztetesek listaja a lezaron BELUL szuletik, es onnan jon ki.
        // Kivul allva egy ujrafuttatas az elbukott kiserlet sorait is
        // megtartana, es a vevo ket ugyanolyan figyelmeztetest latna egy
        // eladasrol. A tranzakcio maga visszagorgetheto, egy metoduson kivuli
        // tomb nem.
        const stockWarnings: PosSaleStockWarning[] = [];
        const order = await transaction.salesOrder.create({
          data: {
            orderNumber: params.orderNumber,
            posRequestKey: params.requestKey,
            channel: "POS",
            status: "COMPLETED",
            customerId: params.customerId,
            warehouseId: params.warehouseId,
            soldById: params.actorUserId,
            paymentMethod: params.paymentMethod,
            currency: "HUF",
            totalNet: params.totals.totalNet,
            totalTax: params.totals.totalTax,
            totalGross: params.totals.totalGross,
            discountPercent: params.discountPercent,
            ...(params.loyaltyRedeemed
              ? {
                  loyaltyRedeemedPoints: params.loyaltyRedeemed.points,
                  loyaltyRedeemedHuf: params.loyaltyRedeemed.valueHuf,
                }
              : {}),
            orderedAt: now,
            confirmedAt: now,
            completedAt: now,
            lines: {
              create: params.lines.map((line) => ({
                variantId: line.variantId,
                sku: line.sku,
                description: line.productName,
                quantity: line.quantity,
                unit: line.unit,
                unitNet: line.unitNet,
                taxRate: line.taxRate,
                lineGross: line.lineGross,
                discountPercent: line.discountPercent,
                // "PENDING": a helyi könyvelés és a
                // UnasStockSyncOutbox-publikálás a postInventoryMovement
                // hívással egy tranzakcióban történik lejjebb; a tényleges
                // UNAS-push a háttér-workeré, ez a sor sosem állíthat
                // szinkron OK-t.
                syncStatus: "PENDING",
                syncError: null,
                // what THIS line takes off the stock (card 0beddccf): the movement below is summed per variant, so a partial return
                // could not read it from there
                posStock: {
                  create: lineStockOf(line).map((part) => ({
                    variantId: part.variantId,
                    quantity: part.quantity,
                    unit: part.unit,
                  })),
                },
              })),
            },
          },
          include: detailInclude,
        });

        // A PONTBEVÁLTÁS SORA az eladással EGY tranzakcióban zárul: vagy van eladás és COMPLETED sor, vagy egyik sem. A feltétel (még DEBITED,
        // még nincs eladása) a kettős beváltást is elfogja: a második eladás ugyanazzal a kulccsal itt elbukik, és visszagörgeti magát.
        if (params.loyaltyRedeemed) {
          const closed = await transaction.posLoyaltyRedemption?.updateMany({
            where: {
              id: params.loyaltyRedeemed.redemptionId,
              state: "DEBITED",
              salesOrderId: null,
            },
            data: { state: "COMPLETED", salesOrderId: order.id },
          });
          if (closed?.count !== 1)
            throw new ConflictException(
              "Ez a pontbeváltás már egy eladáson szerepel, vagy lezárult.",
            );
        }

        // Egyetlen postInventoryMovement hívás könyveli az összes sort:
        // negatív quantityDelta minden esetben (ELADÁS mindig csökkenti a
        // készletet), és a negatív készlet EZEN a flow-n szándékosan
        // megengedett (l. docs/INVENTORY-CONSISTENCY.md, "Negatív
        // készlet") - a writer sosem dobja el/blokkolja emiatt a
        // könyvelést, csak jelzi a `wentNegative` flaget soronként.
        const movementLinesByVariant = new Map<
          string,
          {
            variantId: string;
            sku: string;
            productName: string;
            quantityDelta: Prisma.Decimal;
            unit: string;
            syncToUnas: boolean;
          }
        >();
        for (const line of params.lines) {
          for (const component of lineStockOf(line)) {
            const delta = component.quantity.negated();
            const existing = movementLinesByVariant.get(component.variantId);
            if (existing) {
              existing.quantityDelta = existing.quantityDelta.plus(delta);
            } else
              movementLinesByVariant.set(component.variantId, {
                variantId: component.variantId,
                sku: component.sku,
                productName: component.productName,
                quantityDelta: delta,
                unit: component.unit,
                syncToUnas: component.syncToUnas,
              });
          }
        }
        // Csupa kézi tételből álló eladásnál nincs mit könyvelni: a kézi
        // tételnek nincs összetevője, tehát mozgás sem keletkezik.
        if (movementLinesByVariant.size === 0) return { order, stockWarnings };
        const posted = await postInventoryMovement(transaction, {
          idempotencyKey: this.buildIdempotencyKey(params.orderNumber),
          movementNumber: generateCode("ELAD"),
          type: "SALE",
          warehouseId: params.warehouseId,
          referenceType: "SalesOrder",
          referenceId: order.id,
          performedById: params.actorUserId,
          occurredAt: now,
          sourceProcess: "POS_SALE",
          lines: [...movementLinesByVariant.values()].map((line) => ({
            variantId: line.variantId,
            sku: line.sku,
            quantityDelta: line.quantityDelta,
            unit: line.unit,
            syncToUnas: line.syncToUnas,
          })),
        });

        // A figyelmeztetés a writer VALÓS, zár alatt számított eredményéből
        // épül, nem egy tranzakció-előtti (ezért versenyhelyzetben elavulttá
        // válható) becslésből - két egyidejű eladás így sem tud egymás
        // negatív-készlet jelzését elnyomni vagy hamisan kihagyni.
        const productNameByVariant = new Map(
          [...movementLinesByVariant.values()].map((line) => [
            line.variantId,
            line.productName,
          ]),
        );
        for (const line of posted.lines) {
          if (!line.wentNegative) continue;
          stockWarnings.push({
            sku: line.sku,
            productName: productNameByVariant.get(line.variantId) ?? line.sku,
            resultingQty: line.resultingOnHand.toString(),
          });
        }

        return { order, stockWarnings };
      }),
    );

    return {
      detail: toPosSaleDetail(created.order),
      stockWarnings: created.stockWarnings,
    };
  }

  async list(query: PosSaleListQueryDto): Promise<PosSaleListResponse> {
    const where = {
      channel: "POS" as const,
      ...(query.createdFrom || query.createdTo
        ? {
            createdAt: {
              ...(query.createdFrom
                ? { gte: new Date(query.createdFrom) }
                : {}),
              ...(query.createdTo ? { lt: new Date(query.createdTo) } : {}),
            },
          }
        : {}),
    };
    const skip = (query.page - 1) * query.pageSize;
    const [items, totalItems] = await Promise.all([
      this.saleDatabase.salesOrder.findMany({
        where,
        include: listInclude,
        orderBy: { createdAt: "desc" },
        skip,
        take: query.pageSize,
      }),
      this.saleDatabase.salesOrder.count({ where }),
    ]);
    return {
      items: items.map(toPosSaleListItem),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  /**
   * Completed POS sales per Budapest day and payment method, and the returns
   * of the same days in their own column. The read is
   * padded by a day on each side (instants), because the day boundaries are
   * decided in Budapest time by `summarizePosPayments`, not by the database.
   */
  async paymentSummary(
    from: string,
    to: string,
  ): Promise<PosPaymentSummaryResponse> {
    const day = 86_400_000;
    const range = {
      gte: new Date(Date.parse(`${from}T00:00:00Z`) - day),
      lt: new Date(Date.parse(`${to}T00:00:00Z`) + 2 * day),
    };
    const rows = await this.saleDatabase.salesOrder.findMany({
      where: { channel: "POS", status: "COMPLETED", createdAt: range },
      select: {
        createdAt: true,
        paymentMethod: true,
        totalGross: true,
        loyaltyRedeemedHuf: true,
      },
    });
    const returns = await this.saleDatabase.posReturn.findMany({
      where: { occurredAt: range },
      select: {
        occurredAt: true,
        refundMethod: true,
        totalGross: true,
        loyaltyHuf: true,
      },
    });
    return summarizePosPayments(from, to, rows, returns);
  }

  /** The sale a till request recorded, with the row beside it: the caller compares it with what is asked now. */
  async findByRequestKey(
    requestKey: string,
  ): Promise<{ row: SalesOrderWithRelations; detail: PosSaleDetail } | null> {
    const row = await this.saleDatabase.salesOrder.findUnique({
      where: { posRequestKey: requestKey },
      include: detailInclude,
    });
    return row ? { row, detail: toPosSaleDetail(row) } : null;
  }

  async findById(id: string): Promise<PosSaleDetail | null> {
    const order = await this.saleDatabase.salesOrder.findUnique({
      where: { id },
      include: saleDetailInclude,
    });
    if (!order) return null;
    const detail = toPosSaleDetail(order);
    const states = await this.lineSyncStates(order);
    return {
      ...detail,
      lines: detail.lines.map((line) => ({
        ...line,
        syncStatus: states.get(line.id) ?? line.syncStatus,
      })),
    };
  }

  /** What each line's old-shop sync stands at (`pos-line-sync.rules.ts`): from the outbox rows of the sale and of its returns. */
  private async lineSyncStates(order: PosSaleSyncRecord) {
    const rows = await this.saleDatabase.unasStockSyncOutbox.findMany({
      where: {
        OR: [
          { sourceProcess: "POS_SALE", sourceRecordId: order.id },
          {
            sourceProcess: "POS_RETURN",
            sourceRecordId: {
              in: (order.posReturns ?? []).map((row) => row.id),
            },
          },
        ],
      },
      select: OUTBOX_STATE_SELECT,
    });
    const states = new Map<string, PosSaleLineSyncStatus[]>();
    for (const row of rows) {
      let settled: PosOutboxRow | undefined = row;
      if (isSuperseded(row))
        // the number goes out with a later row: the first one that was not itself superseded tells how it went
        [settled] = await this.saleDatabase.unasStockSyncOutbox.findMany({
          where: {
            variantId: row.variantId,
            warehouseId: row.warehouseId,
            sequence: { gt: row.sequence },
            // the OR keeps the rows without a note: a bare NOT would drop them
            OR: [
              { resolutionNote: null },
              {
                NOT: {
                  resolutionNote: { startsWith: SUPERSEDED_NOTE_PREFIX },
                },
              },
            ],
          },
          orderBy: { sequence: "asc" },
          take: 1,
          select: OUTBOX_STATE_SELECT,
        });
      states.set(row.variantId, [
        ...(states.get(row.variantId) ?? []),
        settled ? outboxRowState(settled) : "PENDING",
      ]);
    }
    // a row is written in the sale's own transaction, so a sale without one of its own and with none before it is older than the outbox
    const olderThanOutbox =
      rows.length === 0 &&
      (
        await this.saleDatabase.unasStockSyncOutbox.findMany({
          where: { createdAt: { lte: order.createdAt } },
          take: 1,
          select: OUTBOX_STATE_SELECT,
        })
      ).length === 0;
    return posLineSyncStates(
      order.lines.map((line) => ({
        id: line.id,
        variantId: line.variantId,
        syncStatus: line.syncStatus,
        unasMastered: isUnasMasteredVariant(line.variant),
        stock: (line.posStock ?? []).map((part) => ({
          variantId: part.variantId,
          unasMastered: isUnasMasteredVariant(part.variant),
        })),
      })),
      new Map(
        [...states].map(([variantId, list]) => [
          variantId,
          worstSyncState(list),
        ]),
      ),
      { olderThanOutbox },
    );
  }
}
