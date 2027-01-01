import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { Prisma, type PosLoyaltyReversal } from "@acropora/database";
import {
  POS_LOYALTY_REVERSAL_KEY_PATTERN,
  type CreatePosLoyaltyReversalInput,
  type PosLoyaltyReversalIssue,
  type PosLoyaltyReversalView,
  type PosSaleLoyaltyReversals,
} from "@acropora/types";

import {
  addPoints,
  pointsFromColumn,
  samePoints,
} from "../imports/unas/unas-points-amount.js";
import { LOYALTY_CARD_ENV } from "../loyalty-card/loyalty-card.switch.js";
import {
  POS_LOYALTY_SHOP,
  PosLoyaltyShopError,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";
import {
  asEarlier,
  PosLoyaltyReversalRepository,
  storedLines,
  type ReversalSale,
} from "./pos-loyalty-reversal.repository.js";
import {
  planReversal,
  posReversalReason,
  posReversalReference,
  reservesReversal,
  reversedQuantities,
} from "./pos-loyalty-reversal.rules.js";
import { POS_LOYALTY_MAX_ATTEMPTS } from "./pos-loyalty.service.js";
import {
  posLoyaltyUnasConfig,
  unasRetryDecision,
} from "./pos-loyalty-unas.rules.js";
import {
  UNAS_POINTS_PORT,
  type UnasPointsPort,
} from "./pos-loyalty-unas.ports.js";
import { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";
import {
  resolveUnasAccount,
  type Resolved,
} from "./pos-loyalty-unas.service.js";

/** A kassza válaszát ennyi ideig tartja fel a levonás; utána a sor PENDING-et mond, és az ütemező (vagy a még futó próba) végzi el. */
export const POS_LOYALTY_REVERSAL_ANSWER_MS = 8_000;
/** Két ütemezett próba között legalább ennyi idő telik el. */
export const POS_LOYALTY_REVERSAL_RETRY_AFTER_MS = 60_000;

export const reversalView = (
  row: PosLoyaltyReversal,
): PosLoyaltyReversalView => ({
  id: row.id,
  mode: row.mode,
  state: row.state,
  points: row.points,
  reason: row.reason,
  lines: storedLines(row.lines).map((line) => ({
    lineId: line.lineId,
    quantity: String(line.quantity),
  })),
  createdAt: row.createdAt.toISOString(),
});

/** Az átmeneti hiba rövid kódja, szöveg nélkül (abban cím lehet). */
const failureCode = (error: unknown): string => {
  if (error instanceof PosLoyaltyShopError) return error.message.slice(0, 200);
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") return code.slice(0, 80);
  return error instanceof Error ? error.name.slice(0, 80) : "unknown";
};

/** A jóváírás, amit vissza lehet vonni: a UNAS-é (DONE, vagy próbafuttatásként DRY_RUN), különben a webshopé (DONE). */
type Accrual =
  | {
      mode: "UNAS";
      points: number;
      customerId: string;
      leftOutLineIds: Prisma.JsonValue;
      unasCustomerId: string;
      dryRun: boolean;
    }
  | {
      mode: "LOCAL";
      points: number;
      customerId: string;
      leftOutLineIds: Prisma.JsonValue;
      medusaCustomerId: string;
    };

/** The lines that earned nothing, as the accrual recorded them; null on a row from before it did. */
const recordedLeftOut = (value: Prisma.JsonValue): Set<string> | null =>
  Array.isArray(value)
    ? new Set(value.filter((id): id is string => typeof id === "string"))
    : null;

/** Whether the webshop's points were counted without the sale items: the base is less than the money paid. */
const saleItemsLeftOut = (sale: ReversalSale): boolean =>
  sale.posLoyaltyAccrual !== null &&
  sale.posLoyaltyAccrual.basisGross.lt(
    sale.totalGross.minus(sale.loyaltyRedeemedHuf ?? 0),
  );

function accrualOf(sale: ReversalSale): Accrual | null {
  const unas = sale.posLoyaltyUnasAccrual;
  if (
    unas?.unasCustomerId &&
    (unas.state === "DONE" || unas.state === "DRY_RUN")
  )
    return {
      mode: "UNAS",
      points: unas.points,
      customerId: unas.customerId,
      leftOutLineIds: unas.leftOutLineIds,
      unasCustomerId: unas.unasCustomerId,
      dryRun: unas.state === "DRY_RUN",
    };
  const local = sale.posLoyaltyAccrual;
  if (local?.state === "DONE" && local.medusaCustomerId)
    return {
      mode: "LOCAL",
      points: local.points,
      customerId: local.customerId,
      leftOutLineIds: local.leftOutLineIds,
      medusaCustomerId: local.medusaCustomerId,
    };
  return null;
}

/**
 * A BOLTI ELADÁS PONTJÁNAK VISSZAVONÁSA (d21d0594, ac1ef733; acrobot 65293, az A változat). Csak a pont: a pénz, a készlet és a
 * bizonylat nem változik (a pénztárgépes sztornó könyvelői kérdés). Egy kérés az eladás néhány tétele (tétel és darab); a pont
 * arányos (`planReversal`), és az eladás összes visszavonásával együtt sem több, mint a jóváírt.
 *
 * Arra az útra megy vissza, amelyiken a jóváírás ment, a kapcsolók MAI állásától függetlenül:
 *   - WEBSHOP (`PosLoyaltyAccrual`): az egyenleg ellenőrzése, aztán egy negatív főkönyvi sor (`pos-storno:<sor>`, idempotens). A
 *     főkönyv relatív, de az ellenőrzés és a levonás közé egy másik visszavonás nem férhet (együtt nulla alá vinnék): a webshop-vevő
 *     zárja alatt fut (`withLocalCustomerLock`).
 *   - UNAS (`PosLoyaltyUnasAccrual`): ugyanaz a lánc a vevő zárja alatt, mint a jóváírásnál (olvas, a terv a sorra, ír, újraolvas),
 *     mert a UNAS abszolút értéket ír. Az írás kapcsolója (`POS_LOYALTY_UNAS_WRITE`) nélkül, vagy ha a jóváírás maga is csak
 *     próbafuttatás volt, a sor DRY_RUN: azt mutatja, mit írt volna.
 *
 * NULLA ALÁ NEM: ha a vevő egyenlege kevesebb, mint a levonandó (közben elköltötte), a sor SKIPPED / INSUFFICIENT_BALANCE, nem ír,
 * és ember dönt (acrobot 65293, a javaslatom, mindkét úton ugyanígy). Ami nem biztosan írás nélküli (a terv már a soron, és az
 * egyenleg mást mutat, vagy a próbák elfogytak), az DIVERGED, és a tételei nem kérhetők újra.
 */
@Injectable()
export class PosLoyaltyReversalService {
  private readonly logger = new Logger(PosLoyaltyReversalService.name);
  private answerMs = POS_LOYALTY_REVERSAL_ANSWER_MS;

  constructor(
    private readonly rows: PosLoyaltyReversalRepository,
    private readonly unasRows: PosLoyaltyUnasRepository,
    @Inject(UNAS_POINTS_PORT) private readonly unas: UnasPointsPort,
    @Inject(POS_LOYALTY_SHOP) private readonly shop: PosLoyaltyShop,
    @Optional()
    @Inject(LOYALTY_CARD_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  private async loadSale(saleId: string): Promise<ReversalSale> {
    const sale = await this.rows.sale(saleId);
    if (!sale) throw new NotFoundException("Az eladás nem található.");
    return sale;
  }

  /**
   * A tételek súlya a jóváírás alapjában: ami nem gyűjtött pontot (akciós volt), 0, minden másé a bruttója. Hogy melyik nem gyűjtött, a
   * jóváírás sora mondja meg (`leftOutLineIds`). Egy annál régebbi sornál a mai ár-adatokból: az eladás IDŐPONTJÁBAN akciós-e, és a
   * webshop-úton kihagyta-e egyáltalán az alap (`saleItemsLeftOut`); ott egy azóta törölt akció más arányt ad, de a levonás összesen
   * akkor sem több, mint a jóváírt pont.
   */
  private async weights(
    sale: ReversalSale,
    accrual: Accrual,
  ): Promise<
    { id: string; quantity: Prisma.Decimal; weight: Prisma.Decimal }[]
  > {
    const recorded = recordedLeftOut(accrual.leftOutLineIds);
    const onSale =
      recorded === null && (accrual.mode === "UNAS" || saleItemsLeftOut(sale))
        ? await this.unasRows.variantsOnSale(
            sale.lines.flatMap((line) =>
              line.variantId ? [line.variantId] : [],
            ),
            sale.createdAt,
          )
        : new Set<string>();
    return sale.lines.map((line) => ({
      id: line.id,
      quantity: line.quantity,
      weight:
        recorded?.has(line.id) ||
        (line.variantId !== null && onSale.has(line.variantId))
          ? new Prisma.Decimal(0)
          : line.lineGross,
    }));
  }

  /** Az eladás pontja és visszavonásai, a tételenként még visszavonható darabbal. */
  async summary(saleId: string): Promise<PosSaleLoyaltyReversals> {
    const sale = await this.loadSale(saleId);
    const accrual = accrualOf(sale);
    const reversals = await this.rows.bySale(saleId);
    const reserving = reversals.filter((row) => reservesReversal(row.state));
    const reversed = reversedQuantities(reserving.map(asEarlier));
    const returned = await this.rows.returnedBySale(saleId);
    return {
      mode: accrual?.mode ?? null,
      accruedPoints: accrual?.points ?? 0,
      dryRun: accrual?.mode === "UNAS" && accrual.dryRun,
      reversedPoints: reserving.reduce((sum, row) => sum + row.points, 0),
      lines: sale.lines.map((line) => ({
        lineId: line.id,
        quantity: line.quantity.toString(),
        reversedQuantity: (
          reversed.get(line.id) ?? new Prisma.Decimal(0)
        ).toString(),
        returnedQuantity: (
          returned.get(line.id) ?? new Prisma.Decimal(0)
        ).toString(),
      })),
      reversals: reversals.map(reversalView),
    };
  }

  /**
   * A kassza kérése: a sor (a terv az eladás zárja alatt) és az első próba. Hiba: 400 (a kérés), 404 (nincs eladás), 409 (nincs mit
   * visszavonni, vagy a kulcs egy másik eladásé). Ugyanaz a kulcs újra: ugyanaz a sor, nem egy második levonás.
   */
  async request(
    saleId: string,
    input: CreatePosLoyaltyReversalInput,
    actorUserId: string | null,
  ): Promise<PosLoyaltyReversalView> {
    if (!POS_LOYALTY_REVERSAL_KEY_PATTERN.test(input.key))
      throw new BadRequestException("Érvénytelen visszavonási kulcs.");
    const existing = await this.rows.byKey(input.key);
    if (existing) return this.repeat(existing, saleId);

    const sale = await this.loadSale(saleId);
    const accrual = accrualOf(sale);
    if (!accrual)
      throw new ConflictException(
        "Ehhez az eladáshoz nincs visszavonható hűségpont.",
      );
    const lines = await this.weights(sale, accrual);
    const dryRun = accrual.mode === "UNAS" && accrual.dryRun;

    let created: PosLoyaltyReversal | string;
    try {
      created = await this.rows.createPlanned(saleId, (earlier) => {
        const plan = planReversal({
          lines,
          accruedPoints: accrual.points,
          // a próbafuttatás nem foglal: egy DRY_RUN jóváíráson minden visszavonás csak megmutatja, mit írna
          earlier: dryRun ? [] : earlier,
          request: input.lines,
        });
        if (!plan.ok) return plan.error;
        const zero = plan.points < 1;
        return {
          requestKey: input.key,
          mode: accrual.mode,
          customerId: accrual.customerId,
          lines: plan.lines,
          points: plan.points,
          // nulla pont: nincs mit levonni, a tételek ettől visszavontak (a későbbi kérés a kerekítés maradékát is viszi)
          state: zero ? (dryRun ? "DRY_RUN" : "DONE") : "PENDING",
          reason: zero ? "BELOW_ONE_POINT" : null,
          ...(zero ? { doneAt: new Date() } : {}),
          ...(accrual.mode === "LOCAL"
            ? { medusaCustomerId: accrual.medusaCustomerId }
            : { unasCustomerId: accrual.unasCustomerId }),
          createdById: actorUserId,
        };
      });
    } catch (error) {
      // ugyanaz a kulcs egy párhuzamos kérésben: az övé a sor
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const raced = await this.rows.byKey(input.key);
        if (raced) return this.repeat(raced, saleId);
      }
      throw error;
    }
    if (typeof created === "string") throw new BadRequestException(created);
    return this.answer(created);
  }

  /** Egy már látott kulcs: ugyanaz az eladás kell, és ugyanaz a sor a válasz (egy még PENDING sor egy újabb próbát kap). */
  private async repeat(
    row: PosLoyaltyReversal,
    saleId: string,
  ): Promise<PosLoyaltyReversalView> {
    if (row.salesOrderId !== saleId)
      throw new ConflictException(
        "Ez a visszavonási kulcs egy másik eladáshoz tartozik.",
      );
    return this.answer(row);
  }

  /** Az első (vagy ismételt) próba a kassza válaszának idejéig; ha lassú, a sor PENDING, és a próba a háttérben fut tovább. */
  private async answer(
    row: PosLoyaltyReversal,
  ): Promise<PosLoyaltyReversalView> {
    if (row.state !== "PENDING") return reversalView(row);
    const attempt = this.attempt(row.id);
    attempt.catch((error: unknown) =>
      this.logger.warn(
        `POS pont-visszavonás: a próba hibázott (${row.id}): ${failureCode(error)}`,
      ),
    );
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.answerMs);
    });
    try {
      const done = await Promise.race([attempt, slow]);
      return done ?? reversalView(row);
    } catch {
      return reversalView((await this.rows.find(row.id)) ?? row);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Egy próba a PENDING sorból, azon az úton, amelyiken a jóváírás ment. */
  async attempt(rowId: string): Promise<PosLoyaltyReversalView> {
    const row = await this.rows.find(rowId);
    if (!row) throw new Error(`Nincs ilyen pont-visszavonás sor: ${rowId}`);
    if (row.state !== "PENDING") return reversalView(row);
    if (row.mode === "LOCAL") {
      const customer = row.medusaCustomerId;
      if (!customer)
        return this.stop(row, row.attempts + 1, "NO_MEDUSA_CUSTOMER");
      return this.rows.withLocalCustomerLock(customer, () =>
        this.attemptLocalLocked(row.id, customer),
      );
    }
    const email = await this.unasRows.customerEmail(row.customerId);
    if (!email)
      // a terv már a soron: egy korábbi próba írhatott, és most nem olvasható vissza
      return row.balanceBefore !== null
        ? this.diverged(row, row.attempts + 1, "NO_EMAIL")
        : this.stop(row, row.attempts + 1, "NO_EMAIL");
    return this.unasRows.withCustomerLock(email, () =>
      this.attemptUnasLocked(row.id, email),
    );
  }

  /**
   * A webshop-út a vevő zárja alatt (a sort újraolvassa): az egyenleg ellenőrzése egyszer (a `balanceBefore`), aztán a negatív
   * főkönyvi sor, idempotens hivatkozással.
   */
  private async attemptLocalLocked(
    rowId: string,
    customer: string,
  ): Promise<PosLoyaltyReversalView> {
    let row = await this.rows.find(rowId);
    if (!row) throw new Error(`Nincs ilyen pont-visszavonás sor: ${rowId}`);
    if (row.state !== "PENDING") return reversalView(row);
    const attempts = row.attempts + 1;
    const sentBefore = row.balanceBefore !== null;
    // a `balanceBefore` jelzi, hogy egy korábbi próba már küldhette a levonást: akkor nincs új ellenőrzés (a saját levonásunk
    // csökkentette az egyenleget), csak ugyanaz a hivatkozás újra, és a főkönyv a tárolt sort adja
    if (row.balanceBefore === null) {
      let balance: number;
      try {
        balance = await this.shop.balance(customer);
      } catch (error) {
        return this.later(row, attempts, error);
      }
      if (balance < row.points)
        return this.stop(row, attempts, "INSUFFICIENT_BALANCE", {
          balanceRead: balance,
        });
      row = await this.rows.update(row.id, {
        balanceBefore: balance,
        attempts,
      });
    }
    const orderNumber =
      (await this.rows.orderNumber(row.salesOrderId)) ?? row.salesOrderId;
    try {
      const done = await this.shop.adjust({
        customerId: customer,
        points: -row.points,
        reason: posReversalReason(orderNumber),
        reference: posReversalReference(row.id),
      });
      return reversalView(
        await this.rows.update(row.id, {
          state: "DONE",
          entryId: done.entryId,
          balanceAfter: done.balance,
          attempts,
          lastError: null,
          reason: null,
          doneAt: new Date(),
        }),
      );
    } catch (error) {
      if (error instanceof PosLoyaltyShopError && error.kind !== "transient") {
        const reason =
          error.kind === "no_customer"
            ? "NO_MEDUSA_CUSTOMER"
            : "LEDGER_CONFLICT";
        // a levonás most biztosan nem ment át; egy korábbi próbáé viszont igen lehetett: azt ember nézi meg
        return sentBefore
          ? this.diverged(row, attempts, reason)
          : this.stop(row, attempts, reason);
      }
      return this.later(row, attempts, error);
    }
  }

  /** A UNAS-út a vevő zárja alatt: a sort újraolvassa, mert a zárra várás alatt más is dönthetett róla. */
  private async attemptUnasLocked(
    rowId: string,
    email: string,
  ): Promise<PosLoyaltyReversalView> {
    const row = await this.rows.find(rowId);
    if (!row) throw new Error(`Nincs ilyen pont-visszavonás sor: ${rowId}`);
    if (row.state !== "PENDING") return reversalView(row);
    const attempts = row.attempts + 1;
    const config = posLoyaltyUnasConfig(this.environment);
    const planned = row.balanceBefore !== null && row.balanceAfter !== null;

    let found: Resolved;
    try {
      found = resolveUnasAccount(await this.unas.find(email));
    } catch (error) {
      return this.later(row, attempts, error);
    }
    if (!found.ok || found.account.externalId !== row.unasCustomerId) {
      const reason = found.ok ? "UNAS_ACCOUNT_CHANGED" : found.reason;
      return planned
        ? this.diverged(row, attempts, reason)
        : this.stop(row, attempts, reason);
    }
    const balance = found.account.balance;

    let before = pointsFromColumn(row.balanceBefore);
    let after = pointsFromColumn(row.balanceAfter);
    if (planned) {
      const decision = unasRetryDecision(balance, before!, after!);
      if (decision === "done")
        return reversalView(
          await this.rows.update(row.id, {
            state: "DONE",
            balanceRead: balance,
            attempts,
            lastError: null,
            doneAt: new Date(),
          }),
        );
      if (decision === "diverged")
        return this.diverged(row, attempts, "BALANCE_MOVED", balance);
    } else {
      before = balance;
      // századokban: a tört egyenleg pontosan marad (acrobot 65561)
      after = addPoints(balance, -row.points);
      if (after < 0)
        return this.stop(row, attempts, "INSUFFICIENT_BALANCE", {
          balanceRead: balance,
        });
    }

    const accrual = await this.unasRows.bySale(row.salesOrderId);
    if (!config.write || accrual?.state !== "DONE")
      return reversalView(
        await this.rows.update(row.id, {
          state: "DRY_RUN",
          reason:
            accrual?.state !== "DONE"
              ? "ACCRUAL_DRY_RUN"
              : config.writeRequested
                ? "WRITE_NO_APPROVAL"
                : "WRITE_OFF",
          balanceBefore: before,
          balanceAfter: after,
          attempts,
        }),
      );

    // a terv a sorra, MIELŐTT írunk: az újrapróbálás ebből dönt (a UNAS abszolút értéket ír)
    await this.rows.update(row.id, {
      balanceBefore: before,
      balanceAfter: after,
      attempts,
    });
    const approval = config.approval as string;
    try {
      await this.unas.write(found.account.externalId, after!, approval);
    } catch (error) {
      return this.later(row, attempts, error, approval);
    }
    let reread: Resolved;
    try {
      reread = resolveUnasAccount(await this.unas.find(email));
    } catch (error) {
      return this.later(row, attempts, error, approval);
    }
    const read = reread.ok ? reread.account.balance : null;
    if (read !== null && samePoints(read, after!))
      return reversalView(
        await this.rows.update(row.id, {
          state: "DONE",
          balanceRead: read,
          approval,
          lastError: null,
          doneAt: new Date(),
        }),
      );
    return this.diverged(row, attempts, "READBACK_MISMATCH", read, approval);
  }

  /** Az ütemező: a PENDING sorok újra (a legrégebbi elöl); a válasz a most levontak száma. */
  async retryPending(now: Date = new Date(), limit = 50): Promise<number> {
    let done = 0;
    for (const row of await this.rows.pending(
      new Date(now.getTime() - POS_LOYALTY_REVERSAL_RETRY_AFTER_MS),
      limit,
    )) {
      try {
        if ((await this.attempt(row.id)).state === "DONE") done += 1;
      } catch (error) {
        this.logger.warn(
          `POS pont-visszavonás: a próba hibázott (${row.id}): ${failureCode(error)}`,
        );
      }
    }
    return done;
  }

  /** Ami emberi döntésre vár, a vezérlőpultnak, a legújabb elöl. */
  async issues(limit = 100): Promise<PosLoyaltyReversalIssue[]> {
    return (await this.rows.issues(limit)).map((row) => ({
      ...reversalView(row),
      salesOrderId: row.salesOrderId,
      orderNumber: row.salesOrder.orderNumber,
      customerId: row.customerId,
      balanceBefore: pointsFromColumn(row.balanceBefore),
      balanceAfter: pointsFromColumn(row.balanceAfter),
      balanceRead: pointsFromColumn(row.balanceRead),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  /** Nem vont le, és biztosan nem írt: SKIPPED, a tételek újra kérhetők. */
  private async stop(
    row: PosLoyaltyReversal,
    attempts: number,
    reason: string,
    extra: Prisma.PosLoyaltyReversalUpdateInput = {},
  ): Promise<PosLoyaltyReversalView> {
    return reversalView(
      await this.rows.update(row.id, {
        state: "SKIPPED",
        reason,
        attempts,
        lastError: null,
        ...extra,
      }),
    );
  }

  /** Átmeneti hiba: PENDING marad; a próbák elfogytával DIVERGED (nem tudni, átment-e egy korábbi levonás). */
  private async later(
    row: PosLoyaltyReversal,
    attempts: number,
    error: unknown,
    approval?: string,
  ): Promise<PosLoyaltyReversalView> {
    const code = failureCode(error);
    if (attempts >= POS_LOYALTY_MAX_ATTEMPTS)
      return this.diverged(row, attempts, "GAVE_UP", undefined, approval);
    this.logger.warn(
      `POS pont-visszavonás (${row.id}): átmeneti hiba (${code}), később újra`,
    );
    return reversalView(
      await this.rows.update(row.id, {
        attempts,
        lastError: code,
        ...(approval ? { approval } : {}),
      }),
    );
  }

  private async diverged(
    row: PosLoyaltyReversal,
    attempts: number,
    reason: string,
    read?: number | null,
    approval?: string,
  ): Promise<PosLoyaltyReversalView> {
    this.logger.error(
      `POS pont-visszavonás: ELTÉRÉS (${reason}), a sor ${row.id} emberi döntésre vár`,
    );
    return reversalView(
      await this.rows.update(row.id, {
        state: "DIVERGED",
        reason,
        attempts,
        ...(read !== undefined ? { balanceRead: read } : {}),
        ...(approval ? { approval } : {}),
      }),
    );
  }
}
